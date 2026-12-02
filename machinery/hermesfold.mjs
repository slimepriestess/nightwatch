#!/usr/bin/env node
// Fold a Hermes session in place (anima_dev/nightwatch_hermes_lane_plan.md, leg 1). Hermes keeps history as rows in
// <home>/state.db, so the fold archives rows (`active=0, compacted=1`, Hermes's own archive form) instead of writing a
// new transcript, puts the checkpoint in the lane's own SOUL.md, and asks Hermes to rebuild the stored prompt.
//
//   node hermesfold.mjs --home <HERMES_HOME> --bin <hermes> --session <id> --target <tokens>
//                       --checkpoint <file> --archive <dir> [--quiet-ms 600000] [--recheck-ms 3000]
//
// Prints a JSON report on success. Every refusal exits 2 with the reason on stderr and nothing of the store changed:
// read-only checks first (store, session, cap, SOUL.md, liveness), then the gateway is stopped and verified down,
// then a snapshot, then one write transaction (a refusal after the snapshot removes it). A failure after COMMIT
// exits 3 and still prints the report, with postCommitFailed: the rows are folded, the prompt may be stale. What the probe ran is in anima_dev/nightwatch_hermes_probe_findings.md.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chooseCut, tailProblems } from './providers/hermes.mjs';

const KNOWN_SCHEMA = new Set([33]); // the versions we hold a fixture for (testdata/hermes/schema-v<N>.sql)
const LANE_SOURCES = new Set(['cli', 'local', 'tui', 'oneshot']); // a lane is a local session; a messaging chat is not

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const HOME = opt('--home'); const BIN = opt('--bin'); const SID = opt('--session');
const TARGET = Number(opt('--target')); const CHECKPOINT = opt('--checkpoint'); const ARCHIVE = opt('--archive');
const QUIET_MS = Number(opt('--quiet-ms', '600000')); const RECHECK_MS = Number(opt('--recheck-ms', '3000'));
// Files this run creates before it commits (the snapshot, the staged SOUL.md): a refusal removes them, so a lane that
// refuses every night doesn't collect a copy of state.db per night (Sonnet's #97 ask 2).
const madeBeforeCommit = [];
function refuse(why) {
  for (const f of madeBeforeCommit) try { unlinkSync(f); } catch {}
  process.stderr.write(`hermesfold: refused: ${why}\n`); process.exit(2);
}
for (const [k, v] of [['--home', HOME], ['--bin', BIN], ['--session', SID], ['--checkpoint', CHECKPOINT], ['--archive', ARCHIVE]]) if (!v) refuse(`${k} is required`);
if (!(TARGET > 0)) refuse('--target must be a positive number of tokens');

