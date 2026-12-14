#!/bin/sh
# Bench for bell-watcher.sh's poll (12/12): a note that lands just after a
# look is heard at the next one, about a second later, and a TERM is taken at
# once, not when the poll's sleep ends. Runs on a scratch hub and a scratch
# lane, and stops everything it started.
# CI runs no .sh bench, so run this by hand after a change to the watcher, as
# with watcher-singleton-test.sh and due-watcher-test.sh. Another copy to test
# must sit in a whole machinery/ folder: the script finds its helpers beside it.
#   sh machinery/watcher-poll-test.sh [bell-watcher.sh]
W="${1:-$(cd "$(dirname "$0")" && pwd)/bell-watcher.sh}"
LANE="zzpoll$$"
T="$(mktemp -d "${TMPDIR:-/tmp}/nw-poll-test-XXXX")"
printf '{"paths":{"spool":"%s/spool"},"lanes":{"%s":{}}}\n' "$T" "$LANE" > "$T/c.json"
# Both names, so a hub config already exported here can't point the bench at a real spool.
export WEFT_CONFIG="$T/c.json" NIGHTWATCH_CONFIG="$T/c.json"
SPOOL="$T/spool/$LANE"
mkdir -p "$SPOOL" "$T/bin"
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1 (got $2, want $3)"; fail=$((fail+1)); fi; }
alive() { kill -0 "$1" 2>/dev/null && ! ps -o stat= -p "$1" 2>/dev/null | grep -q '^Z'; }
wait_up() { i=0; while [ $i -lt 50 ] && ! grep -q 'bell-watcher up' "$1" 2>/dev/null; do sleep 0.1; i=$((i+1)); done; }
# An exit proves nothing about a watcher that never armed, so the bench stops there.
must_arm() { alive "$P" && [ "$2" = yes ] && { check "$1" yes yes; return; }; check "$1" no yes; cat "$T"/*.out; echo "$pass passed, $fail failed (stopped: no watcher to test)"; exit 1; }
# gone_within <pid> <tenths>: whether it exits inside about that long.
gone_within() { i=0; while [ $i -lt "$2" ]; do alive "$1" || { echo yes; return; }; sleep 0.1; i=$((i+1)); done; echo no; }
P=""
cleanup() { [ -n "$P" ] && kill "$P" 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT

# 1. A note landing half a second after the first look is heard within 2.5 s.
# At the old five-second poll it would wait about 4.5 s.
sh "$W" "$LANE" > "$T/note.out" 2>&1 &
P=$!
wait_up "$T/note.out"
must_arm "the watcher is armed" "$(grep -q 'bell-watcher up' "$T/note.out" && echo yes)"
sleep 0.5
echo "a spoken line" > "$SPOOL/.1.tmp" && mv "$SPOOL/.1.tmp" "$SPOOL/1-note.txt"
check "a note is heard within 2.5 s of landing" "$(gone_within "$P" 25)" "yes"
check "and printed" "$(grep -c 'a spoken line' "$T/note.out")" "1"
kill "$P" 2>/dev/null; wait "$P" 2>/dev/null
rm -f "$SPOOL/1-note.txt"

# 2. TERM during the poll's sleep. A stub `sleep` first on PATH stretches every
# sleep the watcher makes to ten seconds, so a watcher that only handled TERM
# when its sleep ended would be plainly late, at any poll length.
REAL="$(command -v sleep)"
printf '#!/bin/sh\necho "$*" >> "%s/slept"\nexec "%s" 10\n' "$T" "$REAL" > "$T/bin/sleep"
chmod +x "$T/bin/sleep"
PATH="$T/bin:$PATH" sh "$W" "$LANE" > "$T/term.out" 2>&1 &
P=$!
i=0; while [ $i -lt 50 ] && [ ! -s "$T/slept" ]; do sleep 0.1; i=$((i+1)); done
must_arm "the watcher is inside its poll's sleep" "$([ -s "$T/slept" ] && echo yes)"
kill "$P"
check "TERM is taken at once, mid-sleep" "$(gone_within "$P" 20)" "yes"
wait "$P" 2>/dev/null; code=$?
check "and it exits 143, through its trap" "$code" "143"
check "with its pid file removed" "$([ -e "$SPOOL/.watcher.pid" ] && echo there || echo removed)" "removed"
P=""

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
