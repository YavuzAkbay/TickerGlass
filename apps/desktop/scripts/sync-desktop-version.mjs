#!/usr/bin/env node
// Makes the desktop app's version equal the root VERSION file (the single source of truth):
//   apps/desktop/package.json            "version"
//   apps/desktop/src-tauri/Cargo.toml    [package] version (Tauri reads the app version from it)
//   apps/desktop/src-tauri/Cargo.lock    the `tickerglass-desktop` package entry
//   apps/desktop/src-tauri/tauri.conf.json  "version" only if the key exists (it should not:
//                                        Tauri falls back to Cargo.toml, one place less to drift)
// Usage: node apps/desktop/scripts/sync-desktop-version.mjs [--check]
//   --check  change nothing; exit 1 listing every file that differs (CI).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const TAURI = join(ROOT, 'apps', 'desktop', 'src-tauri');
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const CRATE = 'tickerglass-desktop';

const version = readFileSync(join(ROOT, 'VERSION'), 'utf8').trim();
if (!SEMVER.test(version)) {
  console.error(`sync-desktop-version: VERSION "${version}" is not a semantic version`);
  process.exit(1);
}

/** Each target: file + a function from old text to new text (throws when the pattern is absent). */
function replaceOnce(text, re, replacement, what) {
  if (!re.test(text)) throw new Error(`cannot find ${what}`);
  return text.replace(re, replacement);
}

const targets = [
  {
    file: join(ROOT, 'apps', 'desktop', 'package.json'),
    update: (t, v) => replaceOnce(t, /^(\s*"version":\s*")[^"]*(")/m, `$1${v}$2`, '"version"'),
  },
  {
    file: join(TAURI, 'Cargo.toml'),
    // The first `version = ` after `[package]` (before the next table).
    update: (t, v) =>
      replaceOnce(
        t,
        /(\[package\][^[]*?\nversion\s*=\s*")[^"]*(")/,
        `$1${v}$2`,
        '[package] version',
      ),
  },
  {
    file: join(TAURI, 'Cargo.lock'),
    update: (t, v) =>
      replaceOnce(
        t,
        // `\r?`: a Windows checkout (core.autocrlf) has CRLF line endings.
        new RegExp(`(\\[\\[package\\]\\]\\r?\\nname = "${CRATE}"\\r?\\nversion = ")[^"]*(")`),
        `$1${v}$2`,
        `the ${CRATE} entry`,
      ),
  },
  {
    file: join(TAURI, 'tauri.conf.json'),
    update: (t, v) =>
      /^\s*"version"\s*:/m.test(t)
        ? replaceOnce(t, /^(\s*"version":\s*")[^"]*(")/m, `$1${v}$2`, '"version"')
        : t,
  },
];

const check = process.argv.includes('--check');
const drift = [];
for (const { file, update } of targets) {
  const name = relative(ROOT, file);
  let before;
  try {
    before = readFileSync(file, 'utf8');
  } catch (e) {
    console.error(`sync-desktop-version: cannot read ${name}: ${e.message}`);
    process.exit(1);
  }
  let after;
  try {
    after = update(before, version);
  } catch (e) {
    console.error(`sync-desktop-version: ${name}: ${e.message}`);
    process.exit(1);
  }
  if (after === before) continue;
  drift.push(name);
  if (!check) writeFileSync(file, after);
}

if (check) {
  if (drift.length > 0) {
    console.error(`desktop version drift: VERSION is ${version} but these differ:`);
    for (const f of drift) console.error(`  ${f}`);
    console.error('fix: node apps/desktop/scripts/sync-desktop-version.mjs');
    process.exit(1);
  }
  console.log(`desktop version in sync (${version})`);
} else if (drift.length > 0) {
  console.log(`desktop version set to ${version}: ${drift.join(', ')}`);
} else {
  console.log(`desktop version already ${version}`);
}
