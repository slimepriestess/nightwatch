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
import { existsSync, readFileSync, readdirSync, writeFileSync, renameSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const psCommand = (pid) => { try { return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim(); } catch { return ''; } };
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
    db = new DatabaseSync(join(hermesHome, 'state.db'), { readOnly: true });
    const r = db.prepare('SELECT last_activity_at, started_at, ended_at FROM sessions WHERE id = ?').get(sessionId);
    if (!r) return null;
    // Epoch seconds, or null: a blank or junk value is unreadable, never 0 (which would read as quiet since 1970, the
    // direction that closes a window: Sonnet's H15).
    const secs = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
    const last = secs(r.last_activity_at) ?? secs(r.started_at);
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
    out.push({ pid: gw.pid, sessionId: r.sessionId, provider: 'hermes', at: r.at, lane: r.lane });
  }
  return out;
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
