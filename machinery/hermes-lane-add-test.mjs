#!/usr/bin/env node
// Add agent for a hermes lane (hermes lane leg 4): nightwatch.mjs lane-add with lane.provider "hermes" on a scratch hub,
// activation off (no Terminal window), against a fake `hermes` that answers `config get` from the config.yaml it was
// given (so a ruling missing from the config reads back wrong, as real Hermes's default would) and `sessions import`
// as Hermes prints it. The real Hermes ran the same steps in the probe sandbox (RAN 12/02). Nothing here touches a real
// hub or a real HERMES_HOME, and no model is called.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hermesConfigYaml, parseImportedId, seedTranscript, foldTargetFor, modelWindow, modelListing, HERMES_RULINGS } from './hermescreate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const check = async (name, fn) => { try { await fn(); pass++; console.log(`  ✓ ${name}`); } catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.message}`); } };
const scratch = mkdtempSync(join(tmpdir(), 'nw-hermes-add-'));
const spec = (o) => { const p = join(scratch, `${Math.random().toString(36).slice(2)}.json`); writeFileSync(p, JSON.stringify(o)); return p; };
const models = join(scratch, 'models.json');
writeFileSync(models, JSON.stringify({ data: [{ id: 'deepseek/deepseek-v4.1-flash-1017', context_length: 163840 }, { id: 'big/one', context_length: 2000000 }] }));
const env = (cfg) => { const e = { ...process.env, WEFT_NW_NO_ACTIVATE: '1', WEFT_NW_MODEL_LIST: models }; delete e.WEFT_CONFIG; delete e.NIGHTWATCH_CONFIG; if (cfg) e.WEFT_CONFIG = cfg; return e; };
const nw = (verb, specPath, cfg) => execFileSync(process.execPath, [join(HERE, 'nightwatch.mjs'), verb, specPath], { encoding: 'utf8', env: env(cfg) });
const dies = (verb, specPath, cfg) => { try { nw(verb, specPath, cfg); return null; } catch (e) { return String(e.stderr ?? ''); } };

// the fake hermes: `config get a.b.c` walks $HERMES_HOME/config.yaml's indentation (enough for the file Add agent
// writes); `sessions import --from claude <file>` logs and prints Hermes's line; everything is logged
const fake = join(scratch, 'fake-hermes');
writeFileSync(fake, `#!/bin/sh
printf '%s\\n' "$*" >> "$HERMES_HOME/fakehermes.log"
if [ "$1 $2" = "config get" ]; then
  [ -f "$HERMES_HOME/.misread" ] && [ "$3" = "compression.enabled" ] && { echo true; exit 0; }
  exec python3 -I -c 'import sys
path = sys.argv[1].split("."); stack = []; out = ""
for line in open(sys.argv[2]):
    if not line.strip() or line.lstrip().startswith("#") or line.lstrip().startswith("-"): continue
    ind = (len(line) - len(line.lstrip())) // 2; k, _, v = line.strip().partition(":")
    stack = stack[:ind] + [k]
    if stack == path: out = v.strip().strip("\\"")
print(out)' "$3" "$HERMES_HOME/config.yaml"
fi
env | sort > "$HERMES_HOME/fakehermes.env"
[ "$1 $2" = "sessions rename" ] && [ -f "$HERMES_HOME/.renamefail" ] && { echo "rename broke" >&2; exit 1; }
if [ "$1 $2" = "sessions import" ]; then [ -f "$HERMES_HOME/.importfail" ] && { echo "boom" >&2; exit 1; }; [ -f "$HERMES_HOME/.importsilent" ] && exit 0; echo "✓ Imported Claude Code session as 20261202_120000_ab12cd"; echo "  Continue it with:  hermes --resume 20261202_120000_ab12cd"; fi
exit 0
`);
chmodSync(fake, 0o755);

