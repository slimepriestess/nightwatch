// A Hermes lane's wake (anima_dev/nightwatch_hermes_lane_plan.md, leg 2): the REAL wake.sh against a scratch hub
// whose lane is provider:hermes, with a stub `hermes` (lanes.<lane>.hermesBin) that answers `config get` from a values
// file, logs `sessions refresh-prompts`, and records the launch's argv and HERMES_HOME. No Hermes runs; nothing is
// spent. Run: node machinery/hermes-lane-wake-test.mjs   (exit 0 = all pass)
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MACHINERY = dirname(fileURLToPath(import.meta.url));
const SID = 'local-0123456789abcdef';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}
// Ra's rulings, as `hermes config get` reports them when they hold (probe P7; plan leg 2).
const GOOD = {
  'auth.adopt_external_logins': 'false', 'nous.guest': 'false', 'compression.enabled': 'false',
  'curator.enabled': 'false', 'auxiliary.background_review.enabled': 'false', 'model.provider': 'openrouter',
  'memory.memory_enabled': 'false', 'memory.user_profile_enabled': 'false',   // memory off (Selvage's #107 read: was YAML-only)
  'context_file_max_chars': '100000',
};

function hub({ receipt = { sessionId: SID }, lane = {}, cfg = GOOD } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nw-hermes-wake-'));
  for (const d of ['wakecycle', 'ladder', 'bin', 'hermes-home']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'hermes.cfg'), Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  const stub = join(root, 'bin', 'hermes-stub');
  writeFileSync(stub, `#!/bin/sh
if [ "$1 $2" = "config get" ]; then v=$(grep "^$3=" "${join(root, 'hermes.cfg')}" | cut -d= -f2-); [ -n "$v" ] && echo "$v" || echo "Config key not set: $3"; exit 0; fi
if [ "$1 $2" = "sessions refresh-prompts" ]; then printf '%s\\n' "$*" >> "${join(root, 'hermes.calls')}"; exit 0; fi
printf 'launch\\n' >> "${join(root, 'hermes.calls')}"
printf '%s' "$PPID" > "${join(root, 'hermes.ppid')}"
[ -f "${join(root, 'wakecycle')}/lane.$2" ] && printf 'yes' > "${join(root, 'registered-at-launch')}"
printf '%s\\n' "$@" > "${join(root, 'hermes.argv')}"
printf '%s' "\${HERMES_HOME-unset}" > "${join(root, 'hermes.home')}"
exit 0
`);
  chmodSync(stub, 0o755);
  const claude = join(root, 'bin', 'claude-stub');
  writeFileSync(claude, `#!/bin/sh\ntouch "${join(root, 'claude-ran')}"\nexit 0\n`);
  chmodSync(claude, 0o755);
  writeFileSync(join(root, 'checkpoint.md'), '# checkpoint\nThe CHECKPOINT word is SPRUCE.\n');
  writeFileSync(join(root, 'nightwatch.config.json'), JSON.stringify({
    weftRoot: root, defaultLane: 'main',
    lanes: { main: { targetTokens: 250000, provider: 'hermes', hermesHome: join(root, 'hermes-home'), hermesBin: stub, ...lane } },
    paths: { workdir: root, machinery: MACHINERY, claudeBin: claude },
  }));
  writeFileSync(join(root, 'wakecycle', 'next-wake.main.json'), JSON.stringify({ lane: 'main', checkpoint: join(root, 'checkpoint.md'), ...receipt }));
  return root;
}
function wake(root, extra = {}) {
  const e = { ...process.env, WEFT_CONFIG: join(root, 'nightwatch.config.json'), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ...extra };
  for (const k of ['NIGHTWATCH_CONFIG', 'NIGHTWATCH_LANE', 'WEFT_LANE', 'NIGHTWATCH_NODE', 'HERMES_HOME']) delete e[k];
  return spawnSync('sh', [join(MACHINERY, 'wake.sh'), 'main'], { env: e, encoding: 'utf8', timeout: 30000 });
}
const read = (root, f) => { try { return readFileSync(join(root, f), 'utf8'); } catch { return null; } };
const log = (root) => read(root, 'nightshift.log') ?? '';
const roots = [];
const mk = (o) => { const r = hub(o); roots.push(r); return r; };

