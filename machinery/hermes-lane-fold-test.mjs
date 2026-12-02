// A Hermes lane's fold at bedtime, end to end: the REAL sleep.mjs against a scratch hub whose lane is
// provider:hermes, with a HERMES_HOME holding a real-schema state.db (testdata/hermes/schema-v33.sql) and a fake
// `hermes` binary that logs its calls. anima_dev/nightwatch_hermes_lane_plan.md, leg 1. No Hermes runs; nothing is
// spent. Run: node machinery/hermes-lane-fold-test.mjs   (exit 0 = all pass)
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { startOf } from './hermeslane.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TZ = 'America/Los_Angeles';
const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const SID = 'local-0123456789abcdef';
let fails = 0;
const roots = [];
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  if (!ok) fails++;
}

function hub({ hermesHome = true, tilde = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hermes-lane-fold-test-'));
  roots.push(root);
  for (const d of ['ladder/L2', 'wakecycle', 'transcripts']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'checkpoint.md'), '# checkpoint\nThe CHECKPOINT word is SPRUCE.\n');
  writeFileSync(join(root, 'ladder', 'index.json'), JSON.stringify({ entries: [] }) + '\n');
  writeFileSync(join(root, 'ladder', 'folds.jsonl'), '');
  writeFileSync(join(root, 'ladder', 'L2', `${today}-test.md`), `---\nid: test-${today}\nlevel: L2\n---\n\n## Sequence\n\nA day.\n`);
  const home = join(root, 'hermes-home');
  mkdirSync(home);
  const db = new DatabaseSync(join(home, 'state.db'));
  db.exec(readFileSync(join(HERE, 'testdata/hermes/schema-v33.sql'), 'utf8'));
  db.prepare('insert into schema_version(version) values (33)').run();
  const now = Date.now() / 1000;
  db.prepare('insert into sessions(id, source, started_at, last_activity_at) values (?,?,?,?)').run(SID, 'cli', now - 7200, now - 3600);
  const add = db.prepare('insert into messages(session_id, role, content, timestamp) values (?,?,?,?)');
  for (let i = 0; i < 6; i++) add.run(SID, i % 2 ? 'assistant' : 'user', 'w'.repeat(4 * 300), now - 7000 + i);
  db.close();
  writeFileSync(join(home, 'config.yaml'), 'model:\n  provider: openrouter\ncontext_file_max_chars: 100000\n');
  const bin = join(root, 'fake-hermes');
  writeFileSync(bin, '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$HERMES_HOME/fakebin.log"\n'
    + 'if [ "$1 $2" = "sessions refresh-prompts" ] && [ -f "$HERMES_HOME/.refreshfail" ]; then echo "refresh exploded" >&2; exit 1; fi\n'
    + 'if [ "$1 $2" = "gateway stop" ]; then\n'
    + '  if [ -f "$HERMES_HOME/.stopbroken" ]; then echo "something else went wrong" >&2; exit 2; fi\n'
    + '  if [ -f "$HERMES_HOME/.turnlive" ] && [ "$3" != "--yes" ]; then echo "✗ Refusing to stop the gateway: 1 live session(s) would be interrupted."; exit 1; fi\n'
    + '  [ "$3" = "--yes" ] && [ -f "$HERMES_HOME/.turnlive" ] && echo "interrupted the live turn" >> "$HERMES_HOME/interrupted.log"\n'
    + '  if [ -f "$HERMES_HOME/gateway.pid" ]; then kill "$(sed -n \'s/.*"pid": *\\([0-9]*\\).*/\\1/p\' "$HERMES_HOME/gateway.pid")" 2>/dev/null; rm -f "$HERMES_HOME/gateway.pid"; echo "✓ Stopped gateway"; fi\n'
    + 'fi\nexit 0\n');
  chmodSync(bin, 0o755);
  writeFileSync(join(root, 'wakecycle', `lane.${SID}`), JSON.stringify({ lane: 'solo', pid: 1, provider: 'hermes' }) + '\n');
  const config = join(root, 'nightwatch.config.json');
  writeFileSync(config, JSON.stringify({
    weftRoot: root, defaultLane: 'solo', timezone: TZ,
    lanes: { solo: { targetTokens: 700, provider: 'hermes', ...(hermesHome ? (tilde ? { hermesHome: '~/hermes-home', hermesBin: '~/fake-hermes' } : { hermesHome: home, hermesBin: bin }) : {}) } },
    paths: { transcripts: join(root, 'transcripts'), machinery: HERE },
  }, null, 2));
  return { root, home, config, tilde };
}
function sleep(h, ...extra) {
  const env = { ...process.env, WEFT_CONFIG: h.config, CLAUDE_CODE_SESSION_ID: '', ...(h.tilde ? { HOME: h.root } : {}) };
  for (const k of ['NIGHTWATCH_CONFIG', 'WEFT_LANE', 'NIGHTWATCH_LANE']) delete env[k];
  return spawnSync(process.execPath, [join(HERE, 'sleep.mjs'), '--lane', 'solo', '--session', SID, ...extra], { encoding: 'utf8', env, timeout: 60_000 });
}
const procs = [];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const startRec = (pid) => { const s = startOf(pid); return 'ticks' in s ? s.ticks : Math.floor(s.epochMs / 10) + 41; };
/** The agent's own fold: a live gateway (stand-in, recorded in Hermes's shape), a turn that is live while
 *  .turnlive exists, the session active just now, and (with `window`) a stand-in wake.sh holding the window. */
