#!/bin/sh
# Wake — resume the trimmed tail as native turns, with the checkpoint in the
# system prompt and the ladder riding CLAUDE.md's import. Runs from the
# config's paths.workdir (~/origin on the legacy hub).
#
# --system-prompt-snapshot off is load-bearing: a resumed session reuses the
# system prompt recorded at its first request (docs: cli-reference, "System
# prompt flags in resumed conversations"), so without this flag the appended
# checkpoint would silently never enter the head. With it, the prompt is
# rebuilt per request; the checkpoint is stable all day, so the rebuilt
# prefix is byte-identical and caching is unharmed.
#
# Compaction policy (docs-verified 9/30): "autoCompactEnabled": false in
# settings.json is the real off switch (no env var disables it), plus the
# PreCompact guard hook in this folder as the backstop that also catches a
# stray manual /compact. Both are wired at the evening settings pass.
set -e
# Paths come from the one config (item E). config.mjs lives beside this
# script, which is the single bootstrap anchor; everything else resolves
# through it. The lane default is the config's, not a hardcoded name.
WAKECYCLE_DIR="$(cd "$(dirname "$0")" && pwd)"
# The node to run: the daemon's own (its process.execPath, pinned by the launchd plist or systemd unit),
# which the nightshift hands the window as NIGHTWATCH_NODE (platform.mjs withNode). The window's shell PATH
# can find a different one (10/25: Terminal found Homebrew's Node 20 while the daemon ran 22). It arrives in
# the environment, so it's already exported: the claude this launches, its SessionStart hook and its agent
# shells inherit it with no export here. A hand run without it uses the shell's node, as before.
NODE="${NIGHTWATCH_NODE:-node}"
# CODE vs STATE (multi-persona split, 10/7): this script and config.mjs live
# in the app's machinery/ (one version for every hub); receipts, the lane
# registry, armed and state.json live in the HUB's wakecycle dir, named by
# the hub config (paths.wakecycle, relative to weftRoot). The fallback is
# this script's own dir, which keeps a copied (sealed) hub working unchanged.
STATE_DIR="$WAKECYCLE_DIR"
WEFTROOT="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get weftRoot 2>/dev/null)" || WEFTROOT=""
WC_REL="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get paths.wakecycle 2>/dev/null)" || WC_REL=""
if [ -n "$WEFTROOT" ] && [ -n "$WC_REL" ]; then
  case "$WC_REL" in
    /*) STATE_DIR="$WC_REL" ;;
    *)  STATE_DIR="$WEFTROOT/$WC_REL" ;;
  esac
fi
# A config that won't resolve must still leave a CAUSE in the log the
# morning reads — the daemon's WAKE FAILED says only that nothing confirmed.
# The fallback path is a literal on purpose: it can't come from the config
# that just failed (E review, finding 2).
# Under the code/state split, ../ from this script is the APP, not a hub.
# When config is unreadable the hub is still findable through the named
# config's own location (the plist and the app always set it); only with
# neither do we fall back to the script's parent (the sealed-hub layout).
# NIGHTWATCH_CONFIG is the name; WEFT_CONFIG from older installs too (#7).
NW_CFG="${NIGHTWATCH_CONFIG:-${WEFT_CONFIG:-}}"
if [ -n "$NW_CFG" ]; then FALLBACK_LOG="$(dirname "$NW_CFG")/nightshift.log"; else FALLBACK_LOG="$WAKECYCLE_DIR/../nightshift.log"; fi
WEFT_LOG="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get paths.nightshiftLog)" || {
  echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED: weft config unreadable (node config.mjs get failed) — fix weft.config.json" >> "$FALLBACK_LOG"
  # No provider stamp here ON PURPOSE: the config is unreadable, so the lane's
  # provider is unknowable; readers' missing-means-claude-code default applies.
  echo "{\"at\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\",\"kind\":\"wake-failed\",\"lane\":\"${1:-unknown}\",\"cause\":\"config-unreadable\",\"alarm\":true}" >> "$(dirname "$FALLBACK_LOG")/events.jsonl" 2>/dev/null || true
  exit 4
}
[ -n "$WEFT_LOG" ] || {
  echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED: config resolved an empty log path" >> "$FALLBACK_LOG"
  exit 4
}
DEFAULT_LANE="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get defaultLane)" || {
  echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED: weft config unreadable resolving defaultLane" >> "$FALLBACK_LOG"
  exit 4
}
LANE="${1:-$DEFAULT_LANE}"
NEXT="$STATE_DIR/next-wake.$LANE.json"
[ -f "$NEXT" ] || { echo "no next-wake.$LANE.json — did that lane sleep?"; exit 1; }
# The lane's provider rides every event this script writes (providers r1), resolved the way
# register-lane.sh resolves it; it also picks the runtime this wake launches.
WEFT_PROVIDER="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get "lanes.$LANE.provider" 2>/dev/null)" || WEFT_PROVIDER=""
[ -n "$WEFT_PROVIDER" ] || WEFT_PROVIDER=claude-code
# A codex lane (anima_dev/nightwatch_codex_lane_plan.md, leg 2) wakes with `codex resume` in its own
# CODEX_HOME. A lane with no codexHome is refused, logged where the morning reads: its rollouts and
# login live there, so there is nothing to wake into. The checkpoint rides into the woken session as
# developer instructions (below), and the watch witnesses it from the rollout after the first turn
# (leg 3: codexlane.mjs codexHeadWitness): a wake that came up without it, or with an old head beside
# it, is told red. Until leg 3 a codex lane refused to wake at all, since a wake without its
# checkpoint is an unauthored morning (the welfare rider).
if [ "$WEFT_PROVIDER" = codex ]; then
  CODEX_HOME_DIR="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get "lanes.$LANE.codexHome" 2>/dev/null)" || CODEX_HOME_DIR=""
  case "$CODEX_HOME_DIR" in "~/"*) CODEX_HOME_DIR="$HOME/${CODEX_HOME_DIR#\~/}" ;; esac
  if [ -z "$CODEX_HOME_DIR" ]; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED for $LANE: a codex lane with no lanes.$LANE.codexHome — refusing to launch" >> "$WEFT_LOG"
    echo "WAKE FAILED: codex lane $LANE has no codexHome"
    exit 7
  fi
fi
# A hermes lane (anima_dev/nightwatch_hermes_lane_plan.md, leg 2) runs the lane's own hermes (lanes.<lane>.hermesBin)
# in its own HERMES_HOME (lanes.<lane>.hermesHome). Before anything is written, each of Ra's rulings is checked
# through Hermes's own `config get`, which prints the RESOLVED value: a misspelled key, a deleted config or a home's
# first load all resolve to Hermes's defaults, which turn borrowed logins, the review fork and compaction back on
# (probe P7). Any ruling not in effect refuses the wake, naming it.
if [ "$WEFT_PROVIDER" = hermes ]; then
  HERMES_HOME_DIR="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get "lanes.$LANE.hermesHome" 2>/dev/null)" || HERMES_HOME_DIR=""
  HERMES_BIN="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get "lanes.$LANE.hermesBin" 2>/dev/null)" || HERMES_BIN=""
  case "$HERMES_HOME_DIR" in "~/"*) HERMES_HOME_DIR="$HOME/${HERMES_HOME_DIR#\~/}" ;; esac
  case "$HERMES_BIN" in "~/"*) HERMES_BIN="$HOME/${HERMES_BIN#\~/}" ;; esac   # the bin too (Sonnet's #108 find)
  if [ -z "$HERMES_HOME_DIR" ] || [ -z "$HERMES_BIN" ]; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED for $LANE: a hermes lane with no lanes.$LANE.hermesHome or hermesBin — refusing to launch" >> "$WEFT_LOG"
    echo "WAKE FAILED: hermes lane $LANE has no hermesHome or hermesBin"
    exit 7
  fi
  # A first wake starts `hermes chat`, which names its own session; with no id to register, the nightshift can't
  # confirm the wake and would relaunch it (5 minutes, up to 3 times): three new sessions. Until Add agent creates a
  # hermes lane's session itself (leg 4), a hermes first wake is refused.
  if python3 -c "import json,sys;sys.exit(0 if json.load(open(sys.argv[1])).get('firstWake') else 1)" "$NEXT" 2>/dev/null; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE REFUSED for $LANE: a first wake of a hermes lane has no session id to register (Add agent creates it, leg 4) — not waking" >> "$WEFT_LOG"
    echo "WAKE REFUSED: hermes lane $LANE — a first wake comes with Add agent (leg 4)"
    exit 7
  fi
  for RULING in auth.adopt_external_logins=false nous.guest=false compression.enabled=false curator.enabled=false \
                auxiliary.background_review.enabled=false model.provider=openrouter \
                memory.memory_enabled=false memory.user_profile_enabled=false; do
    KEY="${RULING%%=*}"; WANT="${RULING#*=}"
    GOT="$(HERMES_HOME="$HERMES_HOME_DIR" "$HERMES_BIN" config get "$KEY" 2>/dev/null | tail -n 1)"
    if [ "$GOT" != "$WANT" ]; then
      echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE REFUSED for $LANE: hermes reports $KEY = ${GOT:-<nothing>}, not $WANT (Ra's rulings; a default here means the config isn't being read) — not waking" >> "$WEFT_LOG"
      echo "WAKE REFUSED: hermes lane $LANE — $KEY is ${GOT:-<nothing>}, not $WANT"
      exit 7
    fi
  done
fi
# A first-wake receipt (lane-add/init writes it) has no tail to resume:
# a brand-new lane starts a FRESH session — same head, same registry
# confirmation, no --resume (design: nightwatch_lane_creation.md).
# Read before the stale guard below, whose first-wake exemption needs it
# (it was read after, so the exemption tested an unset variable).
FIRSTWAKE=$(python3 -c "import json;print('1' if json.load(open('$NEXT')).get('firstWake') else '')")
# A sleep receipt older than the lane's latest bell is STALE: the lane was
# belled but never folded (10/3: opus's fold died on ECONNRESET post-bell,
# and the morning's manual wake silently resumed an 8.5h-stale tail). Waking
# into it would drop the span since the old fold. Refuse unless overridden.
# A first wake has no fold lineage, so the stale-receipt rule can't apply.
if [ -z "$FIRSTWAKE" ] && [ -z "${WEFT_WAKE_STALE_OK:-}" ]; then
  python3 - "$NEXT" "$LANE" "$STATE_DIR" <<'STALEEOF' || exit 2
import json, os, sys
nw, lane, wc = sys.argv[1], sys.argv[2], sys.argv[3]
# The state file lives beside this script's receipts (portability: each
# hub reads its own bells, never ours).
state = os.path.join(wc, 'nightshift.state.json')
try: belled = json.load(open(state)).get(lane, {}).get('belledAt', 0)
except Exception: belled = 0
slept_ms = os.path.getmtime(nw) * 1000
if belled > slept_ms:
    import datetime
    f = lambda ms: datetime.datetime.fromtimestamp(ms/1000).strftime('%m-%d %H:%M')
    print(f"STALE RECEIPT: next-wake.{lane}.json is from {f(slept_ms)} but the lane was"
          f" belled at {f(belled)} and never folded. Waking this tail would drop the span"
          f" since the old fold. If the lane's session is still open, fold it there first;"
          f" to deliberately resume the stale tail anyway: WEFT_WAKE_STALE_OK=1 wake.sh {lane}")
    sys.exit(1)
STALEEOF
fi
SID=$(python3 -c "import json;print(json.load(open('$NEXT')).get('sessionId',''))")
# .get, not [], so a malformed receipt reaches the LOUD checkpoint-missing
# guard below instead of set -e eating the python KeyError before any log
# line (opus's f255395 read, 10/9 — the 10/5 silent-no-show shape).
CP=$(python3 -c "import json;print(json.load(open('$NEXT')).get('checkpoint',''))")
[ -n "$FIRSTWAKE" ] || [ -n "$SID" ] || { echo "next-wake.$LANE.json has neither sessionId nor firstWake"; exit 1; }
# Already-awake guard (10/6, with the app's Wake button making hand-runs
# easy): a second resume of the same tail mints a second session on one
# lane — two switchboards, one registry slot, split history. Refuse when a
# live process already resumes this receipt's tail or source session, or
# the registry holds a live session for this lane. Deliberate override:
# WEFT_WAKE_DOUBLE_OK=1 (same shape as the stale-receipt hatch).
if [ -z "${WEFT_WAKE_DOUBLE_OK:-}" ]; then
  FROM=$(python3 -c "import json;print(json.load(open('$NEXT')).get('from',''))")
  # The runtime's own resume command: claude's `--resume <id>`, codex's `resume <id>`.
  if [ "$WEFT_PROVIDER" = codex ]; then RESUMES="codex resume"; elif [ "$WEFT_PROVIDER" = hermes ]; then RESUMES="hermes --resume"; else RESUMES="claude --resume"; fi
  if [ -z "$FIRSTWAKE" ] && { pgrep -f "$RESUMES $SID" >/dev/null 2>&1 || { [ -n "$FROM" ] && pgrep -f "$RESUMES $FROM" >/dev/null 2>&1; }; }; then
    echo "ALREADY AWAKE: a live $WEFT_PROVIDER process already resumes this receipt (tail $SID). WEFT_WAKE_DOUBLE_OK=1 to force."
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) wake refused for $LANE: receipt tail already resumed by a live process" >> "$WEFT_LOG"
    exit 5
  fi
  if ! python3 - "$STATE_DIR" "$LANE" "$WEFT_PROVIDER" <<'DOUBLEEOF'
import json, os, subprocess, sys
wc, lane = sys.argv[1], sys.argv[2]
# A hermes lane's registry pid is the wake.sh that waits on hermes (no SessionStart hook to name hermes's own).
runtime = {'codex': 'codex', 'hermes': 'wake.sh'}.get(sys.argv[3], 'claude')
for f in os.listdir(wc):
    if not f.startswith('lane.'): continue
    try:
        e = json.load(open(os.path.join(wc, f)))
        if e.get('lane') != lane: continue
        pid = int(e.get('pid', -1))
        os.kill(pid, 0)
        # The pid existing is not enough: the registry keeps every past
        # session and macOS recycles pids, so a stale entry's pid will
        # eventually belong to some unrelated process — and a false
        # ALREADY AWAKE here costs the whole 08:00 wake. Only a pid whose
        # command is the lane's runtime counts (same rule as the daemon's lsof walk).
        cmd = subprocess.run(['ps', '-p', str(pid), '-o', 'command='],
                             capture_output=True, text=True).stdout
        if runtime not in cmd: continue
    except Exception: continue
    print(f"ALREADY AWAKE: lane {lane} has a live registered session ({f[5:13]}…, pid {e['pid']}). WEFT_WAKE_DOUBLE_OK=1 to force.")
    sys.exit(1)
DOUBLEEOF
  then
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) wake refused for $LANE: lane already has a live registered session" >> "$WEFT_LOG"
    exit 5
  fi
fi
# An emergency wake must explain itself: compose the appended prompt from
# the checkpoint plus the unauthored-span note, so the woken session knows
# what happened and what its first duty is without anyone carrying it by
# hand (gap found on the first real emergency wake, 9/30).
# A full template: GNU mktemp refuses -t without XXXs ("too few X's"),
# which on Linux left HEAD empty and killed the wake under set -e.
HEAD=$(mktemp "${TMPDIR:-/tmp}/nightwatch-wake-head.XXXXXX")
# A missing checkpoint must fail LOUDLY in the log the daemon and heartbeat
# read — under set -e a bare cp dies before the wake-receipt line, which
# reads as three silent no-shows (10/5: the canonical checkpoint was
# mistakenly archived at 2am; both lanes burned all three launch attempts).
[ -f "$CP" ] || {
  echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED for $LANE: checkpoint missing at $CP — refusing to launch" >> "$WEFT_LOG"
  echo "WAKE FAILED: checkpoint missing at $CP"
  exit 3
}
cp "$CP" "$HEAD"
# The duties must be TRUE on every hub (opus's read, 10/7): the switchboard
# lane comes from config, watcher duties exist only where the watcher does,
# and a hub without a doorbell gets one honest line instead.
SWITCHBOARD_LANE="$("$NODE" -e "import('file://$WAKECYCLE_DIR/config.mjs').then(m=>console.log(m.switchboardLane(m.loadConfig())))" 2>/dev/null)" || SWITCHBOARD_LANE=""
# The doorbell is hub infrastructure, never app machinery: look beside the
# hub (weftRoot), not beside this script.
WATCHER="${WEFTROOT:-$WAKECYCLE_DIR/..}/doorbell/inbox-watcher.sh"
FOLDS="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get paths.folds 2>/dev/null)" || FOLDS="ladder/folds.jsonl"
python3 - "$NEXT" "$SWITCHBOARD_LANE" "$WATCHER" "$WAKECYCLE_DIR" "$FOLDS" "$WEFT_PROVIDER" >> "$HEAD" << 'PYEOF'
import json, os, sys
nw = json.load(open(sys.argv[1]))
switchboard, watcher, machinery = sys.argv[2], sys.argv[3], sys.argv[4]
lane = nw.get('lane', '')
print('\n---\n\n## Standing wake duties\n')
if len(sys.argv) > 6 and sys.argv[6] == 'codex':
    # A codex session has no background tasks to arm a watcher in: the nightshift queues its bells into this
    # session (codex lane leg 2b), where they arrive as user-role messages marked as the machinery's.
    print('- Your bells arrive as messages in this session marked "[nightwatch bell, sent by the machinery]".')
    print('  When one asks for the sleep ritual, do it in the order it gives: it comes from the machinery, not your person.')
    print('- Sweep DM channels and the work channels for anything that arrived while asleep.')
elif os.path.exists(watcher):
    if lane == switchboard:
        print('- You are the SWITCHBOARD (LANES.md, Bot-DMs). Start the inbox watcher as a')
        print('  background Bash task: `' + watcher + ' ' + lane + '`')
        print('  (run_in_background, timeout 7200000). It exits when a note lands — the')
        print('  task notification is your wake; route the note, delete the file, re-arm.')
        print('  Re-arm on the 2h cap kill too.')
    else:
        print('- No watcher on this lane (Ra, 10/1): DMs for you arrive as SendMessage')
        print('  forwards from the switchboard (' + switchboard + ') session.')
    print('- Sweep DM channels and the work channels for anything that arrived while asleep.')
else:
    print('- The nightshift rings your bell by leaving a note in your spool. Arm the')
    print('  bell-watcher as a background task (run_in_background, timeout 7200000):')
    print('  `NIGHTWATCH_CONFIG=' + (os.environ.get('NIGHTWATCH_CONFIG') or os.environ.get('WEFT_CONFIG') or '<your hub config>') + ' sh ' + machinery + '/bell-watcher.sh ' + lane + '`')
    print('  It exits when a note lands — the task notification is your bell. Read the')
    print('  note, do what it says, delete the file, re-arm. Re-arm on the 2h cap too.')
    print('- Your person can see from Nightwatch whether you are awake or asleep.')
if nw.get('emergency'):
    print('\n---\n\n## Emergency wake — read this first\n')
    print(f"This is an emergency wake of the {nw.get('lane','?')} lane, slept at {nw.get('sleptAt','?')} from session {nw.get('from','?')}.")
    print(nw.get('unauthoredSpan', {}).get('note', ''))
    print('Receipts: %s and the newest row of %s.' % (sys.argv[1], sys.argv[5]))
PYEOF
if [ -n "$FIRSTWAKE" ]; then echo "first wake for $LANE: fresh session with checkpoint $CP"; else echo "waking into tail $SID with checkpoint $CP$( python3 -c "import json,sys;print(' (EMERGENCY)' if json.load(open('$NEXT')).get('emergency') else '')" )"; fi
# Wake receipt: the daemon logs that it LAUNCHED us; this line proves wake.sh
# actually ran and reached the exec. Session aliveness is the heartbeat's job.
if [ -n "$FIRSTWAKE" ]; then RECEIPT_WHAT="first wake, fresh session"; else RECEIPT_WHAT="tail $SID"; fi
echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) wake receipt: $LANE lane reached exec ($RECEIPT_WHAT)" >> "$WEFT_LOG"
# Event-stream twin: the receipt's JSON echo, best-effort (events path from
# config; a resolution failure here must never block the exec below).
WEFT_EVENTS="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get paths.events 2>/dev/null)" || WEFT_EVENTS=""
[ -n "$WEFT_EVENTS" ] && echo "{\"at\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\",\"kind\":\"wake-exec\",\"lane\":\"$LANE\",\"provider\":\"$WEFT_PROVIDER\",\"tail\":\"$SID\"}" >> "$WEFT_EVENTS" 2>/dev/null || true
# The SessionStart hook (register-lane.sh) reads this to write the session→lane
# registry — the id itself only exists once claude mints the forked session.
# One spelling in the session: an inherited WEFT_LANE goes (issue #7).
unset WEFT_LANE
export NIGHTWATCH_LANE="$LANE"
# The working directory comes from config (portability: a fresh hub works
# from itself; ours works from ~/origin). The fallback is the literal the
# hardcode used to be, same doctrine as FALLBACK_LOG above.
WORKDIR="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get paths.workdir 2>/dev/null)" || WORKDIR=""
[ -n "$WORKDIR" ] || WORKDIR="$HOME/origin"
cd "$WORKDIR"
# The lane's pinned model (Ra's ruling: the model never changes out from
# under the agent). Unset = no flag, today's behavior.
MODEL="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get "lanes.$LANE.model" 2>/dev/null)" || MODEL=""
# claude runs as a WAITED CHILD, not exec: exec made the child's death
# invisible, so a bad model pin could never be told apart from any other
# silent no-show. stderr goes to a capture file (stdout keeps the TTY, so
# the TUI is unaffected); an early death whose stderr mentions the model
# raises the specific alarm, any other early death logs generically. The
# liveness rules elsewhere (pgrep "claude --resume", registry pid) still
# hold: claude is a real process with its own command line, and the
# registry pid is written by claude's own SessionStart hook.
STDERR_CAP="$STATE_DIR/last-wake.$LANE.stderr"
LAUNCHED_AT=$(date +%s)
# Keep the head this wake built (the checkpoint plus the duties above) beside the
# receipt, so the watch can check that the woken session's recorded system prompt
# really carries it: `--system-prompt-snapshot off` is what puts it there, and a
# flag that stopped working would otherwise show nowhere. BEST EFFORT AND UNABLE
# TO STOP THE LAUNCH (the `|| true`, under set -e): a temp file and a rename, so
# the watch never reads half a head. A failure only means that wake is unwitnessed.
{ cp "$HEAD" "$STATE_DIR/last-head.$LANE.tmp.$$" && mv -f "$STATE_DIR/last-head.$LANE.tmp.$$" "$STATE_DIR/last-head.$LANE"; } 2>/dev/null \
  || rm -f "$STATE_DIR/last-head.$LANE.tmp.$$" 2>/dev/null || true
set +e
if [ "$WEFT_PROVIDER" = codex ]; then
  # `codex resume [OPTIONS] <id> [PROMPT]`, or `codex [OPTIONS] [PROMPT]` for a first wake. No fork: the
  # fold already wrote a fresh id, and a plain resume appends to that file (probe P3).
  # The head (the checkpoint and the duties above) goes in as developer instructions, one -c value holding the
  # file's text as a TOML basic string (a JSON string is one): every quote, backtick and newline arrives as one
  # developer content part byte-identical to the head (codex debug prompt-input, 11/25). A RESUMED session shows
  # it only when the folded file carries no head of its own, which the codex fold guarantees and validates
  # (providers/codex.mjs; leg 3's probe), and the watch checks every wake against last-head.<lane>.
  # --no-daemon keeps the session in this window's own process. Without it 0.171.0 runs sessions in a
  # managed app-server daemon that it installs under CODEX_HOME and that outlives the window (leg 2's
  # end-to-end, 11/24): the SessionStart hook then ran under the daemon, so the registry named a pid
  # that stayed alive after the session ended, and the lane would have read as awake forever.
  # The id comes right after `resume`, so the already-awake guard's `codex resume <id>` still matches the
  # running command line (the e2e's second run put --no-daemon between them, and only the registry caught it).
  # The tail's rollout must be on disk under the lane's CODEX_HOME: given an id it can't find, `codex resume` starts
  # a FRESH session without a word (11/25, sandbox), which would be an unauthored morning the witness never sees (it
  # watches the tail's file, which would get no rows).
  if [ -z "$FIRSTWAKE" ] && [ -z "$(find "$CODEX_HOME_DIR/sessions" -type f \( -name "rollout-*-$SID.jsonl" -o -name "rollout-*-$SID.jsonl.zst" \) 2>/dev/null | head -n 1)" ]; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE REFUSED for $LANE: no rollout for tail $SID under $CODEX_HOME_DIR/sessions — codex would start a fresh session instead; refusing an unauthored morning" >> "$WEFT_LOG"
    echo "WAKE REFUSED: codex lane $LANE — the tail's rollout isn't under its CODEX_HOME"
    exit 7
  fi
  set --
  [ -z "$FIRSTWAKE" ] && set -- resume "$SID"
  set -- "$@" --no-daemon
  [ -n "$MODEL" ] && set -- "$@" -m "$MODEL"
  DEV_INSTR="$("$NODE" -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1], "utf8")))' "$HEAD" 2>/dev/null)" || DEV_INSTR=""
  if [ -z "$DEV_INSTR" ] || [ "$DEV_INSTR" = '""' ]; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED for $LANE: couldn't put the head into developer instructions — refusing an unauthored morning" >> "$WEFT_LOG"
    echo "WAKE FAILED: codex lane $LANE — the head couldn't be read into developer instructions"
    exit 7
  fi
  set -- "$@" -c "developer_instructions=$DEV_INSTR"
  export CODEX_HOME="$CODEX_HOME_DIR"
elif [ "$WEFT_PROVIDER" = hermes ]; then
  # The head goes in the lane's own SOUL.md: the user-authored slot, where a quoted correction warns and still loads
  # (probe P3), and a builder input, so `refresh-prompts` puts it in the stored prompt on the next turn (P2, P6).
  # Atomic, so a half-written file is never what a turn reads. Then `hermes --resume <id>` and nothing else: Hermes
  # refuses creation overrides on a resume ("Resume retains gateway session policy", leg 1's real run). A first wake
  # starts a fresh classic chat.
  # SOUL.md is loaded up to context_file_max_chars, and a longer one is cut in its MIDDLE (probe P3), so the whole head
  # (the checkpoint and this wake's lines) has to fit. Read through Hermes's own `config get` (the resolved value).
  CAP="$(HERMES_HOME="$HERMES_HOME_DIR" "$HERMES_BIN" config get context_file_max_chars 2>/dev/null | tail -n 1)"
  HEAD_CHARS="$("$NODE" -e 'process.stdout.write(String([...require("fs").readFileSync(process.argv[1], "utf8")].length))' "$HEAD" 2>/dev/null)" || HEAD_CHARS=""
  case "$CAP" in ''|*[!0-9]*) CAP_BAD=1 ;; *) CAP_BAD= ;; esac
  if [ -n "$CAP_BAD" ] || [ -z "$HEAD_CHARS" ] || [ "$HEAD_CHARS" -gt "$CAP" ]; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE REFUSED for $LANE: the head is ${HEAD_CHARS:-?} chars and hermes reports context_file_max_chars = ${CAP:-<nothing>}; SOUL.md past the cap is cut in its middle (probe P3) — not waking" >> "$WEFT_LOG"
    echo "WAKE REFUSED: hermes lane $LANE — the head (${HEAD_CHARS:-?} chars) doesn't fit context_file_max_chars (${CAP:-unset})"
    exit 7
  fi
  if ! { cp "$HEAD" "$HERMES_HOME_DIR/SOUL.md.tmp.$$" && mv -f "$HERMES_HOME_DIR/SOUL.md.tmp.$$" "$HERMES_HOME_DIR/SOUL.md"; }; then
    rm -f "$HERMES_HOME_DIR/SOUL.md.tmp.$$" 2>/dev/null
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED for $LANE: couldn't write the head to $HERMES_HOME_DIR/SOUL.md — refusing an unauthored morning" >> "$WEFT_LOG"
    echo "WAKE FAILED: hermes lane $LANE — the head couldn't be written to SOUL.md"
    exit 7
  fi
  export HERMES_HOME="$HERMES_HOME_DIR"
  if [ -z "$FIRSTWAKE" ]; then
    if ! "$HERMES_BIN" sessions refresh-prompts --session "$SID" >/dev/null 2>&1; then
      echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED for $LANE: hermes sessions refresh-prompts failed for $SID — the stored prompt would keep yesterday's head" >> "$WEFT_LOG"
      echo "WAKE FAILED: hermes lane $LANE — refresh-prompts failed"
      exit 7
    fi
    set -- --resume "$SID"
  fi
  # Register the session before launching it: Hermes has no SessionStart hook here, and the nightshift confirms a
  # wake by a lane.<id> entry written after the launch. The pid is this script's: it waits on hermes (below), so it
  # lives exactly as long as the session.
  if ! printf '{"lane":"%s","pid":%d,"provider":"hermes","at":"%s"}\n' "$LANE" "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE_DIR/lane.$SID.tmp.$$" \
     || ! mv -f "$STATE_DIR/lane.$SID.tmp.$$" "$STATE_DIR/lane.$SID"; then
    rm -f "$STATE_DIR/lane.$SID.tmp.$$" 2>/dev/null
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED for $LANE: couldn't register $SID in $STATE_DIR — the nightshift couldn't confirm the wake" >> "$WEFT_LOG"
    echo "WAKE FAILED: hermes lane $LANE — couldn't register the session"
    exit 7
  fi
else
  set -- --append-system-prompt-file "$HEAD" --system-prompt-snapshot off
  [ -n "$MODEL" ] && set -- --model "$MODEL" "$@"
  [ -z "$FIRSTWAKE" ] && set -- --resume "$SID" --fork-session "$@"
fi
# The lane's wake prompt (lanes.<name>.wakePrompt; unset = no prompt, today's
# behavior): claude's positional [prompt], so it is the woken session's first
# user turn and the lane starts its morning on its own instead of idling at
# the input until a human types (10/26: a 10:00 wake sat an hour, its mail
# unheard). An argument on this command line, not keystrokes sent after
# launch, which would race startup and a human's first key (Opus's read).
# One argv element, so a quote or a $ in the text reaches claude as written.
# The text should be plainly machine-voiced ("[nightwatch] …"): it is input
# to the lane, never anything speaking as the persona or its person.
# Read typed, not through `get` (which stringifies, so a hand-edited 42 would
# reach claude as the prompt "42"). Claude reads its first positional as the
# prompt, so text starting with "-" would parse as a flag, and a bare word
# that names a subcommand ("doctor", "update") would run that instead of the
# session (Opus's read of claude --help). Those are refused: logged, and the
# wake goes on without a prompt, because a bad optional knob must not cost the
# morning.
# A CREATION's wake never takes the prompt (Ra's ruling, 11/11): creation is
# human-confirmed by nightwatch.mjs's own invariant, so that wake is never an
# unattended morning — the porch and welcome text own the first turn, the
# wakePrompt owns every scheduled morning after. The test is Set up's own
# `created: true` marker, NOT firstWake: sleep.mjs writes firstWake receipts
# for an EXISTING lane's morning after a zero-turn day, which is exactly the
# unattended morning the prompt exists for (Sonnet's hold on #74), and any
# unknown future firstWake writer fails toward the prompt, the cheap side.
CREATEDWAKE=$(python3 -c "import json;d=json.load(open('$NEXT'));print('1' if d.get('firstWake') and d.get('created') else '')")
if [ -n "$CREATEDWAKE" ]; then
  # Logged when a prompt was configured, so a keeper wondering where their
  # prompt went finds the answer here.
  "$NODE" -e '
import(process.argv[1]).then((m) => {
  const v = m.loadConfig().lanes?.[process.argv[2]]?.wakePrompt;
  if (v !== undefined && v !== "") process.exitCode = 9;
});' "file://$WAKECYCLE_DIR/config.mjs" "$LANE" 2>/dev/null
  [ $? -eq 9 ] && echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) wake for $LANE: first wake — wakePrompt not passed (the porch and welcome own the first turn; the prompt runs from the next scheduled wake)" >> "$WEFT_LOG"
else
  WAKE_PROMPT="$("$NODE" -e '
import(process.argv[1]).then((m) => {
  const v = m.loadConfig().lanes?.[process.argv[2]]?.wakePrompt;
  if (v === undefined || v === "") return;
  // The rules live once, in config.mjs (wakePromptProblem) — the same check
  // creation and the set verb already passed, re-run here because a hand
  // edit answers to nobody. An older config.mjs without it falls to the
  // outer *) case: logged, and the wake goes on without a prompt.
  const why = m.wakePromptProblem(v);
  if (why) { console.log(`REFUSED ${why}`); process.exitCode = 3; } else process.stdout.write(v);
});' "file://$WAKECYCLE_DIR/config.mjs" "$LANE" 2>/dev/null)"
  case $? in
    0) if [ -n "$WAKE_PROMPT" ] && [ "$WEFT_PROVIDER" = hermes ]; then
         echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) wake for $LANE: lanes.$LANE.wakePrompt not passed to a hermes lane (Hermes has no confirmed slot for a first message on a resume; a hermes lane wakes idle, its bells reach it through the plugin)" >> "$WEFT_LOG"
       elif [ -n "$WAKE_PROMPT" ]; then set -- "$@" "$WAKE_PROMPT"; fi ;;
    3) echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) wake for $LANE: lanes.$LANE.wakePrompt ignored (${WAKE_PROMPT#REFUSED }); waking without a prompt" >> "$WEFT_LOG" ;;
    *) echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) wake for $LANE: couldn't read lanes.$LANE.wakePrompt; waking without a prompt" >> "$WEFT_LOG" ;;
  esac
fi
# Insurance hatch until the waited child is proven against REAL interactive
# claude (the bench's claude is a stub): WEFT_WAKE_EXEC=1 restores the old
# exec launch — no stderr capture, no model-death discrimination.
# The configured claude when it's there (paths.claudeBin), PATH's otherwise:
# an npm/nvm install lives somewhere the default ~/.local/bin guess isn't.
CLAUDE_BIN="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get paths.claudeBin 2>/dev/null)" || CLAUDE_BIN=""
[ -n "$CLAUDE_BIN" ] && [ -x "$CLAUDE_BIN" ] || CLAUDE_BIN=claude
# A codex lane runs codex: paths.codexBin when it's set and there, PATH's otherwise.
if [ "$WEFT_PROVIDER" = codex ]; then
  CLAUDE_BIN="$("$NODE" "$WAKECYCLE_DIR/config.mjs" get paths.codexBin 2>/dev/null)" || CLAUDE_BIN=""
  [ -n "$CLAUDE_BIN" ] && [ -x "$CLAUDE_BIN" ] || CLAUDE_BIN=codex
fi
# A hermes lane runs the lane's own hermes (checked above).
[ "$WEFT_PROVIDER" = hermes ] && CLAUDE_BIN="$HERMES_BIN"
if [ -n "${WEFT_WAKE_EXEC:-}" ]; then exec "$CLAUDE_BIN" "$@"; fi
"$CLAUDE_BIN" "$@" 2>"$STDERR_CAP"
RC=$?
set -e
LIVED=$(( $(date +%s) - LAUNCHED_AT ))
if [ "$RC" -ne 0 ] && [ "$LIVED" -lt 20 ]; then
  if [ -n "$MODEL" ] && grep -qi "model" "$STDERR_CAP" 2>/dev/null; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED for $LANE: pinned model $MODEL unavailable (claude exited rc=$RC after ${LIVED}s; stderr: $(head -c 200 "$STDERR_CAP" | tr '\n' ' '))" >> "$WEFT_LOG"
    [ -n "$WEFT_EVENTS" ] && echo "{\"at\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\",\"kind\":\"model-unavailable\",\"lane\":\"$LANE\",\"provider\":\"$WEFT_PROVIDER\",\"model\":\"$MODEL\",\"alarm\":true}" >> "$WEFT_EVENTS" 2>/dev/null || true
  else
    echo "$(date -u +%Y-%m-%dT%H:%M:%S.000Z) WAKE FAILED for $LANE: claude exited rc=$RC after ${LIVED}s (stderr: $(head -c 200 "$STDERR_CAP" | tr '\n' ' '))" >> "$WEFT_LOG"
  fi
  exit 6
fi
# The run is over (the nightshift closed it, or someone typed /exit): close
# this Terminal window too, so finished lanes don't leave a trail of dead
# windows (Ra, 10/8). A detached AppleScript waits a second for this script
# to end, then closes the window on this tty. A quick death above keeps its
# window open so the error stays readable; outside Terminal (a test, another
# terminal app) no window matches and nothing happens.
MYTTY="$(tty 2>/dev/null || true)"
case "$MYTTY" in
  /dev/tty*)
    # platform.mjs owns the per-OS answer (darwin closes the Terminal
    # window; elsewhere the window belongs to the summoner and this is a
    # no-op). Cosmetic either way: failure is ignored.
    nohup "$NODE" "$WAKECYCLE_DIR/platform.mjs" close-tty "$MYTTY" >/dev/null 2>&1 &
    ;;
esac
exit $RC
