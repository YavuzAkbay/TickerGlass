#!/usr/bin/env node
// Builds the desktop sidecars into apps/desktop/src-tauri/resources/ (gitignored):
//   web/     apps/web/dist (the API serves it)
//   api/     PyInstaller onedir freeze of the API (`api/tgapi`)
//   alerts/  pinned Node 24 + services/alerts dist + isolated-vm (+ alerts-launch.mjs)
// Idempotent: a step is skipped when its inputs are unchanged (stamp in .cache/stamps).
// Usage: node scripts/build-sidecars.mjs [--force] [--only=web,api,alerts,notices]
// Targets: macOS Apple Silicon, Windows x64, Linux x64 (glibc; build on the oldest distro the
// AppImage should run on, the CI uses Ubuntu 22.04). Each has its own pinned Node + prebuild.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, '..');
const ROOT = resolve(DESKTOP, '..', '..');
const RES = join(DESKTOP, 'src-tauri', 'resources');
const CACHE = join(DESKTOP, '.cache');
const STAMPS = join(CACHE, 'stamps');

// Pinned runtime for the alerts service. The hash comes from the official SHASUMS256.txt
// (https://nodejs.org/dist/v24.24.0/SHASUMS256.txt); bump both together.
const NODE_VERSION = '24.24.0';
// `dist`: the name nodejs.org uses; `prebuild`: isolated-vm's prebuilds/ folder.
const NODE_TARGETS = {
  'darwin-arm64': {
    dist: 'darwin-arm64',
    archive: 'tar.gz',
    prebuild: 'darwin-arm64',
    sha256: 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
  },
  'win32-x64': {
    dist: 'win-x64',
    archive: 'zip',
    prebuild: 'win32-x64',
    sha256: '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',
  },
  'linux-x64': {
    dist: 'linux-x64',
    archive: 'tar.gz',
    prebuild: 'linux-x64',
    sha256: 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
  },
};
const WIN = process.platform === 'win32';
const EXE = WIN ? '.exe' : '';

const args = process.argv.slice(2);
const force = args.includes('--force');
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;

const target = `${process.platform}-${process.arch}`;
const nodeTarget = NODE_TARGETS[target];
if (!nodeTarget) {
  console.error(
    `build-sidecars: unsupported platform ${target} (supported: ${Object.keys(NODE_TARGETS).join(', ')})`,
  );
  process.exit(1);
}
const VERSION = readFileSync(join(ROOT, 'VERSION'), 'utf8').trim();

function run(cmd, cmdArgs, opts = {}) {
  console.log(`$ ${cmd} ${cmdArgs.join(' ')}`);
  // pnpm is a .cmd shim on Windows, which Node only starts through a shell.
  // (One command string: Node deprecates passing an args array together with `shell`.)
  const shell = WIN && cmd === 'pnpm';
  const r = shell
    ? spawnSync([cmd, ...cmdArgs].join(' '), { stdio: 'inherit', cwd: ROOT, shell, ...opts })
    : spawnSync(cmd, cmdArgs, { stdio: 'inherit', cwd: ROOT, ...opts });
  if (r.error || r.status !== 0) {
    console.error(
      `build-sidecars: "${cmd}" failed (${r.error ? r.error.message : `exit ${r.status}`})`,
    );
    process.exit(1);
  }
}

// Pinned build tools of the API freeze (versions are part of the api fingerprint). Bump them
// deliberately, then rebuild with --force and run the frozen-binary checks.
const PYINSTALLER = 'pyinstaller==6.22.3';
const PYINSTALLER_HOOKS = 'pyinstaller-hooks-contrib==2026.11';

// Build output / dependency folders, by exact path from the repo root (a source folder that
// merely shares a name, e.g. `api/src/x/dist`, is still hashed). `__pycache__` is the one
// name-based rule: bytecode caches are never source.
const OUTPUT_DIRS = new Set([
  'apps/web/dist',
  'apps/web/node_modules',
  'services/alerts/dist',
  'services/alerts/node_modules',
  'api/.venv',
  'apps/desktop/.cache',
  'apps/desktop/src-tauri/target',
  'apps/desktop/src-tauri/resources',
  'apps/desktop/node_modules',
  'node_modules',
]);
const PACKAGE_OUTPUT = /^packages\/[^/]+\/(dist|node_modules)$/;
function isOutputDir(rel) {
  return OUTPUT_DIRS.has(rel) || PACKAGE_OUTPUT.test(rel) || rel.split('/').pop() === '__pycache__';
}

