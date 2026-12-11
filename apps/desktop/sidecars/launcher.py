"""Entry point of the frozen API (PyInstaller onedir, `tgapi`).

It runs the real `tickerglass_api.__main__.main()` (port 0 + `TG_READY port=N`, exit codes,
the `backup` subcommand), so the desktop build behaves exactly like `tickerglass-api`.

Parent-death safety: the desktop shell keeps this process's stdin pipe open for as long as
it lives. When the shell dies, even by SIGKILL, the kernel closes the pipe, the watcher thread
sees EOF and stops the server (SIGTERM, then a hard exit if that hangs). Only active with
`TG_PARENT_STDIN=1`; a standalone run (stdin is a tty or /dev/null) is untouched.

On Windows this is also the normal way to stop: there is no SIGTERM to send to another
process, so the shell closes the pipe on purpose. `os.kill(pid, SIGTERM)` would be a hard
TerminateProcess there; raising SIGINT in-process runs uvicorn's graceful shutdown instead.
"""

import multiprocessing
import os
import signal
import sys
import threading

#: How long a graceful stop may take before the process exits regardless.
HARD_EXIT_AFTER_S = 8.0


def _bundle_hint() -> None:
    # Never called: uvicorn imports the app by string at run time, which PyInstaller's static
    # analysis cannot see. It must not be imported here (the app is created on import and has
    # to see the port that `main()` picks first).
    import tickerglass_api.app  # noqa: F401


def _detach_stdin() -> int:
    """Moves the parent's pipe off fd 0 and returns the new fd; stdin becomes NUL.

    On Windows a pending blocking read makes every other call on the same pipe handle wait
    (synchronous handles serialize I/O), and startup code checks stdin (isatty, fileno): with
    the watcher blocked on fd 0 the server never started. Nothing else knows the new fd."""
    fd = os.dup(0)
    null = os.open(os.devnull, os.O_RDONLY)
    os.dup2(null, 0)
    os.close(null)
    sys.stdin = open(os.devnull, encoding="utf-8")  # noqa: SIM115 (lives as long as the process)
    return fd


def _stop_on_parent_death(fd: int | None = None) -> None:
    try:
        # Nothing is ever written to our stdin: reads return only at EOF (or on an error).
        if fd is None:
            sys.stdin.buffer.read()
        else:
            while os.read(fd, 4096):
                pass
    except (OSError, ValueError):
        pass
    timer = threading.Timer(HARD_EXIT_AFTER_S, lambda: os._exit(0))
    timer.daemon = True
    timer.start()
    if sys.platform == "win32":
        signal.raise_signal(signal.SIGINT)
    else:
        os.kill(os.getpid(), signal.SIGTERM)


def run() -> None:
    multiprocessing.freeze_support()
    if os.environ.get("TG_PARENT_STDIN") == "1":
        fd = _detach_stdin() if sys.platform == "win32" else None
        threading.Thread(
            target=_stop_on_parent_death, args=(fd,), name="parent-watch", daemon=True
        ).start()
    from tickerglass_api.__main__ import main

    main()


if __name__ == "__main__":
    run()
