#!/usr/bin/env bash
# Smoke test of a BUILT TickerGlass.app: launches it with a throw-away HOME, then checks that
#   - the code signature is valid (`codesign --verify --deep --strict`), every sidecar Mach-O is
#     signed with the hardened runtime, and (--notarized) Gatekeeper accepts it and the
#     notarization ticket is stapled (`spctl -a -vv`, `xcrun stapler validate`);
#   - the API answers /api/health with 200, a wrong Host header gets 403, and an
#     unauthenticated data request is refused;
#   - the alerts service (bundled node) is running, stays the same process for a while, and the API
#     reports it online (its heartbeat arrived: `GET /api/alerts/service`);
#   - SIGTERM stops everything: no process of the bundle is left.
# Usage: scripts/smoke-app.sh <path/to/TickerGlass.app> [--notarized] [--timeout <seconds>]
# The app starts hidden (menu bar only), so no window appears. Needs macOS. Refuses to run when a
# process of that app path is already running (the cleanup kills every process of the path).
set -euo pipefail

APP="${1:-}"
shift || true
NOTARIZED=0
TIMEOUT=300 # first launch: database migration + cold start of the frozen API
while [ $# -gt 0 ]; do
  case "$1" in
    --notarized) NOTARIZED=1 ;;
    --timeout) shift; TIMEOUT="${1:?--timeout needs seconds}" ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
if [ -z "$APP" ] || [ ! -d "$APP/Contents/MacOS" ]; then
  echo "usage: $0 <path/to/TickerGlass.app> [--notarized] [--timeout <seconds>]" >&2
  exit 2
fi
APP="$(cd "$APP" && pwd)"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# A path as an extended regular expression (for pgrep/pkill -f).
re_escape() { printf '%s' "$1" | sed 's/[][\.*^$+?(){}|\/]/\\&/g'; }
APP_RE="$(re_escape "$APP")"

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

if pgrep -f -- "$APP_RE/Contents/" >/dev/null; then
  echo "refusing to run: a process of $APP is already running (quit it first)" >&2
  exit 2
fi

BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist")"
EXE_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Contents/Info.plist")"

# --- signature -------------------------------------------------------------------------------
codesign --verify --deep --strict "$APP" || fail "codesign --verify --deep --strict"
ok "app signature valid"
node "$HERE/sign-sidecars.mjs" --verify --dir "$APP/Contents/Resources" || fail "sidecar signatures"
ok "sidecars signed (strict, hardened runtime)"
if [ "$NOTARIZED" = 1 ]; then
  spctl -a -vv -t exec "$APP" || fail "spctl rejected the app"
  xcrun stapler validate "$APP" || fail "no stapled notarization ticket"
  ok "Gatekeeper accepts the app and the ticket is stapled"
fi

# --- launch in a sandboxed HOME -------------------------------------------------------------
TMP_HOME="$(cd "$(mktemp -d /tmp/tg-smoke.XXXXXX)" && pwd -P)"
# Tauri cannot locate its resources when the app is started through a symlink (/tmp is one).
APP_REAL="$(cd "$(dirname "$APP")" && pwd -P)/$(basename "$APP")"
[ "$APP_REAL" = "$APP" ] || fail "run the app from a path without symlinks: $APP_REAL"
APP_PID=""
cleanup() {
  if [ -n "$APP_PID" ] && kill -0 "$APP_PID" 2>/dev/null; then
    kill -TERM "$APP_PID" 2>/dev/null || true
    sleep 3
    kill -KILL "$APP_PID" 2>/dev/null || true
  fi
  # Never leave a sidecar of this bundle behind, whatever happened.
  pkill -KILL -f -- "$APP_RE/Contents/" 2>/dev/null || true
  rm -rf "$TMP_HOME"
}
trap cleanup EXIT

DATA="$TMP_HOME/Library/Application Support/$BUNDLE_ID"
LOGS="$TMP_HOME/Library/Logs/$BUNDLE_ID"
mkdir -p "$DATA"
# An answered chooser: local mode, so the services start without asking anything.
echo '{"mode":"local"}' > "$DATA/desktop.json"

HOME="$TMP_HOME" "$APP/Contents/MacOS/$EXE_NAME" --hidden >"$TMP_HOME/app.out" 2>&1 &
APP_PID=$!

bundle_procs() { pgrep -f -- "$APP_RE/Contents/" || true; }