try {
  check('a hermes lane wakes: its head in SOUL.md, the prompt refreshed, then `hermes --resume <tail>` in its HERMES_HOME', () => {
    const r = mk();
    const res = wake(r);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.doesNotMatch(log(r), /WAKE REFUSED/);
    const head = read(r, 'wakecycle/last-head.main');
    assert.ok(head && head.includes('SPRUCE'), 'the saved head carries the checkpoint');
    assert.equal(read(r, 'hermes-home/SOUL.md'), head, 'SOUL.md holds exactly the wake\'s head');
    assert.deepEqual(read(r, 'hermes.calls').trim().split('\n'), [`sessions refresh-prompts --session ${SID}`, 'launch'], 'refresh before launch');
    assert.deepEqual(read(r, 'hermes.argv').trim().split('\n'), ['--resume', SID], 'exactly --resume <tail>: no creation overrides (Hermes refuses them on a resume)');
    assert.equal(read(r, 'hermes.home'), join(r, 'hermes-home'));
    assert.equal(existsSync(join(r, 'claude-ran')), false, 'never claude');
  });
  check('the wake registers the session (lane.<id>, its own pid) BEFORE launching, so the nightshift can confirm it', () => {
    const r = mk();
    const res = wake(r);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const entry = JSON.parse(read(r, `wakecycle/lane.${SID}`) ?? 'null');
    assert.ok(entry, 'a registry entry for the resumed session');
    assert.equal(entry.lane, 'main'); assert.equal(entry.provider, 'hermes');
    assert.equal(String(entry.pid), read(r, 'hermes.ppid'), 'the pid is the process hermes runs under (wake.sh waits on it)');
    assert.equal(read(r, 'registered-at-launch'), 'yes');
  });
  check('a first wake of a hermes lane is refused until Add agent can create it (no id to register: the nightshift would relaunch it)', () => {
    const r = mk({ receipt: { firstWake: true } });
    writeFileSync(join(r, 'hermes-home', 'SOUL.md'), 'yesterday\n');
    const res = wake(r);
    assert.equal(res.status, 7, res.stdout + res.stderr);
    assert.match(log(r), /WAKE REFUSED for main: .*first wake/);
    assert.equal(read(r, 'hermes.calls'), null);
    assert.equal(read(r, 'hermes-home/SOUL.md'), 'yesterday\n');
  });
  check('a lane written with ~/ paths wakes: the bin and the home are both the person\'s (Sonnet\'s #108 find)', () => {
    const r = mk({ lane: { hermesHome: '~/hermes-home', hermesBin: '~/bin/hermes-stub' } });
    const res = wake(r, { HOME: r });
    assert.equal(res.status, 0, res.stdout + res.stderr + log(r));
    assert.match(read(r, 'hermes.calls') ?? '', /launch/);
    assert.equal(read(r, 'hermes.home'), join(r, 'hermes-home'));
    assert.match(read(r, join('hermes-home', 'SOUL.md')) ?? '', /SPRUCE/);
  });
  check('a hermes lane without hermesHome and hermesBin is refused, nothing launched', () => {
    const r = mk({ lane: { hermesHome: undefined, hermesBin: undefined } });
    const res = wake(r);
    assert.equal(res.status, 7, res.stdout + res.stderr);
    assert.match(log(r), /hermes lane with no lanes\.main\.hermesHome or hermesBin/);
    assert.equal(read(r, 'hermes.calls'), null);
  });
  for (const [key, bad] of [['auth.adopt_external_logins', 'true'], ['nous.guest', 'true'], ['compression.enabled', 'true'],
    ['curator.enabled', 'true'], ['auxiliary.background_review.enabled', 'true'], ['model.provider', null], ['model.provider', 'nous'],
    ['memory.memory_enabled', 'true'], ['memory.memory_enabled', null], ['memory.user_profile_enabled', 'true']]) {
    check(`a ruling not in effect (${key} = ${bad ?? 'unset'}) refuses the wake, naming it, before SOUL.md is touched`, () => {
      const cfg = { ...GOOD }; if (bad === null) delete cfg[key]; else cfg[key] = bad;
      const r = mk({ cfg });
      writeFileSync(join(r, 'hermes-home', 'SOUL.md'), 'yesterday\n');
      const res = wake(r);
      assert.equal(res.status, 7, res.stdout + res.stderr);
      assert.match(log(r), new RegExp(`WAKE REFUSED for main: .*${key.replace(/\./g, '\\.')}`));
      assert.equal(read(r, `wakecycle/lane.${SID}`), null, 'a refused wake registers nothing');
      assert.doesNotMatch(read(r, 'hermes.calls') ?? '', /launch|refresh/);
      assert.equal(read(r, 'hermes-home/SOUL.md'), 'yesterday\n');
    });
  }
  check('already awake: a live `hermes --resume <tail>` refuses a second wake (exit 5), nothing written or launched', () => {
    const r = mk();
    writeFileSync(join(r, 'hermes-home', 'SOUL.md'), 'yesterday\n');
    const p = spawn('sleep', ['30'], { argv0: `/x/venv/bin/hermes --resume ${SID}`, stdio: 'ignore' });
    try {
      const res = wake(r);
      assert.equal(res.status, 5, res.stdout + res.stderr);
      assert.match(res.stdout, /ALREADY AWAKE: a live hermes process already resumes this receipt/);
      assert.doesNotMatch(read(r, 'hermes.calls') ?? '', /launch|refresh/);
      assert.equal(read(r, 'hermes-home/SOUL.md'), 'yesterday\n');
    } finally { p.kill(); }
  });
  check('a head longer than context_file_max_chars refuses the wake before SOUL.md is touched (P3: it would be cut in its middle)', () => {
    const r = mk({ cfg: { ...GOOD, context_file_max_chars: '40' } });
    writeFileSync(join(r, 'hermes-home', 'SOUL.md'), 'yesterday\n');
    const res = wake(r);
    assert.equal(res.status, 7, res.stdout + res.stderr);
    assert.match(log(r), /WAKE REFUSED for main: .*context_file_max_chars/);
    assert.equal(read(r, 'hermes-home/SOUL.md'), 'yesterday\n');
    assert.doesNotMatch(read(r, 'hermes.calls') ?? '', /launch|refresh/);
  });
  check('an unset or unreadable context_file_max_chars refuses the wake', () => {
    const cfg = { ...GOOD }; delete cfg.context_file_max_chars;
    const r = mk({ cfg });
    const res = wake(r);
    assert.equal(res.status, 7, res.stdout + res.stderr);
    assert.match(log(r), /context_file_max_chars/);
  });
  check('a wake whose registry entry can\'t be written fails (exit 7) without launching: an unconfirmable wake would be relaunched', () => {
    const r = mk();
    chmodSync(join(r, 'wakecycle'), 0o555);
    try {
      const res = wake(r);
      assert.equal(res.status, 7, res.stdout + res.stderr);
      assert.match(log(r), /WAKE FAILED for main: couldn't register/);
      assert.doesNotMatch(read(r, 'hermes.calls') ?? '', /launch/);
    } finally { chmodSync(join(r, 'wakecycle'), 0o755); }
  });
  check('already awake: a registered live hermes wake for the lane (its wake.sh, still waiting) refuses a second wake (exit 5)', () => {
    const r = mk();
    const p = spawn('sleep', ['30'], { argv0: `sh /x/machinery/wake.sh main`, stdio: 'ignore' });
    writeFileSync(join(r, 'wakecycle', 'lane.local-older'), JSON.stringify({ lane: 'main', pid: p.pid, provider: 'hermes' }));
    try {
      const res = wake(r);
      assert.equal(res.status, 5, res.stdout + res.stderr);
      assert.match(res.stdout, /ALREADY AWAKE: lane main has a live registered session/);
      assert.equal(read(r, 'hermes.calls'), null);
    } finally { p.kill(); }
  });
} finally {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
