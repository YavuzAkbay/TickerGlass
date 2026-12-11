// Entry point of the alerts sidecar (shipped next to `node` and `dist/`; not part of
// services/alerts). Starts the real service and adds parent-death safety: the desktop shell
// keeps this process's stdin pipe open while it lives; when the shell dies, even by SIGKILL,
// the pipe closes, stdin ends and the service is stopped through its own SIGTERM handler
// (a hard exit follows if that hangs). Only active with TG_PARENT_STDIN=1.
// On Windows closing stdin is also the normal stop (there is no SIGTERM between processes), and
// `process.kill(self, 'SIGTERM')` would end the process at once: the handler is called directly.
const HARD_EXIT_AFTER_MS = 10_000;

if (process.env.TG_PARENT_STDIN === '1') {
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), HARD_EXIT_AFTER_MS).unref();
    if (process.platform === 'win32') process.emit('SIGTERM', 'SIGTERM');
    else process.kill(process.pid, 'SIGTERM');
  };
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
  process.stdin.on('error', stop);
  process.stdin.resume();
}

await import('./dist/index.js');
