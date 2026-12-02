"""Nightwatch's bells for a Hermes lane (nightwatch: anima_dev/nightwatch_hermes_lane_plan.md, leg 3).

nightshift drops a note in HERMES_HOME/nightwatch-spool/<ms>-bell.txt (written beside it under a dotted name, then
renamed in, so a *.txt here is always whole), and only while the lane's gateway is live. This plugin injects each
note into the session as a user turn (`ctx.inject_message`), which the gateway runs at its next idle point (probe P4,
12/01: an idle classic chat answered a bell with no human input, and remembered it).

Two rules make one note one turn:
- The watcher runs in the GATEWAY process only. The plugin also loads in the chat client; a client that claimed a note
  and could not inject it would lose the bell.
- Each note is CLAIMED before it is injected, by an atomic rename to a name only this process uses, so a second
  gateway on the same home can't inject it too. A note whose rename fails was claimed by another process.

First line of a note: a session key, or empty for Hermes's own pick (in a lane's home, its one session). The rest is
the bell's text. Outcome: injected notes are removed; a refused or failed note is kept as *.refused / *.error.
The lane's config enables this plugin with `allow_gateway_injection: true`; it is the only plugin granted it.
"""
import logging, os, sys, threading, time
from pathlib import Path

log = logging.getLogger("nightwatch-bell")
POLL_S = 2


def in_gateway(argv=None):
    """Whether this process is a Hermes gateway (`… gateway run …`), the one place a bell is injected."""
    argv = list(sys.argv if argv is None else argv)
    return any(a == "gateway" and i + 1 < len(argv) and argv[i + 1] == "run" for i, a in enumerate(argv))


def claim(note, pid=None):
    """Atomically take `note` for this process: its claimed path, or None when another process took it first."""
    pid = os.getpid() if pid is None else pid
    mine = note.with_name(f".claimed-{pid}-{note.name}")
    try:
        note.rename(mine)
        return mine
    except FileNotFoundError:
        return None


def ring_one(note, inject, pid=None):
    """Claim, inject and settle one note. Returns 'injected' | 'refused' | 'error' | 'taken'."""
    mine = claim(note, pid)
    if mine is None:
        return "taken"
    try:
        lines = mine.read_text().split("\n", 1)
        key = lines[0].strip() or None
        text = lines[1].strip() if len(lines) > 1 else ""
        ok = inject(f"[nightwatch bell] {text}", role="user", session_key=key)
    except Exception as e:  # noqa: BLE001 — a bell must never take the gateway down
        log.warning("nightwatch-bell: %s failed: %s", note.name, e)
        mine.rename(note.with_suffix(".error"))
        return "error"
    if ok:
        mine.unlink()
        log.warning("nightwatch-bell: %s injected (key=%s)", note.name, key)
        return "injected"
    mine.rename(note.with_suffix(".refused"))
    log.warning("nightwatch-bell: %s refused (key=%s)", note.name, key)
    return "refused"


def ring_all(spool, inject, pid=None):
    # [!.]: pathlib's glob lists dotfiles, and a claimed note (.claimed-<pid>-<name>.txt) is another process's (Sonnet's
    # #105 read: two gateways injected one note twice). A claim left by a crash stays, as evidence, never rung again.
    return [ring_one(f, inject, pid) for f in sorted(Path(spool).glob("[!.]*.txt"))]


def register(ctx):
    if not in_gateway():
        return
    from hermes_constants import get_hermes_home
    spool = Path(get_hermes_home()) / "nightwatch-spool"
    spool.mkdir(exist_ok=True)

    def watch():
        while True:
            try:
                ring_all(spool, ctx.inject_message)
            except Exception as e:  # noqa: BLE001
                log.warning("nightwatch-bell: spool scan failed: %s", e)
            time.sleep(POLL_S)

    threading.Thread(target=watch, name="nightwatch-bell", daemon=True).start()
    log.warning("nightwatch-bell: watching %s (pid %s)", spool, os.getpid())
