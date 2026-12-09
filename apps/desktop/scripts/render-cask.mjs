#!/usr/bin/env node
// Fills packaging/homebrew/tickerglass.rb.template: the version, the DMG's SHA-256, the bundle
// id and the minimum macOS (both read from src-tauri/tauri.conf.json, so a change of either is
// one edit there).
// Usage: node scripts/render-cask.mjs (--dmg <file> | --sha256 <hex>) [--version <x.y.z>] [--out <file>]
// The version defaults to the root VERSION file. Without --out the cask goes to stdout.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, '..');
const ROOT = resolve(DESKTOP, '..', '..');

// macOS major version -> Homebrew's symbol.
const MACOS_NAMES = { 12: 'monterey', 13: 'ventura', 14: 'sonoma', 15: 'sequoia', 26: 'tahoe' };

function fail(msg) {
  console.error(`render-cask: ${msg}`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const version = opt('--version') ?? readFileSync(join(ROOT, 'VERSION'), 'utf8').trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`"${version}" is not a plain x.y.z version`);

let sha256 = opt('--sha256');
const dmg = opt('--dmg');
if (dmg) sha256 = createHash('sha256').update(readFileSync(dmg)).digest('hex');
if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) fail('give --dmg <file> or a 64-hex --sha256');

const conf = JSON.parse(readFileSync(join(DESKTOP, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const bundleId = conf.identifier;
if (!/^[A-Za-z0-9.-]+$/.test(bundleId ?? ''))
  fail(`bad identifier in tauri.conf.json: ${bundleId}`);
const minMajor = Number.parseInt(conf.bundle?.macOS?.minimumSystemVersion ?? '', 10);
const minMacos = MACOS_NAMES[minMajor];
if (!minMacos) fail(`no Homebrew name for minimumSystemVersion ${minMajor} (extend MACOS_NAMES)`);

const template = readFileSync(
  join(DESKTOP, 'packaging', 'homebrew', 'tickerglass.rb.template'),
  'utf8',
);
const cask = template
  .replaceAll('{{VERSION}}', version)
  .replaceAll('{{SHA256}}', sha256)
  .replaceAll('{{BUNDLE_ID}}', bundleId)
  .replaceAll('{{MIN_MACOS}}', minMacos);
if (cask.includes('{{')) fail('an unfilled placeholder is left in the template');

const outFile = opt('--out');
if (outFile) writeFileSync(outFile, cask);
else process.stdout.write(cask);