const DB = join(HOME, 'state.db');
const hermes = (...a) => execFileSync(BIN, a, { env: { ...process.env, HERMES_HOME: HOME }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// 1. Read-only checks: nothing is stopped or written if any fails.
if (!existsSync(DB)) refuse(`no state.db in ${HOME}`);
const checkpoint = readFileSync(CHECKPOINT, 'utf8');
{
  const ro = new DatabaseSync(DB, { readOnly: true });
  try {
    const v = ro.prepare('select version from schema_version').get()?.version;
    if (!KNOWN_SCHEMA.has(v)) refuse(`state.db schema version ${v} is not one we have a fixture for (${[...KNOWN_SCHEMA]})`);
    const s = ro.prepare('select source, last_activity_at from sessions where id = ?').get(SID);
    if (!s) refuse(`no session ${SID} in state.db`);
    if (!LANE_SOURCES.has(s.source)) refuse(`session ${SID} has source "${s.source}", not a local lane session (${[...LANE_SOURCES]})`);
    const idleMs = Date.now() - (s.last_activity_at ?? 0) * 1000;
    if (idleMs < QUIET_MS) refuse(`session ${SID} is live: last activity ${Math.round(idleMs / 1000)} s ago (quiet needs ${Math.round(QUIET_MS / 1000)} s); nothing was stopped`);
  } finally { ro.close(); }
}
// P3: with no explicit cap the default scales with the model's window and can drop the checkpoint's middle.
// YAML takes the last of a duplicated key, so the check reads the last line too.
const capLine = [...readFileSync(join(HOME, 'config.yaml'), 'utf8').matchAll(/^context_file_max_chars:\s*(\d+)\s*$/gm)].at(-1);
if (!capLine) refuse('config.yaml sets no context_file_max_chars (the default can cut the checkpoint\'s middle, probe P3)');
if (Number(capLine[1]) < checkpoint.length) refuse(`context_file_max_chars ${capLine[1]} is smaller than the checkpoint (${checkpoint.length} chars)`);
// SOUL.md is replaced after COMMIT, so anything that would stop the replace is refused here, before anything moves.
const SOUL = join(HOME, 'SOUL.md');
{
  let st = null; try { st = lstatSync(SOUL); } catch {}
  if (st && !st.isFile()) refuse(`${SOUL} exists and is not a regular file; the fold replaces it with the checkpoint`);
}

// 2. The gateway down, verified (never by gateway.lock: it survives an idle exit, probe P5).
const pidAlive = () => {
  const f = join(HOME, 'gateway.pid');
  if (!existsSync(f)) return null;
  let pid = null;
  try { pid = JSON.parse(readFileSync(f, 'utf8')).pid; } catch { return 'unreadable gateway.pid'; }
  try { process.kill(pid, 0); return `gateway pid ${pid} is alive`; } catch (e) { return e.code === 'EPERM' ? `gateway pid ${pid} is alive (not ours)` : null; }
};
const stillUp = () => [pidAlive(), existsSync(join(HOME, 'gateway.sock')) ? 'gateway.sock is present' : null].filter(Boolean);
try { hermes('gateway', 'stop'); } catch (e) { refuse(`hermes gateway stop failed: ${e.message.split('\n')[0]}`); }
let up = stillUp();
if (up.length) { sleepMs(RECHECK_MS); up = stillUp(); }
if (up.length) refuse(`the gateway is not down after stop and one recheck: ${up.join('; ')}`);

// 3. A snapshot of the whole store, consistent even mid-WAL.
mkdirSync(ARCHIVE, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const snap = join(ARCHIVE, `${SID}-${stamp}.db`);
const db = new DatabaseSync(DB);
try {
  madeBeforeCommit.push(snap);
  try { db.exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`); } catch (e) { refuse(`snapshot failed: ${e.message}`); }
  // The checkpoint staged beside SOUL.md before the transaction, so after COMMIT only a rename is left.
  const soulTmp = `${SOUL}.tmp`;
  madeBeforeCommit.push(soulTmp);
  try { writeFileSync(soulTmp, checkpoint); } catch (e) { refuse(`couldn't stage ${soulTmp}: ${e.message}`); }

  // 4. The cut and the edit, in one write transaction.
  try { db.exec('BEGIN IMMEDIATE'); } catch (e) { refuse(`state.db is busy (another writer holds the lock): ${e.message}`); }
  let plan;
  try {
    const live = db.prepare('select id, role, content, tool_calls, tool_call_id, reasoning, reasoning_content, reasoning_details, active from messages where session_id = ? and active = 1 order by id').all(SID);
    plan = chooseCut(live, TARGET);
    if (plan.refused) throw new Error(plan.refused);
    const n = db.prepare('update messages set active = 0, compacted = 1 where session_id = ? and active = 1 and id < ?').run(SID, plan.firstKeptId).changes;
    if (n !== plan.archived) throw new Error(`archived ${n} rows where the plan said ${plan.archived}`);
    const mc = db.prepare('select model_config from sessions where id = ?').get(SID).model_config;
    if (mc) {
      const m = JSON.parse(mc);
      delete m._usage_anchor; // Hermes would clear a mismatched anchor itself (usage_anchor.py); clear it to be sure
      db.prepare('update sessions set model_config = ? where id = ?').run(JSON.stringify(m), SID);
    }
    const tail = db.prepare('select id, role, tool_calls, tool_call_id from messages where session_id = ? and active = 1 order by id').all(SID);
    const problems = tailProblems(tail);
    if (problems.length) throw new Error(`the kept tail would resume wrong: ${problems.join('; ')}`);
    db.exec('COMMIT');
    madeBeforeCommit.length = 0; // committed: the snapshot is the archive now
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    refuse(e.message);
  }

  // 5. Committed: from here nothing is a refusal. Keep a copy of the SOUL.md being replaced, put the checkpoint in
  // it (route B), and have Hermes rebuild the stored prompt (refresh starts no gateway). Any failure here is exit 3:
  // the rows ARE folded, so the report still goes out for sleep.mjs to record, with the failure named.
  let postCommitFailed = null;
  try {
    if (existsSync(SOUL)) copyFileSync(SOUL, join(ARCHIVE, `${SID}-${stamp}.SOUL.md`));
    renameSync(soulTmp, SOUL);
    hermes('sessions', 'refresh-prompts', '--session', SID);
  } catch (e) {
    postCommitFailed = (e.stderr?.toString().trim() || e.message).split('\n')[0];
    try { unlinkSync(soulTmp); } catch {}
    process.stderr.write(`hermesfold: the rows are folded but a step after the commit failed (the stored prompt may still hold the old checkpoint): ${postCommitFailed}\n`);
  }

  const firstKeptAt = db.prepare('select timestamp from messages where id = ?').get(plan.firstKeptId)?.timestamp;
  console.log(JSON.stringify({
    // sleep.mjs's fields, shared with the other providers. The fold is in place: the tail is the same session.
    provider: 'hermes', newSessionId: SID, tail: SID, session: SID, inPlace: true,
    cutAt: Number.isFinite(firstKeptAt) ? new Date(firstKeptAt * 1000).toISOString() : null,
    // Counted over the rows that were active before this fold (an earlier fold's archive is not this fold's).
    keptEntries: plan.kept, archivedEntries: plan.archived, totalEntries: plan.kept + plan.archived,
    estTokens: plan.estTokens, targetTokens: TARGET, firstKeptId: plan.firstKeptId,
    ...(plan.overshoot ? { overshoot: plan.overshoot } : {}), snapshot: snap,
    ...(postCommitFailed ? { postCommitFailed } : {}),
  }, null, 2));
  if (postCommitFailed) process.exitCode = 3;
} finally { db.close(); }
