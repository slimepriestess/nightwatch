#!/usr/bin/env node
// Which occurrences of the old session id a Claude Code fold rewrites. A kept row names its session in
// fields (sessionId, session_id, a data-flow record's mark_sent_by), and those are the session's
// identity: the fold renames them to the tail's new id. The same id also appears inside what was said
// and done: a scratchpad path, a `--session <id>` command, a tool result. Those are history and stay as
// written, so a path or command read back from a woken tail names something that existed.
// (Before this, newSession rewrote every occurrence: a woken history's scratchpad paths named a
// directory that never existed, and a quoted `sleep.mjs --session <id>` named the frozen tail.)
// Run: node machinery/session-id-test.mjs   (exit 0 = all pass)
import { newSession } from './providers/claude-code.mjs';

let fails = 0;
// A renamer that breaks a token's quoting writes a line that no longer parses: say so by name.
function parse(t, what) {
  try { return JSON.parse(t); } catch (e) { check(`${what}: the output is valid JSON`, false, e.message); return {}; }
}
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`);
  if (!ok) fails++;
}

const OLD = '33e0a017-28dd-4c9d-8ce1-4e0af013680d';
const NEW = '2e64f874-3cc0-48ce-ba6a-5a13b44939ce';
const pad = `/private/tmp/claude-501/-Users-x-origin/${OLD}/scratchpad`;
const rows = [
  { type: 'user', uuid: 'a1', parentUuid: null, sessionId: OLD, message: { role: 'user', content: `see ${pad}/notes.md` } },
  { type: 'assistant', uuid: 'a2', parentUuid: 'a1', sessionId: OLD, message: { role: 'assistant', content: [
    { type: 'tool_use', id: 't1', name: 'Bash', input: { command: `node sleep.mjs --lane opus --session ${OLD}` } },
    { type: 'text', text: `a quoted object: {"sessionId":"${OLD}"} and a bare "${OLD}" in prose` },
  ] } },
  { type: 'queue-operation', operation: 'enqueue', session_id: OLD, content: `bell for ${OLD}` },
  { type: 'data-flow-records', v: 1, sessionId: OLD, records: [{ tool_name: 'SendMessage', mark_sent_by: OLD, touched: { kind: 'session', id: null } }] },
  { type: 'attachment', uuid: 'a3', parentUuid: 'a2', sessionId: OLD, attachment: { type: 'x', snapshot: { scratchpadDirectory: pad } } },
];
const kept = rows.map((r) => JSON.stringify(r));
const { path, text } = newSession(kept, { srcPath: `/p/${OLD}.jsonl`, oldId: OLD, newId: NEW });
const out = text.trimEnd().split('\n').map((l, i) => parse(l, `kept row ${i + 1}`));

check('the tail is named for the new id, beside the source', path === `/p/${NEW}.jsonl`, path);
check('every row is still valid JSON, one per kept line', out.length === rows.length);
check('sessionId: every row carrying one names the new id', out.filter((e) => 'sessionId' in e).every((e) => e.sessionId === NEW),
  JSON.stringify(out.map((e) => e.sessionId)));
check('session_id: renamed too', out[2].session_id === NEW, out[2].session_id);
check('a data-flow record\'s mark_sent_by: renamed (an exact value is identity)', out[3].records[0].mark_sent_by === NEW, out[3].records[0].mark_sent_by);
check('a path in a prompt keeps the old id', out[0].message.content === `see ${pad}/notes.md`, out[0].message.content);
check('a command keeps the old id', out[1].message.content[0].input.command === `node sleep.mjs --lane opus --session ${OLD}`,
  out[1].message.content[0].input.command);
check('quoted JSON and a quoted id inside prose stay as written',
  out[1].message.content[1].text === `a quoted object: {"sessionId":"${OLD}"} and a bare "${OLD}" in prose`, out[1].message.content[1].text);
check('free text in a queue row keeps the old id', out[2].content === `bell for ${OLD}`, out[2].content);
check('a snapshot path keeps the old id', out[4].attachment.snapshot.scratchpadDirectory === pad, out[4].attachment.snapshot.scratchpadDirectory);
// Byte faithfulness: undo the field renames and every line is the source line again.
const back = text.trimEnd().split('\n').map((l) => l.split(NEW).join(OLD));
check('only the identity tokens changed: putting the old id back gives the source bytes', back.every((l, i) => l === kept[i]));
// Whitespace a writer might put after a colon or comma still counts as a field value.
const spaced = `{"type":"user", "sessionId": "${OLD}", "ids": [ "${OLD}" ], "later": ["x", "${OLD}"], "byId": {"${OLD}": 1}, "note":"x: \\"${OLD}\\""}`;
const s2 = parse(newSession([spaced], { srcPath: `/p/${OLD}.jsonl`, oldId: OLD, newId: NEW }).text, 'the spaced row');
check('a spaced field value and an array element are renamed; an escaped quote in a string is not',
  s2.sessionId === NEW && s2.ids[0] === NEW && s2.note === `x: "${OLD}"`, JSON.stringify(s2));
// Sonnet's two survivors (second read of #96): a string that only BEGINS with the id, and one that ENDS
// in a quote and the id. Both are history and stay.
const edges = `{"type":"user","file":"${OLD}.jsonl","said":"see \\"${OLD}"}`;
const s3 = parse(newSession([edges], { srcPath: `/p/${OLD}.jsonl`, oldId: OLD, newId: NEW }).text, 'the edge row');
check('a string beginning with the id is not renamed', s3.file === `${OLD}.jsonl`, s3.file);
check('a string ending in a quote and the id is not renamed', s3.said === `see "${OLD}`, s3.said);
check('a later array element and an object key that are wholly the id are renamed',
  s2.later[1] === NEW && Object.keys(s2.byId)[0] === NEW, JSON.stringify(s2));

process.exit(fails ? 1 : 0);
