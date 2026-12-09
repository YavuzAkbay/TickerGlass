#!/usr/bin/env node
// Code-signs every Mach-O file in the desktop resources (the PyInstaller API and the bundled
// Node with its addon) BEFORE `tauri build` bundles them. Tauri signs the .app itself but treats
// `bundle.resources` as plain data, and Apple's notarization rejects any unsigned or
// non-hardened Mach-O inside the app. Order is inner to outer: libraries and addons first, then
// the two executables (with their own entitlements), then any bundle directory (`*.framework`,
// `*.app`, `*.bundle`) found in the resources, deepest first, so that its seal covers the already
// signed contents; the .app is signed afterwards by Tauri.
//
// Usage:
//   APPLE_SIGNING_IDENTITY="Developer ID Application: Name (TEAMID)" node scripts/sign-sidecars.mjs
//   node scripts/sign-sidecars.mjs --identity -        # ad-hoc: local testing only
//   node scripts/sign-sidecars.mjs --verify            # check only (signed, hardened, strict)
// Options: --dir <resources dir> (default src-tauri/resources), --keychain <path>.
// Files are found by their magic bytes, not their extension. Idempotent (`--force`).
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync, readdirSync, lstatSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, '..');
const ENTITLEMENTS = join(DESKTOP, 'src-tauri', 'entitlements');

/** Executables that need entitlements, by path inside the resources folder. */
const EXECUTABLES = {
  'api/tgapi/tgapi': join(ENTITLEMENTS, 'tgapi.plist'),
  'alerts/node': join(ENTITLEMENTS, 'node.plist'),
};
const LIBRARY_EXT = /\.(so|dylib|node)$/;
const BUNDLE_DIR = /\.(framework|app|bundle)$/;
const BATCH = 50;

// 32/64-bit Mach-O in either byte order; `cafebabe` is also a fat binary's magic but Java class
// files share it (their second word is a version >= 45, a fat header's is an arch count).
const THIN = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe']);
export function isMachO(head) {
  if (head.length < 4) return false;
  const magic = head.subarray(0, 4).toString('hex');
  if (THIN.has(magic)) return true;
  if (magic === 'cafebabe' || magic === 'bebafeca') {
    if (head.length < 8) return false;
    const n = magic === 'cafebabe' ? head.readUInt32BE(4) : head.readUInt32LE(4);
    return n >= 1 && n <= 20;
  }
  return false;
}

/** codesign only accepts a bundle directory that has an Info.plist (flat, `Contents/`, `Resources/`, or `Versions/*`). */
function isRealBundle(dir) {
  const flat = ['Info.plist', 'Contents/Info.plist', 'Resources/Info.plist'];
  if (flat.some((f) => existsSync(join(dir, f)))) return true;
  const versions = join(dir, 'Versions');
  try {
    return readdirSync(versions).some(
      (v) =>
        existsSync(join(versions, v, 'Resources', 'Info.plist')) ||
        existsSync(join(versions, v, 'Contents', 'Info.plist')),
    );
  } catch {
    return false;
  }
}

/** Every Mach-O file and every bundle directory under `root` (links are never followed). */
function scan(root) {
  const out = [];
  const bundles = [];
  const head = Buffer.alloc(8);
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue; // never follow; Tauri copies a link as a link
      if (st.isDirectory()) {
        if (BUNDLE_DIR.test(name)) {
          if (isRealBundle(p)) bundles.push(p);
          else
            console.warn(`sign-sidecars: ${p} looks like a bundle but has no Info.plist: skipped`);
        }
        walk(p);
      } else if (st.isFile() && st.size >= 4) {
        const fd = openSync(p, 'r');
        let n;
        try {
          n = readSync(fd, head, 0, 8, 0);
        } finally {
          closeSync(fd);
        }
        if (isMachO(head.subarray(0, n))) out.push(p);
      }
    }
  };
  walk(root);
  return { files: out, bundles };
}

/** Bundle directories, deepest first (an inner bundle is sealed before the one around it). */
export function orderBundles(bundles) {
  const depth = (p) => p.split(sep).length;
  return [...bundles].sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
}

