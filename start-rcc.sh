#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'

if [[ "$(uname -s)" != 'Linux' ]]; then
  printf 'This launcher only supports Linux.\n' >&2
  exit 1
fi
if [[ -z "${HOME:-}" ]]; then
  printf 'HOME is not set.\n' >&2
  exit 1
fi

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}/rclone-cloud-commander"
STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}/rclone-cloud-commander"
CONFIG_FILE="$CONFIG_HOME/rc.env"
PID_FILE="$STATE_HOME/rclone.pid"
LOG_FILE="$STATE_HOME/rclone.log"
PATHS_FILE="$SCRIPT_DIR/rcc.paths"
SERVICE_NAME='rclone-cloud-commander.service'
CADDY_SERVICE_NAME='rclone-cloud-commander-caddy.service'

FOREGROUND=0
NO_BROWSER=0
RCLONE_PATH=''
PORT=''
BIND_ADDRESS=''
RC_USERNAME=''
RC_PASSWORD=''
PUBLIC_URL=''
UI_ROOT=''
RCLONE_ARGS=()

log() { printf '%s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
command_exists() { command -v "$1" >/dev/null 2>&1; }
run_privileged() {
  if ((EUID == 0)); then
    "$@"
  elif command_exists sudo; then
    sudo "$@"
  else
    die 'Starting the system service requires root privileges.'
  fi
}

system_service_exists() {
  local service_name="$1" load_state
  load_state="$(systemctl show --property=LoadState --value "$service_name" 2>/dev/null || true)"
  [[ "$load_state" == 'loaded' ]]
}

start_managed_caddy_service() {
  if system_service_exists "$CADDY_SERVICE_NAME" && ! systemctl is-active --quiet "$CADDY_SERVICE_NAME" 2>/dev/null; then
    log 'Starting the systemd RCC HTTPS proxy service.'
    run_privileged systemctl start "$CADDY_SERVICE_NAME"
    systemctl is-active --quiet "$CADDY_SERVICE_NAME" 2>/dev/null || die "The systemd RCC HTTPS proxy service did not become active. Check: journalctl -u $CADDY_SERVICE_NAME"
  fi
}

usage() {
  cat <<'EOF'
Usage: bash start-rcc.sh [--foreground] [--no-browser]

  --foreground  Run rclone in the foreground (used by the systemd service)
  --no-browser  Do not try to open a graphical browser
EOF
}

while (($#)); do
  case "$1" in
    --foreground) FOREGROUND=1; shift ;;
    --no-browser) NO_BROWSER=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
done

valid_port() {
  [[ "${1:-}" =~ ^[0-9]+$ ]] && ((10#$1 >= 1 && 10#$1 <= 65535))
}

process_start_token() {
  local pid="$1"
  [[ -r "/proc/$pid/stat" ]] || return 1
  awk '{ print $22 }' "/proc/$pid/stat"
}

config_value() {
  local key="$1"
  awk -F= -v key="$key" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' "$CONFIG_FILE"
}

b64_decode() {
  if base64 --decode </dev/null >/dev/null 2>&1; then
    printf '%s' "$1" | base64 --decode
  else
    printf '%s' "$1" | base64 -d
  fi
}

load_launcher_paths() {
  [[ -r "$PATHS_FILE" ]] || return 0
  local encoded_config encoded_state
  encoded_config="$(awk -F= '$1 == "CONFIG_FILE_B64" { sub(/^[^=]*=/, ""); print; exit }' "$PATHS_FILE")"
  encoded_state="$(awk -F= '$1 == "STATE_HOME_B64" { sub(/^[^=]*=/, ""); print; exit }' "$PATHS_FILE")"
  [[ -n "$encoded_config" && -n "$encoded_state" ]] || die 'The managed launcher path file is incomplete. Run install.sh again.'
  CONFIG_FILE="$(b64_decode "$encoded_config")"
  STATE_HOME="$(b64_decode "$encoded_state")"
  PID_FILE="$STATE_HOME/rclone.pid"
  LOG_FILE="$STATE_HOME/rclone.log"
}

load_runtime_config() {
  [[ -r "$CONFIG_FILE" ]] || die "RCC is not installed. Run $SCRIPT_DIR/install.sh first."
  command_exists base64 || die 'base64 is required to read the RCC runtime configuration.'

  local encoded_path encoded_ui_root encoded_username encoded_password encoded_public_url
  encoded_path="$(config_value RCLONE_PATH_B64)"
  encoded_ui_root="$(config_value UI_ROOT_B64)"
  encoded_username="$(config_value RC_USERNAME_B64)"
  encoded_password="$(config_value RC_PASSWORD_B64)"
  encoded_public_url="$(config_value PUBLIC_URL_B64)"
  PORT="$(config_value PORT)"
  BIND_ADDRESS="$(config_value BIND_ADDRESS)"

  [[ -n "$encoded_path" && -n "$encoded_ui_root" && -n "$encoded_username" && -n "$encoded_password" ]] || die 'The RCC runtime configuration is incomplete. Run install.sh again.'
  RCLONE_PATH="$(b64_decode "$encoded_path")"
  UI_ROOT="$(b64_decode "$encoded_ui_root")"
  RC_USERNAME="$(b64_decode "$encoded_username")"
  RC_PASSWORD="$(b64_decode "$encoded_password")"
  if [[ -n "$encoded_public_url" ]]; then PUBLIC_URL="$(b64_decode "$encoded_public_url")"; fi
  valid_port "$PORT" || die 'The configured port is invalid. Run install.sh again.'
  PORT="$((10#$PORT))"
  [[ "$BIND_ADDRESS" == '127.0.0.1' ]] || die 'The configured bind address is invalid. Run install.sh again.'
  [[ -f "$UI_ROOT/index.html" ]] || die 'The deployed RCC UI files are missing. Run install.sh again.'

  if [[ ! -x "$RCLONE_PATH" ]]; then
    local discovered
    discovered="$(type -P rclone || true)"
    [[ -n "$discovered" && -x "$discovered" ]] || die 'rclone is not available. Run install.sh again.'
    RCLONE_PATH="$discovered"
  fi
}

port_in_use() {
  local port="$1"
  local port_hex

  if command_exists ss; then
    local listeners
    listeners="$(ss -H -ltn 2>/dev/null)" || die 'Unable to inspect TCP listeners with ss.'
    printf '%s\n' "$listeners" | awk -v port="$port" '
      {
        address = $4
        sub(/^.*:/, "", address)
        if (address == port) found = 1
      }
      END { exit(found ? 0 : 1) }
    '
    return
  fi
  if command_exists lsof; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
    return
  fi
  if command_exists netstat; then
    netstat -ltn 2>/dev/null | awk -v port="$port" '
      NR > 2 {
        address = $4
        sub(/^.*:/, "", address)
        if (address == port) found = 1
      }
      END { exit(found ? 0 : 1) }
    '
    return
  fi
  local proc_files=()
  [[ -r /proc/net/tcp ]] && proc_files+=(/proc/net/tcp)
  [[ -r /proc/net/tcp6 ]] && proc_files+=(/proc/net/tcp6)
  if ((${#proc_files[@]})); then
    printf -v port_hex '%04X' "$port"
    awk -v port="$port_hex" '
      $4 == "0A" && toupper(substr($2, length($2) - 3)) == port { found = 1 }
      END { exit(found ? 0 : 1) }
    ' "${proc_files[@]}"
    return
  fi
  die 'Cannot inspect listening TCP ports. Install iproute2, lsof, or net-tools first.'
}

port_owner_description() {
  local port="$1"
  local description=''
  if command_exists ss; then
    description="$(ss -H -ltnp 2>/dev/null | awk -v port="$port" '
      {
        address = $4
        sub(/^.*:/, "", address)
        if (address == port) print
      }
    ' | head -n 1)"
  fi
  if [[ -z "$description" ]] && command_exists lsof; then
    description="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | tail -n +2 | head -n 1)"
  fi
  printf '%s' "${description:-unknown process}"
}

verify_rc_health() {
  local url="http://127.0.0.1:$PORT/core/version"
  if command_exists curl; then
    curl --fail --silent --show-error --max-time 2 --user "$RC_USERNAME:$RC_PASSWORD" \
      --header 'Content-Type: application/json' --data '{}' "$url" >/dev/null 2>&1
    return
  fi
  if command_exists wget; then
    wget --quiet --timeout=2 --user="$RC_USERNAME" --password="$RC_PASSWORD" \
      --header='Content-Type: application/json' --post-data='{}' --output-document=/dev/null "$url" >/dev/null 2>&1
    return
  fi
  port_in_use "$PORT"
}

wait_for_rc_health() {
  local attempt
  for ((attempt = 1; attempt <= 30; attempt += 1)); do
    if verify_rc_health; then return 0; fi
    sleep 0.3
  done
  return 1
}

open_browser_if_possible() {
  local url="$1"
  ((NO_BROWSER == 0)) || return 0
  if command_exists xdg-open && { [[ -n "${DISPLAY:-}" ]] || [[ -n "${WAYLAND_DISPLAY:-}" ]]; }; then
    xdg-open "$url" >/dev/null 2>&1 || warn "Could not open $url automatically."
  fi
}

web_url() {
  printf '%s' "${PUBLIC_URL:-http://127.0.0.1:$PORT}"
}

managed_process_is_running() {
  [[ -r "$PID_FILE" ]] || return 1
  local pid_info pid expected_start actual_start command_line
  pid_info="$(tr -d '[:space:]' < "$PID_FILE")"
  IFS=':' read -r pid expected_start <<< "$pid_info"
  [[ "$pid" =~ ^[0-9]+$ && "$expected_start" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  actual_start="$(process_start_token "$pid" 2>/dev/null || true)"
  [[ "$actual_start" == "$expected_start" ]] || return 1
  if [[ -r "/proc/$pid/cmdline" ]]; then
    command_line="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
    [[ "$command_line" == *rclone* && "$command_line" == *rcd* && "$command_line" == *"--rc-addr=$BIND_ADDRESS:$PORT"* && "$command_line" == *"--rc-files=$UI_ROOT"* ]] || return 1
  fi
  return 0
}

load_launcher_paths
load_runtime_config
RCLONE_ARGS=(
  rcd
  "--rc-addr=$BIND_ADDRESS:$PORT"
  "--rc-files=$UI_ROOT"
  '--log-level=INFO'
)

if ((FOREGROUND == 0)) && command_exists systemctl; then
  if systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
    start_managed_caddy_service
    url="$(web_url)"
    log "The systemd RCC service is already running at $url"
    open_browser_if_possible "$url"
    exit 0
  fi

  if system_service_exists "$SERVICE_NAME"; then
    log 'Starting the systemd RCC system service.'
    run_privileged systemctl start "$SERVICE_NAME"
    systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null || die "The systemd RCC service did not become active. Check: journalctl -u $SERVICE_NAME"
    start_managed_caddy_service
    url="$(web_url)"
    log "RCC is running at $url"
    open_browser_if_possible "$url"
    exit 0
  fi
fi

if ((FOREGROUND == 0)) && command_exists systemctl && systemctl --user is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
  url="$(web_url)"
  log "The systemd RCC service is already running at $url"
  open_browser_if_possible "$url"
  exit 0
fi

if ((FOREGROUND == 0)) && managed_process_is_running && port_in_use "$PORT"; then
  url="$(web_url)"
  log "RCC is already running at $url"
  open_browser_if_possible "$url"
  exit 0
fi

if port_in_use "$PORT"; then
  die "Port $PORT is occupied by $(port_owner_description "$PORT"). Run install.sh and choose a different port."
fi

if ((FOREGROUND)); then
  export RCLONE_RC_USER="$RC_USERNAME"
  export RCLONE_RC_PASS="$RC_PASSWORD"
  exec "$RCLONE_PATH" "${RCLONE_ARGS[@]}"
fi

mkdir -p -- "$STATE_HOME"
chmod 700 "$STATE_HOME"
rm -f -- "$PID_FILE"
nohup env RCLONE_RC_USER="$RC_USERNAME" RCLONE_RC_PASS="$RC_PASSWORD" \
  "$RCLONE_PATH" "${RCLONE_ARGS[@]}" >> "$LOG_FILE" 2>&1 < /dev/null &
rclone_pid=$!
rclone_start="$(process_start_token "$rclone_pid" 2>/dev/null || true)"
[[ -n "$rclone_start" ]] || die 'Unable to record the managed rclone process start time.'
printf '%s:%s\n' "$rclone_pid" "$rclone_start" > "$PID_FILE"
chmod 600 "$PID_FILE" "$LOG_FILE" 2>/dev/null || true

if ! wait_for_rc_health; then
  if kill -0 "$rclone_pid" 2>/dev/null; then kill "$rclone_pid" 2>/dev/null || true; fi
  rm -f -- "$PID_FILE"
  details="$(tail -n 20 "$LOG_FILE" 2>/dev/null || true)"
  die "rclone did not become ready. Check $LOG_FILE${details:+:$'\n'$details}"
fi

url="$(web_url)"
log "RCC is running at $url"
open_browser_if_possible "$url"
