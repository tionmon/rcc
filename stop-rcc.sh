#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'

if [[ "$(uname -s)" != 'Linux' ]]; then
  printf 'This stop script only supports Linux.\n' >&2
  exit 1
fi
if [[ -z "${HOME:-}" ]]; then
  printf 'HOME is not set.\n' >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}/rclone-cloud-commander"
PID_FILE="$STATE_HOME/rclone.pid"
PATHS_FILE="$SCRIPT_DIR/rcc.paths"
SERVICE_NAME='rclone-cloud-commander.service'
CADDY_SERVICE_NAME='rclone-cloud-commander-caddy.service'
QUIET=0

log() { ((QUIET)) || printf '%s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
run_privileged() {
  if ((EUID == 0)); then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    die 'Stopping the system service requires root privileges.'
  fi
}

load_launcher_paths() {
  [[ -r "$PATHS_FILE" ]] || return 0
  command -v base64 >/dev/null 2>&1 || die 'base64 is required to read the RCC launcher path file.'
  local encoded_state
  encoded_state="$(awk -F= '$1 == "STATE_HOME_B64" { sub(/^[^=]*=/, ""); print; exit }' "$PATHS_FILE")"
  [[ -n "$encoded_state" ]] || die 'The managed launcher path file is incomplete. Run install.sh again.'
  if base64 --decode </dev/null >/dev/null 2>&1; then
    STATE_HOME="$(printf '%s' "$encoded_state" | base64 --decode)"
  else
    STATE_HOME="$(printf '%s' "$encoded_state" | base64 -d)"
  fi
  PID_FILE="$STATE_HOME/rclone.pid"
}

load_launcher_paths

stop_managed_caddy_service() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$CADDY_SERVICE_NAME" 2>/dev/null; then
    run_privileged systemctl stop "$CADDY_SERVICE_NAME"
    log 'Stopped the systemd RCC HTTPS proxy service.'
  fi
}

while (($#)); do
  case "$1" in
    --quiet) QUIET=1; shift ;;
    --help|-h)
      printf 'Usage: bash stop-rcc.sh [--quiet]\n'
      exit 0
      ;;
    *) die "Unknown option: $1" ;;
  esac
done

if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
  stop_managed_caddy_service
  run_privileged systemctl stop "$SERVICE_NAME"
  log 'Stopped the systemd RCC system service.'
  exit 0
fi

stop_managed_caddy_service

if command -v systemctl >/dev/null 2>&1 && systemctl --user is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
  systemctl --user stop "$SERVICE_NAME"
  log 'Stopped the systemd RCC service.'
  exit 0
fi

if [[ ! -r "$PID_FILE" ]]; then
  log 'RCC is not running (no managed PID file was found).'
  exit 0
fi

pid_info="$(tr -d '[:space:]' < "$PID_FILE")"
IFS=':' read -r pid expected_start <<< "$pid_info"
if [[ ! "$pid" =~ ^[0-9]+$ || ! "$expected_start" =~ ^[0-9]+$ ]]; then
  rm -f -- "$PID_FILE"
  warn 'Removed an invalid RCC PID file.'
  exit 0
fi

if ! kill -0 "$pid" 2>/dev/null; then
  rm -f -- "$PID_FILE"
  log 'Removed a stale RCC PID file.'
  exit 0
fi

if [[ ! -r "/proc/$pid/cmdline" || ! -r "/proc/$pid/stat" ]]; then
  die "Cannot validate PID $pid. It was not stopped."
fi
actual_start="$(awk '{ print $22 }' "/proc/$pid/stat" 2>/dev/null || true)"
if [[ "$actual_start" != "$expected_start" ]]; then
  rm -f -- "$PID_FILE"
  warn 'Removed a PID file whose process ID was reused.'
  exit 0
fi
command_line="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
if [[ "$command_line" != *rclone* || "$command_line" != *rcd* ]]; then
  die "PID $pid does not look like the RCC rclone daemon. It was not stopped."
fi

kill "$pid"
for _ in {1..25}; do
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.2
done
if kill -0 "$pid" 2>/dev/null; then
  kill -KILL "$pid"
fi
rm -f -- "$PID_FILE"
log "Stopped RCC rclone process (PID $pid)."