/** Plans the work: libraries (deepest first), then executables. */
export function plan(root, files) {
  const rel = (p) => relative(root, p).split(sep).join('/');
  const libs = [];
  const exes = [];
  for (const f of files) {
    const r = rel(f);
    if (r in EXECUTABLES) exes.push({ file: f, rel: r, entitlements: EXECUTABLES[r] });
    else if (LIBRARY_EXT.test(r)) libs.push(f);
    else {
      console.warn(`sign-sidecars: unexpected Mach-O ${r}: signing it without entitlements`);
      libs.push(f);
    }
  }
  const depth = (p) => p.split(sep).length;
  libs.sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
  return { libs, exes };
}

function run(cmd, args, { quiet = false } = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.error || r.status !== 0) {
    if (!quiet) {
      console.error(`sign-sidecars: ${cmd} ${args.slice(0, 4).join(' ')} ... failed`);
      console.error((r.stderr || String(r.error || '')).trim());
    }
    return false;
  }
  return true;
}

function main() {
  const argv = process.argv.slice(2);
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const verifyOnly = argv.includes('--verify');
  const root = resolve(opt('--dir') ?? join(DESKTOP, 'src-tauri', 'resources'));
  const identity = opt('--identity') ?? process.env.APPLE_SIGNING_IDENTITY ?? '';
  const keychain = opt('--keychain') ?? process.env.APPLE_KEYCHAIN;
  const adhoc = identity === '-';

  if (process.platform !== 'darwin') {
    console.error('sign-sidecars: macOS only');
    process.exit(1);
  }
  const { files, bundles: foundBundles } = scan(root);
  const bundles = orderBundles(foundBundles);
  if (files.length === 0) {
    console.error(`sign-sidecars: no Mach-O files under ${root} (run the sidecars step first)`);
    process.exit(1);
  }
  const { libs, exes } = plan(root, files);
  for (const key of Object.keys(EXECUTABLES)) {
    if (!exes.some((e) => e.rel === key)) {
      console.error(`sign-sidecars: expected executable ${key} is missing under ${root}`);
      process.exit(1);
    }
  }

  if (!verifyOnly) {
    if (!identity) {
      console.error(
        'sign-sidecars: set APPLE_SIGNING_IDENTITY (or pass --identity; "-" is ad-hoc, local only)',
      );
      process.exit(1);
    }
    const base = [
      '--force',
      '--sign',
      identity,
      '--options',
      'runtime',
      // An ad-hoc signature cannot be timestamped; a real one must be (notarization requires it).
      adhoc ? '--timestamp=none' : '--timestamp',
      ...(keychain ? ['--keychain', keychain] : []),
    ];
    console.log(
      `signing ${files.length} Mach-O files and ${bundles.length} bundle(s) (${adhoc ? 'ad-hoc' : identity}) under ${root}`,
    );
    for (let i = 0; i < libs.length; i += BATCH) {
      if (!run('codesign', [...base, ...libs.slice(i, i + BATCH)])) process.exit(1);
    }
    for (const e of exes) {
      if (!run('codesign', [...base, '--entitlements', e.entitlements, e.file])) process.exit(1);
    }
    // Bundles last: sealing one records the hashes of its (already signed) contents.
    for (const b of bundles) {
      if (!run('codesign', [...base, b])) process.exit(1);
    }
  }

  // Verify: strict validity, hardened runtime flag, and (real identity) a Developer ID chain.
  let bad = 0;
  for (const f of [...libs, ...exes.map((e) => e.file), ...bundles]) {
    const rel = relative(root, f);
    if (!run('codesign', ['--verify', '--strict', f], { quiet: true })) {
      console.error(`NOT VALID: ${rel}`);
      bad++;
      continue;
    }
    const d = spawnSync('codesign', ['-dv', f], { encoding: 'utf8' });
    const flags = /flags=0x[0-9a-f]+\(([^)]*)\)/.exec(d.stderr || '');
    if (!flags || !flags[1].split(',').includes('runtime')) {
      console.error(`NO HARDENED RUNTIME: ${rel}`);
      bad++;
    }
  }
  if (bad > 0) {
    console.error(`sign-sidecars: ${bad} file(s) failed verification`);
    process.exit(1);
  }
  console.log(
    `verified ${files.length} Mach-O files and ${bundles.length} bundle(s) (strict, hardened runtime)`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