try {
  const hub = join(scratch, 'hub');
  const cfgPath = join(hub, 'nightwatch.config.json');
  nw('apply', spec({ op: 'init', hub, lane: { id: 'alpha', model: 'claude-fable-5', firstSession: { kind: 'fresh' } }, persona: { about: 'a scratch persona for the hermes lane-add test', person: 'Tester' } }));
  const cfg = () => JSON.parse(readFileSync(cfgPath, 'utf8'));
  const lark = { op: 'lane-add', lane: { id: 'lark', model: 'deepseek/deepseek-v4.1-flash-1017', provider: 'hermes', hermesBin: fake, telemetry: false, targetTokens: 100000, firstSession: { kind: 'fresh' } } };

  await check('the plan names the hermes home, the config check, the first session made by import, and a Hermes first wake that leaves the key to the person', () => {
    const steps = JSON.parse(nw('plan', spec(lark), cfgPath)).steps;
    const say = steps.map((s) => `${s.verb} ${s.what}`);
    for (const want of ["Make the agent's own Hermes home", 'Check that Hermes reads the config', 'Make their first session']) assert.ok(say.includes(want), say.join(' | '));
    const open = steps.find((s) => s.verb === 'Open');
    assert.match(open.what, /running Hermes \(deepseek\/deepseek-v4\.1-flash-1017\)/);
    assert.match(open.detail, /OpenRouter key .*the key is yours/);
    const claim = say.findIndex((x) => x.startsWith('Add agent'));
    for (const want of ["Make the agent's own Hermes home", 'Check that Hermes reads the config', 'Make their first session']) assert.ok(say.indexOf(want) < claim, `${want} before the claim`);
    assert.match(steps.find((s) => s.what === "the agent's own Hermes home").detail, /telemetry off, as answered/);
    assert.equal(cfg().lanes.lark, undefined, 'plan writes nothing');
  });

  // Where Add agent looks for Hermes: the lane's hermesBin, the hub's paths.hermesBin, the one beside node, the documented
  // install (~/.local/hermes/venv/bin/hermes), then PATH. None there: refused at the plan, saying how to install it,
  // before anything is made (it failed late before: a raw ENOENT at the read-back, an inert home left).
  const planIn = (homeDir, lane) => execFileSync(process.execPath, [join(HERE, 'nightwatch.mjs'), 'plan', spec({ ...lark, lane })], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...env(cfgPath), HOME: homeDir, PATH: '/usr/bin:/bin' } });
  const diesIn = (homeDir, lane) => { try { planIn(homeDir, lane); return null; } catch (e) { return String(e.stderr ?? ''); } };
  const { hermesBin: _given, ...unbinned } = lark.lane;
  await check('no Hermes anywhere: refused at the plan, saying how to install it, and nothing is made', () => {
    const bare = join(scratch, 'home-bare'); mkdirSync(bare, { recursive: true });
    const err = diesIn(bare, { ...unbinned, id: 'nobin' });
    assert.match(err ?? '', /Hermes isn't installed/);
    assert.match(err ?? '', /~\/\.local\/hermes/);
    assert.match(err ?? '', /docs\/SETUP\.md/);
    assert.equal(existsSync(join(hub, 'hermes', 'nobin')), false);
    assert.equal(cfg().lanes.nobin, undefined);
  });
  await check('a Hermes at the documented install (~/.local/hermes/venv/bin/hermes) is found with no hermesBin set', () => {
    const h2 = join(scratch, 'home-installed'); const bin = join(h2, '.local', 'hermes', 'venv', 'bin', 'hermes');
    mkdirSync(dirname(bin), { recursive: true }); copyFileSync(fake, bin); chmodSync(bin, 0o755);
    const steps = JSON.parse(planIn(h2, { ...unbinned, id: 'found' })).steps;
    assert.match(steps.find((x) => x.what === 'that Hermes reads the config').detail, new RegExp(`asks ${bin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} for each ruling`));
  });
  await check('Hermes\'s own installer\'s launcher (~/.local/bin/hermes) is found too, though the app\'s PATH lacks it', () => {
    const h3 = join(scratch, 'home-official'); const bin = join(h3, '.local', 'bin', 'hermes');
    mkdirSync(dirname(bin), { recursive: true }); copyFileSync(fake, bin); chmodSync(bin, 0o755);
    const steps = JSON.parse(planIn(h3, { ...unbinned, id: 'official' })).steps;
    assert.ok(steps.find((x) => x.what === 'that Hermes reads the config').detail.includes(`asks ${bin} for each ruling`));
  });
  await check('a file that is not executable is not Hermes: passed over, and with nothing else, refused before anything is made (Sonnet\'s #111 find)', () => {
    const h4 = join(scratch, 'home-noexec'); const bin = join(h4, '.local', 'bin', 'hermes');
    mkdirSync(dirname(bin), { recursive: true }); copyFileSync(fake, bin); chmodSync(bin, 0o644);
    const err = diesIn(h4, { ...unbinned, id: 'noexec' });
    assert.match(err ?? '', /Hermes isn't installed/);
    assert.equal(existsSync(join(hub, 'hermes', 'noexec')), false);
    const named = diesIn(h4, { ...lark.lane, id: 'noexec2', hermesBin: bin });
    assert.match(named ?? '', /isn't executable/);
  });
  await check('the documented install wins over ~/.local/bin when both are there (the order SETUP states)', () => {
    const h5 = join(scratch, 'home-both');
    const pinned = join(h5, '.local', 'hermes', 'venv', 'bin', 'hermes'); const official = join(h5, '.local', 'bin', 'hermes');
    for (const b of [pinned, official]) { mkdirSync(dirname(b), { recursive: true }); copyFileSync(fake, b); chmodSync(b, 0o755); }
    const steps = JSON.parse(planIn(h5, { ...unbinned, id: 'both' })).steps;
    assert.ok(steps.find((x) => x.what === 'that Hermes reads the config').detail.includes(`asks ${pinned} for each ruling`));
  });
  await check('the hub\'s paths.hermesBin is used when the agent names none, and a missing one is refused as the hub\'s', () => {
    const hubBin = join(scratch, 'hub-bin', 'hermes'); mkdirSync(dirname(hubBin), { recursive: true }); copyFileSync(fake, hubBin); chmodSync(hubBin, 0o755);
    const withHub = (binPath) => { const f = join(scratch, `cfg-hubbin-${Math.random().toString(36).slice(2)}.json`); const c = cfg(); c.paths = { ...(c.paths ?? {}), hermesBin: binPath }; writeFileSync(f, JSON.stringify(c)); return f; };
    const run = (cfgFile) => execFileSync(process.execPath, [join(HERE, 'nightwatch.mjs'), 'plan', spec({ ...lark, lane: { ...unbinned, id: 'hubbin' } })], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...env(cfgFile), HOME: join(scratch, 'home-bare'), PATH: '/usr/bin:/bin' } });
    const steps = JSON.parse(run(withHub(hubBin))).steps;
    assert.ok(steps.find((x) => x.what === 'that Hermes reads the config').detail.includes(`asks ${hubBin} for each ruling`));
    let err = ''; try { run(withHub('/nowhere/hub-hermes')); } catch (e) { err = String(e.stderr ?? ''); }
    assert.match(err, /\/nowhere\/hub-hermes \(the hub's paths\.hermesBin\) doesn't exist/);
  });
  await check('a named ~/ hermesBin is the person\'s home, and a hermes on PATH is the last place looked (Sonnet\'s #111 I2, I8)', () => {
    const h6 = join(scratch, 'home-named'); const named = join(h6, 'tools', 'hermes');
    mkdirSync(dirname(named), { recursive: true }); copyFileSync(fake, named); chmodSync(named, 0o755);
    const steps = JSON.parse(planIn(h6, { ...lark.lane, id: 'named', hermesBin: '~/tools/hermes' })).steps;
    assert.ok(steps.find((x) => x.what === 'that Hermes reads the config').detail.includes(`asks ${named} for each ruling`));
    const pathDir = join(scratch, 'pathbin'); mkdirSync(pathDir, { recursive: true }); copyFileSync(fake, join(pathDir, 'hermes')); chmodSync(join(pathDir, 'hermes'), 0o755);
    const out = execFileSync(process.execPath, [join(HERE, 'nightwatch.mjs'), 'plan', spec({ ...lark, lane: { ...unbinned, id: 'onpath' } })], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...env(cfgPath), HOME: join(scratch, 'home-bare'), PATH: `${pathDir}:/usr/bin:/bin` } });
    assert.ok(JSON.parse(out).steps.find((x) => x.what === 'that Hermes reads the config').detail.includes(`asks ${join(pathDir, 'hermes')} for each ruling`));
  });
  await check('a hermesBin that names nothing is refused at the plan, naming it (not quietly looked for elsewhere)', () => {
    const err = diesIn(join(scratch, 'home-bare'), { ...lark.lane, id: 'badbin', hermesBin: '/nowhere/hermes' });
    assert.match(err ?? '', /\/nowhere\/hermes/);
    assert.match(err ?? '', /doesn't exist/);
  });

  nw('apply', spec(lark), cfgPath);
  const home = join(hub, 'hermes', 'lark');
  await check('apply claims a hermes lane with its own home and the hermes it runs, named in the config', () => {
    const l = cfg().lanes.lark;
    assert.deepEqual([l.provider, l.hermesHome, l.hermesBin, l.model, l.targetTokens], ['hermes', home, fake, 'deepseek/deepseek-v4.1-flash-1017', 100000]);
  });
  await check('the home is private and holds the rulings, the telemetry answer and the bell plugin, enabled with injection', () => {
    assert.equal(statSync(home).mode & 0o777, 0o700);
    assert.equal(readFileSync(join(home, 'config.yaml'), 'utf8'), hermesConfigYaml({ model: 'deepseek/deepseek-v4.1-flash-1017', telemetry: false }));
    assert.match(readFileSync(join(home, 'config.yaml'), 'utf8'), /shared_metrics:\n {4}enabled: false\n {4}send: false/);
    assert.equal(readFileSync(join(home, 'plugins', 'nightwatch-bell', '__init__.py'), 'utf8'), readFileSync(join(HERE, 'providers', 'hermes-plugin', 'nightwatch-bell', '__init__.py'), 'utf8'));
  });
  await check('Hermes was asked to read every ruling back, and the first session was imported from the seed', () => {
    const log = readFileSync(join(home, 'fakehermes.log'), 'utf8');
    for (const [k] of HERMES_RULINGS) assert.ok(log.includes(`config get ${k}`), k);
    assert.match(log, new RegExp(`sessions import --from claude ${join(home, 'nightwatch-first-session.jsonl')}\nsessions rename 20261202_120000_ab12cd lark \\(Nightwatch\\)\ngateway stop`), 'then titled as the lane\'s (not "Imported from Claude Code: …"), and the gateway the import started is stopped (RAN 12/02: `sessions import` starts one; it would idle 10 min)');
    const env = readFileSync(join(home, 'fakehermes.env'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('=')[0]);
    assert.ok(!env.includes('WEFT_NW_NO_ACTIVATE') && !env.includes('WEFT_CONFIG'), 'hermes is not handed nightwatch\'s own environment: ' + env.join(','));
    assert.ok(env.includes('HERMES_HOME') && env.includes('PATH') && env.includes('HOME'));
  });
  await check('the checkpoint section tells a hermes agent its bells come through the plugin, with no watcher to arm (the 12/02 real-window first wake reasoned about one)', () => {
    const cp = readFileSync(join(hub, 'checkpoint.md'), 'utf8');
    const section = cp.slice(cp.indexOf('## lark lane'));
    assert.match(section, /You run on Hermes: your bells arrive in your session through the nightwatch-bell plugin, so there is no watcher for you to arm/);
    assert.doesNotMatch(cp.slice(cp.indexOf('## alpha lane'), cp.indexOf('## lark lane')), /You run on Hermes/, 'a Claude Code lane\'s note is unchanged');
  });
  await check('the receipt names that first session, so the first wake is a resume (created, not firstWake)', () => {
    const r = JSON.parse(readFileSync(join(hub, 'wakecycle', 'next-wake.lark.json'), 'utf8'));
    assert.deepEqual([r.lane, r.sessionId, r.created, r.firstWake], ['lark', '20261202_120000_ab12cd', true, undefined]);
  });

  await check('a ruling Hermes reads back wrong stops Add agent before the claim: no lane, no receipt, no session made', () => {
    const h3 = join(scratch, 'h3'); mkdirSync(h3, { recursive: true }); writeFileSync(join(h3, '.misread'), '');
    const err = dies('apply', spec({ op: 'lane-add', lane: { ...lark.lane, id: 'misread', hermesHome: h3 } }), cfgPath);
    assert.match(err ?? '', /Hermes reads compression\.enabled as true, not false/);
    assert.equal(cfg().lanes.misread, undefined);
    assert.ok(!existsSync(join(hub, 'wakecycle', 'next-wake.misread.json')));
    assert.doesNotMatch(readFileSync(join(h3, 'fakehermes.log'), 'utf8'), /sessions import/, 'checked before the session is made');
  });
  await check('a home already holding another config is refused before the claim: nothing changed, no lane', () => {
    const busy = join(scratch, 'busy');
    mkdirSync(busy, { recursive: true }); writeFileSync(join(busy, 'config.yaml'), 'compression:\n  enabled: true\n');
    const err = dies('apply', spec({ op: 'lane-add', lane: { ...lark.lane, id: 'busy', hermesHome: busy } }), cfgPath);
    assert.match(err ?? '', /already there with another config/);
    assert.equal(cfg().lanes.busy, undefined);
    assert.ok(!existsSync(join(hub, 'wakecycle', 'next-wake.busy.json')));
  });
  await check('an import that names no session stops Add agent before the claim (N7)', () => {
    const h4 = join(scratch, 'h4'); mkdirSync(h4, { recursive: true }); writeFileSync(join(h4, '.importsilent'), '');
    const err = dies('apply', spec({ op: 'lane-add', lane: { ...lark.lane, id: 'silent', hermesHome: h4 } }), cfgPath);
    assert.match(err ?? '', /hermes sessions import named no session/);
    assert.equal(cfg().lanes.silent, undefined);
  });
  await check('a rename that fails is cosmetic: Add agent still claims the lane, its session named (M8)', () => {
    const h5 = join(scratch, 'h5'); mkdirSync(h5, { recursive: true }); writeFileSync(join(h5, '.renamefail'), '');
    nw('apply', spec({ op: 'lane-add', lane: { ...lark.lane, id: 'plain', hermesHome: h5 } }), cfgPath);
    assert.equal(cfg().lanes.plain?.provider, 'hermes');
    assert.equal(JSON.parse(readFileSync(join(hub, 'wakecycle', 'next-wake.plain.json'), 'utf8')).sessionId, '20261202_120000_ab12cd');
  });
  await check('an import that fails stops Add agent before the claim', () => {
    const h2 = join(scratch, 'h2'); mkdirSync(h2, { recursive: true }); writeFileSync(join(h2, '.importfail'), '');
    const err = dies('apply', spec({ op: 'lane-add', lane: { ...lark.lane, id: 'wren', hermesHome: h2 } }), cfgPath);
    assert.match(err ?? '', /hermes sessions import failed: boom/);
    assert.equal(cfg().lanes.wren, undefined);
  });
  await check('refused up front: no telemetry answer, a bad model id, adopting, or a hermes persona at init', () => {
    const { telemetry, ...noTel } = lark.lane;
    assert.match(dies('plan', spec({ op: 'lane-add', lane: { ...noTel, id: 'a1' } }), cfgPath) ?? '', /lane\.telemetry must be true or false: Hermes asks whether to share usage metrics with Nous Research/);
    assert.match(dies('plan', spec({ op: 'lane-add', lane: { ...lark.lane, id: 'a3', model: 'not a model id' } }), cfgPath) ?? '', /lane\.model must be an OpenRouter model id/);
    assert.match(dies('plan', spec({ op: 'lane-add', lane: { ...lark.lane, id: 'a4', firstSession: { kind: 'adopt', sessionId: 'x' } } }), cfgPath) ?? '', /starts from its own first session/);
    assert.match(dies('plan', spec({ op: 'init', hub: join(scratch, 'hub2'), lane: { ...lark.lane, id: 'main' }, persona: { about: 'x', person: 'y' } })) ?? '', /added to a hub that exists/);
  });

  await check('no fold target given: it comes from the model\'s window, and the plan says so', () => {
    const { targetTokens, ...auto } = lark.lane;
    const said = (m) => JSON.parse(nw('plan', spec({ op: 'lane-add', lane: { ...auto, id: 'auto', model: m } }), cfgPath)).steps.find((x) => x.verb === 'Add').detail;
    assert.match(said('deepseek/deepseek-v4.1-flash-1017'), /, 82k \(half of the model's 163,840-token window, at most 250k\)/);
    assert.match(said('big/one'), /, 250k \(half of the model's 2,000,000-token window, at most 250k\)/);
    assert.match(dies('plan', spec({ op: 'lane-add', lane: { ...auto, id: 'auto', model: 'deepseek/deepseek-v4.1-flsh-1017' } }), cfgPath) ?? '', /deepseek\/deepseek-v4\.1-flsh-1017 isn't on OpenRouter's model list/, 'a typo is refused, not given 32k');
    assert.match(dies('plan', spec({ op: 'lane-add', lane: { ...lark.lane, id: 'auto', model: 'deepseek/deepseek-v4.1-flsh-1017' } }), cfgPath) ?? '', /isn't on OpenRouter's model list/, 'with a target typed too');
    const offline = (m) => JSON.parse(execFileSync(process.execPath, [join(HERE, 'nightwatch.mjs'), 'plan', spec({ op: 'lane-add', lane: { ...auto, id: 'auto', model: m } })], { encoding: 'utf8', env: { ...env(cfgPath), WEFT_NW_MODEL_LIST: join(scratch, 'no-such-list.json') } })).steps.find((x) => x.verb === 'Add').detail;
    assert.match(offline('unknown/model'), /, 32k \(the model's window is unknown: half of Hermes's 64k floor\)/, 'the list unreachable: unknown, not refused');
    // a variant suffix OpenRouter takes at request time (":nitro" and the like) isn't on the list itself: its model is
    // (Sonnet's #107 question); a typo before the colon is still a typo
    assert.match(said('deepseek/deepseek-v4.1-flash-1017:nitro'), /, 82k \(half of the model's 163,840-token window, at most 250k\)/);
    assert.match(dies('plan', spec({ op: 'lane-add', lane: { ...auto, id: 'auto', model: 'deepseek/deepseek-v4.1-flsh-1017:nitro' } }), cfgPath) ?? '', /isn't on OpenRouter's model list/);
    nw('apply', spec({ op: 'lane-add', lane: { ...auto, id: 'auto' } }), cfgPath);
    assert.equal(cfg().lanes.auto.targetTokens, 81920);
  });
  await check('the rulings read back are these, literally, and wake.sh reads back the same pairs (Selvage\'s #107 read)', () => {
    const want = [['auth.adopt_external_logins', 'false'], ['nous.guest', 'false'], ['compression.enabled', 'false'], ['curator.enabled', 'false'],
      ['auxiliary.background_review.enabled', 'false'], ['model.provider', 'openrouter'], ['memory.memory_enabled', 'false'], ['memory.user_profile_enabled', 'false']];
    assert.deepEqual(HERMES_RULINGS, want);
    const line = readFileSync(join(HERE, 'wake.sh'), 'utf8').match(/for RULING in ([^;]+);/s)?.[1] ?? '';
    const wakeSh = line.replace(/\\\n/g, ' ').trim().split(/\s+/).map((r) => r.split('='));
    assert.deepEqual(wakeSh.map((r) => r.join('=')).sort(), want.map((r) => r.join('=')).sort(), 'wake.sh\'s for RULING line: ' + line);
  });
  await check('a home that already exists wider than 0700 is tightened (it will hold the person\'s key)', () => {
    const wide = join(scratch, 'wide'); mkdirSync(wide, { recursive: true, mode: 0o755 });
    nw('apply', spec({ op: 'lane-add', lane: { ...lark.lane, id: 'wide', hermesHome: wide } }), cfgPath);
    assert.equal(statSync(wide).mode & 0o777, 0o700);
  });
  await check('the config template carries every ruling wake.sh checks, and telemetry as answered', () => {
    const y = hermesConfigYaml({ model: 'a/b', telemetry: true });
    assert.match(y, /adopt_external_logins: false/); assert.match(y, /guest: false/); assert.match(y, /compression:\n {2}enabled: false/);
    assert.match(y, /curator:\n {2}enabled: false/); assert.match(y, /background_review:\n {4}enabled: false/); assert.match(y, /provider: openrouter/);
    assert.match(y, /shared_metrics:\n {4}enabled: true\n {4}send: true/);
    assert.match(y, /allow_gateway_injection: true/);
    assert.throws(() => hermesConfigYaml({ model: 'a/b' }), /telemetry/);
    assert.throws(() => hermesConfigYaml({ model: 'a/b', telemetry: true, contextFileMaxChars: '1\nbad: true' }), /contextFileMaxChars/);
    assert.match(y, /memory:\n {2}memory_enabled: false\n {2}user_profile_enabled: false/);
  });
  await check('the seed is one machine line that pretends nothing; the import\'s id is read from Hermes\'s own line', () => {
    // one user row, the machine's: an assistant row would show on the resumed screen as the agent's own line
    // (Sonnet's #107 read); RAN 12/02: a one-row seed imports, and its resume takes no turn by itself
    const lines = seedTranscript({ lane: 'lark' }).trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => l.type), ['user']);
    assert.match(lines[0].message.content, /^\[nightwatch\] .*Nothing has happened yet/);
    assert.equal(parseImportedId('✓ Imported Claude Code session as 20261202_112847_bf73ab\n  Continue it with: …'), '20261202_112847_bf73ab');
    assert.equal(parseImportedId('nothing imported'), null);
    assert.equal(parseImportedId('Imported Claude Code session as $(rm -rf ~)'), null, 'a strange id is refused');
  });
  await check('an answer from the list with no model data (a rate limit, an error body) is unreachable, not "unlisted" (M5)', async () => {
    const r = await modelListing('x/y', { fetchJson: async () => ({ error: { code: 429, message: 'rate limited' } }) });
    assert.deepEqual(r, { reachable: false, listed: null, window: null });
  });
  await check('the fold target from the model window: half, at most 250k; the window read from OpenRouter\'s list', async () => {
    assert.equal(foldTargetFor(1_000_000), 250_000); assert.equal(foldTargetFor(128_000), 64_000); assert.equal(foldTargetFor(null), 32_000);
    const fetchJson = async () => ({ data: [{ id: 'x/y', context_length: 163840 }] });
    assert.equal(await modelWindow('x/y', { fetchJson }), 163840);
    assert.equal(await modelWindow('nope', { fetchJson }), null);
    assert.equal(await modelWindow('x/y', { fetchJson: async () => { throw new Error('offline'); } }), null);
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
