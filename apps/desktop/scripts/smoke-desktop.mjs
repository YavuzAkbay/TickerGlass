#!/usr/bin/env node
// Smoke test of a BUILT TickerGlass for Windows or Linux (macOS has smoke-app.sh, which also
// checks signatures and notarization). It launches the app hidden (tray only), then checks:
//   - the API answers /api/health with 200, a wrong Host header gets 403 and an unauthenticated
//     data request is refused;
//   - the alerts service (bundled node) runs and keeps the same pid for a while;
//   - stopping the shell leaves no process behind. Windows: the shell is killed outright
//     (TerminateProcess), which proves the job object takes the sidecars down with it. Linux:
//     SIGTERM, the normal quit path.
// Usage: node scripts/smoke-desktop.mjs --exe <TickerGlass.exe | TickerGlass.AppImage | binary>
//        [--timeout <seconds>]
// Linux: runs with a throw-away HOME/XDG dirs (needs a display: use xvfb-run in CI). Windows: the
// app's folders come from the real profile (the known-folder API ignores env vars), so it refuses
// to run when TickerGlass data already exists unless --use-existing-profile is given.
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const ID = 'com.yavuzakbay.tickerglass';
const args = process.argv.slice(2);
const val = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const exe = val('exe') && resolve(val('exe'));
const timeoutS = Number(val('timeout') ?? 300); // first launch: migrations + cold frozen API
if (!exe || !existsSync(exe)) {
  console.error('usage: smoke-desktop.mjs --exe <path to the app executable> [--timeout <s>]');
  process.exit(2);
}
const WIN = process.platform === 'win32';
const ok = (m) => console.log(`ok: ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child;
let tmpHome;

function fail(m) {
  console.error(`FAIL: ${m}`);
  cleanup();
  process.exit(1);
}

// --- where the app keeps its files ----------------------------------------------------------
const env = { ...process.env };
let dataDir;
let logDir;
if (WIN) {
  dataDir = join(process.env.APPDATA, ID);
  logDir = join(process.env.LOCALAPPDATA, ID, 'logs');
  if (existsSync(join(dataDir, 'tickerglass.db')) && !args.includes('--use-existing-profile')) {
    console.error(`refusing to run: ${dataDir} has TickerGlass data (pass --use-existing-profile)`);
    process.exit(2);
  }
} else {
  tmpHome = mkdtempSync(join(tmpdir(), 'tg-smoke-'));
  Object.assign(env, {
    HOME: tmpHome,
    XDG_DATA_HOME: join(tmpHome, '.local', 'share'),
    XDG_CONFIG_HOME: join(tmpHome, '.config'),
    XDG_CACHE_HOME: join(tmpHome, '.cache'),
  });
  dataDir = join(env.XDG_DATA_HOME, ID);
  logDir = join(dataDir, 'logs');
}
mkdirSync(dataDir, { recursive: true });
// An answered chooser: local mode, so the services start without asking anything.
const cfgFile = join(dataDir, 'desktop.json');
if (!existsSync(cfgFile)) writeFileSync(cfgFile, '{"mode":"local"}\n');
const apiLog = join(logDir, 'api.log');
const logStart = existsSync(apiLog) ? readFileSync(apiLog, 'utf8').length : 0;

// --- processes -------------------------------------------------------------------------------
// Found through the shell's process tree (parent pids), not by install path: an AppImage runs
// from a temporary mount, and on Windows a packaged (MSIX) parent can make children report a
// virtualized path.
/** Every process: pid, parent pid, executable path. */
function allProcs() {
  if (WIN) {
    const ps = `Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)\`t$($_.ParentProcessId)\`t$($_.ExecutablePath)" }`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return out
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => l.split('\t'))
      .map(([pid, ppid, path]) => ({ pid: +pid, ppid: +ppid, path: path ?? '' }));
  }
  const procs = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      const ppid = +stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1];
      let path = '';
      try {
        path = readlinkSync(`/proc/${d}/exe`);
      } catch {
        // not ours to read
      }
      procs.push({ pid: +d, ppid, path });
    } catch {
      // ended while we read it
    }
  }
  return procs;
}

