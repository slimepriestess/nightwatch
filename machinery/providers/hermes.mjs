// The pure half of a Hermes fold (anima_dev/nightwatch_hermes_lane_plan.md, leg 1). Hermes keeps a session's
// history as rows in SQLite (state.db `messages`), not as a transcript file, so its fold edits rows in place
// (machinery/hermesfold.mjs) instead of writing a new tail. This module decides; it touches no database.
//
// What the probe ran (anima_dev/nightwatch_hermes_probe_findings.md):
//   - archiving rows `active=0, compacted=1` takes them out of the resumed context (P2), and is Hermes's own
//     archive form (P6);
//   - Hermes replays each kept row's stored reasoning on resume (P2b), and Ra ruled the fold keeps it (12/01),
//     so reasoning counts toward the tail's weight (once: its three columns are one representation, P2b).

const CHARS_PER_TOKEN = 4; // the same rough rule Hermes's own estimate uses
const ROW_OVERHEAD = 4; // role and framing per message

const len = (v) => (typeof v === 'string' ? v.length : 0);

/**
 * A row's rough weight in tokens: what the resume replays. Content and tool calls count whole. The three reasoning
 * columns hold one representation of the same thinking (P2b: 346, 346 and 430 characters on one row, and dropping
 * them cut the resume by 92 tokens, one copy's worth), so only the LARGEST counts, once. That errs toward keeping
 * fewer rows, never toward a dead wake.
 */
export function rowTokens(row) {
  const reasoning = Math.max(len(row?.reasoning), len(row?.reasoning_content), len(row?.reasoning_details));
  return ROW_OVERHEAD + Math.ceil((len(row?.content) + len(row?.tool_calls) + reasoning) / CHARS_PER_TOKEN);
}

/**
 * Where the fold cuts. `rows` are the session's messages in id order (archived rows are ignored). The kept tail
 * is the newest rows within `target` tokens, starting at a user row:
 *   - a boundary that falls inside a turn moves LATER, to the next user row (keeps less, stays under target);
 *   - when no user row starts within the target, the last user row starts the tail anyway, reported as an
 *     overshoot (a turn can't be halved);
 *   - no user row at all is refused.
 * A tail that starts at a user row never separates an assistant's tool_calls from its tool results, because
 * those come after the assistant row inside one turn.
 */
export function chooseCut(rows, target) {
  const live = rows.filter((r) => r.active !== 0 && r.active !== false);
  if (!live.some((r) => r.role === 'user')) return { refused: 'the session has no active user row: nowhere for a resumed conversation to start' };
  const weights = live.map(rowTokens);
  // boundary: the earliest index whose suffix fits the target
  let sum = 0;
  let boundary = live.length;
  for (let i = live.length - 1; i >= 0; i--) {
    if (sum + weights[i] > target) break;
    sum += weights[i];
    boundary = i;
  }
  let start = -1;
  for (let i = boundary; i < live.length; i++) if (live[i].role === 'user') { start = i; break; }
  let overshoot = null;
  if (start === -1) {
    for (let i = Math.min(boundary, live.length) - 1; i >= 0; i--) if (live[i].role === 'user') { start = i; break; }
  }
  const est = weights.slice(start).reduce((s, w) => s + w, 0);
  if (est > target) overshoot = { estTokens: est, target, ratio: Math.round((est / target) * 100) / 100 };
  return {
    firstKeptId: live[start].id,
    archived: start,
    kept: live.length - start,
    estTokens: est,
    ...(overshoot ? { overshoot } : {}),
  };
}

const callIds = (row) => {
  if (!row.tool_calls) return [];
  try {
    const calls = typeof row.tool_calls === 'string' ? JSON.parse(row.tool_calls) : row.tool_calls;
    return Array.isArray(calls) ? calls.map((c) => c?.id ?? c?.call_id).filter(Boolean) : [];
  } catch { return ['<unparseable tool_calls>']; }
};

/** What makes a kept tail (active rows, id order) unsafe to resume. Empty = none found. */
export function tailProblems(tail) {
  const problems = [];
  if (!tail.length) return ['the kept tail is empty'];
  if (tail[0].role !== 'user') problems.push(`the kept tail starts with a ${tail[0].role} row (id ${tail[0].id}), not a user row`);
  const called = new Set();
  const answered = new Set();
  for (const r of tail) {
    for (const c of callIds(r)) called.add(c);
    if (r.role === 'tool') {
      if (!r.tool_call_id || !called.has(r.tool_call_id)) problems.push(`tool result id ${r.id} answers call ${r.tool_call_id ?? '<none>'}, which is not in the kept tail`);
      else answered.add(r.tool_call_id);
    }
  }
  for (const c of called) if (!answered.has(c)) problems.push(`tool call ${c} has no result in the kept tail`);
  return problems;
}

/**
 * Whether a Hermes wake was given its head (leg 2). `prompt` is the session's stored system prompt
 * (`system_prompts` by `sessions.system_prompt_hash`) read after the wake's first turn; `head` is what wake.sh wrote
 * to SOUL.md for this wake (last-head.<lane>), or null when no head was saved for it. A rebuilt prompt holds SOUL.md
 * verbatim (RAN on three real homes, 12/01), so the head must be a substring; Hermes may drop its trailing newline.
 * A head cut in its middle by context_file_max_chars (probe P3) is missing, as it should be.
 */
export function hermesHeadWitness({ prompt, head }) {
  if (head == null) return { status: 'unwitnessed' };
  if (typeof prompt !== 'string' || !prompt) return { status: 'missing' };
  return prompt.includes(head) || prompt.includes(head.trimEnd()) ? { status: 'ok' } : { status: 'missing' };
}