/** Hash of the contents of every file under `paths` (relative to the repo root). */
function fingerprint(paths, extra = '') {
  const h = createHash('sha256').update(extra);
  const walk = (p) => {
    if (!existsSync(p)) return;
    const rel = relative(ROOT, p).split(sep).join('/');
    const st = statSync(p);
    if (st.isDirectory()) {
      if (isOutputDir(rel)) return;
      for (const name of readdirSync(p).sort()) walk(join(p, name));
    } else {
      const content = createHash('sha256').update(readFileSync(p)).digest('hex');
      h.update(`${rel}\0${content}\n`);
    }
  };
  paths.forEach((p) => walk(join(ROOT, p)));
  return h.digest('hex');
}

function step(name, inputs, outputs, build, extra = '') {
  if (only && !only.has(name)) return;
  const stampFile = join(STAMPS, name);
  const fp = fingerprint(inputs, extra);
  const upToDate =
    !force &&
    existsSync(stampFile) &&
    readFileSync(stampFile, 'utf8') === fp &&
    outputs.every((o) => existsSync(join(RES, o)));
  if (upToDate) {
    console.log(`[${name}] up to date`);
    return;
  }
  console.log(`[${name}] building`);
  rmSync(stampFile, { force: true });
  build();
  mkdirSync(STAMPS, { recursive: true });
  writeFileSync(stampFile, fp);
}

/** Replaces `dest` with `src` atomically enough: build next to it, then swap. */
/**
 * Linux only: make every shared library in the frozen API resolvable on its own (by `ldd`).
 * PyInstaller flattens bundled libraries such as numpy's `libscipy_openblas64_*.so` into
 * `_internal/` and the frozen app finds them through the bootloader's LD_LIBRARY_PATH, but the
 * extension modules keep their wheel RUNPATH (`$ORIGIN/../../numpy.libs`, which does not exist).
 * The AppImage bundler (linuxdeploy) resolves the dependencies of every ELF file in the AppDir
 * and aborts on one it cannot find, so add `$ORIGIN/<path to _internal>` where needed.
 */
function fixLinuxRunpaths(appDir) {
  const internal = join(appDir, '_internal');
  const unresolved = (file) => {
    const r = spawnSync('ldd', [file], { encoding: 'utf8' });
    return (r.stdout || '')
      .split('\n')
      .filter((l) => l.includes('=> not found'))
      .map((l) => l.trim().split(/\s+/)[0]);
  };
  const isElf = (file) => {
    const fd = openSync(file, 'r');
    const head = Buffer.alloc(4);
    try {
      readSync(fd, head, 0, 4, 0);
    } finally {
      closeSync(fd);
    }
    return head.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
  };
  const missing = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile() && isElf(p)) {
        const libs = unresolved(p);
        if (libs.length === 0) continue;
        if (libs.every((lib) => existsSync(join(internal, lib)))) {
          const rel = relative(dirname(p), internal);
          run('patchelf', ['--add-rpath', rel ? `$ORIGIN/${rel}` : '$ORIGIN', p]);
        }
        const still = unresolved(p);
        if (still.length) missing.push(`${relative(appDir, p)}: ${still.join(', ')}`);
      }
    }
  };
  walk(appDir);
  if (missing.length) {
    console.error(
      `build-sidecars: unresolved libraries in the frozen API:\n  ${missing.join('\n  ')}`,
    );
    process.exit(1);
  }
}

function install(src, dest) {
  const tmp = `${dest}.new`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, tmp, { recursive: true, verbatimSymlinks: true });
  rmSync(dest, { recursive: true, force: true });
  renameSync(tmp, dest);
}

const packagesSrc = ['packages'];

