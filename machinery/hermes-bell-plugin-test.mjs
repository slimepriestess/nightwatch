// The nightwatch-bell Hermes plugin (machinery/providers/hermes-plugin/nightwatch-bell; hermes lane plan, leg 3), its
// logic run by python3 with a fake injector: no hermes. One note is one turn: the watcher only in the gateway process,
// a note claimed by atomic rename before it is injected, and each outcome settled where a person can see it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), 'providers', 'hermes-plugin');
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}
const roots = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'nw-hermes-bell-')); roots.push(d); return d; };
// Run python against the plugin module; `body` uses `nb` (the plugin) and prints JSON.
function py(body) {
  const src = `import json, sys\nsys.path.insert(0, ${JSON.stringify(PLUGIN_DIR)})\nimport importlib\nnb = importlib.import_module('nightwatch-bell')\n${body}`;
  const r = spawnSync('python3', ['-I', '-c', src], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`python exit ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

try {
  check('the watcher runs in the gateway process only', () => {
    const got = py(`print(json.dumps([nb.in_gateway(a) for a in (
      ['/x/main.py', 'gateway', 'run', '--quiet', '--idle-exit'], ['-m', 'hermes_cli.main', '--profile', 'default', 'gateway', 'run'],
      ['/x/main.py', 'chat'], ['/x/main.py', 'gateway', 'status'], ['/x/main.py', 'gateway'], [])]))`);
    assert.deepEqual(got, [true, true, false, false, false, false]);
  });

  check('a note is injected once, as a user turn with its key and text, and removed', () => {
    const d = scratch();
    writeFileSync(join(d, '1-bell.txt'), 'agent:main:local\nSleep bell: fold now.');
    writeFileSync(join(d, '2-bell.txt'), '\nMidday bell.');
    writeFileSync(join(d, '.3-bell.txt.tmp'), 'half a note');
    const got = py(`calls = []
def inject(content, role='user', session_key=None):
    calls.append([content, role, session_key]); return True
out = nb.ring_all(${JSON.stringify(d)}, inject, pid=7)
print(json.dumps({'out': out, 'calls': calls}))`);
    assert.deepEqual(got.out, ['injected', 'injected']);
    assert.deepEqual(got.calls, [['[nightwatch bell] Sleep bell: fold now.', 'user', 'agent:main:local'], ['[nightwatch bell] Midday bell.', 'user', null]]);
    assert.deepEqual(readdirSync(d), ['.3-bell.txt.tmp'], 'both notes gone; the half-written one never read');
  });

  check('a refused note is kept as *.refused, a failing one as *.error, and the gateway keeps going', () => {
    const d = scratch();
    writeFileSync(join(d, '1-bell.txt'), '\nrefuse me');
    writeFileSync(join(d, '2-bell.txt'), '\nraise');
    writeFileSync(join(d, '3-bell.txt'), '\nfine');
    const got = py(`def inject(content, role='user', session_key=None):
    if 'refuse' in content: return False
    if 'raise' in content: raise RuntimeError('host gone')
    return True
print(json.dumps(nb.ring_all(${JSON.stringify(d)}, inject, pid=7)))`);
    assert.deepEqual(got, ['refused', 'error', 'injected']);
    assert.deepEqual(readdirSync(d).sort(), ['1-bell.refused', '2-bell.error']);
  });

  check('a note is claimed once: a second process finds it taken and injects nothing', () => {
    const d = scratch();
    writeFileSync(join(d, '1-bell.txt'), '\nonce');
    const got = py(`from pathlib import Path
note = Path(${JSON.stringify(d)}) / '1-bell.txt'
first = nb.claim(note, pid=7)
calls = []
second = nb.ring_one(note, lambda *a, **k: calls.append(1) or True, pid=8)
print(json.dumps({'first': first.name if first else None, 'second': second, 'calls': len(calls)}))`);
    assert.deepEqual(got, { first: '.claimed-7-1-bell.txt', second: 'taken', calls: 0 });
  });
  check('a scan never lists another process\'s claim (Sonnet\'s #105 read: pathlib\'s glob includes dotfiles)', () => {
    const d = scratch();
    writeFileSync(join(d, '.claimed-7-1-bell.txt'), '\nmid-inject in gateway 7');
    writeFileSync(join(d, '2-bell.txt'), '\nfresh');
    const got = py(`calls = []
out = nb.ring_all(${JSON.stringify(d)}, lambda c, role='user', session_key=None: calls.append(c) or True, pid=8)
print(json.dumps({'out': out, 'calls': calls}))`);
    assert.deepEqual(got, { out: ['injected'], calls: ['[nightwatch bell] fresh'] }, 'the claimed note is gateway 7\'s; only the fresh one is rung');
    assert.deepEqual(readdirSync(d), ['.claimed-7-1-bell.txt'], 'a claim left by a crash stays as evidence and is never rung again');
  });
} finally {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
