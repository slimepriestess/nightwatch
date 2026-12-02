// A Hermes lane's fold at bedtime, end to end: the REAL sleep.mjs against a scratch hub whose lane is
// provider:hermes, with a HERMES_HOME holding a real-schema state.db (testdata/hermes/schema-v33.sql) and a fake
// `hermes` binary that logs its calls. anima_dev/nightwatch_hermes_lane_plan.md, leg 1. No Hermes runs; nothing is
// spent. Run: node machinery/hermes-lane-fold-test.mjs   (exit 0 = all pass)
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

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

function hub({ hermesHome = true } = {}) {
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
    + 'if [ "$1 $2" = "sessions refresh-prompts" ] && [ -f "$HERMES_HOME/.refreshfail" ]; then echo "refresh exploded" >&2; exit 1; fi\nexit 0\n');
  chmodSync(bin, 0o755);
  writeFileSync(join(root, 'wakecycle', `lane.${SID}`), JSON.stringify({ lane: 'solo', pid: 1, provider: 'hermes' }) + '\n');
  const config = join(root, 'nightwatch.config.json');
  writeFileSync(config, JSON.stringify({
    weftRoot: root, defaultLane: 'solo', timezone: TZ,
    lanes: { solo: { targetTokens: 700, provider: 'hermes', ...(hermesHome ? { hermesHome: home, hermesBin: bin } : {}) } },
    paths: { transcripts: join(root, 'transcripts'), machinery: HERE },
  }, null, 2));
  return { root, home, config };
}
function sleep(h) {
  const env = { ...process.env, WEFT_CONFIG: h.config, CLAUDE_CODE_SESSION_ID: '' };
  for (const k of ['NIGHTWATCH_CONFIG', 'WEFT_LANE', 'NIGHTWATCH_LANE']) delete env[k];
  return spawnSync(process.execPath, [join(HERE, 'sleep.mjs'), '--lane', 'solo', '--session', SID], { encoding: 'utf8', env });
}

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

for (const r of roots) rmSync(r, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