// --- web -----------------------------------------------------------------------------------
const rootInputs = ['pnpm-lock.yaml', 'package.json', 'tsconfig.base.json'];
step('web', ['apps/web', 'VERSION', ...rootInputs, ...packagesSrc], ['web/index.html'], () => {
  run('pnpm', ['--filter', '@tickerglass/web', 'build'], {
    env: { ...process.env, TICKERGLASS_VERSION: VERSION },
  });
  install(join(ROOT, 'apps/web/dist'), join(RES, 'web'));
});

// --- api -----------------------------------------------------------------------------------
step(
  'api',
  [
    'api/src',
    'api/pyproject.toml',
    'api/uv.lock',
    'apps/desktop/sidecars/tgapi.spec',
    'apps/desktop/sidecars/launcher.py',
  ],
  [`api/tgapi/tgapi${EXE}`],
  () => {
    const dist = join(CACHE, 'pyinstaller', 'dist');
    rmSync(dist, { recursive: true, force: true });
    run(
      'uv',
      [
        'run',
        '--project',
        'api',
        '--with',
        PYINSTALLER,
        '--with',
        PYINSTALLER_HOOKS,
        'pyinstaller',
        '--noconfirm',
        '--clean',
        '--distpath',
        dist,
        '--workpath',
        join(CACHE, 'pyinstaller', 'build'),
        join(DESKTOP, 'sidecars', 'tgapi.spec'),
      ],
      {
        // Always freeze uv's own standalone Python. A system "framework" Python (the CI runner
        // has one) is bundled with symlinks that Tauri turns into copies, and Apple's
        // notarization then rejects their signatures. Its own venv leaves api/.venv alone.
        env: {
          ...process.env,
          UV_PYTHON_PREFERENCE: 'only-managed',
          UV_PROJECT_ENVIRONMENT: join(CACHE, 'pyinstaller', 'venv'),
        },
      },
    );
    if (process.platform === 'linux') fixLinuxRunpaths(join(dist, 'tgapi'));
    install(join(dist, 'tgapi'), join(RES, 'api', 'tgapi'));
  },
  `${PYINSTALLER}\n${PYINSTALLER_HOOKS}\n${VERSION}\nmanaged-python${process.platform === 'linux' ? '\nlinux-runpath' : ''}`,
);

// --- alerts --------------------------------------------------------------------------------
async function sha256File(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}

const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

async function ensureNodeTarball() {
  const name = `node-v${NODE_VERSION}-${nodeTarget.dist}.${nodeTarget.archive}`;
  const dir = join(CACHE, 'node');
  const file = join(dir, name);
  mkdirSync(dir, { recursive: true });
  if (existsSync(file) && (await sha256File(file)) === nodeTarget.sha256) return file;
  const url = `https://nodejs.org/dist/v${NODE_VERSION}/${name}`;
  console.log(`downloading ${url}`);
  // The timeout covers the body too: a stalled connection fails the build instead of hanging.
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const tmp = `${file}.part`;
  writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  const got = await sha256File(tmp);
  if (got !== nodeTarget.sha256) {
    rmSync(tmp, { force: true });
    throw new Error(`Node archive checksum mismatch: expected ${nodeTarget.sha256}, got ${got}`);
  }
  renameSync(tmp, file);
  return file;
}

function resolveFrom(dir, pkg) {
  // Both isolated-vm and its node-gyp-build live in pnpm's store: resolve real paths.
  const r = spawnSync(
    process.execPath,
    [
      '-e',
      `process.stdout.write(require('path').dirname(require.resolve(${JSON.stringify(pkg + '/package.json')}, {paths:[${JSON.stringify(dir)}]})))`,
    ],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`cannot resolve ${pkg} from ${dir}: ${r.stderr}`);
  return r.stdout.trim();
}

function copyFiltered(src, dest, keep) {
  cpSync(src, dest, { recursive: true, filter: (p) => keep(relative(src, p)) });
}

