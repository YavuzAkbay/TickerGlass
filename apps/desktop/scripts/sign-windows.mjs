#!/usr/bin/env node
// Authenticode-signs the Windows sidecars (the frozen API's executable and its DLL/.pyd files)
// before Tauri bundles them. Tauri itself signs the app executable and the installer with the
// same command (`bundle.windows.signCommand`, passed by the release workflow).
//
// The command comes from WINDOWS_SIGN_COMMAND, with `%1` where the file path goes, so any
// signing method works without changes here, for example:
//   signtool sign /fd sha256 /tr http://timestamp.digicert.com /td sha256 /sha1 <thumbprint> %1
//   trusted-signing-cli -e <endpoint> -a <account> -c <profile> %1
// node.exe is left alone: it ships signed by the OpenJS Foundation.
// Usage: WINDOWS_SIGN_COMMAND=... node apps/desktop/scripts/sign-windows.mjs
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RES = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'resources');
const command = process.env.WINDOWS_SIGN_COMMAND;
if (!command || !command.includes('%1')) {
  console.error('sign-windows: set WINDOWS_SIGN_COMMAND to a command containing %1');
  process.exit(1);
}

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(exe|dll|pyd)$/i.test(name) && name.toLowerCase() !== 'node.exe') files.push(p);
  }
};
walk(join(RES, 'api'));
walk(join(RES, 'alerts'));

for (const file of files) {
  const r = spawnSync(command.replaceAll('%1', `"${file}"`), { shell: true, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`sign-windows: signing failed for ${file}`);
    process.exit(1);
  }
}
console.log(`sign-windows: signed ${files.length} files`);