/** The processes below `root` (not `root` itself). */
function descendants(root) {
  const procs = allProcs();
  const found = [];
  const walk = (pid) => {
    for (const p of procs) {
      if (p.ppid === pid && p.pid !== pid && !found.includes(p)) {
        found.push(p);
        walk(p.pid);
      }
    }
  };
  walk(root);
  return found;
}

/** Which of `procs` still run (same pid and same executable: pids are reused). */
function stillRunning(procs) {
  const now = allProcs();
  return procs.filter((p) => now.some((n) => n.pid === p.pid && n.path === p.path));
}

function cleanup() {
  if (child && child.exitCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      // already gone
    }
  }
  if (tmpHome) rmSync(tmpHome, { recursive: true, force: true });
}

const exeName = basename(exe).toLowerCase();
if (allProcs().some((p) => basename(p.path).toLowerCase() === exeName)) {
  console.error('refusing to run: TickerGlass is already running (quit it first)');
  process.exit(2);
}

// --- launch ----------------------------------------------------------------------------------
child = spawn(exe, ['--hidden'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', (d) => (output += d));
child.stderr.on('data', (d) => (output += d));

let port = 0;
const deadline = Date.now() + timeoutS * 1000;
while (Date.now() < deadline) {
  if (child.exitCode !== null) fail(`the app exited during start:\n${output.slice(-3000)}`);
  if (existsSync(apiLog)) {
    const m = [
      ...readFileSync(apiLog, 'utf8')
        .slice(logStart)
        .matchAll(/TG_READY port=(\d+)/g),
    ].pop();
    if (m) {
      try {
        const r = await fetch(`http://127.0.0.1:${m[1]}/api/health`);
        if (r.status === 200) {
          port = +m[1];
          break;
        }
      } catch {
        // not listening yet
      }
    }
  }
  await sleep(1000);
}
if (!port) {
  const tail = existsSync(apiLog) ? readFileSync(apiLog, 'utf8').slice(-3000) : '(no api.log)';
  fail(`the API did not become healthy within ${timeoutS}s\n${tail}\n${output.slice(-2000)}`);
}
ok(`API healthy on port ${port}`);

// fetch() cannot override Host: a raw request.
async function statusWithHost(host) {
  const net = await import('node:net');
  return new Promise((res) => {
    const s = net.connect(port, '127.0.0.1', () =>
      s.write(`GET /api/health HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`),
    );
    let buf = '';
    s.on('data', (d) => (buf += d));
    s.on('end', () => res(+(buf.split(' ')[1] ?? 0)));
    s.on('error', () => res(0));
  });
}
if ((await statusWithHost('evil.example')) !== 403) fail('a wrong Host was not refused with 403');
ok('wrong Host -> 403');
const unauth = (await fetch(`http://127.0.0.1:${port}/api/watchlists`)).status;
if (unauth !== 401 && unauth !== 403) fail(`an unauthenticated request answered ${unauth}`);
ok(`unauthenticated data request -> ${unauth}`);

// --- alerts service --------------------------------------------------------------------------
const nodeName = WIN ? 'node.exe' : 'node';
const appProcs = () => descendants(child.pid);
const alertsPid = async () =>
  appProcs().find((p) => basename(p.path).toLowerCase() === nodeName)?.pid;
let alerts;
for (let i = 0; i < 60 && !alerts; i++) {
  alerts = await alertsPid();
  if (!alerts) await sleep(1000);
}
if (!alerts) fail('the alerts service is not running');
await sleep(5000);
if ((await alertsPid()) !== alerts) fail('the alerts service restarted or died (pid changed)');
ok(`alerts service running and stable (pid ${alerts})`);

// --- stop ------------------------------------------------------------------------------------
const before = appProcs();
if (WIN) {
  // A hard kill of the shell alone: the job objects must take the sidecars with it.
  execFileSync('taskkill', ['/F', '/PID', String(child.pid)]);
} else {
  child.kill('SIGTERM');
}
let left = [];
for (let i = 0; i < 30; i++) {
  await sleep(1000);
  left = stillRunning(before);
  if (left.length === 0) break;
}
if (left.length)
  fail(`processes left after stopping: ${left.map((p) => `${p.pid} ${p.path}`).join(', ')}`);
ok(WIN ? 'killing the shell took every sidecar down (job objects)' : 'SIGTERM stopped everything');
cleanup();
console.log('smoke test passed');
