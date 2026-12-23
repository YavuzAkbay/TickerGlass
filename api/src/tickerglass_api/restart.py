"""Restarting the server from the app (a restored backup is applied at start-up).

The process replaces itself (`exec`) after a graceful shutdown, instead of exiting and relying
on whoever started it: that works the same in every container setup, under the desktop shell
(which would count an exit as a crash) and for a plain `tickerglass-api`. The process id, the
environment and the port stay.

Only `__main__` can offer it: `serving` registers the server it runs. Anything else (tests,
several workers, `uvicorn` started by hand, Windows, where `exec` starts another process) has
none, and `available()` is false.
"""

import logging
import os
import secrets
import sys
import threading

import uvicorn

log = logging.getLogger(__name__)

#: Changes with every start: how the app sees that the server it reaches is the new one.
BOOT_ID = secrets.token_hex(8)
BOOT_HEADER = "X-TickerGlass-Boot"
#: How long open requests may take to finish before they are cancelled.
DRAIN_S = 5
#: Lets the answer to the restart request leave first.
DELAY_S = 0.3

_server: uvicorn.Server | None = None
_requested = False


def serving(server: uvicorn.Server) -> None:
    """`server` is the one this process runs, on its own."""
    global _server
    _server = server


def available() -> bool:
    return _server is not None and _server.started and sys.platform != "win32"


def request() -> None:
    """Stop the server gracefully; `follow_up` then starts it again."""
    global _requested
    server = _server
    if server is None:
        raise RuntimeError("this server cannot restart itself")
    _requested = True
    server.config.timeout_graceful_shutdown = DRAIN_S

    def stop() -> None:
        server.should_exit = True

    timer = threading.Timer(DELAY_S, stop)
    timer.daemon = True
    timer.start()


def follow_up() -> None:
    """After the server has stopped: when a restart was asked for, start over (does not
    return)."""
    if not _requested:
        return
    log.warning("restarting the server")
    sys.stdout.flush()
    sys.stderr.flush()
    # Files and sockets are closed on exec (Python's default for every descriptor it opens).
    os.execv(sys.executable, [sys.executable, *sys.orig_argv[1:]])
