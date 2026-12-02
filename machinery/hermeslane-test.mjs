// A Hermes lane's liveness, quiet and bell note (anima_dev/nightwatch_hermes_lane_plan.md, leg 3): hermeslane.mjs on
// its own. No hermes runs: a live gateway is a stand-in process whose command line reads like Hermes's
// (`… -m hermes_cli.main gateway run …`), checked through the REAL ps (macOS) or /proc (Linux), and the session's
// row is a scratch state.db with the columns Hermes writes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expandHome, hermesGateway, hermesQuietMs, hermesSessionRow, hermesBellPlan, hermesLiveSessions, rowWakeRuns, hermesWindow, hermesClose, endSession, endWindow, closeHermesSession, staleClaims, dropBellNote, isHermesGateway, startMatches, startOf, BELL_SPOOL } from './hermeslane.mjs';

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}
const procs = [], roots = [];
const scratch = (tag) => { const d = mkdtempSync(join(tmpdir(), `nw-hermes-lane-${tag}-`)); roots.push(d); return d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a process whose command line reads like a Hermes gateway's (or like anything else, by `args`)
const stand = async (args) => {
  const p = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', '--', ...args], { stdio: 'ignore' });
  procs.push(p); await sleep(150); return p;
};
const GW_ARGS = ['-m', 'hermes_cli.main', '--profile', 'default', 'gateway', 'run', '--quiet', '--idle-exit'];
// Hermes's start_time for a pid, in its own units: /proc ticks on Linux; epoch centiseconds (ps's second plus a
// sub-second remainder, as Hermes records it) elsewhere
const recordedStart = (pid, extraCs = 37) => { const s = startOf(pid); return 'ticks' in s ? s.ticks : Math.floor(s.epochMs / 10) + extraCs; };
const record = (home, fields, name = 'gateway.pid') =>
  writeFileSync(join(home, name), JSON.stringify({ kind: 'hermes-gateway', argv: ['x', 'gateway', 'run'], pidns: null, hermes_home: home, ...fields }));
const SID = 'local-' + 'ab'.repeat(32);
const stateDb = (home, rows) => {
  const db = new DatabaseSync(join(home, 'state.db'));
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, started_at REAL, ended_at REAL, last_activity_at REAL)');
  const ins = db.prepare('INSERT INTO sessions (id, source, started_at, ended_at, last_activity_at) VALUES (?, ?, ?, ?, ?)');
  for (const r of rows) ins.run(r.id, 'local', r.started, r.ended ?? null, r.last ?? null);
  db.close();
};

