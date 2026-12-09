#!/usr/bin/env bash
# Smoke test of the artifacts that are SHIPPED, not of the build folder:
#   - the DMG is mounted read-only, the app is copied out of it into a temp dir and
#     smoke-app.sh runs on that copy (what a user gets after dragging the app out);
#   - the updater archive (.app.tar.gz) is extracted and the app inside must pass
#     `codesign --verify --deep --strict` (and `spctl -a -vv` with --notarized): the updater
#     swaps exactly these bytes into an installed app.
# Usage: scripts/smoke-artifacts.sh --dmg <file.dmg> --updater <file.app.tar.gz> [--notarized]
set -euo pipefail

DMG=""
TAR=""
NOTARIZED=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dmg) shift; DMG="${1:?--dmg needs a file}" ;;
    --updater) shift; TAR="${1:?--updater needs a file}" ;;
    --notarized) NOTARIZED=(--notarized) ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
if [ ! -f "$DMG" ] || [ ! -f "$TAR" ]; then
  echo "usage: $0 --dmg <file.dmg> --updater <file.app.tar.gz> [--notarized]" >&2
  exit 2
fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

# Canonical (symlink-free) path: Tauri refuses to locate its resources when the app is started
# through a symlink (/tmp, /var/folders are links on macOS).
WORK="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/tg-artifacts.XXXXXX")" && pwd -P)"
MOUNT="$WORK/mount"
mkdir -p "$MOUNT" "$WORK/from-dmg" "$WORK/from-updater"
ATTACHED=0
cleanup() {
  if [ "$ATTACHED" = 1 ]; then hdiutil detach "$MOUNT" -force >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# --- updater archive ------------------------------------------------------------------------
tar -xzf "$TAR" -C "$WORK/from-updater"
UPD_APP="$(find "$WORK/from-updater" -maxdepth 1 -name '*.app' -type d | head -1)"
[ -n "$UPD_APP" ] || fail "no .app inside $TAR"
codesign --verify --deep --strict "$UPD_APP" || fail "updater app: codesign --verify --deep --strict"
ok "updater archive: signature valid"
if [ "${#NOTARIZED[@]}" -gt 0 ]; then
  spctl -a -vv -t exec "$UPD_APP" || fail "updater app: spctl rejected it"
  ok "updater archive: Gatekeeper accepts it"
fi

# --- DMG ------------------------------------------------------------------------------------
hdiutil attach -nobrowse -readonly -noverify -mountpoint "$MOUNT" "$DMG" >/dev/null || fail "cannot mount $DMG"
ATTACHED=1
DMG_APP="$(find "$MOUNT" -maxdepth 1 -name '*.app' -type d | head -1)"
[ -n "$DMG_APP" ] || fail "no .app in the DMG"
ditto "$DMG_APP" "$WORK/from-dmg/$(basename "$DMG_APP")"
hdiutil detach "$MOUNT" >/dev/null && ATTACHED=0
ok "app copied out of the DMG"

bash "$HERE/smoke-app.sh" "$WORK/from-dmg/$(basename "$DMG_APP")" ${NOTARIZED[@]+"${NOTARIZED[@]}"}
echo "ARTIFACTS OK"
