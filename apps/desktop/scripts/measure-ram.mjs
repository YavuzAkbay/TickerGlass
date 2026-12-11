#!/usr/bin/env node
// Measures the memory of a running TickerGlass desktop app: the shell, its sidecars and its
// webview processes, summed. Run it in each state you want to compare and record the totals in
// docs/design/desktop-ram.md:
//   1. idle: window open on the default layout, 60 s after start;
//   2. busy: a chart and 5 live symbols in a watchlist;
//   3. tray: the window closed to the tray for 2 minutes.
// Usage: node apps/desktop/scripts/measure-ram.mjs [--pid=<shell pid>] [--json] [--label=<text>]
//
// What is counted, per OS (the closest thing to "memory this app costs the machine"):
//   Windows: private working set (Task Manager's "Memory" column) of the shell's process tree,
//            which includes the WebView2 processes (msedgewebview2.exe).
//   Linux:   PSS (shared pages split between their users) of the tree, which includes the
//            WebKitGTK web and network processes.
//   macOS:   RSS of the tree plus the WebKit XPC processes (launchd starts those, so they are not
//            in the tree; quit Safari and other WebKit apps first or they are counted too).
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const json = args.includes('--json');
const label = opt('label') ?? '';
const SHELL_NAMES = [
  'tickerglass',
  'tickerglass.exe',
  'tickerglass-desktop',
  'tickerglass-desktop.exe',
];

/** @typedef {{ pid: number, ppid: number, name: string, bytes: number }} Proc */

/** @returns {Proc[]} */
function windowsProcs() {
  // One CIM query: pid, parent and private working set of every process.
  const ps = `Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.IDProcess -ne 0 } | ForEach-Object { "$($_.IDProcess)\`t$($_.CreatingProcessID)\`t$($_.WorkingSetPrivate)\`t$($_.Name)" }`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [pid, ppid, bytes, name] = line.split('\t');
      // Perf counter names drop ".exe" and add "#n" for duplicates.
      return { pid: +pid, ppid: +ppid, bytes: +bytes, name: name.replace(/#\d+$/, '') + '.exe' };
    });
}

/** @returns {Proc[]} */
function linuxProcs() {
  const procs = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      // `comm` is in parentheses and may contain spaces: parse around the last ')'.
      const close = stat.lastIndexOf(')');
      const name = stat.slice(stat.indexOf('(') + 1, close);
      const ppid = +stat.slice(close + 2).split(' ')[1];
      let bytes = 0;
      try {
        const m = /^Pss:\s+(\d+) kB/m.exec(readFileSync(`/proc/${d}/smaps_rollup`, 'utf8'));
        bytes = m ? +m[1] * 1024 : 0;
      } catch {
        // Not ours to read (another user's process): it is not in our tree anyway.
      }
      procs.push({ pid: +d, ppid, name, bytes });
    } catch {
      // The process ended while we read it.
    }
  }
  return procs;
}

/** @returns {Proc[]} */
function macProcs() {
  const out = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,comm='], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      const comm = m[4];
      return { pid: +m[1], ppid: +m[2], bytes: +m[3] * 1024, name: comm.split('/').pop() };
    });
}

const procs =
  process.platform === 'win32'
    ? windowsProcs()
    : process.platform === 'linux'
      ? linuxProcs()
      : macProcs();

const pidArg = opt('pid');
const roots = pidArg
  ? procs.filter((p) => p.pid === +pidArg)
  : procs.filter((p) => SHELL_NAMES.includes(p.name.toLowerCase()));
if (roots.length === 0) {
  console.error('measure-ram: TickerGlass is not running (or pass --pid=<shell pid>)');
  process.exit(1);
}
const root = roots.find((r) => !roots.some((o) => o.pid === r.ppid)) ?? roots[0];

const children = new Map();
for (const p of procs) {
  if (!children.has(p.ppid)) children.set(p.ppid, []);
  children.get(p.ppid).push(p);
}
const tree = [];
const walk = (p) => {
  tree.push(p);
  for (const c of children.get(p.pid) ?? []) if (c.pid !== p.pid) walk(c);
};
walk(root);
if (process.platform === 'darwin') {
  for (const p of procs) {
    if (p.name.startsWith('com.apple.WebKit.') && !tree.includes(p)) tree.push(p);
  }
}

/** Groups processes into what they are: shell, api, alerts, webview, other. */
function role(p) {
  const n = p.name.toLowerCase();
  if (p === root) return 'shell';
  if (n.startsWith('tgapi')) return 'api (python)';
  if (n === 'node' || n === 'node.exe') return 'alerts (node)';
  if (n.includes('webview') || n.includes('webkit')) return 'webview';
  return 'other';
}
const byRole = new Map();
for (const p of tree) {
  const r = role(p);
  const e = byRole.get(r) ?? { bytes: 0, count: 0 };
  e.bytes += p.bytes;
  e.count += 1;
  byRole.set(r, e);
}
const total = tree.reduce((s, p) => s + p.bytes, 0);
const mb = (b) => (b / (1024 * 1024)).toFixed(1);

if (json) {
  const roles = Object.fromEntries([...byRole].map(([r, e]) => [r, +mb(e.bytes)]));
  console.log(
    JSON.stringify({
      label,
      os: process.platform,
      totalMB: +mb(total),
      roles,
      processes: tree.length,
    }),
  );
} else {
  const metric = { win32: 'private working set', linux: 'PSS', darwin: 'RSS' }[process.platform];
  console.log(`TickerGlass memory (${metric})${label ? ` - ${label}` : ''}`);
  for (const [r, e] of [...byRole].sort((a, b) => b[1].bytes - a[1].bytes)) {
    console.log(
      `  ${r.padEnd(14)} ${mb(e.bytes).padStart(8)} MB  (${e.count} process${e.count > 1 ? 'es' : ''})`,
    );
  }
  console.log(`  ${'total'.padEnd(14)} ${mb(total).padStart(8)} MB`);
}
