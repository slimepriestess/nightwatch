#!/usr/bin/env node
// The pure half of a Hermes fold (providers/hermes.mjs): how much a row weighs, where the cut goes, and what makes
// a kept tail unsafe to resume. No database and no Hermes binary: rows are plain objects shaped like state.db's
// `messages` (anima_dev/nightwatch_hermes_lane_plan.md, leg 1).
// Run: node machinery/hermes-provider-test.mjs   (exit 0 = all pass)
import { rowTokens, chooseCut, tailProblems, hermesHeadWitness } from './providers/hermes.mjs';

let fails = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`);
  if (!ok) fails++;
}
let id = 0;
const user = (text) => ({ id: ++id, role: 'user', content: text, active: 1 });
const asst = (text, extra = {}) => ({ id: ++id, role: 'assistant', content: text, active: 1, ...extra });
const tool = (callId, text) => ({ id: ++id, role: 'tool', content: text, tool_call_id: callId, active: 1 });
const words = (n) => 'w'.repeat(n * 4); // ~n tokens at four characters a token

// rowTokens: what the resume replays counts (Ra, 12/01: the fold keeps stored reasoning; Hermes replays it, P2b).
// Measured in P2b: dropping a kept row's reasoning cut the resume by 92 tokens where its three columns held 346,
// 346 and 430 characters: ONE representation reaches the wire, not three. So the largest reasoning column counts
// once; counting the largest (not the first) errs toward keeping fewer rows, never toward a dead wake.
const plain = rowTokens({ role: 'assistant', content: words(100) });
const withReasoning = rowTokens({ role: 'assistant', content: words(100), reasoning: words(50), reasoning_content: words(50), reasoning_details: words(60) });
check('rowTokens counts content', plain >= 100 && plain < 120, plain);
check('rowTokens counts the largest reasoning column once, not their sum', withReasoning - plain === 60, `${withReasoning} vs ${plain}`);
check('rowTokens counts reasoning held only in reasoning_details', rowTokens({ role: 'assistant', content: '', reasoning_details: words(70) }) >= 70);
const p2b = rowTokens({ role: 'assistant', content: '', reasoning: 'r'.repeat(346), reasoning_content: 'r'.repeat(346), reasoning_details: 'r'.repeat(430) });
check('P2b\'s row: never under its measured 92-token replay, at most 25% over', p2b >= 92 && p2b <= 115, p2b);
check('rowTokens counts tool_calls', rowTokens({ role: 'assistant', content: '', tool_calls: words(80) }) >= 80);
// Literal weights, so the per-row overhead and the rounding are pinned (Sonnet's #97 P1): 4 framing + ceil(chars/4).
check('rowTokens: an empty row weighs the framing alone (4)', rowTokens({ role: 'user', content: '' }) === 4, rowTokens({ role: 'user', content: '' }));
check('rowTokens: 5 chars weigh 4 + 2', rowTokens({ role: 'user', content: 'abcde' }) === 6, rowTokens({ role: 'user', content: 'abcde' }));

// The fit boundary and the overshoot test, at equality (Sonnet's #97 P5, P6): a tail that weighs EXACTLY the target
// fits whole and is no overshoot.
{
  const eq = [{ id: 1, role: 'user', content: 'x'.repeat(16), active: 1 }, { id: 2, role: 'assistant', content: 'y'.repeat(16), active: 1 }];
  const w = eq.map(rowTokens).reduce((a, b) => a + b, 0); // 8 + 8
  const c = chooseCut(eq, w);
  check('chooseCut: a session weighing exactly the target is kept whole', c.archived === 0 && c.kept === 2, JSON.stringify(c));
  check('chooseCut: exactly the target is not an overshoot', !c.overshoot, JSON.stringify(c));
  const c1 = chooseCut(eq, w - 1);
  check('chooseCut: one token under, the user row no longer fits and the overshoot names it', c1.overshoot?.estTokens === w, JSON.stringify(c1));
}
{
  // Two turns weighing exactly the target: both kept. (With one turn the overshoot fallback re-picks the same row,
  // so only a second user row shows whether equality fits.)
  const two = [1, 2, 3, 4].map((i) => ({ id: i, role: i % 2 ? 'user' : 'assistant', content: 'z'.repeat(16), active: 1 }));
  const w2 = two.map(rowTokens).reduce((a, b) => a + b, 0);
  const c2 = chooseCut(two, w2);
  check('chooseCut: two turns weighing exactly the target are both kept', c2.archived === 0 && c2.kept === 4, JSON.stringify(c2));
}

// tailProblems: the Responses-API form of a call id, and tool_calls that won't parse (Sonnet's #97 P10, P14).
check('tailProblems: a call carrying call_id (not id) is matched by its result',
  tailProblems([{ id: 1, role: 'user' }, { id: 2, role: 'assistant', tool_calls: JSON.stringify([{ call_id: 'r1' }]) }, { id: 3, role: 'tool', tool_call_id: 'r1' }]).length === 0);
{
  const bad = tailProblems([{ id: 1, role: 'user' }, { id: 2, role: 'assistant', tool_calls: '{not json' }]);
  check('tailProblems: unparseable tool_calls is a problem, never silently no calls', bad.some((x) => /unparseable/.test(x)), JSON.stringify(bad));
}
check('rowTokens of an empty row is small and finite', Number.isFinite(rowTokens({ role: 'user' })) && rowTokens({ role: 'user' }) < 20);

// chooseCut: keep the newest rows within the target; start the tail at a user row.
id = 0;
const conv = [user(words(10)), asst(words(400)), user(words(10)), asst(words(400)), user(words(10)), asst(words(400))];
const c1 = chooseCut(conv, 900);
check('the cut keeps the newest rows that fit and starts at a user row',
  c1.firstKeptId === 3 && conv.find((r) => r.id === c1.firstKeptId).role === 'user', JSON.stringify(c1));
check('the plan names what it archives and keeps', c1.archived === 2 && c1.kept === 4 && !c1.overshoot, JSON.stringify(c1));
check('the estimate is the kept rows\' sum', c1.estTokens === conv.slice(2).reduce((s, r) => s + rowTokens(r), 0), c1.estTokens);
const c2 = chooseCut(conv, 1_000_000);
check('everything fits: nothing to archive', c2.archived === 0 && c2.firstKeptId === 1, JSON.stringify(c2));

// A tail can't start mid-turn: when the budget boundary falls between a user row and its reply, the cut moves
// LATER to the next user row (keeps less), never earlier past the target.
const c3 = chooseCut(conv, 450);
check('a boundary inside a turn moves to the next user row', c3.firstKeptId === 5 && !c3.overshoot, JSON.stringify(c3));

// No user row inside the budget: keep the last user row's turn anyway and say so (the claude-code fold's overshoot).
id = 0;
const big = [user(words(10)), asst(words(400)), user(words(10)), asst(words(2000))];
const c4 = chooseCut(big, 500);
check('no user row within the target: the last user row, reported as an overshoot',
  c4.firstKeptId === 3 && c4.overshoot && c4.overshoot.estTokens > 500, JSON.stringify(c4));
check('an overshoot carries its ratio, as sleep.mjs prints it', c4.overshoot?.ratio === Math.round((c4.estTokens / 500) * 100) / 100, JSON.stringify(c4.overshoot));

// No user row at all: refuse (there is nowhere a resumed conversation can start).
id = 0;
let c5; try { c5 = chooseCut([asst(words(10)), asst(words(10))], 5); } catch (e) { c5 = { threw: e.message }; }
check('no user row at all: refused, not thrown', c5.refused && /user/.test(c5.refused), JSON.stringify(c5));

// Only active rows are weighed or cut; an earlier fold's archive stays out of it.
id = 0;
const refolded = [{ ...user(words(10)), active: 0 }, { ...asst(words(400)), active: 0 }, user(words(10)), asst(words(100))];
const c6 = chooseCut(refolded, 1_000_000);
check('archived rows are not weighed or re-counted', c6.archived === 0 && c6.firstKeptId === 3 && c6.kept === 2, JSON.stringify(c6));

// tailProblems: what makes a kept tail unsafe to resume. The cut never makes these; the check is for the DB we
// actually wrote (a concurrent writer, a bug, an unexpected shape).
id = 0;
const good = [user('a'), asst('', { tool_calls: JSON.stringify([{ id: 'c1' }]) }), tool('c1', 'r'), asst('done')];
check('a whole tail has no problems', tailProblems(good).length === 0, JSON.stringify(tailProblems(good)));
check('a tail must start with a user row', tailProblems(good.slice(1)).some((p) => /user/.test(p)));
const orphan = [user('a'), tool('c9', 'r'), asst('x')];
check('a tool result whose call is not in the tail is named', tailProblems(orphan).some((p) => /c9/.test(p)), JSON.stringify(tailProblems(orphan)));
const unanswered = [user('a'), asst('', { tool_calls: JSON.stringify([{ id: 'c2' }, { id: 'c3' }]) }), tool('c2', 'r')];
check('a tool call with no result in the tail is named', tailProblems(unanswered).some((p) => /c3/.test(p)), JSON.stringify(tailProblems(unanswered)));
check('an empty tail is a problem', tailProblems([]).length > 0);

// hermesHeadWitness (leg 2): a rebuilt stored prompt holds SOUL.md verbatim (RAN on three real homes, 12/01), so the
// head wake.sh saved must be a substring of the session's stored prompt after the wake's first turn.
{
  const head = '# Checkpoint\nThe CHECKPOINT word is SPRUCE.\n';
  check('witness: the head inside the prompt is ok', hermesHeadWitness({ prompt: head + '\nFor help with Hermes...', head }).status === 'ok');
  check('witness: a head whose trailing newline the prompt dropped is still ok', hermesHeadWitness({ prompt: head.trimEnd() + ' For help', head }).status === 'ok');
  check('witness: an old checkpoint in the prompt is missing', hermesHeadWitness({ prompt: '# Checkpoint\nThe CHECKPOINT word is BIRCH.\n...', head }).status === 'missing');
  check('witness: a head cut in its middle (P3) is missing', hermesHeadWitness({ prompt: '# Checkpoint\nThe CHECKPOINT ... [truncated] SPRUCE.', head }).status === 'missing');
  check('witness: no stored prompt is missing, not ok', hermesHeadWitness({ prompt: null, head }).status === 'missing');
  check('witness: no head saved for this wake is unwitnessed', hermesHeadWitness({ prompt: head, head: null }).status === 'unwitnessed');
}

process.exit(fails ? 1 : 0);