port=""
deadline=$((SECONDS + TIMEOUT))
while [ $SECONDS -lt $deadline ]; do
  kill -0 "$APP_PID" 2>/dev/null || { cat "$TMP_HOME/app.out" >&2; fail "the app exited during start"; }
  if [ -f "$LOGS/api.log" ]; then
    port="$(sed -n 's/.*TG_READY port=\([0-9]*\).*/\1/p' "$LOGS/api.log" | tail -1)"
  fi
  if [ -n "$port" ] && [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/api/health" || true)" = 200 ]; then
    break
  fi
  port=""
  sleep 1
done
if [ -z "$port" ]; then
  tail -n 40 "$LOGS"/*.log "$TMP_HOME/app.out" 2>/dev/null >&2 || true
  fail "the API did not become healthy within ${TIMEOUT}s"
fi
ok "API healthy on port $port"

code() { curl -s -o /dev/null -w '%{http_code}' "$@" || true; }
[ "$(code -H 'Host: evil.example' "http://127.0.0.1:$port/api/health")" = 403 ] || fail "wrong Host was not refused with 403"
ok "wrong Host -> 403"
unauth="$(code "http://127.0.0.1:$port/api/watchlists")"
case "$unauth" in 401|403) ok "unauthenticated data request -> $unauth" ;; *) fail "unauthenticated request answered $unauth" ;; esac

# --- alerts service running -----------------------------------------------------------------
ALERTS_RE="$APP_RE/Contents/Resources/alerts/node"
alerts=""
for _ in $(seq 1 60); do
  alerts="$(pgrep -f -- "$ALERTS_RE" | head -1 || true)"
  [ -n "$alerts" ] && break
  sleep 1
done
[ -n "$alerts" ] || { tail -n 30 "$LOGS/alerts.log" >&2 2>/dev/null || true; fail "the alerts service is not running"; }
ok "alerts service running (pid $alerts)"

# Healthy, not just alive: the service logs "starting" and then must not be stuck reporting
# "api unreachable" / "control socket failed", it keeps its pid, and the API has seen its
# heartbeat (the first one is sent right after it starts, then every 30 s).
sleep 5
[ "$(pgrep -f -- "$ALERTS_RE" | head -1 || true)" = "$alerts" ] || { tail -n 30 "$LOGS/alerts.log" >&2 2>/dev/null || true; fail "the alerts service restarted or died (pid changed)"; }
grep -q '"msg":"starting"' "$LOGS/alerts.log" 2>/dev/null || fail "alerts.log has no \"starting\" line"
ok "alerts service kept pid $alerts"

# The desktop token is only known to the API (an env var of its process); the same cookie
# exchange the webview does gives this script a session.
api_pid="$(pgrep -f -- "$APP_RE/Contents/Resources/api/tgapi/tgapi" | head -1 || true)"
token=""
for pid in $(pgrep -f -- "$APP_RE/Contents/Resources/api/tgapi/tgapi" || true); do
  token="$(ps -E -p "$pid" -o command= 2>/dev/null | tr ' ' '\n' | sed -n 's/^TG_DESKTOP_TOKEN=//p' | head -1)"
  [ -n "$token" ] && break
done
[ -n "$token" ] || fail "cannot read the desktop token from the API process (pid ${api_pid:-none})"
JAR="$TMP_HOME/cookies.txt"
curl -s -o /dev/null -c "$JAR" --max-redirs 0 "http://127.0.0.1:$port/__desktop_boot?t=$token" || true
online=""
for _ in $(seq 1 45); do
  body="$(curl -s -b "$JAR" "http://127.0.0.1:$port/api/alerts/service" || true)"
  case "$body" in *'"online":true'*) online=1; break ;; esac
  sleep 1
done
[ -n "$online" ] || { echo "last answer: $body" >&2; tail -n 30 "$LOGS/alerts.log" >&2 2>/dev/null || true; fail "the API never saw the alerts service's heartbeat"; }
ok "alerts service is online (heartbeat seen by the API)"
if grep -q '"msg":"control socket failed' "$LOGS/alerts.log" 2>/dev/null; then
  tail -n 20 "$LOGS/alerts.log" >&2; fail "alerts.log shows the control socket failing"
fi

# --- clean shutdown -------------------------------------------------------------------------
kill -TERM "$APP_PID"
for _ in $(seq 1 30); do
  [ -z "$(bundle_procs)" ] && break
  sleep 1
done
left="$(bundle_procs)"
if [ -n "$left" ]; then
  ps -p "$(echo "$left" | paste -sd, -)" -o pid=,command= >&2 || true
  fail "processes of the bundle are still running after SIGTERM"
fi
APP_PID=""
ok "SIGTERM stopped the app and every sidecar"
echo "SMOKE OK ($APP)"
