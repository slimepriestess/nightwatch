// A Hermes lane's liveness, quiet and bells (anima_dev/nightwatch_hermes_lane_plan.md, leg 3).
//
// A Hermes session runs in a gateway: `hermes chat` starts `hermes_cli.main gateway run --quiet --idle-exit`, detached
// (through osascript on macOS), and the gateway is where turns run and where a bell is injected. So a Hermes lane is
// live while ITS gateway is: the one whose record in the lane's HERMES_HOME names a running process that is still that
// gateway. The registry's pid for a Hermes lane is the wake.sh that launched the window, which says nothing about the
// gateway (probe P1, 12/01).
//
// The gateway's own record (gateway.pid; gateway.lock carries the same fields) holds {pid, kind, argv, start_time,
// hermes_home}. start_time is Hermes's guard against a recycled pid (gateway/status.py _get_process_start_time): clock
// ticks since boot from /proc on Linux, and on macOS the process's start in epoch centiseconds (RAN 12/01: recorded
// 1796192060.48 s, `ps -o lstart=` 1796192060 s). We check the same pair Hermes does, with ps on macOS.
import { existsSync, readFileSync, readdirSync, writeFileSync, renameSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
// node:sqlite only when a session row is read: loading it prints an ExperimentalWarning, and sleep.mjs imports this
// module for every lane (its ritual's stderr stays clean; hermes-lane-fold-test pins that).
const require = createRequire(import.meta.url);

const psCommand = (pid) => { try { return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim(); } catch { return ''; } };
const psChildren = (pid) => { try { return execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number); } catch { return []; } };
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** The process's start in Hermes's own units, or null: /proc's field 22 on Linux; epoch centiseconds from ps elsewhere
 *  (to the second, so a match allows the record's sub-second remainder). */
export function startOf(pid, platform = process.platform) {
  if (platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');   // after "(comm)": field 3 is index 0
      const ticks = Number(fields[22 - 3]);
      return Number.isFinite(ticks) ? { ticks } : null;
    } catch { return null; }
  }
  try {
    const t = Date.parse(execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8' }).trim());
    return Number.isFinite(t) ? { epochMs: t } : null;
  } catch { return null; }
}
const realOr = (p) => { try { return realpathSync(p); } catch { return p; } };
// When the process began, epoch ms (`ps -o lstart=`, to the second, on macOS and Linux alike); null when ps can't say.
const psStartedMs = (pid) => { try { const t = Date.parse(execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8' }).trim()); return Number.isFinite(t) ? t : null; } catch { return null; } };
const START_SLACK_MS = 5_000;   // the row's `at` is written to the second just after wake.sh started

/** Whether a hermes row's own pid is still the wake.sh that wrote it: alive, running wake.sh, and no younger than the
 *  row (a recycled pid is another process). wake.sh waits on hermes, so it runs exactly as long as the window. */
export function rowWakeRuns(row, { alive = isAlive, commandOf = psCommand, startedMs = psStartedMs } = {}) {
  const pid = Number(row?.pid), at = Date.parse(row?.at);
  if (!Number.isInteger(pid) || pid <= 1 || !Number.isFinite(at) || !alive(pid)) return false;
  if (!/(^|\/)wake\.sh(\s|$)/.test(commandOf(pid))) return false;
  const started = startedMs(pid);
  return started !== null && started <= at + START_SLACK_MS;
}

/** Whether a live process command line is a Hermes gateway's ("hermes_cli.main … gateway run" or the script form). */
export function isHermesGateway(command) {
  const cmd = String(command ?? '');
  return /hermes_cli(\.main|\/main\.py)/.test(cmd) && /\sgateway\s+run(\s|$)/.test(cmd);
}

/** Whether `start` (startOf's answer) is the process the record's start_time names. */
export function startMatches(recorded, start) {
  if (!Number.isFinite(recorded) || !start) return false;
  if ('ticks' in start) return start.ticks === recorded;
  // ps is to the second, and truncates: the record's centiseconds fall in [start, start + 1 s)
  const diff = recorded * 10 - start.epochMs;
  return diff >= -1000 && diff < 2000;
}

/** The lane's live gateway: {pid, startTime} or null. Null whenever any link of the chain can't be shown: no record,
 *  a dead pid, a pid that isn't a Hermes gateway now, a start that doesn't match (a recycled pid), or a gateway that
 *  serves another home. */
/** A lane's hermesHome or hermesBin as written in the config, with a leading `~/` as the person's home (the codex rule,
 *  codexlane.mjs expandHome). A hand-written lane may say "~/…" (SETUP's own example), and Add agent stores a typed
 *  path as given; every reader expands, or it reads no store and the night is lost (Sonnet's #108 find). */
export const expandHome = (p) => (typeof p === 'string' ? p.replace(/^~(?=\/)/, homedir()) : p);

export function hermesGateway(hermesHome, { alive = isAlive, commandOf = psCommand, started = startOf } = {}) {
  if (!hermesHome) return null;
  const home = realOr(hermesHome);
  for (const name of ['gateway.pid', 'gateway.lock']) {
    let rec;
    try { rec = JSON.parse(readFileSync(join(home, name), 'utf8')); } catch { continue; }
    const pid = Number(rec?.pid);
    if (!Number.isInteger(pid) || pid <= 1 || !alive(pid)) continue;
    if (!isHermesGateway(commandOf(pid))) continue;
    if (!startMatches(Number(rec.start_time), started(pid))) continue;
    if (rec.hermes_home && realOr(rec.hermes_home) !== home) continue;
    return { pid, startTime: Number(rec.start_time) };
  }
  return null;
}

/** The session's row from state.db (read-only): {lastActivityMs, endedAt} or null when the db or the row can't be read. */
export function hermesSessionRow(hermesHome, sessionId) {
  if (!hermesHome || !sessionId) return null;
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(join(hermesHome, 'state.db'), { readOnly: true });
    const r = db.prepare('SELECT last_activity_at, started_at, ended_at FROM sessions WHERE id = ?').get(sessionId);
    if (!r) return null;
    // Epoch seconds, or null: a blank or junk value is unreadable, never 0 (which would read as quiet since 1970, the
    // direction that closes a window: Sonnet's H15).
    const secs = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
    // started_at only for a session never spoken to (Hermes writes NULL there). A value present but unreadable (blank,
    // junk, 0, negative) is unknown: a tail session recurs across nights, so its started_at is days back and would read a
    // working window as quiet for days (Sonnet's #105 re-check).
    const last = r.last_activity_at === null || r.last_activity_at === undefined ? secs(r.started_at) : secs(r.last_activity_at);
    return { lastActivityMs: last === null ? null : last * 1000, endedAt: r.ended_at ?? null };
  } catch { return null; } finally { try { db?.close(); } catch {} }
}

/** The hermes sessions this hub registered that are running now: [{pid, sessionId, provider: 'hermes', at, lane}].
 *  A row counts while its lane's gateway is live (hermesGateway) and its session is in that home's store, and either
 *  not ended or held open by the row's own wake.sh (a resumed window before its first turn). pid is the GATEWAY's (where the session runs), not the row's wake.sh. One session per lane: a lane's home
 *  runs one gateway, so with two live-looking rows the newest is the session (an older row's session can still sit
 *  un-ended in the store). `homeOf(lane)` gives the lane's hermesHome. */
export function hermesLiveSessions(wakecycle, homeOf, deps = {}) {
  const byLane = new Map();
  let files = [];
  try { files = readdirSync(wakecycle).filter((f) => f.startsWith('lane.')); } catch { return []; }
  for (const f of files) {
    let e;
    try { e = JSON.parse(readFileSync(join(wakecycle, f), 'utf8')); } catch { continue; }
    if (e?.provider !== 'hermes' || !e.lane) continue;
    const at = Date.parse(e.at);
    if (!Number.isFinite(at)) continue;
    const prev = byLane.get(e.lane);
    if (!prev || at > prev.at) byLane.set(e.lane, { lane: e.lane, sessionId: f.slice('lane.'.length), at, row: e });
  }
  const out = [];
  for (const r of byLane.values()) {
    const home = homeOf(r.lane);
    const gw = hermesGateway(home, deps);
    if (!gw) continue;
    const row = hermesSessionRow(home, r.sessionId);
    if (!row) continue;
    // Ended in the store and its window gone: a closed chat whose gateway lingers (it exits 600 s after its last client).
    // Ended in the store with its wake.sh still running: a resumed window not yet spoken to (Hermes reopens a session
    // on its first turn, RAN 12/01), which is live.
    if (row.endedAt !== null && !rowWakeRuns(r.row, deps)) continue;
    out.push({ pid: gw.pid, sessionId: r.sessionId, provider: 'hermes', at: r.at, lane: r.lane, row: r.row });
  }
  return out;
}

/** The window a hermes registry row holds open: {wakePid, pid, command} for the row's own wake.sh's direct child that
 *  runs `… --resume <sessionId>` and is not a gateway, or null. Identified, never assumed: the row's pid must still be
 *  the wake.sh that wrote it (rowWakeRuns: running wake.sh, no younger than the row), and the child must name THIS
 *  session. wake.sh waits on that child, so ending it ends the window: wake.sh goes on, closes its Terminal window,
 *  exits, and the row's pid goes dead (Sonnet's #105 read: a close that stops only the gateway leaves the wake.sh up,
 *  and the #98 guard then refuses the next wake as ALREADY AWAKE). */
export function hermesWindow(row, sessionId, { childrenOf = psChildren, commandOf = psCommand, ...deps } = {}) {
  if (!sessionId || !rowWakeRuns(row, { commandOf, ...deps })) return null;
  const wakePid = Number(row.pid);
  const resumes = new RegExp(`(^|\\s)--resume\\s+${sessionId.replace(/[^A-Za-z0-9_-]/g, '')}(\\s|$)`);
  for (const pid of childrenOf(wakePid)) {
    const command = commandOf(pid);
    if (resumes.test(command) && !isHermesGateway(command)) return { wakePid, pid, command };
  }
  return null;
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const waitGone = (pid, ms, alive) => { const end = Date.now() + ms; while (alive(pid)) { if (Date.now() >= end) return false; pause(200); } return true; };

/** End a window hermesWindow identified: {pid, wakePid, how, ms, wakeExited}. SIGTERM, then up to `graceMs` for the
 *  graceful exit; then SIGKILL, only to the same process (same command, still the wake.sh's child). Hermes's CLI
 *  answers SIGTERM by arming an exit watchdog that os._exit(0)s after 2x HERMES_EXIT_WATCHDOG_S (60 s by default) when
 *  its graceful unwind wedges, which it does for an idle client (Sonnet's #105 re-check, RAN on a real client: ~60 s,
 *  three runs). A window left up that long keeps its wake.sh alive, so a refresh wake in that minute would meet the #98
 *  guard; the SIGKILL reaches the same end state as Hermes's watchdog, sooner. Then up to `wakeWaitMs` for the wake.sh
 *  itself to go on and exit (it is never signalled). how: 'term' | 'kill' | 'unidentified' (changed during the grace,
 *  so left alone) | 'stuck' (survived SIGKILL). */
export function endWindow(win, { graceMs = 15_000, wakeWaitMs = 5_000, kill = (pid, sig) => process.kill(pid, sig), alive = isAlive, commandOf = psCommand, childrenOf = psChildren } = {}) {
  const t0 = Date.now();
  kill(win.pid, 'SIGTERM');
  let how = 'term';
  if (!waitGone(win.pid, graceMs, alive)) {
    if (commandOf(win.pid) !== win.command || !childrenOf(win.wakePid).includes(win.pid)) how = 'unidentified';
    else { kill(win.pid, 'SIGKILL'); how = waitGone(win.pid, 2_000, alive) ? 'kill' : 'stuck'; }
  }
  const wakeExited = how === 'unidentified' ? false : waitGone(win.wakePid, wakeWaitMs, alive);
  return { pid: win.pid, wakePid: win.wakePid, how, ms: Date.now() - t0, wakeExited };
}

/** Close a hermes lane's session: its window first (so nothing is left to start a new gateway when typed into), then
 *  its gateway, each SIGTERMed only once identified. {window, gateway, notes}: what was stopped (window {pid, wakePid}
 *  or null; the gateway's pid or null) and a sentence for each thing that wasn't. */
export function hermesClose({ gatewayPid, row, sessionId }, { kill = (pid, sig = 'SIGTERM') => process.kill(pid, sig), commandOf = psCommand, ...deps } = {}) {
  const notes = [];
  let window = null, gateway = null;
  const win = hermesWindow(row, sessionId, { commandOf, ...deps });
  if (!win) notes.push(`no window to end: the row's pid ${row?.pid ?? '?'} is not a running wake.sh with a hermes resuming ${String(sessionId).slice(0, 8)}…`);
  else {
    try { window = endWindow(win, { kill, commandOf, ...deps }); if (window.how === 'unidentified' || window.how === 'stuck') notes.push(`the window's hermes ${win.pid} was not ended: ${window.how}`); }
    catch (e) { notes.push(`the window's hermes ${win.pid} couldn't be stopped: ${e.message}`); }
  }
  const pid = Number(gatewayPid);
  if (!Number.isInteger(pid) || pid <= 1 || !isHermesGateway(commandOf(pid))) notes.push(`pid ${gatewayPid} is not a hermes gateway now: not stopped`);
  else {
    try { kill(pid); gateway = pid; }
    catch (e) { notes.push(`the gateway ${pid} couldn't be stopped: ${e.message}`); }
  }
  return { window, gateway, notes };
}

/** closeHermes for nightshift: hermesClose on a live session (its gateway pid, and its own registry row for the
 *  window), each outcome said through `log`. */
export function closeHermesSession(session, { log = () => {}, ...deps } = {}) {
  const r = hermesClose({ gatewayPid: session.pid, row: session.row, sessionId: session.sessionId }, deps);
  const sid8 = String(session.sessionId).slice(0, 8);
  if (r.window && r.window.how !== 'unidentified') log(`ended hermes window pid ${r.window.pid} (wake.sh ${r.window.wakePid}'s hermes --resume ${sid8}…; ${r.window.how} after ${(r.window.ms / 1000).toFixed(1)} s${r.window.wakeExited ? '' : ', its wake.sh not yet exited'})`);
  if (r.gateway) log(`stopped hermes gateway pid ${r.gateway} (session ${sid8}…)`);
  for (const n of r.notes) log(`hermes close for ${sid8}…: ${n}`);
  return r;
}

/** End a live session: SIGTERM its pid, or for a hermes session `closeHermesSession(session)` (its window and its
 *  gateway, each identified first; never a bare SIGTERM to a pid hermesClose hasn't named). Throws what kill throws;
 *  for a hermes session, throws when nothing could be stopped, with the reasons. */
export function endSession(pid, session, { kill = (p) => process.kill(p, 'SIGTERM'), closeHermesSession }) {
  if (session?.provider !== 'hermes') return kill(pid);
  const r = closeHermesSession(session);
  if (!r.gateway && !r.window) throw new Error(r.notes.join('; ') || 'nothing to stop');
  return r;
}

/** How long the session has been quiet, in ms; null when it can't be read (unknown, which is NOT quiet). */
export function hermesQuietMs(hermesHome, sessionId, now = Date.now()) {
  const row = hermesSessionRow(hermesHome, sessionId);
  if (!row || row.lastActivityMs === null) return null;
  return Math.max(0, now - row.lastActivityMs);
}

/** What a Hermes lane's bell does: drop it (the gateway is live), skip it (Ra, 11/23: never to a session nobody runs,
 *  and never by starting one), or fail: no hermesHome to drop in, or no nightwatch-bell plugin there to inject it (a
 *  note nobody reads would log as rung and never be heard; installing it is Add agent's, leg 4). */
export function hermesBellPlan({ hermesHome, gateway }) {
  if (!hermesHome) return { act: 'fail', why: 'no hermesHome' };
  if (!existsSync(join(hermesHome, 'plugins', 'nightwatch-bell', '__init__.py'))) return { act: 'fail', why: "no nightwatch-bell plugin in the lane's HERMES_HOME" };
  if (!gateway) return { act: 'skip', why: 'no live gateway' };
  return { act: 'drop' };
}

export const BELL_SPOOL = 'nightwatch-spool';

/** Bells a gateway claimed and never finished: `.claimed-<pid>-<name>.txt` files in the lane's spool older than
 *  `olderMs`, as [{name, ageMs}]. The plugin never rings a claim again (a claim is another process's; Sonnet's #105
 *  read), so a gateway that died between claim and inject leaves its bell unheard: this makes that trade visible. */
export function staleClaims(hermesHome, { now = Date.now(), olderMs = 5 * 60_000 } = {}) {
  if (!hermesHome) return [];
  const dir = join(hermesHome, BELL_SPOOL);
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.startsWith('.claimed-')); } catch { return []; }
  const out = [];
  for (const name of names.sort()) {
    try { const ageMs = now - statSync(join(dir, name)).mtimeMs; if (ageMs >= olderMs) out.push({ name, ageMs }); } catch {}
  }
  return out;
}

/** Drop a bell note where the lane's nightwatch-bell plugin watches. Atomic: written beside the spool's *.txt glob
 *  under a name the plugin ignores, then renamed in, so the plugin never reads half a note. The first line is the
 *  session key (empty: Hermes picks the session, which in a lane's own home is the lane's one session). */
export function dropBellNote({ hermesHome, text, sessionKey = '', now = Date.now() }) {
  const spool = join(hermesHome, BELL_SPOOL);
  mkdirSync(spool, { recursive: true });
  const name = `${now}-${randomBytes(4).toString('hex')}-bell.txt`;   // two bells in one ms are two notes
  const tmp = join(spool, `.${name}.tmp`);
  writeFileSync(tmp, `${sessionKey}\n${text}`);
  renameSync(tmp, join(spool, name));
  return join(spool, name);
}