async function buildAlerts() {
  run('pnpm', ['--filter', '@tickerglass/alerts-service', 'build'], {
    env: { ...process.env, TICKERGLASS_VERSION: VERSION },
  });
  const tarball = await ensureNodeTarball();
  const stage = join(CACHE, 'alerts-stage');
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  // node binary only (the tarball also has npm, headers, docs: ~100 MB we do not need).
  const extract = join(CACHE, 'node', 'extract');
  rmSync(extract, { recursive: true, force: true });
  mkdirSync(extract, { recursive: true });
  const top = `node-v${NODE_VERSION}-${nodeTarget.dist}`;
  // Windows zips have node.exe at the top; the Unix tarballs have bin/node.
  const nodeRel = WIN ? `${top}/node.exe` : `${top}/bin/node`;
  // Windows' own bsdtar reads zips (and C:\ paths); an MSYS/Git tar earlier in PATH does not.
  const tar = WIN ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  run(tar, ['-xf', tarball, '-C', extract, nodeRel, `${top}/LICENSE`], { cwd: extract });
  cpSync(join(extract, ...nodeRel.split('/')), join(stage, `node${EXE}`));
  cpSync(join(extract, top, 'LICENSE'), join(stage, 'LICENSE-node'));

  // service bundles: index.js, isolate.js and scripthost.js must stay together.
  cpSync(join(ROOT, 'services/alerts/dist'), join(stage, 'dist'), { recursive: true });
  cpSync(join(HERE, '..', 'sidecars', 'alerts-launch.mjs'), join(stage, 'alerts-launch.mjs'));
  writeFileSync(join(stage, 'package.json'), '{"type":"module"}\n');

  // isolated-vm with only this platform's prebuilt addon, and node-gyp-build (it loads it).
  const ivm = resolveFrom(join(ROOT, 'services/alerts'), 'isolated-vm');
  const gyp = resolveFrom(ivm, 'node-gyp-build');
  const prebuild = nodeTarget.prebuild;
  const nm = join(stage, 'node_modules');
  copyFiltered(ivm, join(nm, 'isolated-vm'), (rel) => {
    if (rel === '') return true;
    const parts = rel.split(sep);
    // The shipped Node is glibc-linked: musl builds (Alpine) are never loaded.
    if (parts[0] === 'prebuilds') {
      return parts.length === 1 || (parts[1] === prebuild && !rel.endsWith('.musl.node'));
    }
    return ['package.json', 'isolated-vm.js', 'include.js', 'LICENSE'].includes(rel);
  });
  copyFiltered(gyp, join(nm, 'node-gyp-build'), (rel) => {
    if (rel === '') return true;
    return !rel.split(sep).includes('node_modules') && !rel.endsWith('.md');
  });
  if (
    !readdirSync(join(nm, 'isolated-vm', 'prebuilds', prebuild)).some((f) => f.endsWith('.node'))
  ) {
    throw new Error(`isolated-vm has no ${prebuild} prebuilt addon`);
  }
  install(stage, join(RES, 'alerts'));
}

if (!only || only.has('alerts')) {
  const fp = fingerprint(
    [
      'services/alerts/src',
      'services/alerts/package.json',
      'apps/desktop/sidecars/alerts-launch.mjs',
      ...rootInputs,
      ...packagesSrc,
    ],
    `${NODE_VERSION}${target}${VERSION}`,
  );
  const stampFile = join(STAMPS, 'alerts');
  if (
    !force &&
    existsSync(stampFile) &&
    readFileSync(stampFile, 'utf8') === fp &&
    existsSync(join(RES, 'alerts', `node${EXE}`))
  ) {
    console.log('[alerts] up to date');
  } else {
    console.log('[alerts] building');
    rmSync(stampFile, { force: true });
    try {
      await buildAlerts();
    } catch (e) {
      console.error(`build-sidecars: alerts failed: ${e.message}`);
      process.exit(1);
    }
    mkdirSync(STAMPS, { recursive: true });
    writeFileSync(stampFile, fp);
  }
}
// --- notices (Windows, Linux) ---------------------------------------------------------------
// macOS ships the committed src-tauri/THIRD_PARTY_NOTICES.md (checked in CI). The other
// platforms bundle different packages and crates: their notices are generated from this build.
if (process.platform !== 'darwin' && (!only || only.has('notices'))) {
  run(process.execPath, [
    join(HERE, 'gen-notices.mjs'),
    '--out',
    join(RES, 'notices', 'THIRD_PARTY_NOTICES.md'),
  ]);
}
console.log(`sidecars ready in ${relative(ROOT, RES)}`);