try {
  await check('expandHome: a leading ~/ is the home; ~name/, a bare ~, other paths and a missing value stay as written (Sonnet\'s #109 E7)', () => {
    const home = homedir();
    assert.equal(expandHome('~/hubs/x'), `${home}/hubs/x`);
    assert.equal(expandHome('~alice/x'), '~alice/x');
    assert.equal(expandHome('~'), '~');
    assert.equal(expandHome('/abs/~/x'), '/abs/~/x');
    assert.equal(expandHome(undefined), undefined);
  });
  await check('a Hermes gateway is known by its command line, both launch forms, and nothing else', () => {
    assert.equal(isHermesGateway('/opt/homebrew/…/Python -m hermes_cli.main --profile default gateway run --quiet --idle-exit'), true);
    assert.equal(isHermesGateway('/x/python /x/src/hermes_cli/main.py gateway run --quiet --idle-exit'), true);
    assert.equal(isHermesGateway('/x/python -m hermes_cli.main chat'), false, 'the chat client is not the gateway');
    assert.equal(isHermesGateway('/x/python -m hermes_cli.main gateway status'), false);
    assert.equal(isHermesGateway('/usr/bin/osascript -l JavaScript -e … hermes_cli.main gateway run'), true, 'the wrapper names it too; the start check tells them apart');
    assert.equal(isHermesGateway(''), false);
  });

  await check('a start matches its record: equal ticks on Linux; on macOS the record falls in ps\'s second', () => {
    assert.equal(startMatches(5000, { ticks: 5000 }), true);
    assert.equal(startMatches(5001, { ticks: 5000 }), false);
    assert.equal(startMatches(179619206048, { epochMs: 1796192060000 }), true, 'the 12/01 RAN pair');
    assert.equal(startMatches(179619206048, { epochMs: 1796192058000 }), false, 'two seconds older: another process');
    assert.equal(startMatches(179619206048, { epochMs: 1796192063000 }), false, 'three seconds younger: another process');
    assert.equal(startMatches(179619205900, { epochMs: 1796192060000 }), true, 'the lower bound: a second before ps\'s');
    assert.equal(startMatches(179619205899, { epochMs: 1796192060000 }), false, 'just past the lower bound');
    assert.equal(startMatches(179619206199, { epochMs: 1796192060000 }), true, 'the upper bound: under two seconds after');
    assert.equal(startMatches(179619206200, { epochMs: 1796192060000 }), false, 'two seconds after: another process');
    assert.equal(startMatches(NaN, { epochMs: 1 }), false);
    assert.equal(startMatches(1, null), false);
  });

  await check('the lane\'s gateway: a live Hermes gateway that started when its record says and serves this home', async () => {
    const home = scratch('live'), gw = await stand(GW_ARGS);
    record(home, { pid: gw.pid, start_time: recordedStart(gw.pid) });
    assert.deepEqual(hermesGateway(home), { pid: gw.pid, startTime: recordedStart(gw.pid) });
  });

  await check('no gateway: no record, a dead pid, a live pid that isn\'t a gateway, a recycled pid, another home', async () => {
    const empty = scratch('none');
    assert.equal(hermesGateway(empty), null, 'no record');
    assert.equal(hermesGateway(null), null, 'no home');
    const dead = scratch('dead'); const p = await stand(GW_ARGS); const start = recordedStart(p.pid); p.kill(); await sleep(200);
    record(dead, { pid: p.pid, start_time: start });
    assert.equal(hermesGateway(dead), null, 'the gateway has exited');
    assert.equal(hermesGateway(dead, { alive: () => false, commandOf: () => 'python -m hermes_cli.main gateway run', started: () => startOf(process.pid) && { ticks: start, epochMs: start * 10 } }), null, 'dead by kill(0), whatever ps last said');
    const other = scratch('other'); const o = await stand(['-m', 'hermes_cli.main', 'chat']);
    record(other, { pid: o.pid, start_time: recordedStart(o.pid) });
    assert.equal(hermesGateway(other), null, 'a live process that is not a gateway');
    const recycled = scratch('recycled'); const g = await stand(GW_ARGS);
    record(recycled, { pid: g.pid, start_time: recordedStart(g.pid) - ('ticks' in startOf(g.pid) ? 1 : 500) });
    assert.equal(hermesGateway(recycled), null, 'the pid now runs a gateway that started at another time');
    const elsewhere = scratch('elsewhere'), mine = scratch('mine'); const e = await stand(GW_ARGS);
    record(mine, { pid: e.pid, start_time: recordedStart(e.pid), hermes_home: elsewhere });
    assert.equal(hermesGateway(mine), null, 'a gateway that serves another home');
    const init = scratch('pid1'); record(init, { pid: 1, start_time: 1 });
    assert.equal(hermesGateway(init, { alive: () => true, commandOf: () => 'python -m hermes_cli.main gateway run', started: () => ({ ticks: 1, epochMs: 10 }) }), null, 'pid 1 is never a lane\'s gateway');
  });

  await check('a stale gateway.pid falls through to gateway.lock, as Hermes\'s own lookup does', async () => {
    const home = scratch('lock'), gw = await stand(GW_ARGS);
    record(home, { pid: 999999, start_time: 1 });
    record(home, { pid: gw.pid, start_time: recordedStart(gw.pid) }, 'gateway.lock');
    assert.equal(hermesGateway(home)?.pid, gw.pid);
  });

  await check('quiet: from the session\'s last_activity_at; unknown (null), never quiet, when it can\'t be read', () => {
    const home = scratch('quiet'), now = 1_800_000_000_000;
    stateDb(home, [{ id: SID, started: now / 1000 - 900, last: now / 1000 - 300 }, { id: 'local-new', started: now / 1000 - 40 }]);
    assert.equal(hermesQuietMs(home, SID, now), 300_000);
    assert.equal(hermesQuietMs(home, 'local-new', now), 40_000, 'no activity yet: quiet since it started');
    assert.equal(hermesQuietMs(home, 'local-missing', now), null, 'a session the store does not hold');
    assert.equal(hermesQuietMs(scratch('nodb'), SID, now), null, 'no state.db');
    assert.equal(hermesQuietMs(null, SID, now), null);
    assert.equal(hermesSessionRow(home, SID).endedAt, null);
    // Only a NULL last_activity_at (a session never spoken to, as Hermes writes it) falls back to started_at. A value that
    // is there but unreadable (blank, junk, 0, negative) is unknown, never quiet: a tail session recurs across nights, so
    // its started_at is days back and would read a working window as quiet for days (Sonnet's #105 re-check question).
    const odd = scratch('oddrows');
    stateDb(odd, [{ id: 'local-null', started: now / 1000 - 40, last: null }, { id: 'local-blank', started: now / 1000 - 40, last: '' },
      { id: 'local-junk', started: now / 1000 - 40, last: 'never' }, { id: 'local-zero', started: now / 1000 - 40, last: 0 },
      { id: 'local-neg', started: now / 1000 - 40, last: -5 }, { id: 'local-nothing', started: 'x', last: null }]);
    assert.equal(hermesQuietMs(odd, 'local-null', now), 40_000, 'never spoken to: quiet since it started');
    for (const id of ['local-blank', 'local-junk', 'local-zero', 'local-neg']) assert.equal(hermesQuietMs(odd, id, now), null, `${id}: unknown, never quiet`);
    assert.equal(hermesQuietMs(odd, 'local-nothing', now), null, 'nothing readable: unknown');
  });

  await check('live hermes sessions: the lane\'s newest hermes row, on a live gateway, with its session in the store and not ended', async () => {
    const home = scratch('lhome'), wc = scratch('lwc'), gw = await stand(GW_ARGS), now = Date.now();
    record(home, { pid: gw.pid, start_time: recordedStart(gw.pid) });
    stateDb(home, [{ id: SID, started: now / 1000 - 60, last: now / 1000 - 10 }, { id: 'local-ended', started: 1, ended: now / 1000 - 5 }]);
    const row = (sid, fields) => writeFileSync(join(wc, `lane.${sid}`), JSON.stringify({ lane: 'hx', pid: 4242, provider: 'hermes', at: '2026-12-01T10:00:00Z', ...fields }) + '\n');
    const homeOf = (l) => (l === 'hx' ? home : null);
    row(SID, {});
    writeFileSync(join(wc, 'lane.cc-1'), JSON.stringify({ lane: 'opus', pid: process.pid, provider: 'claude-code', at: '2026-12-01T11:00:00Z' }) + '\n');
    writeFileSync(join(wc, 'lane.broken'), '{not json');
    assert.deepEqual(hermesLiveSessions(wc, homeOf), [{ pid: gw.pid, sessionId: SID, provider: 'hermes', at: Date.parse('2026-12-01T10:00:00Z'), lane: 'hx', row: { lane: 'hx', pid: 4242, provider: 'hermes', at: '2026-12-01T10:00:00Z' } }],
      'the gateway\'s pid, not the row\'s wake.sh; the claude-code row and a broken row are ignored');
    assert.deepEqual(hermesLiveSessions(wc, () => null), [], 'a lane with no hermesHome');
    row('local-ended', { at: '2026-12-01T12:00:00Z' });
    assert.deepEqual(hermesLiveSessions(wc, homeOf), [], 'the newest row is the session, and it has ended');
    row('local-ended', { at: '2026-12-01T09:00:00Z' });
    assert.equal(hermesLiveSessions(wc, homeOf)[0]?.sessionId, SID, 'an older ended row is passed over');
    gw.kill(); await sleep(200);
    assert.deepEqual(hermesLiveSessions(wc, homeOf), [], 'the gateway has exited');
    assert.deepEqual(hermesLiveSessions(join(wc, 'missing'), homeOf), [], 'no registry');
  });

  await check('a resumed session not yet spoken to: ended in the store until its first turn, live while its wake.sh runs', async () => {
    // RAN 12/01 (probe leg3_home): `hermes --resume` leaves ended_at/end_reason (cli_close) set until the first turn
    // (Hermes reopens lazily), so the store alone can't tell a woken window from a closed one with its gateway lingering.
    const home = scratch('rhome'), wc = scratch('rwc'), gw = await stand(GW_ARGS), now = Date.now();
    record(home, { pid: gw.pid, start_time: recordedStart(gw.pid) });
    stateDb(home, [{ id: SID, started: now / 1000 - 3600, ended: now / 1000 - 600, last: now / 1000 - 700 }]);
    const homeOf = () => home;
    const wake = await stand(['/x/nightwatch/machinery/wake.sh', 'hx']);   // a process whose command names wake.sh
    const row = (pid, atMs) => writeFileSync(join(wc, `lane.${SID}`), JSON.stringify({ lane: 'hx', pid, provider: 'hermes', at: new Date(atMs).toISOString() }) + '\n');
    row(wake.pid, Date.now() + 1000);
    assert.equal(hermesLiveSessions(wc, homeOf)[0]?.sessionId, SID, 'the window is open: its wake.sh runs');
    row(wake.pid, Date.now() - 3600_000);
    assert.deepEqual(hermesLiveSessions(wc, homeOf), [], 'a process younger than its row is another one (a recycled pid)');
    const other = await stand(['--some-other-program']);
    row(other.pid, Date.now() + 1000);
    assert.deepEqual(hermesLiveSessions(wc, homeOf), [], 'the row\'s pid runs something else now');
    row(999999, Date.now());
    assert.deepEqual(hermesLiveSessions(wc, homeOf), [], 'the window was closed (cli_close): its wake.sh is gone, the gateway lingering');
    const fake = { commandOf: () => 'sh /x/machinery/wake.sh hx', startedMs: () => 0 };
    assert.equal(rowWakeRuns({ pid: 4242, at: '2026-12-01T00:00:00Z' }, { ...fake, alive: () => true }), true);
    assert.equal(rowWakeRuns({ pid: 4242, at: '2026-12-01T00:00:00Z' }, { ...fake, alive: () => false }), false, 'dead by kill(0), whatever ps last said');
    assert.equal(rowWakeRuns({ pid: 1, at: '2026-12-01T00:00:00Z' }, { ...fake, alive: () => true }), false, 'pid 1 is never a wake.sh of ours');
    assert.equal(rowWakeRuns({ pid: 4242, at: '2026-12-01T00:00:00Z' }, { ...fake, alive: () => true, startedMs: () => null }), false, 'a start ps can\'t read proves nothing (Sonnet\'s H7)');
  });

  await check('the bell plan: drop to a live gateway, skip without one, fail with no hermesHome or no bell plugin to hear it', () => {
    const home = scratch('plan'); mkdirSync(join(home, 'plugins', 'nightwatch-bell'), { recursive: true });
    writeFileSync(join(home, 'plugins', 'nightwatch-bell', '__init__.py'), '');
    assert.deepEqual(hermesBellPlan({ hermesHome: home, gateway: { pid: 5 } }), { act: 'drop' });
    assert.deepEqual(hermesBellPlan({ hermesHome: home, gateway: null }), { act: 'skip', why: 'no live gateway' });
    assert.deepEqual(hermesBellPlan({ hermesHome: null, gateway: { pid: 5 } }), { act: 'fail', why: 'no hermesHome' });
    assert.deepEqual(hermesBellPlan({ hermesHome: scratch('noplugin'), gateway: { pid: 5 } }), { act: 'fail', why: 'no nightwatch-bell plugin in the lane\'s HERMES_HOME' },
      'a note with no plugin to inject it would never be heard, and the log would say it was dropped');
  });

  await check('a bell note lands whole in the spool, under a name the plugin\'s *.txt glob takes, and nothing else', () => {
    const home = scratch('drop');
    const f = dropBellNote({ hermesHome: home, text: 'Sleep bell: fold now.', now: 1234 });
    assert.match(f, new RegExp(`^${join(home, BELL_SPOOL)}/1234-[0-9a-f]{8}-bell\\.txt$`));
    assert.equal(readFileSync(f, 'utf8'), '\nSleep bell: fold now.', 'first line the session key (empty), then the text');
    assert.deepEqual(readdirSync(join(home, BELL_SPOOL)), [f.split('/').pop()], 'no temporary file left behind');
    const twin = dropBellNote({ hermesHome: home, text: 'second bell, same millisecond', now: 1234 });
    assert.notEqual(twin, f, 'two bells in one millisecond are two notes (Sonnet\'s #105 read)');
    assert.equal(readFileSync(f, 'utf8'), '\nSleep bell: fold now.', 'the first is not replaced');
    const k = dropBellNote({ hermesHome: home, text: 'x', sessionKey: 'agent:main:local', now: 1235 });
    assert.equal(readFileSync(k, 'utf8').split('\n')[0], 'agent:main:local');
  });
  // The close (Sonnet's #105 read, blocking): stopping the gateway alone leaves the window's wake.sh waiting on its
  // hermes, so the #98 guard reads the lane ALREADY AWAKE and refuses the next wake. A close ends the window too.
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const standInWake = async (d, sid, { ignoresTerm = false } = {}) => {
    // a stand-in wake.sh: waits on its hermes child (`<bin> --resume <sid>`), then goes on, as the real one does to
    // close its Terminal window. `ignoresTerm`: the child shrugs off SIGTERM, as Hermes's CLI does for up to 60 s
    // (its graceful unwind wedges; its signal-armed exit watchdog fires at 2x HERMES_EXIT_WATCHDOG_S; Sonnet's #105 re-check)
    const marker = join(d, 'went-on'), sh = join(d, 'wake.sh');
    const body = ignoresTerm ? 'process.on(\\"SIGTERM\\", () => {}); setTimeout(() => {}, 120000)' : 'setTimeout(() => {}, 120000)';
    writeFileSync(sh, `"${process.execPath}" -e "${body}" -- /x/hermes --resume ${sid}\necho went-on > "${marker}"\n`);
    const w = spawn('sh', [sh], { stdio: 'ignore' }); procs.push(w);
    await sleep(300);
    return { w, marker, row: { lane: 'lark', pid: w.pid, provider: 'hermes', at: new Date().toISOString() } };
  };
  await check('the window a row holds open: its wake.sh\'s own child running `hermes --resume <this session>`, nothing else', async () => {
    const d = scratch('window');
    const { w, row } = await standInWake(d, SID);
    const win = hermesWindow(row, SID);
    assert.ok(win, 'the stand-in wake.sh\'s hermes child is found');
    assert.equal(win.wakePid, w.pid);
    assert.match(win.command, new RegExp(`--resume ${SID}`));
    assert.equal(hermesWindow(row, 'local-' + 'ef'.repeat(32)), null, 'a child resuming another session is not this window');
    // the --resume match's two boundaries (Sonnet's W4, W6), on fakes: a longer id, and a flag glued to a word
    const fk = (cmd) => ({ alive: () => true, startedMs: () => Date.parse(row.at), childrenOf: () => [9], commandOf: (p) => (p === 9 ? cmd : 'sh /x/wake.sh lark') });
    assert.equal(hermesWindow(row, SID, fk(`/x/hermes --resume ${SID}-x`)), null, 'a child resuming <id>-x is another session (trailing boundary)');
    assert.equal(hermesWindow(row, SID, fk(`/x/hermes x--resume ${SID}`)), null, '`x--resume <id>` is not the flag (leading boundary)');
    assert.ok(hermesWindow(row, SID, fk(`/x/hermes --yolo --resume ${SID} --other`)), 'the flag mid-line, with the id whole, is the window');
    assert.equal(hermesWindow({ ...row, pid: process.pid }, SID), null, 'a row whose pid is not a wake.sh has no window');
    assert.equal(hermesWindow({ ...row, at: '2026-01-01T00:00:00Z' }, SID), null, 'a wake.sh younger than its row is another process (recycled pid)');
  });
  await check('the close ends the window and the gateway, each identified first; the wake.sh goes on past its hermes', async () => {
    const d = scratch('close');
    const { row, marker } = await standInWake(d, SID);
    const win = hermesWindow(row, SID);
    const gw = await stand(GW_ARGS);
    const other = await stand(['/x/hermes', '--resume', 'local-' + 'ef'.repeat(32)]);
    const r = hermesClose({ gatewayPid: gw.pid, row, sessionId: SID });
    assert.equal(r.window?.pid, win.pid, 'the window\'s hermes is named in the answer');
    assert.equal(r.gateway, gw.pid);
    await sleep(600);
    assert.equal(alive(win.pid), false, 'the window\'s hermes is stopped');
    assert.equal(alive(gw.pid), false, 'the gateway is stopped');
    assert.ok(existsSync(marker), 'wake.sh went on past its hermes (the real one then closes its window and its row goes dead)');
    assert.equal(alive(other.pid), true, 'another session\'s hermes is never touched');
  });
  await check('the close never stops what it can\'t identify: a pid that isn\'t a gateway, a row with no window', async () => {
    const d = scratch('noclose');
    const notGw = await stand(['--some', 'other', 'program']);
    const { row } = await standInWake(d, 'local-' + '12'.repeat(32));   // its child resumes another session
    const r = hermesClose({ gatewayPid: notGw.pid, row, sessionId: SID });
    assert.equal(r.gateway, null, 'not a gateway: not stopped');
    assert.equal(r.window, null, 'no window of this session: nothing of it stopped');
    await sleep(300);
    assert.equal(alive(notGw.pid), true);
    assert.equal(alive(hermesWindow(row, 'local-' + '12'.repeat(32)).pid), true, 'the other session\'s window still runs');
    assert.ok(r.notes.length >= 2, 'each thing not stopped is said: ' + JSON.stringify(r.notes));
  });
  await check('a wake.sh child shaped like a gateway is never taken for the window, even naming the session (plant C3)', async () => {
    const row = { lane: 'lark', pid: 4242, provider: 'hermes', at: '2026-12-01T00:00:00Z' };
    const cmds = { 4242: 'sh /x/wake.sh lark', 5000: `/x/python -m hermes_cli.main gateway run --resume ${SID}` };
    const deps = { alive: () => true, startedMs: () => Date.parse(row.at), childrenOf: () => [5000], commandOf: (p) => cmds[p] ?? '' };
    assert.equal(hermesWindow(row, SID, deps), null);
  });
  await check('ending a live session: SIGTERM its pid, or for a hermes session the window and gateway; nothing stopped is an error', () => {
    const killed = [], closed = [];
    const deps = { kill: (p) => killed.push(p), closeHermesSession: (s) => { closed.push(s.sessionId); return s.r; } };
    endSession(11, { provider: 'claude-code', sessionId: 'a' }, deps);
    endSession(12, null, deps);
    assert.deepEqual(killed, [11, 12], 'a claude or unknown session: its pid');
    endSession(13, { provider: 'hermes', sessionId: 'h1', r: { window: { pid: 9 }, gateway: 13, notes: [] } }, deps);
    endSession(14, { provider: 'hermes', sessionId: 'h2', r: { window: null, gateway: 14, notes: ['no window'] } }, deps);
    assert.deepEqual(closed, ['h1', 'h2']);
    assert.deepEqual(killed, [11, 12], 'a hermes session\'s pid is never SIGTERMed bare: hermesClose identifies it');
    assert.throws(() => endSession(15, { provider: 'hermes', sessionId: 'h3', r: { window: null, gateway: null, notes: ['not a gateway now', 'no window'] } }, deps), /not a gateway now; no window/);
  });
  await check('ending a window that shrugs off SIGTERM: a bounded grace, then SIGKILL of the re-identified client', async () => {
    const d = scratch('stubborn');
    const { row, marker } = await standInWake(d, SID, { ignoresTerm: true });
    const win = hermesWindow(row, SID);
    const t0 = Date.now();
    const r = endWindow(win, { graceMs: 800, wakeWaitMs: 1500 });
    assert.equal(r.how, 'kill', JSON.stringify(r));
    assert.ok(Date.now() - t0 < 5000, 'bounded: ' + (Date.now() - t0) + ' ms');
    await sleep(300);
    assert.equal(alive(win.pid), false, 'the client is gone');
    assert.ok(existsSync(marker), 'and its wake.sh went on');
  });
  await check('ending a window that heeds SIGTERM: no SIGKILL', async () => {
    const d = scratch('heeds');
    const { row } = await standInWake(d, SID);
    const r = endWindow(hermesWindow(row, SID), { graceMs: 3000, wakeWaitMs: 1500 });
    assert.equal(r.how, 'term', JSON.stringify(r));
  });
  await check('no SIGKILL to a pid that is no longer the window (its command changed during the grace)', () => {
    const sent = [];
    // endWindow reads the command once, after the grace: by then this pid runs something else
    const deps = { graceMs: 300, wakeWaitMs: 0, kill: (p, sig) => sent.push(sig), alive: () => true,
      commandOf: () => 'something else', childrenOf: () => [77] };
    const r = endWindow({ pid: 77, wakePid: 76, command: 'x --resume y' }, deps);
    assert.deepEqual(sent, ['SIGTERM'], 'only the SIGTERM');
    assert.equal(r.how, 'unidentified');
  });
  await check('endWindow on fakes: a pid no longer the wake.sh\'s child gets no SIGKILL (X2b); one that survives SIGKILL is "stuck" (X4); the wake.sh\'s exit is waited for and reported (X7)', () => {
    const win = { pid: 77, wakePid: 76, command: 'x --resume y' };
    let sent = [];
    let r = endWindow(win, { graceMs: 200, wakeWaitMs: 0, kill: (p, sig) => sent.push(sig), alive: () => true, commandOf: () => 'x --resume y', childrenOf: () => [] });
    assert.deepEqual(sent, ['SIGTERM']); assert.equal(r.how, 'unidentified', 'same command, but no longer the wake.sh\'s child');
    sent = [];
    r = endWindow(win, { graceMs: 200, wakeWaitMs: 0, kill: (p, sig) => sent.push(sig), alive: () => true, commandOf: () => 'x --resume y', childrenOf: () => [77] });
    assert.deepEqual(sent, ['SIGTERM', 'SIGKILL']); assert.equal(r.how, 'stuck', 'alive after SIGKILL');
    const gone = new Set();
    r = endWindow(win, { graceMs: 500, wakeWaitMs: 500, kill: (p) => gone.add(p), alive: (p) => !gone.has(p) && p !== 76, commandOf: () => 'x --resume y', childrenOf: () => [77] });
    assert.equal(r.how, 'term'); assert.equal(r.wakeExited, true, 'the wake.sh exited');
    gone.clear();
    r = endWindow(win, { graceMs: 500, wakeWaitMs: 300, kill: (p) => gone.add(p), alive: (p) => !gone.has(p), commandOf: () => 'x --resume y', childrenOf: () => [77] });
    assert.equal(r.how, 'term'); assert.equal(r.wakeExited, false, 'the wake.sh still running after the wait');
  });
  await check('hermesClose says when the window was not ended (X6)', async () => {
    const d = scratch('x6');
    const { row } = await standInWake(d, SID);
    const gw = await stand(GW_ARGS);
    // the window is found (its real child), then, after a SIGTERM that is never delivered, it is no longer the wake.sh's child
    let calls = 0;
    const realChild = hermesWindow(row, SID).pid;
    const r = hermesClose({ gatewayPid: gw.pid, row, sessionId: SID }, { kill: (p, sig) => { if (sig !== 'SIGTERM' || p === gw.pid) process.kill(p, sig); }, graceMs: 200, wakeWaitMs: 0, childrenOf: () => (calls++ ? [] : [realChild]) });
    assert.equal(r.window?.how, 'unidentified');
    assert.ok(r.notes.some((n) => /was not ended: unidentified/.test(n)), JSON.stringify(r.notes));
  });
  await check('closing a hermes session logs what it ended, from the session\'s own registry row (Sonnet\'s survivor)', async () => {
    const d = scratch('closelog');
    const { row } = await standInWake(d, SID);
    const gw = await stand(GW_ARGS);
    const lines = [];
    const r = closeHermesSession({ pid: gw.pid, sessionId: SID, provider: 'hermes', row }, { log: (l) => lines.push(l), graceMs: 3000, wakeWaitMs: 1500 });
    assert.ok(r.window && r.gateway === gw.pid, JSON.stringify(r));
    assert.match(lines.join('\n'), /ended hermes window pid \d+ \(wake\.sh \d+'s hermes --resume local-ab…; term after/);
    assert.match(lines.join('\n'), new RegExp(`stopped hermes gateway pid ${gw.pid}`));
    const more = [];
    closeHermesSession({ pid: process.pid, sessionId: SID, provider: 'hermes', row: null }, { log: (l) => more.push(l) });
    assert.match(more.join('\n'), /hermes close for local-ab…: no window to end/, 'each thing not stopped is logged (Sonnet\'s N11)');
    assert.match(more.join('\n'), new RegExp(`hermes close for local-ab…: pid ${process.pid} is not a hermes gateway now`));
  });
  await check('a claim older than a few minutes is found (a bell a gateway claimed and never finished; Sonnet\'s #105 ask)', () => {
    const home = scratch('claims'); const spool = join(home, BELL_SPOOL); mkdirSync(spool);
    const now = Date.now();
    writeFileSync(join(spool, '.claimed-4242-1-bell.txt'), 'x'); writeFileSync(join(spool, '.claimed-4243-2-bell.txt'), 'x');
    writeFileSync(join(spool, '3-bell.txt'), 'x');
    for (const other of ['.DS_Store', '.reported-.claimed-1-0-bell.txt']) { writeFileSync(join(spool, other), 'x'); const o = new Date(now - 60 * 60_000); utimesSync(join(spool, other), o, o); }
    const old = new Date(now - 10 * 60_000); utimesSync(join(spool, '.claimed-4242-1-bell.txt'), old, old);
    const got = staleClaims(home, { now, olderMs: 5 * 60_000 });
    assert.deepEqual(got.map((c) => c.name), ['.claimed-4242-1-bell.txt'], 'only the old claim; a fresh claim, a waiting note, another dotfile (A3) and an already-reported claim are not');
    assert.ok(got[0].ageMs >= 10 * 60_000 - 2000);
    assert.deepEqual(staleClaims(scratch('noclaims')), [], 'no spool: none');
  });
  await check('live hermes sessions carry their registry row, so a close can find the window', async () => {
    const home = scratch('rowcarry'); const wc = scratch('rowcarry-wc');
    const gw = await stand(GW_ARGS);
    record(home, { pid: gw.pid, start_time: recordedStart(gw.pid) });
    stateDb(home, [{ id: SID, started: Date.now() / 1000 - 60, last: Date.now() / 1000 }]);
    const reg = { lane: 'lark', pid: 4242, provider: 'hermes', at: new Date().toISOString() };
    writeFileSync(join(wc, `lane.${SID}`), JSON.stringify(reg));
    const [s] = hermesLiveSessions(wc, () => home);
    assert.deepEqual(s.row, reg);
  });
} finally {
  for (const p of procs) { try { p.kill(); } catch {} }
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
