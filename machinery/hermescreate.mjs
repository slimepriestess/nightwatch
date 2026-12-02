// Add agent for a Hermes lane (anima_dev/nightwatch_hermes_lane_plan.md, leg 4): the pure parts, so they can be tested
// without Hermes. nightwatch.mjs runs them as plan steps, before the claim.
//
// - hermesConfigYaml: the lane's config.yaml. Ra's rulings (12/01, in the plan doc and pinned by wake.sh's own check):
//   no adopted external logins, no Nous guest account, Hermes's own compaction off (the fold is the only thing that
//   folds), the Curator and the background review fork off, memory off. The provider is OpenRouter (wake.sh refuses any
//   other). Telemetry is the person's answer, asked at Add agent. The nightwatch-bell plugin is enabled with gateway
//   injection, which is how a bell reaches the session (probe P4).
// - seedTranscript / parseImportedId: a lane's first session, made without a model turn. A Hermes first wake has no
//   session id to register (wake.sh refuses it), so Add agent imports a two-line Claude Code transcript with
//   `hermes sessions import --from claude <file>` (RAN 12/02: source "cli", resumable by `hermes --resume <id>`, no turn)
//   and the first wake resumes it.
// - modelWindow / foldTargetFor: the model's context window from OpenRouter's public model list (no key), and the fold
//   target it allows: half the window, never above 250k (a fold must leave the session room to work).
import { randomUUID } from 'node:crypto';

export const HERMES_RULINGS = [
  ['auth.adopt_external_logins', 'false'],
  ['nous.guest', 'false'],
  ['compression.enabled', 'false'],
  ['curator.enabled', 'false'],
  ['auxiliary.background_review.enabled', 'false'],
  ['model.provider', 'openrouter'],
  ['memory.memory_enabled', 'false'],
  ['memory.user_profile_enabled', 'false'],
];

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
export const modelIdProblem = (m) => (typeof m === 'string' && MODEL_ID.test(m) ? null : 'an OpenRouter model id like "deepseek/deepseek-v4.1-flash-1017"');

/** The lane's config.yaml. `telemetry` is the person's answer (true or false); nothing here is a secret. */
export function hermesConfigYaml({ model, telemetry, contextFileMaxChars = 100_000 }) {
  if (modelIdProblem(model)) throw new Error(`model must be ${modelIdProblem(model)}`);
  if (typeof telemetry !== 'boolean') throw new Error('telemetry must be true or false (the person\'s answer)');
  if (!Number.isInteger(contextFileMaxChars) || contextFileMaxChars < 1) throw new Error('contextFileMaxChars must be a whole number');
  const t = telemetry ? 'true' : 'false';
  return `# A Nightwatch lane's Hermes home (written by Add agent). Ra's rulings, checked again at every wake by wake.sh:
# no adopted logins or guest account, Hermes's own compaction, Curator and background review off (the fold is the only
# thing that folds), memory off. The provider is OpenRouter; the key is the person's, set in the first window.
model:
  provider: openrouter
  default: "${model}"
  base_url: "https://openrouter.ai/api/v1"
auth:
  adopt_external_logins: false
nous:
  guest: false
compression:
  enabled: false
curator:
  enabled: false
auxiliary:
  background_review:
    enabled: false
telemetry:
  shared_metrics:
    enabled: ${t}
    send: ${t}
    offer_version: 2
updates:
  check: false
context_file_max_chars: ${contextFileMaxChars}
memory:
  memory_enabled: false
  user_profile_enabled: false
plugins:
  enabled:
    - nightwatch-bell
  disabled: []
  entries:
    nightwatch-bell:
      allow_gateway_injection: true
`;
}

/** A one-row Claude Code transcript to import as the lane's first session: the machine's line, nothing in the agent's
 *  voice (an assistant row would show on the resumed screen as the agent's own words; Sonnet's #107 read). RAN 12/02:
 *  a one-row seed imports, and resuming it takes no turn by itself. */
export function seedTranscript({ lane, now = new Date() }) {
  const row = { type: 'user', uuid: randomUUID(), parentUuid: null, sessionId: randomUUID(), timestamp: now.toISOString(), cwd: '/',
    message: { role: 'user', content: `[nightwatch] ${lane}'s first session, made by Add agent. Nothing has happened yet; the first wake opens it.` } };
  return JSON.stringify(row) + '\n';
}

/** The new session's id from `hermes sessions import`'s output ("✓ Imported Claude Code session as <id>"), or null. */
export function parseImportedId(out) {
  const m = String(out ?? '').match(/Imported Claude Code session as (\S+)/);
  return m && /^[A-Za-z0-9_.-]{1,120}$/.test(m[1]) ? m[1] : null;
}

/** The model's context window in tokens from OpenRouter's public model list, or null (unknown, or the list
 *  unreachable). `fetchJson(url)` returns the parsed body. */
export async function modelWindow(model, deps = {}) { return (await modelListing(model, deps)).window; }

/** {reachable, listed, window}: whether OpenRouter's public list answered, whether it lists `model`, and its window. */
export async function modelListing(model, { fetchJson = async (url) => (await fetch(url, { signal: AbortSignal.timeout(10_000) })).json() } = {}) {
  let body;
  try { body = await fetchJson('https://openrouter.ai/api/v1/models'); } catch { return { reachable: false, listed: null, window: null }; }
  if (!Array.isArray(body?.data)) return { reachable: false, listed: null, window: null };
  // A variant suffix OpenRouter takes at request time (":nitro" and the like) isn't on the list itself, while its model
  // is (Sonnet's #107 question): the model before the colon answers for it. A typo before the colon stays a typo.
  let m = body.data.find((x) => x?.id === model);
  const variant = !m && /^(.+):[a-z0-9-]+$/.exec(model);
  if (variant) m = body.data.find((x) => x?.id === variant[1]);
  const n = Number(m?.context_length);
  return { reachable: true, listed: !!m, window: Number.isFinite(n) && n > 0 ? n : null };
}

/** The fold target a window allows: half of it, at most 250k; unknown windows get Hermes's own floor (64k) halved. */
export const foldTargetFor = (window) => Math.min(250_000, Math.floor((window ?? 64_000) / 2));
