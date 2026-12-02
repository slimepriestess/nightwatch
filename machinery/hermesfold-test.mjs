#!/usr/bin/env node
// machinery/hermesfold.mjs against a real-schema state.db (testdata/hermes/schema-v33.sql) and a fake `hermes`
// binary that logs its calls. Each refusal has a scenario where the database must come out unchanged, the gateway
// must not have been stopped when the refusal is about the session, and refresh-prompts must not have run.
// A refusal is exit 2 exactly: a crash that happens to print a matching word is not a refusal.
// No real Hermes, no network. Run: node machinery/hermesfold-test.mjs   (exit 0 = all pass)
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(HERE, 'testdata/hermes/schema-v33.sql'), 'utf8');
const root = mkdtempSync(join(tmpdir(), 'hermesfold-'));
let fails = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`);
  if (!ok) fails++;
}

const FAKE = join(root, 'fake-hermes');
writeFileSync(FAKE, `#!/bin/sh
printf '%s\\n' "$*" >> "$HERMES_HOME/fakebin.log"
if [ "$1 $2" = "gateway stop" ] && [ -f "$HERMES_HOME/.slowstop" ]; then (sleep 0.3; rm -f "$HERMES_HOME/gateway.pid" "$HERMES_HOME/gateway.sock") >/dev/null 2>&1 & exit 0; fi
if [ "$1 $2" = "gateway stop" ] && [ ! -f "$HERMES_HOME/.stuck" ]; then rm -f "$HERMES_HOME/gateway.pid" "$HERMES_HOME/gateway.sock"; fi
if [ "$1 $2" = "sessions refresh-prompts" ] && [ -f "$HERMES_HOME/.refreshfail" ]; then echo "refresh exploded" >&2; exit 1; fi
exit 0
`);
chmodSync(FAKE, 0o755);

const now = Date.now() / 1000;
const W = (n) => 'w'.repeat(n * 4);
function home(name, { version = 33, source = 'cli', lastActivity = now - 3600, cap = 'context_file_max_chars: 100000\n', gateway = true } = {}) {
  const h = join(root, name);
  mkdirSync(h, { recursive: true });
  const db = new DatabaseSync(join(h, 'state.db'));
  db.exec(SCHEMA);
  db.prepare('insert into schema_version(version) values (?)').run(version);
  db.prepare('insert into sessions(id, source, started_at, last_activity_at, model_config) values (?,?,?,?,?)')
    .run('S', source, now - 7200, lastActivity, JSON.stringify({ _usage_anchor: { prompt_tokens: 11249 }, keep: 1 }));
  const add = db.prepare('insert into messages(session_id, role, content, tool_calls, tool_call_id, reasoning, timestamp) values (?,?,?,?,?,?,?)');
  let t = now - 7000;
  add.run('S', 'user', 'EARLY ' + W(10), null, null, null, t++);
  add.run('S', 'assistant', W(400), null, null, W(100), t++);
  add.run('S', 'user', W(10), null, null, null, t++);
  add.run('S', 'assistant', '', JSON.stringify([{ id: 'c1' }]), null, null, t++);
  add.run('S', 'tool', W(300), null, 'c1', null, t++);
  add.run('S', 'assistant', W(50), null, null, null, t++);
  add.run('S', 'user', 'LATE ' + W(10), null, null, null, t++);
  add.run('S', 'assistant', W(100), null, null, null, t++);
  db.close();
  writeFileSync(join(h, 'config.yaml'), `model:\n  provider: openrouter\n${cap}`);
  writeFileSync(join(h, 'SOUL.md'), 'the old soul\n');
  if (gateway) { writeFileSync(join(h, 'gateway.pid'), JSON.stringify({ pid: 999999 })); writeFileSync(join(h, 'gateway.sock'), ''); }
  return h;
}
const CHECKPOINT = join(root, 'checkpoint.md');
writeFileSync(CHECKPOINT, '# Checkpoint\nThe CHECKPOINT word is SPRUCE.\n');
function fold(h, extra = []) {
  // `extra` goes FIRST: the fold's parser takes a flag's first occurrence, so a case's override must precede the default.
  const p = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(HERE, 'hermesfold.mjs'), ...extra,
    '--home', h, '--bin', FAKE, '--session', 'S', '--target', '700', '--checkpoint', CHECKPOINT,
    '--archive', join(h, 'archive'), '--quiet-ms', '600000', '--recheck-ms', '50'],
  { encoding: 'utf8', env: { PATH: process.env.PATH } });
  let report = null; try { report = JSON.parse(p.stdout); } catch {}
  return { code: p.status, stderr: p.stderr, report };
}
const rows = (h) => { const d = new DatabaseSync(join(h, 'state.db'), { readOnly: true }); const r = d.prepare("select id, role, active, compacted from messages where session_id='S' order by id").all(); d.close(); return r; };
const fake = (h) => (existsSync(join(h, 'fakebin.log')) ? readFileSync(join(h, 'fakebin.log'), 'utf8').trim().split('\n') : []);
const allActive = (h) => rows(h).every((r) => r.active === 1 && r.compacted === 0);

// A. The fold.
{
  const h = home('a');
  const r = fold(h);
  const rr = rows(h);
  const kept = rr.filter((x) => x.active === 1);
  check('A: exits 0 with a JSON report', r.code === 0 && r.report, `${r.code} ${r.stderr}`);
  check('A: the rows before the cut are archived active=0 compacted=1, in Hermes\'s own form',
    rr.filter((x) => x.active === 0).every((x) => x.compacted === 1) && rr.some((x) => x.active === 0), JSON.stringify(rr));
  check('A: the kept tail starts at a user row and keeps the newest turn', kept[0]?.role === 'user' && kept.at(-1)?.id === 8, JSON.stringify(kept));
  check('A: the tool call and its result stay together', !(rr.find((x) => x.id === 4).active ^ rr.find((x) => x.id === 5).active));
  const d = new DatabaseSync(join(h, 'state.db'), { readOnly: true });
  const mc = JSON.parse(d.prepare("select model_config from sessions where id='S'").get().model_config); d.close();
  check('A: the usage anchor is cleared and the rest of model_config kept', !('_usage_anchor' in mc) && mc.keep === 1, JSON.stringify(mc));
  check('A: SOUL.md holds the checkpoint', readFileSync(join(h, 'SOUL.md'), 'utf8') === readFileSync(CHECKPOINT, 'utf8'));
  const calls = fake(h);
  check('A: the gateway is stopped, then refresh-prompts runs for this session', calls[0] === 'gateway stop' && calls.includes('sessions refresh-prompts --session S') && calls.indexOf('sessions refresh-prompts --session S') > 0, JSON.stringify(calls));
  const snaps = existsSync(join(h, 'archive')) ? readdirSync(join(h, 'archive')).filter((f) => f.endsWith('.db')) : [];
  let snapActive = 0;
  if (snaps.length) { const s = new DatabaseSync(join(h, 'archive', snaps[0]), { readOnly: true }); snapActive = s.prepare("select count(*) n from messages where session_id='S' and active=1").get().n; s.close(); }
  check('A: a snapshot of the store from BEFORE the edit is archived', snaps.length === 1 && snapActive === 8, `${snaps} active=${snapActive}`);
  check('A: the report names the tail as the same session (an in-place fold) and the counts',
    r.report?.tail === 'S' && r.report?.provider === 'hermes' && r.report?.keptEntries === kept.length && r.report?.archivedEntries === rr.length - kept.length, JSON.stringify(r.report));
  // The fields sleep.mjs reads from every provider's report (folds.jsonl's row shape).
  const firstKept = (() => { const d2 = new DatabaseSync(join(h, 'state.db'), { readOnly: true }); const t = d2.prepare("select timestamp from messages where session_id='S' and active=1 order by id limit 1").get().timestamp; d2.close(); return t; })();
  check('A: newSessionId is the same session (sleep.mjs\'s tail field)', r.report?.newSessionId === 'S', JSON.stringify(r.report));
  check('A: cutAt is the first kept row\'s time, ISO', r.report?.cutAt === new Date(firstKept * 1000).toISOString(), `${r.report?.cutAt} vs ${firstKept}`);
  check('A: totalEntries counts the rows that were active before the fold, as the other providers mean it',
    r.report?.totalEntries === r.report?.keptEntries + r.report?.archivedEntries && r.report?.totalEntries === 8, JSON.stringify(r.report));
}

// A2. Folding the same session again (tomorrow night): only the rows still active are weighed and counted.
{
  const h = home('a2');
  fold(h);
  const before = rows(h).filter((x) => x.active === 1).length;
  const r = fold(h, ['--target', '30']);
  check('A2: a second fold counts only the rows that were active before it', r.code === 0 && r.report?.totalEntries === before && r.report?.keptEntries + r.report?.archivedEntries === before, `${r.code} ${JSON.stringify(r.report)} before=${before}`);
}

// B. A live session: refused before anything is stopped.
{
  const h = home('b', { lastActivity: now - 30 });
  const r = fold(h);
  check('B: a live session is refused, naming liveness', r.code === 2 && /live|active/i.test(r.stderr), `${r.code} ${r.stderr}`);
  check('B: the gateway was not stopped and nothing was edited', fake(h).length === 0 && allActive(h), JSON.stringify(fake(h)));
}

// C. A gateway that won't go down: refused, naming the surviving evidence; nothing edited, no refresh.
{
  const h = home('c');
  writeFileSync(join(h, '.stuck'), '');
  writeFileSync(join(h, 'gateway.pid'), JSON.stringify({ pid: process.pid })); // a pid that is certainly alive
  const r = fold(h);
  check('C: a gateway that survives stop is refused, naming the pid', r.code === 2 && /pid/i.test(r.stderr), `${r.code} ${r.stderr}`);
  check('C: nothing edited and no refresh', allActive(h) && !fake(h).some((l) => /refresh-prompts/.test(l)), JSON.stringify(fake(h)));
}

// C2. The pid is gone but the socket survived: still not down (a socket is a client's way in).
{
  const h = home('c2');
  writeFileSync(join(h, '.stuck'), '');
  const r = fold(h);
  check('C2: a surviving socket is refused, naming the socket', r.code === 2 && /sock/i.test(r.stderr) && !/pid \d+ is alive/.test(r.stderr), `${r.code} ${r.stderr}`);
  check('C2: nothing edited', allActive(h));
}

// D. A schema we have no fixture for: refused before stopping anything.
{
  const h = home('d', { version: 34 });
  const r = fold(h);
  check('D: an unknown schema version is refused', r.code === 2 && /schema/i.test(r.stderr), `${r.code} ${r.stderr}`);
  check('D: before the gateway is touched', fake(h).length === 0 && allActive(h));
}

// E. No explicit context cap, or one too small for the checkpoint: refused (P3: an unset cap can drop the middle).
{
  const h = home('e', { cap: '' });
  const r = fold(h);
  check('E: no context_file_max_chars is refused', r.code === 2 && /context_file_max_chars/.test(r.stderr), `${r.code} ${r.stderr}`);
  const h2 = home('e2', { cap: 'context_file_max_chars: 10\n' });
  const r2 = fold(h2);
  check('E: a cap smaller than the checkpoint is refused', r2.code === 2 && /context_file_max_chars/.test(r2.stderr) && allActive(h2), `${r2.code} ${r2.stderr}`);
}

// F. A session source we don't expect (a messaging chat is not a lane): refused.
{
  const h = home('f', { source: 'telegram' });
  const r = fold(h);
  check('F: an unexpected session source is refused', r.code === 2 && /source/i.test(r.stderr) && allActive(h), `${r.code} ${r.stderr}`);
}

// G. The store is busy (another writer holds the lock): refused, nothing half-applied.
{
  const h = home('g');
  const other = new DatabaseSync(join(h, 'state.db'));
  other.exec('BEGIN IMMEDIATE');
  const r = fold(h);
  other.exec('ROLLBACK'); other.close();
  check('G: a busy store is refused', r.code === 2 && /busy|lock/i.test(r.stderr), `${r.code} ${r.stderr}`);
  check('G: nothing half-applied and no refresh', allActive(h) && !fake(h).some((l) => /refresh-prompts/.test(l)));
}

// The archive directory's files, and any staged SOUL.md.tmp left in the home.
const archived = (h) => (existsSync(join(h, 'archive')) ? readdirSync(join(h, 'archive')) : []);
const strayTmp = (h) => readdirSync(h).filter((f) => f.endsWith('.tmp'));

// A3. The fold keeps a copy of the SOUL.md it replaces, beside the snapshot (the first fold must not lose a
// hand-written one for good).
{
  const h = home('a3');
  const r = fold(h);
  const copy = archived(h).find((f) => f.endsWith('.SOUL.md'));
  check('A3: the replaced SOUL.md is kept in the archive', r.code === 0 && copy && readFileSync(join(h, 'archive', copy), 'utf8') === 'the old soul\n', `${r.code} ${archived(h)}`);
}

// A4. A target small enough that only the last user turn fits (and here, overshoots): the override reaches the fold.
{
  const h = home('a4');
  const r = fold(h, ['--target', '30']);
  check('A4: --target from a case reaches the fold (the last turn kept, an overshoot reported)', r.code === 0 && r.report?.targetTokens === 30 && r.report?.overshoot && r.report?.keptEntries === 2, JSON.stringify(r.report));
}

// C3. The gateway goes down inside the one recheck window: the fold proceeds (Sonnet's #97 F11).
{
  const h = home('c3');
  writeFileSync(join(h, '.slowstop'), '');
  const r = fold(h, ['--recheck-ms', '2000']);
  check('C3: a gateway that goes down within the recheck is folded, not refused', r.code === 0 && rows(h).some((x) => x.active === 0), `${r.code} ${r.stderr}`);
}

// E3. A duplicated context_file_max_chars: YAML takes the LAST, so the check must too.
{
  const h = home('e3', { cap: 'context_file_max_chars: 100000\ncontext_file_max_chars: 10\n' });
  const r = fold(h);
  check('E3: the last of a duplicated cap is the one checked (10 is too small: refused)', r.code === 2 && /context_file_max_chars 10\b/.test(r.stderr), `${r.code} ${r.stderr}`);
}

// F2. An interrupted turn: the last assistant row called a tool and no result came. The kept tail would resume with
// an orphan call, so the fold refuses inside its transaction and changes nothing (Sonnet's #97 F8).
{
  const h = home('f2');
  { const d = new DatabaseSync(join(h, 'state.db')); d.prepare("insert into messages(session_id, role, content, tool_calls, timestamp) values ('S','assistant','',?,?)").run(JSON.stringify([{ id: 'c9' }]), now - 6000); d.close(); }
  const r = fold(h);
  check('F2: a kept tail with an orphan tool call is refused, exit 2, naming it', r.code === 2 && /c9/.test(r.stderr), `${r.code} ${r.stderr}`);
  check('F2: nothing folded and no snapshot left', allActive(h) && archived(h).length === 0, String(archived(h)));
}

// H. SOUL.md is not a regular file: refused before anything is stopped or written (it was an uncaught EISDIR
// after COMMIT, Sonnet's #97 ask 1).
{
  const h = home('h');
  rmSync(join(h, 'SOUL.md')); mkdirSync(join(h, 'SOUL.md'));
  const r = fold(h);
  check('H: a SOUL.md that is a directory is refused, exit 2', r.code === 2 && /SOUL\.md/.test(r.stderr), `${r.code} ${r.stderr}`);
  check('H: nothing folded, the gateway not stopped, nothing left behind', allActive(h) && !fake(h).some((l) => /gateway stop/.test(l)) && archived(h).length === 0 && strayTmp(h).length === 0, `${fake(h)} ${archived(h)} ${strayTmp(h)}`);
}

// H2. A failure after COMMIT (refresh-prompts here) is exit 3: the rows ARE folded, so the report is still printed
// for sleep.mjs to record, with the failure named, and nothing is left staged.
{
  const h = home('h2');
  writeFileSync(join(h, '.refreshfail'), '');
  const r = fold(h);
  check('H2: a post-commit failure exits 3, not 1 or 2', r.code === 3, `${r.code} ${r.stderr}`);
  check('H2: the report is printed and names the failure', r.report?.inPlace === true && /refresh/.test(r.report?.postCommitFailed ?? ''), JSON.stringify(r.report));
  check('H2: the rows are folded and SOUL.md holds the checkpoint', rows(h).some((x) => x.active === 0) && readFileSync(join(h, 'SOUL.md'), 'utf8').includes('SPRUCE'));
  check('H2: no SOUL.md.tmp left behind', strayTmp(h).length === 0, String(strayTmp(h)));
}

// H3. A post-commit step failing BEFORE the rename (the old SOUL.md can't be read for its copy): exit 3, the old
// SOUL.md is left as it was (not replaced unkept), and the staged checkpoint is cleaned up. Skipped as root.
if (process.getuid?.() !== 0) {
  const h = home('h3');
  chmodSync(join(h, 'SOUL.md'), 0o000);
  const r = fold(h);
  chmodSync(join(h, 'SOUL.md'), 0o644);
  check('H3: exit 3 with the failure named', r.code === 3 && /EACCES|permission/i.test(r.report?.postCommitFailed ?? ''), `${r.code} ${JSON.stringify(r.report)}`);
  check('H3: the old SOUL.md is not replaced, and no SOUL.md.tmp is left', readFileSync(join(h, 'SOUL.md'), 'utf8') === 'the old soul\n' && strayTmp(h).length === 0, String(strayTmp(h)));
}

// H4. The staging write fails (SOUL.md.tmp is in the way as a directory): refused before BEGIN, exit 2, nothing
// folded and the snapshot removed (Sonnet's #97 N6).
{
  const h = home('h4');
  mkdirSync(join(h, 'SOUL.md.tmp'));
  const r = fold(h);
  check('H4: a failing staging write is refused, exit 2, nothing folded, no snapshot', r.code === 2 && /stage/.test(r.stderr) && allActive(h) && archived(h).length === 0, `${r.code} ${r.stderr} ${archived(h)}`);
}

// I. A refusal after the snapshot exists removes it (and the staged SOUL.md.tmp): a lane that refuses every night
// must not collect a copy of state.db per night (Sonnet's #97 ask 2).
{
  const h = home('i');
  { const d = new DatabaseSync(join(h, 'state.db')); d.exec("update messages set role = 'assistant' where role = 'user'"); d.close(); }
  const r = fold(h);
  check('I: no user row is refused, exit 2', r.code === 2, `${r.code} ${r.stderr}`);
  check('I: the snapshot and the staged SOUL.md are gone', archived(h).length === 0 && strayTmp(h).length === 0, `${archived(h)} ${strayTmp(h)}`);
  check('I: SOUL.md is untouched', readFileSync(join(h, 'SOUL.md'), 'utf8') === 'the old soul\n');
}
{
  const h = home('i2');
  const other = new DatabaseSync(join(h, 'state.db'));
  other.exec('BEGIN IMMEDIATE');
  const r = fold(h);
  other.exec('ROLLBACK'); other.close();
  check('I2: a busy store leaves no snapshot and no staged SOUL.md', r.code === 2 && archived(h).length === 0 && strayTmp(h).length === 0, `${r.code} ${archived(h)} ${strayTmp(h)}`);
}

rmSync(root, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