async function liveHub({ window = true, tilde = false } = {}) {
  const h = hub({ tilde });
  const gw = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', '--', '-m', 'hermes_cli.main', 'gateway', 'run', '--quiet', '--idle-exit'], { stdio: 'ignore' });
  procs.push(gw); await pause(200);
  writeFileSync(join(h.home, 'gateway.pid'), JSON.stringify({ pid: gw.pid, kind: 'hermes-gateway', argv: ['x', 'gateway', 'run'], start_time: startRec(gw.pid), hermes_home: h.home }));
  writeFileSync(join(h.home, '.turnlive'), '');
  { const d = new DatabaseSync(join(h.home, 'state.db')); d.prepare('update sessions set last_activity_at = ? where id = ?').run(Date.now() / 1000, SID); d.close(); }
  let win = null;
  if (window) {
    const sh = join(h.root, 'wake.sh');
    writeFileSync(sh, `"${process.execPath}" -e 'setTimeout(() => {}, 120000)' -- /x/hermes --resume ${SID}\n`);
    const w = spawn('sh', [sh], { stdio: 'ignore' }); procs.push(w); await pause(300);
    win = Number(spawnSync('pgrep', ['-P', String(w.pid)], { encoding: 'utf8' }).stdout.trim());
    writeFileSync(join(h.root, 'wakecycle', `lane.${SID}`), JSON.stringify({ lane: 'solo', pid: w.pid, provider: 'hermes', at: new Date().toISOString() }) + '\n');
  }
  return { ...h, gw, win };
}
const foldRows = (h) => readFileSync(join(h.root, 'ladder', 'folds.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
async function until(fn, ms = 20_000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await pause(250); } return false; }

{
  const h = hub();
  const r = sleep(h);
  check('a hermes lane sleeps: exit 0', r.status === 0, `${r.status} ${r.stderr.slice(-400)}`);
  const rows = readFileSync(join(h.root, 'ladder', 'folds.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const row = rows.at(-1) ?? {};
  check('one fold row, provider hermes, method in-place', rows.length === 1 && row.provider === 'hermes' && row.method === 'in-place', row);
  check('the row\'s source is hermes:<id>, not jsonl:, and its tail is the same session', row.source === `hermes:${SID}` && row.tail === SID, row);
  check('the row carries the counts and the cut', row.keptEntries > 0 && row.totalEntries === 6 && typeof row.cutAt === 'string', row);
  check('the archive is the fold\'s snapshot, and it exists', row.archived && existsSync(row.archived) && row.archived.endsWith('.db'), row);
  const nw = JSON.parse(readFileSync(join(h.root, 'wakecycle', 'next-wake.solo.json'), 'utf8'));
  check('next-wake names the same session (the wake resumes it in place)', nw.sessionId === SID && nw.from === SID, nw);
  const db = new DatabaseSync(join(h.home, 'state.db'), { readOnly: true });
  const archived = db.prepare('select count(*) n from messages where active = 0 and compacted = 1').get().n; db.close();
  check('state.db was folded in place', archived === row.totalEntries - row.keptEntries && archived > 0, { archived, row });
  check('SOUL.md holds the hub\'s checkpoint', readFileSync(join(h.home, 'SOUL.md'), 'utf8') === readFileSync(join(h.root, 'checkpoint.md'), 'utf8'));
  check('the Claude Code walks were skipped, and said so', /hermes lane: continued-in and dead-wake are Claude Code rules/.test(r.stderr), r.stderr.slice(-300));
  check('no node:sqlite experimental warning leaks into the ritual\'s stderr', !/ExperimentalWarning/.test(r.stderr), r.stderr.slice(-300));
}
{
  // A lane written with ~/ paths (SETUP's own example; Add agent stores a typed path as given) folds like an absolute
  // one: the ~ is the person's home. Unexpanded, sleep.mjs read no store and wrote a zero-turn fresh-start receipt
  // that wake.sh then refuses for a hermes lane: no fold and no morning (Sonnet's #108 find).
  const h = hub({ tilde: true });
  const r = sleep(h);
  const row = r.status === 0 ? foldRows(h).at(-1) : null;
  check('a ~/ hermesHome and hermesBin: the fold runs in place on the expanded store', r.status === 0 && row?.method === 'in-place' && row?.source === `hermes:${SID}`, `${r.status} ${r.stderr.slice(-400)}`);
  check('and SOUL.md lands in the expanded home', existsSync(join(h.home, 'SOUL.md')));
  check('and no literal ~ folder was made', !existsSync(join(process.cwd(), '~')) && !existsSync(join(h.root, '~')));
}
{
  const h = hub({ hermesHome: false });
  const r = sleep(h);
  check('a hermes lane without hermesHome and hermesBin is refused, exit 2', r.status === 2 && /hermesHome and hermesBin/.test(r.stderr), `${r.status} ${r.stderr.slice(-300)}`);
  check('and nothing was written', readFileSync(join(h.root, 'ladder', 'folds.jsonl'), 'utf8') === '' && !existsSync(join(h.root, 'wakecycle', 'next-wake.solo.json')));
}

{
  // A failure after the commit (refresh-prompts here): the rows ARE folded, so sleep.mjs records the fold, says the
  // prompt may be stale, and alarms; it must not report a skipped fold (Sonnet's #97 ask 1).
  const h = hub();
  writeFileSync(join(h.home, '.refreshfail'), '');
  const r = sleep(h);
  const rows = readFileSync(join(h.root, 'ladder', 'folds.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const events = existsSync(join(h.root, 'events.jsonl')) ? readFileSync(join(h.root, 'events.jsonl'), 'utf8') : '';
  check('post-commit failure: the fold is recorded, not skipped (exit 0, one row naming the failure)',
    r.status === 0 && rows.length === 1 && /refresh/.test(rows[0].postCommitFailed ?? ''), `${r.status} ${JSON.stringify(rows)} ${r.stderr.slice(-300)}`);
  check('post-commit failure: no trim-failed event, and an alarm that the prompt may be stale',
    !/"trim-failed"/.test(events) && /"kind":"fold-prompt-stale"[^\n]*"alarm":true/.test(events), events.slice(-400));
  check('post-commit failure: next-wake is written (the wake refreshes the prompt again)', existsSync(join(h.root, 'wakecycle', 'next-wake.solo.json')));
  check('post-commit failure: stderr says what happened', /folded.*prompt/i.test(r.stderr), r.stderr.slice(-300));
  check('post-commit failure: the row names the snapshot as its archive', rows[0]?.archived && existsSync(rows[0].archived) && rows[0].archived.endsWith('.db'), JSON.stringify(rows[0]));
}
{
  // A refusal from hermesfold (here: no active user row) through the real sleep.mjs is a skipped fold: exit 1, a
  // trim-failed event, no fold row, no next-wake (Sonnet's #97 S9).
  const h = hub();
  { const d = new DatabaseSync(join(h.home, 'state.db')); d.exec("update messages set role = 'assistant' where role = 'user'"); d.close(); }
  const r = sleep(h);
  const events = existsSync(join(h.root, 'events.jsonl')) ? readFileSync(join(h.root, 'events.jsonl'), 'utf8') : '';
  check('a hermesfold refusal is a skipped fold: exit 1, trim-failed, no row, no next-wake',
    r.status === 1 && /"kind":"trim-failed"/.test(events) && readFileSync(join(h.root, 'ladder', 'folds.jsonl'), 'utf8') === '' && !existsSync(join(h.root, 'wakecycle', 'next-wake.solo.json')), `${r.status} ${events.slice(-200)}`);
}

{
  // an overshooting in-place fold (the 12/02 real-turn e2e printed "the nearest one was undefined entries"): the note
  // must say something true for a hermes fold, which reports no extendedEntries
  const h = hub();
  const r = sleep(h, '--target-tokens', '50');
  check('an overshooting hermes fold says so', /NOTE: this fold kept/.test(r.stdout), r.stdout.slice(-300));
  check('and its note has no "undefined" in it', !/undefined/.test(r.stdout + r.stderr), (r.stdout + r.stderr).match(/.{0,80}undefined.{0,40}/)?.[0]);
}
// The agent's own fold (RAN 12/02, anima_dev/nightwatch_hermes_lane_plan.md): the ritual runs sleep.mjs inside the
// agent's turn, which runs in the gateway, so `gateway stop` refuses until the turn ends. sleep.mjs returns at once and
// folds from its own session after the turn: the stop (the turn-ended detector), the window ended, then the fold.
{
  const h = await liveHub();
  const t0 = Date.now();
  const r = sleep(h, '--wait-turn-ms', '30000');
  check('self-fold: with the gateway live, sleep.mjs returns at once (exit 0) and says the fold runs when this turn ends',
    r.status === 0 && Date.now() - t0 < 15_000 && /when this turn ends/.test(r.stdout + r.stderr), `${r.status} ${Date.now() - t0}ms ${(r.stdout + r.stderr).slice(-300)}`);
  check('self-fold: nothing is folded while the turn is live', foldRows(h).length === 0 && alive(h.gw.pid));
  // the waiter is in its own session (detached), so Hermes's sweep of the turn's process group can't reach it (S9)
  const pidFile = join(h.root, 'wakecycle', `hermes-fold.solo.${SID}.pid`);
  const waiter = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : NaN;
  const pgid = (p) => Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(p)], { encoding: 'utf8' }).stdout.trim());
  check('self-fold: the waiter writes its pid file, and runs in its own process group (detached; S9)', waiter > 1 && pgid(waiter) === waiter && pgid(waiter) !== pgid(process.pid), { waiter, pg: pgid(waiter), mine: pgid(process.pid) });
  // the ritual run again in the same turn: no second waiter, no second fold (Sonnet's #105 re-check, C)
  const again = sleep(h, '--wait-turn-ms', '30000');
  check('self-fold: run again while one waits, it says a fold is already waiting and starts nothing', again.status === 0 && new RegExp(`already waiting for this session \\(pid ${waiter}\\)`).test(again.stdout + again.stderr), (again.stdout + again.stderr).slice(-300));
  await pause(4000);
  check('self-fold: still nothing while the turn is live (the stop keeps refusing; never --yes)', foldRows(h).length === 0 && alive(h.gw.pid) && alive(h.win) && !existsSync(join(h.home, 'interrupted.log')),
    (existsSync(join(h.home, 'fakebin.log')) ? readFileSync(join(h.home, 'fakebin.log'), 'utf8') : '').split('\n').filter((l) => /gateway stop/.test(l)).length);
  // the checkpoint the agent writes after sleep.mjs, in the same turn, is the one folded
  writeFileSync(join(h.root, 'checkpoint.md'), '# checkpoint\nThe CHECKPOINT word is LARCH.\n');
  rmSync(join(h.home, '.turnlive'));
  const folded = await until(() => foldRows(h).length === 1);
  check('self-fold: once the turn ends, the fold lands (one row, in place)', folded && foldRows(h)[0]?.method === 'in-place', foldRows(h));
  check('self-fold: the gateway and the window were ended first', !alive(h.gw.pid) && !alive(h.win), { gw: alive(h.gw.pid), win: alive(h.win) });
  check('self-fold: the checkpoint written after sleep.mjs is the one in SOUL.md', /LARCH/.test(readFileSync(join(h.home, 'SOUL.md'), 'utf8')));
  check('self-fold: next-wake written', existsSync(join(h.root, 'wakecycle', 'next-wake.solo.json')));
  await pause(500);
  check('self-fold: one fold for the two runs, and the pid file is gone once the waiter ends', foldRows(h).length === 1 && !existsSync(pidFile), { rows: foldRows(h).length, pidFile: existsSync(pidFile) });
  const log = existsSync(join(h.root, 'wakecycle', 'hermes-fold.solo.log')) ? readFileSync(join(h.root, 'wakecycle', 'hermes-fold.solo.log'), 'utf8') : '(no log)';
  check('self-fold: the background fold logs to wakecycle/hermes-fold.<lane>.log, naming the window it ended', /ended hermes window pid \d+/.test(log), log.slice(-400));
}
{
  // The same self-fold for a lane written ~/: the live-gateway check reads the expanded home (else it sees no gateway
  // and folds in the foreground, under the agent's own turn), and the stop runs the expanded bin (Sonnet's #109 E9, E8).
  const h = await liveHub({ window: false, tilde: true });
  const r = sleep(h, '--wait-turn-ms', '30000');
  check('self-fold, ~/ lane: with the gateway live, sleep.mjs waits for the turn instead of folding now',
    r.status === 0 && /when this turn ends/.test(r.stdout + r.stderr) && foldRows(h).length === 0 && alive(h.gw.pid), `${r.status} ${(r.stdout + r.stderr).slice(-300)}`);
  rmSync(join(h.home, '.turnlive'));
  const folded = await until(() => foldRows(h).length === 1);
  check('self-fold, ~/ lane: once the turn ends, the stop (the ~/ bin) ends the gateway and the fold lands in place',
    folded && foldRows(h)[0]?.method === 'in-place' && !alive(h.gw.pid), { rows: foldRows(h), gw: alive(h.gw.pid) });
  await pause(500);
}
{
  const h = await liveHub({ window: false });
  const r = sleep(h, '--wait-turn-ms', '3000');
  check('self-fold, the turn never ends: returns at once all the same', r.status === 0);
  const gaveUp = await until(() => existsSync(join(h.root, 'events.jsonl')) && /"kind":"trim-failed"/.test(readFileSync(join(h.root, 'events.jsonl'), 'utf8')), 15_000);
  check('self-fold, the turn never ends: the background fold gives up loudly (trim-failed with an alarm; S6), folds nothing, and the gateway stays up',
    gaveUp && /"kind":"trim-failed"[^\n]*"alarm":true/.test(readFileSync(join(h.root, 'events.jsonl'), 'utf8')) && foldRows(h).length === 0 && alive(h.gw.pid) && !existsSync(join(h.root, 'wakecycle', 'next-wake.solo.json')));
}
{
  // a pid file naming a live process that is not this session's waiter (a recycled pid; a stale file): no waiter is
  // waiting, so a new one starts (P2)
  const h = await liveHub({ window: false });
  const stalePid = join(h.root, 'wakecycle', `hermes-fold.solo.${SID}.pid`);
  writeFileSync(stalePid, `${process.pid}\n`);
  { const { utimesSync } = await import('node:fs'); const t = new Date(Date.now() - 60_000); utimesSync(stalePid, t, t); }   // stale files are old: a fresh one may be mid-start
  const r = sleep(h, '--wait-turn-ms', '3000');
  check('a stale pid file (a live pid that is not a waiter) doesn\'t stop a new waiter', r.status === 0 && /when this turn ends/.test(r.stdout + r.stderr) && !/already waiting/.test(r.stdout + r.stderr), (r.stdout + r.stderr).slice(-300));
  await until(() => existsSync(join(h.root, 'events.jsonl')), 15_000);   // let its waiter give up before cleanup
}
{
  // the waiter's identity has two parts beside sleep.mjs: this session, and a run of the ritual (B2, B3). A sleep.mjs for
  // another session, or something that only mentions sleep.mjs, is not a waiter.
  const h = await liveHub({ window: false });
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', '--', 'sleep.mjs', '--session', 'local-other', '--detached'], { stdio: 'ignore' }); procs.push(other);
  await pause(200);
  const otherPid = join(h.root, 'wakecycle', `hermes-fold.solo.${SID}.pid`);
  writeFileSync(otherPid, `${other.pid}\n`);
  { const { utimesSync } = await import('node:fs'); const t = new Date(Date.now() - 60_000); utimesSync(otherPid, t, t); }
  const r = sleep(h, '--wait-turn-ms', '3000');
  check('a pid file naming another session\'s sleep.mjs doesn\'t stop a new waiter (B3)', /when this turn ends/.test(r.stdout + r.stderr) && !/already waiting/.test(r.stdout + r.stderr), (r.stdout + r.stderr).slice(-200));
  await until(() => existsSync(join(h.root, 'events.jsonl')), 15_000);
}
{
  // two runs at the same instant (Sonnet's #105 re-check): one waiter, one fold
  const h = await liveHub({ window: false });
  const env = { ...process.env, WEFT_CONFIG: h.config, CLAUDE_CODE_SESSION_ID: '' };
  for (const k of ['NIGHTWATCH_CONFIG', 'WEFT_LANE', 'NIGHTWATCH_LANE']) delete env[k];
  const run = () => new Promise((res) => {
    const c = spawn(process.execPath, [join(HERE, 'sleep.mjs'), '--lane', 'solo', '--session', SID, '--wait-turn-ms', '30000'], { env });
    let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d)); c.on('close', (code) => res({ code, out }));
  });
  const [a, b] = await Promise.all([run(), run()]);
  const started = [a, b].filter((x) => /the fold runs when this turn ends/.test(x.out)).length;
  const waiting = [a, b].filter((x) => /already waiting/.test(x.out)).length;
  check('two runs at the same instant: one starts the waiter, the other says it is already waiting', started === 1 && waiting === 1, [a.out.slice(-120), b.out.slice(-120)]);
  rmSync(join(h.home, '.turnlive'));
  await until(() => foldRows(h).length >= 1);
  await pause(3000);
  check('two runs at the same instant: one fold, no trim-failed', foldRows(h).length === 1 && !(existsSync(join(h.root, 'events.jsonl')) && /trim-failed/.test(readFileSync(join(h.root, 'events.jsonl'), 'utf8'))), foldRows(h).length);
}
{
  // the waiter removes its pid file only while the file still names it (B7)
  const h = await liveHub({ window: false });
  sleep(h, '--wait-turn-ms', '30000');
  const pidFile = join(h.root, 'wakecycle', `hermes-fold.solo.${SID}.pid`);
  await pause(300);
  writeFileSync(pidFile, '424242\n');
  rmSync(join(h.home, '.turnlive'));
  await until(() => foldRows(h).length === 1);
  await pause(500);
  check('a pid file that names someone else is left alone when the waiter ends (B7)', existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() === '424242');
}
{
  // a stop that fails for another reason than a live turn gives up at once, not at the deadline (S3)
  const h = await liveHub({ window: false });
  writeFileSync(join(h.home, '.stopbroken'), '');
  const r = sleep(h, '--wait-turn-ms', '60000');
  const t0 = Date.now();
  const gaveUp = await until(() => existsSync(join(h.root, 'events.jsonl')) && /background hermes fold: gateway stop failed/.test(readFileSync(join(h.root, 'events.jsonl'), 'utf8')), 15_000);
  check('self-fold, the stop fails for another reason: gives up at once with that reason, not after the wait bound', r.status === 0 && gaveUp && Date.now() - t0 < 15_000 && foldRows(h).length === 0,
    existsSync(join(h.root, 'events.jsonl')) ? readFileSync(join(h.root, 'events.jsonl'), 'utf8').slice(-300) : 'no events');
}
{
  // gateway down (the orphan floor's path: nightshift ended the window and the gateway first): folds inline, as before,
  // and the quiet gate still holds for an inline fold
  const h = hub();
  { const d = new DatabaseSync(join(h.home, 'state.db')); d.prepare('update sessions set last_activity_at = ? where id = ?').run(Date.now() / 1000, SID); d.close(); }
  const r = sleep(h);
  check('inline (no live gateway): a session active just now is still refused by the quiet gate', r.status === 1 && /is live: last activity/.test(r.stderr), `${r.status} ${r.stderr.slice(-300)}`);
}

for (const p of procs) { try { p.kill(); } catch {} }
for (const r of roots) rmSync(r, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
