// A hermes lane's bell, liveness and quiet in the REAL nightshift.mjs on a scratch hub (hermes lane plan, leg 3):
// `--ring` (a note dropped in the lane's HERMES_HOME/nightwatch-spool, only while its gateway is live) and
// `--preflight` (one real tick, every act narrated as WOULD, so the real liveSessions and quiet readers decide the
// bell, the close and the orphan floor). No hermes runs: the gateway is a stand-in process whose command line reads
// like Hermes's, with a gateway.pid record in Hermes's own shape, and the session is a row in a scratch state.db.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { startOf } from './hermeslane.mjs';

const MACHINERY = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}
const procs = [], roots = [];
const scratch = (tag) => { const d = mkdtempSync(join(tmpdir(), `nw-hermes-bells-${tag}-`)); roots.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SID = 'local-' + 'cd'.repeat(32);
const gateway = async () => {
  const p = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', '--', '-m', 'hermes_cli.main', 'gateway', 'run', '--quiet', '--idle-exit'], { stdio: 'ignore' });
  procs.push(p); await sleep(200); return p;
};
const startRec = (pid) => { const s = startOf(pid); return 'ticks' in s ? s.ticks : Math.floor(s.epochMs / 10) + 41; };

const pad = (n) => String(n).padStart(2, '0');
const hm = (offsetMin) => { const t = new Date(Date.now() + offsetMin * 60_000); return `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`; };
function envOf(root, cfgFile) {
  const e = { ...process.env, HOME: root, NIGHTWATCH_CONFIG: cfgFile, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` };
  for (const k of ['WEFT_CONFIG', 'WEFT_LANE', 'NIGHTWATCH_LANE', 'NIGHTWATCH_NODE', 'HERMES_HOME', 'WEFT_NIGHT_QUIET_MS', 'WEFT_ORPHAN_QUIET_MS', 'WEFT_ORPHAN_GRACE_MS']) delete e[k];
  return e;
}
/** A scratch hub with one hermes lane, lark. `quietMs`: the session row's age of last activity (null: no row). */
async function hub({ hermesHome = true, plugin = true, live = true, quietMs = 0, state = null, nextWakeAgeMs = null, armed = true, graceMs = 0, claudeTranscript = null, window = false, daytime = false, tilde = false } = {}) {
  const root = scratch('hub');
  for (const d of ['wakecycle', 'ladder', 'projects', 'hermes-home', 'spool']) mkdirSync(join(root, d), { recursive: true });
  const home = join(root, 'hermes-home');
  if (plugin) { mkdirSync(join(home, 'plugins', 'nightwatch-bell'), { recursive: true }); writeFileSync(join(home, 'plugins', 'nightwatch-bell', '__init__.py'), ''); }
  const cfg = {
    weftRoot: root, defaultLane: 'lark', timezone: 'UTC',
    schedule: { sleep: hm(daytime ? 120 : -60), wake: hm(240), quietMs: 60_000, orphanQuietMs: 60_000, orphanGraceMs: graceMs },
    lanes: { lark: { targetTokens: 128000, provider: 'hermes', ...(hermesHome ? { hermesHome: tilde ? '~/hermes-home' : home, hermesBin: '/nowhere/hermes' } : {}) } },
    notify: { macos: false },
    paths: { workdir: root, transcripts: join(root, 'projects'), spool: join(root, 'spool') },
  };
  const cfgFile = join(root, 'nightwatch.config.json'); writeFileSync(cfgFile, JSON.stringify(cfg));
  // a Claude Code transcript that carries the hermes session's id (#85's collision, as in the codex test)
  if (claudeTranscript) writeFileSync(join(root, 'projects', `${SID}.jsonl`), claudeTranscript.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const get = (k) => spawnSync(process.execPath, [join(MACHINERY, 'config.mjs'), 'get', k], { env: envOf(root, cfgFile), encoding: 'utf8' }).stdout.trim();
  writeFileSync(get('paths.armedFile'), armed ? 'lark\n' : '');
  if (state) writeFileSync(get('paths.stateFile'), JSON.stringify({ lark: state }));
  if (nextWakeAgeMs != null) {
    const { utimesSync } = await import('node:fs');
    const nw = join(get('paths.wakecycle'), 'next-wake.lark.json'); writeFileSync(nw, JSON.stringify({ lane: 'lark', sessionId: SID }));
    const t = new Date(Date.now() - nextWakeAgeMs); utimesSync(nw, t, t);
  }
  const wc = get('paths.wakecycle');
  // the registry row wake.sh writes: its own pid, provider hermes. Without `window` that wake.sh is long gone; with it,
  // a stand-in wake.sh waits on its hermes child (`/x/hermes --resume <SID>`), as the real one does.
  let wakePid = 999999, winPid = null;
  if (window) {
    const sh = join(root, 'wake.sh');
    writeFileSync(sh, `"${process.execPath}" -e 'setTimeout(() => {}, 120000)' -- /x/hermes --resume ${SID}\n`);
    const w = spawn('sh', [sh], { stdio: 'ignore' }); procs.push(w); await sleep(300);
    wakePid = w.pid;
    winPid = Number(spawnSync('pgrep', ['-P', String(w.pid)], { encoding: 'utf8' }).stdout.trim());
  }
  writeFileSync(join(wc, `lane.${SID}`), JSON.stringify({ lane: 'lark', pid: wakePid, provider: 'hermes', at: new Date().toISOString() }) + '\n');
  let gw = null;
  if (live) {
    gw = await gateway();
    writeFileSync(join(home, 'gateway.pid'), JSON.stringify({ pid: gw.pid, kind: 'hermes-gateway', argv: ['x', 'gateway', 'run'], start_time: startRec(gw.pid), hermes_home: home, pidns: null }));
  }
  if (quietMs !== null) {
    const db = new DatabaseSync(join(home, 'state.db'));
    db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL, ended_at REAL, last_activity_at REAL)');
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)').run(SID, 'local', Date.now() / 1000 - 3600, null, (Date.now() - quietMs) / 1000);
    db.close();
  }
  return { root, cfgFile, home, gw, wakePid, winPid, log: get('paths.nightshiftLog'), events: get('paths.events') };
}
const nightshift = (h, ...args) => spawnSync(process.execPath, [join(MACHINERY, 'nightshift.mjs'), ...args], { env: envOf(h.root, h.cfgFile), encoding: 'utf8', timeout: 60_000 });
const spoolNotes = (h) => { const d = join(h.home, 'nightwatch-spool'); return existsSync(d) ? readdirSync(d) : []; };
const decisions = (r) => r.stdout.split('\n').filter((l) => /WOULD|decision/.test(l)).join(' | ') || '(no decision lines)';

try {
  await check('--ring drops the bell for the live gateway: one whole note in the lane\'s spool, the ritual naming this session', async () => {
    const h = await hub();
    const r = nightshift(h, '--ring', 'lark');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const notes = spoolNotes(h);
    assert.equal(notes.length, 1, notes.join());
    assert.match(notes[0], /^\d+-[0-9a-f]{8}-bell\.txt$/);
    const [key, ...text] = readFileSync(join(h.home, 'nightwatch-spool', notes[0]), 'utf8').split('\n');
    assert.equal(key, '', 'Hermes picks the session (the lane home runs one)');
    assert.match(text.join('\n'), /Sleep-bell for the lark lane/);
    assert.match(text.join('\n'), new RegExp(`--session ${SID}`), 'the ritual names this session for sleep.mjs');
    assert.match(readFileSync(h.log, 'utf8'), /note dropped for its gateway/);
    assert.equal(existsSync(join(h.root, 'spool', 'lark')) && readdirSync(join(h.root, 'spool', 'lark')).length > 0, false, 'no hub spool note for a hermes lane');
  });
  // A session nobody runs is not awake: --ring stops there (exit 3), before any bell, as for a codex session whose pid
  // is gone. The bell's own skip/fail (a gateway that dies between the check and the drop) is hermesBellPlan's, pinned
  // in hermeslane-test.mjs.
  await check('--ring for a lane written with a ~/ hermesHome finds its gateway and drops the bell (Sonnet\'s #108 find)', async () => {
    const h = await hub({ tilde: true });
    const r = nightshift(h, '--ring', 'lark');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(spoolNotes(h).length, 1, decisions(r));
  });
  await check('--ring with the gateway gone: not awake, nothing dropped (never to a session nobody runs)', async () => {
    const h = await hub({ live: false });
    const r = nightshift(h, '--ring', 'lark');
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stderr + r.stdout, /agent lark is not awake — nothing to bell/);
    assert.deepEqual(spoolNotes(h), []);
  });
  await check('--ring for a hermes lane with no hermesHome: no gateway can be shown, so not awake and nothing dropped', async () => {
    const h = await hub({ hermesHome: false });
    const r = nightshift(h, '--ring', 'lark');
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.deepEqual(spoolNotes(h), [], 'a live gateway in a home the config does not name is not the lane\'s');
  });

  await check('--ring for a lane whose home has no nightwatch-bell plugin: nothing dropped, a loud failure (it would never be heard)', async () => {
    const h = await hub({ plugin: false });
    const r = nightshift(h, '--ring', 'lark');
    assert.deepEqual(spoolNotes(h), []);
    assert.match(readFileSync(h.log, 'utf8'), /bell FAILED for lark: no nightwatch-bell plugin in the lane's HERMES_HOME — the note would never be heard/);
    assert.match(readFileSync(h.events, 'utf8'), /"kind":"bell-failed".*"alarm":true/);
  });

  await check('--ring with a stale claim in the spool: says that earlier bell went unheard (Sonnet\'s #105 ask)', async () => {
    const h = await hub();
    const spool = join(h.home, 'nightwatch-spool'); mkdirSync(spool, { recursive: true });
    const f = join(spool, '.claimed-4242-1-bell.txt'); writeFileSync(f, '\nold bell');
    const { utimesSync } = await import('node:fs'); const t = new Date(Date.now() - 20 * 60_000); utimesSync(f, t, t);
    const r = nightshift(h, '--ring', 'lark');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const log = readFileSync(h.log, 'utf8');
    assert.match(log, /STALE BELL CLAIM for lark: \.claimed-4242-1-bell\.txt \(20 min; kept as /);
    assert.ok(log.includes(join(spool, '.reported-.claimed-4242-1-bell.txt')), 'the line names where the evidence is kept');
    assert.match(readFileSync(h.events, 'utf8'), /"kind":"bell-claim-stale".*"alarm":true/);
    assert.ok(existsSync(join(spool, '.reported-.claimed-4242-1-bell.txt')) && !existsSync(f), 'kept, renamed as reported');
    nightshift(h, '--ring', 'lark');
    assert.equal((readFileSync(h.log, 'utf8').match(/STALE BELL CLAIM/g) ?? []).length, 1, 'said once, not at every bell (Sonnet\'s #105 re-check)');
    // a second, different claim gone stale later is said in its turn: the first one's report hides nothing
    const f2 = join(spool, '.claimed-4343-2-bell.txt'); writeFileSync(f2, '\nanother'); utimesSync(f2, t, t);
    nightshift(h, '--ring', 'lark');
    const said = readFileSync(h.log, 'utf8').match(/STALE BELL CLAIM[^\n]*/g) ?? [];
    assert.equal(said.length, 2, said.join(' | '));
    assert.match(said[1], /\.claimed-4343-2-bell\.txt/);
    assert.doesNotMatch(said[1], /4242/, 'and the first is not said again');
  });
  await check('--ring when the note can\'t be written: a loud bell-failed, not a quiet log (Sonnet\'s N12)', async () => {
    const h = await hub();
    writeFileSync(join(h.home, 'nightwatch-spool'), 'a file where the spool directory should be');
    const r = nightshift(h, '--ring', 'lark');
    assert.match(readFileSync(h.log, 'utf8'), /bell FAILED for lark \(hermes session local-cd…\)/);
    assert.match(readFileSync(h.events, 'utf8'), /"kind":"bell-failed".*"alarm":true/);
  });

  // one real tick (--preflight): the live session, the close and the orphan floor decided by the real readers
  await check('the scheduled bell sees the live hermes session on its gateway (preflight: WOULD ring)', async () => {
    const h = await hub();
    const r = nightshift(h, '--preflight');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /live sessions: local-cd…→lark/);
    assert.match(r.stdout, /WOULD ring the sleep-bell for lark/);
  });
  const T = Date.now();
  for (const [what, quiet, want] of [['quiet 30 minutes: WOULD close its gateway', 30 * 60_000, true], ['active just now: no close', 0, false], ['no session row: unknown, so no close', null, false]]) {
    await check(`close after the fold: ${what}`, async () => {
      const h = await hub({ quietMs: quiet, state: { belledAt: T - 5 * 60_000, belledSession: SID }, nextWakeAgeMs: 60_000 });
      const r = nightshift(h, '--preflight');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(/WOULD close panel pid/.test(r.stdout), want, decisions(r));
      if (want) assert.match(r.stdout, new RegExp(`close panel pid ${h.gw.pid}\\b`), 'the gateway\'s pid, not the registry\'s wake.sh');
    });
  }
  await check('the close ends the window too: WOULD end the wake.sh\'s hermes (identified) and then its gateway', async () => {
    const h = await hub({ quietMs: 30 * 60_000, state: { belledAt: T - 5 * 60_000, belledSession: SID }, nextWakeAgeMs: 60_000, window: true });
    assert.ok(h.winPid > 1, 'the stand-in window is running');
    const r = nightshift(h, '--preflight');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`WOULD end hermes window pid ${h.winPid} \\(wake\\.sh ${h.wakePid}'s hermes --resume local-cd…\\)`), decisions(r));
    assert.match(r.stdout, new RegExp(`close panel pid ${h.gw.pid}\\b`), 'and the gateway, as before');
  });
  await check('the close with no window to end says so (a wake.sh long gone), and still stops only the gateway', async () => {
    const h = await hub({ quietMs: 30 * 60_000, state: { belledAt: T - 5 * 60_000, belledSession: SID }, nextWakeAgeMs: 60_000 });
    const r = nightshift(h, '--preflight');
    assert.match(r.stdout, /WOULD find no hermes window to end for local-cd… \(the row's pid 999999 is not a running wake\.sh/, decisions(r));
  });
  await check('the refresh close ends the window too (the old session after a fold, quiet)', async () => {
    const h = await hub({ quietMs: 30 * 60_000, state: { refreshWake: true, refreshFrom: SID }, nextWakeAgeMs: 60_000, window: true, daytime: true });
    const r = nightshift(h, '--preflight');
    assert.match(r.stdout, /closing lark panel for refresh/, decisions(r));
    assert.match(r.stdout, new RegExp(`WOULD end hermes window pid ${h.winPid} `), decisions(r));
  });
  await check('the orphan floor ends the window too before it folds', async () => {
    const h = await hub({ quietMs: 30 * 60_000, state: { belledAt: T - 30 * 60_000, belledSession: SID }, nextWakeAgeMs: 2 * 3600_000, window: true });
    const r = nightshift(h, '--preflight');
    assert.match(r.stdout, new RegExp(`WOULD end hermes window pid ${h.winPid} `), decisions(r));
    assert.match(r.stdout, /WOULD orphan-fold lark/);
  });
  for (const [what, quiet, want] of [['belled, never folded, quiet 30 minutes: WOULD orphan-fold', 30 * 60_000, true], ['belled, still active: no orphan fold', 0, false], ['belled, no session row: no orphan fold', null, false]]) {
    await check(`the orphan floor: ${what}`, async () => {
      const h = await hub({ quietMs: quiet, state: { belledAt: T - 30 * 60_000, belledSession: SID }, nextWakeAgeMs: 2 * 3600_000 });
      const r = nightshift(h, '--preflight');
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(/WOULD orphan-fold lark/.test(r.stdout), want, decisions(r));
    });
  }
  // #85's lesson, as for codex: each Claude reader must leave a hermes session alone, even when a Claude transcript of the
  // same id exists.
  const TOO_LONG = [{ type: 'assistant', isApiErrorMessage: true, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Prompt is too long' }] } }];
  const FULL = [{ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 995_000 }, content: [{ type: 'text', text: 'ok' }] } }];
  const API_ERR = [{ type: 'assistant', isApiErrorMessage: true, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Overloaded' }] } }];
  await check('collision: a Claude transcript of the same id saying "Prompt is too long" doesn\'t stop the hermes bell', async () => {
    const h = await hub({ claudeTranscript: TOO_LONG });
    const r = nightshift(h, '--ring', 'lark');
    assert.equal(r.status, 0, r.stdout + r.stderr); assert.equal(spoolNotes(h).length, 1, 'dropped');
  });
  await check('collision: a nearly full Claude transcript of the same id doesn\'t turn the hermes bell into "Sleep now, full"', async () => {
    const h = await hub({ claudeTranscript: FULL });
    const r = nightshift(h, '--ring', 'lark');
    assert.equal(r.status, 0, r.stdout + r.stderr); assert.equal(spoolNotes(h).length, 1, 'dropped');
    assert.doesNotMatch(readFileSync(h.log, 'utf8'), /SLEEP NOW, FULL/);
  });
  await check('collision: a Claude transcript of the same id ending in an API error doesn\'t cut the hermes orphan floor\'s grace', async () => {
    const h = await hub({ claudeTranscript: API_ERR, graceMs: 60 * 60_000, quietMs: 30 * 60_000, state: { belledAt: Date.now() - 5 * 60_000, belledSession: SID }, nextWakeAgeMs: 2 * 3600_000 });
    const r = nightshift(h, '--preflight');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /WOULD orphan-fold lark/, 'belled 5 minutes ago with an hour of grace: too soon');
  });

  await check('QUIET UNKNOWN for a hermes session is said in its own words, never as a codex rollout', async () => {
    const h = await hub({ quietMs: null, state: { belledAt: Date.now() - 30 * 60_000, belledSession: SID }, nextWakeAgeMs: 2 * 3600_000 });
    const r = nightshift(h, '--preflight');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /\[decision\] QUIET UNKNOWN: lark hermes session local-cd… has no readable session row/);
    assert.doesNotMatch(r.stdout, /codex session/);
  });
} finally {
  for (const p of procs) { try { p.kill(); } catch {} }
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
