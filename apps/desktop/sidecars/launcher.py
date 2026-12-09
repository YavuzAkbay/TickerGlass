"""Entry point of the frozen API (PyInstaller onedir, `tgapi`).

It runs the real `tickerglass_api.__main__.main()` (port 0 + `TG_READY port=N`, exit codes,
the `backup` subcommand), so the desktop build behaves exactly like `tickerglass-api`.

Parent-death safety: the desktop shell keeps this process's stdin pipe open for as long as
it lives. When the shell dies, even by SIGKILL, the kernel closes the pipe, the watcher thread
sees EOF and stops the server (SIGTERM, then a hard exit if that hangs). Only active with
`TG_PARENT_STDIN=1`; a standalone run (stdin is a tty or /dev/null) is untouched.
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


def _stop_on_parent_death() -> None:
    try:
        # Nothing is ever written to our stdin: read() returns only at EOF (or on an error).
        sys.stdin.buffer.read()
    except (OSError, ValueError):
        pass
    timer = threading.Timer(HARD_EXIT_AFTER_S, lambda: os._exit(0))
    timer.daemon = True
    timer.start()
    os.kill(os.getpid(), signal.SIGTERM)


def run() -> None:
    multiprocessing.freeze_support()
    if os.environ.get("TG_PARENT_STDIN") == "1":
        threading.Thread(target=_stop_on_parent_death, name="parent-watch", daemon=True).start()
    from tickerglass_api.__main__ import main

    main()


if __name__ == "__main__":
    run()
