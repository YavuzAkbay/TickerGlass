import contextlib
import os
import socket
import sys

import uvicorn

from . import restart
from .logredact import install_log_redaction
from .settings import get_settings


class ReadyServer(uvicorn.Server):
    """Prints `TG_READY port=<n>` (one stdout line, flushed) once the socket is listening and
    the app has started: the desktop shell waits for it to learn the port. Only desktop mode
    and `API_PORT=0` print it, so server deployments' logs are unchanged."""

    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        await super().startup(sockets=sockets)
        if self.started:
            port = self.servers[0].sockets[0].getsockname()[1]
            print(f"TG_READY port={port}", flush=True)


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] == "backup":
        from .backups.cli import main as backup_main

        sys.exit(backup_main(sys.argv[2:]))
    settings = get_settings()
    install_log_redaction()
    sockets: list[socket.socket] | None = None
    if settings.api_port == 0:
        # The OS picks the port. Bind first so the app (created on import, below) is configured
        # with the real one: the desktop guard checks Host and Origin against it.
        sock = socket.socket(socket.AF_INET6 if ":" in settings.api_host else socket.AF_INET)
        if sys.platform == "win32":
            # SO_REUSEADDR on Windows lets another process bind the same port; this forbids it.
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)  # type: ignore[attr-defined,unused-ignore]
        else:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((settings.api_host, 0))
        os.environ["API_PORT"] = str(sock.getsockname()[1])
        get_settings.cache_clear()
        sockets = [sock]
    # The app resolves X-Forwarded-For itself (TRUSTED_PROXIES / AUTH_HEADER_PROXIES,
    # docs/design/oidc-sso.md). Uvicorn's own rewrite of the peer address would hide the
    # real hop from that walk, so it stays off.
    config = uvicorn.Config(
        "tickerglass_api.app:app",
        host=settings.api_host,
        port=settings.api_port,
        proxy_headers=False,
    )
    announce = bool(settings.desktop_mode or sockets)
    if not announce and config.workers > 1:  # WEB_CONCURRENCY
        uvicorn.run(
            "tickerglass_api.app:app",
            host=settings.api_host,
            port=settings.api_port,
            proxy_headers=False,
        )
        return
    # What `uvicorn.run` does, with the pre-bound socket: a failed startup exits non-zero.
    server = ReadyServer(config) if announce else uvicorn.Server(config)
    restart.serving(server)
    with contextlib.suppress(KeyboardInterrupt):
        server.run(sockets=sockets)
    if not server.started:
        sys.exit(3)
    restart.follow_up()


if __name__ == "__main__":
    main()
