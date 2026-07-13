#!/usr/bin/env bash
set -Eeuo pipefail
IFS=$'\n\t'
umask 077

if [[ "$(uname -s)" != "Linux" ]]; then
  printf 'This installer only supports Linux.\n' >&2
  exit 1
fi
if (( BASH_VERSINFO[0] < 4 )); then
  printf 'Bash 4 or newer is required.\n' >&2
  exit 1
fi
if [[ -z "${HOME:-}" ]]; then
  printf 'HOME is not set.\n' >&2
  exit 1
fi

INSTALL_USER="$(id -un)"
XDG_CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}"
XDG_STATE_ROOT="${XDG_STATE_HOME:-$HOME/.local/state}"
XDG_DATA_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
CONFIG_HOME="$XDG_CONFIG_ROOT/rclone-cloud-commander"
STATE_HOME="$XDG_STATE_ROOT/rclone-cloud-commander"
DATA_HOME="$XDG_DATA_ROOT/rclone-cloud-commander"
APP_ROOT="$DATA_HOME/app"
CONFIG_FILE="$CONFIG_HOME/rc.env"
SERVICE_NAME='rclone-cloud-commander.service'
USER_SERVICE_FILE="$HOME/.config/systemd/user/$SERVICE_NAME"
SYSTEM_SERVICE_FILE="/etc/systemd/system/$SERVICE_NAME"
CADDY_SERVICE_NAME='rclone-cloud-commander-caddy.service'
CADDY_SERVICE_FILE="/etc/systemd/system/$CADDY_SERVICE_NAME"
CADDY_CONFIG_DIRECTORY='/etc/rclone-cloud-commander'
CADDY_CONFIG_FILE="$CADDY_CONFIG_DIRECTORY/Caddyfile"
MANUAL_CADDYFILE="$CONFIG_HOME/Caddyfile"
SOURCE_START_SCRIPT="$SCRIPT_DIR/start-rcc.sh"
SOURCE_STOP_SCRIPT="$SCRIPT_DIR/stop-rcc.sh"
START_SCRIPT="$APP_ROOT/start-rcc.sh"
STOP_SCRIPT="$APP_ROOT/stop-rcc.sh"
if [[ ! -x "$START_SCRIPT" ]]; then
  START_SCRIPT="$SOURCE_START_SCRIPT"
  STOP_SCRIPT="$SOURCE_STOP_SCRIPT"
fi

REQUESTED_PORT=''
PUBLIC_DOMAIN=''
ACME_EMAIL=''
WITH_CADDY=0
NO_BROWSER=0
NO_SYSTEMD=0
REQUESTED_USERNAME=''
REQUESTED_PASSWORD=''
PACKAGE_INDEX_UPDATED=0
RCLONE_PATH=''
PORT=''
BIND_ADDRESS='127.0.0.1'
RC_USERNAME=''
RC_PASSWORD=''
PUBLIC_URL=''
EXISTING_PORT=''
EXISTING_PUBLIC_URL=''
EXISTING_PUBLIC_DOMAIN=''
CONFIG_EXISTS=0
PASSWORD_WAS_GENERATED=0
CADDY_OWNED_BY_RCC=0
CADDY_BINARY=''
TEMP_DIRECTORIES=()

log() { printf '%s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
command_exists() { command -v "$1" >/dev/null 2>&1; }

cleanup() {
  local directory
  for directory in "${TEMP_DIRECTORIES[@]:-}"; do
    [[ -n "$directory" ]] && rm -rf -- "$directory"
  done
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
Usage: bash install.sh [options]

The installer is non-interactive. It creates a strong RC password automatically
and configures cloud remotes in the Web UI after startup.

Options:
  --domain DOMAIN       Public HTTPS hostname. Enables a durable system service.
  --caddy               Install/manage an isolated Caddy HTTPS proxy for --domain.
  --email EMAIL         ACME contact email for Caddy certificates (optional).
  --port PORT           Private loopback RC port (default: 5572; chooses a free fallback).
  --rc-username USER    RC Basic Auth username (default: rcc).
  --rc-password PASS    RC Basic Auth password (default: generated securely).
  --no-browser          Do not try to open a local graphical browser after startup.
  --no-systemd          Run a local-only installation without a systemd user service.
  --help                Show this help.

For VPS use, run: bash install.sh --domain rcc.example.com --caddy
EOF
}

while (($#)); do
  case "$1" in
    --domain)
      (($# >= 2)) || die '--domain requires a value.'
      PUBLIC_DOMAIN="$2"
      shift 2
      ;;
    --caddy)
      WITH_CADDY=1
      shift
      ;;
    --email)
      (($# >= 2)) || die '--email requires a value.'
      ACME_EMAIL="$2"
      shift 2
      ;;
    --port)
      (($# >= 2)) || die '--port requires a value.'
      REQUESTED_PORT="$2"
      shift 2
      ;;
    --rc-username)
      (($# >= 2)) || die '--rc-username requires a value.'
      REQUESTED_USERNAME="$2"
      shift 2
      ;;
    --rc-password)
      (($# >= 2)) || die '--rc-password requires a value.'
      REQUESTED_PASSWORD="$2"
      shift 2
      ;;
    --no-browser)
      NO_BROWSER=1
      shift
      ;;
    --no-systemd)
      NO_SYSTEMD=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      die "Unknown option: $1"
      ;;
  esac
done

valid_port() {
  [[ "${1:-}" =~ ^[0-9]+$ ]] && ((10#$1 >= 1 && 10#$1 <= 65535))
}

valid_domain() {
  local domain="${1%.}"
  [[ ${#domain} -le 253 ]] && [[ "$domain" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]]
}

valid_email() {
  [[ "${1:-}" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]
}

valid_username() {
  [[ "${1:-}" =~ ^[A-Za-z0-9._-]{1,64}$ ]]
}

valid_password() {
  [[ -n "${1:-}" && ${#1} -le 1024 && "$1" != *$'\n'* && "$1" != *$'\r'* ]]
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

choose_available_port() {
  local preferred="$1"
  local candidate

  if [[ -n "$REQUESTED_PORT" ]]; then
    valid_port "$REQUESTED_PORT" || die '--port must be between 1 and 65535.'
    candidate="$((10#$REQUESTED_PORT))"
    if port_in_use "$candidate"; then
      die "Port $candidate is already in use by $(port_owner_description "$candidate"). Choose another --port."
    fi
    PORT="$candidate"
    return
  fi

  if valid_port "$preferred" && ! port_in_use "$preferred"; then
    PORT="$((10#$preferred))"
    return
  fi

  for candidate in {5572..5600}; do
    if ! port_in_use "$candidate"; then
      PORT="$candidate"
      warn "Port ${preferred:-5572} is occupied; using private loopback port $PORT."
      return
    fi
  done

  die 'No free private RC port was found between 5572 and 5600. Use --port with an unused port.'
}

generate_password() {
  if command_exists openssl; then
    openssl rand -hex 24
  elif [[ -r /dev/urandom ]]; then
    od -An -N24 -tx1 /dev/urandom | tr -d ' \n'
  else
    die 'Cannot generate a secure password. Install openssl.'
  fi
}

run_privileged() {
  if ((EUID == 0)); then
    "$@"
  elif command_exists sudo; then
    sudo "$@"
  else
    die "This operation requires root privileges: $*"
  fi
}

install_packages() {
  (($#)) || return 0
  if command_exists apt-get; then
    if ((PACKAGE_INDEX_UPDATED == 0)); then
      run_privileged apt-get update
      PACKAGE_INDEX_UPDATED=1
    fi
    run_privileged apt-get install -y "$@"
  elif command_exists dnf; then
    run_privileged dnf install -y "$@"
  elif command_exists yum; then
    run_privileged yum install -y "$@"
  elif command_exists pacman; then
    run_privileged pacman -Sy --noconfirm "$@"
  elif command_exists zypper; then
    run_privileged zypper --non-interactive install "$@"
  elif command_exists apk; then
    run_privileged apk add "$@"
  else
    die "No supported package manager found. Install these prerequisites manually: $*"
  fi
}

ensure_downloader() {
  if command_exists curl || command_exists wget; then return; fi
  log 'Installing curl to download rclone...'
  install_packages curl
}

ensure_archive_extractor() {
  if command_exists unzip || command_exists bsdtar || command_exists python3; then return; fi
  log 'Installing unzip to extract rclone...'
  install_packages unzip
}

download_file() {
  local url="$1"
  local destination="$2"
  if command_exists curl; then
    curl --fail --location --retry 3 --connect-timeout 15 --output "$destination" "$url"
  elif command_exists wget; then
    wget --quiet --tries=3 --timeout=30 --output-document="$destination" "$url"
  else
    die 'Neither curl nor wget is available.'
  fi
}

rclone_archive_architecture() {
  case "$(uname -m)" in
    x86_64|amd64) printf 'amd64' ;;
    aarch64|arm64) printf 'arm64' ;;
    armv7l|armv7) printf 'arm-v7' ;;
    armv6l|armv6) printf 'arm-v6' ;;
    i386|i486|i586|i686) printf '386' ;;
    *) die "Unsupported architecture: $(uname -m)" ;;
  esac
}

extract_archive() {
  local archive="$1"
  local destination="$2"
  if command_exists unzip; then
    unzip -q "$archive" -d "$destination"
  elif command_exists bsdtar; then
    bsdtar -xf "$archive" -C "$destination"
  elif command_exists python3; then
    python3 - "$archive" "$destination" <<'PY'
import sys
import zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    archive.extractall(sys.argv[2])
PY
  else
    die 'No ZIP extractor is available.'
  fi
}

install_rclone() {
  local architecture temporary_directory archive extract_directory rclone_binary
  ensure_downloader
  ensure_archive_extractor
  architecture="$(rclone_archive_architecture)"
  temporary_directory="$(mktemp -d "${TMPDIR:-/tmp}/rcc-rclone.XXXXXX")"
  TEMP_DIRECTORIES+=("$temporary_directory")
  archive="$temporary_directory/rclone.zip"
  extract_directory="$temporary_directory/extracted"
  mkdir -p -- "$extract_directory" "$DATA_HOME/bin"

  log "rclone is not installed. Downloading the official Linux $architecture archive..."
  download_file "https://downloads.rclone.org/rclone-current-linux-$architecture.zip" "$archive"
  extract_archive "$archive" "$extract_directory"
  rclone_binary="$(find "$extract_directory" -type f -name rclone -print -quit)"
  [[ -n "$rclone_binary" ]] || die 'The downloaded rclone archive did not contain the rclone executable.'

  if command_exists install; then
    install -m 0755 "$rclone_binary" "$DATA_HOME/bin/rclone"
  else
    cp "$rclone_binary" "$DATA_HOME/bin/rclone"
    chmod 0755 "$DATA_HOME/bin/rclone"
  fi
  RCLONE_PATH="$DATA_HOME/bin/rclone"
}

find_or_install_rclone() {
  local system_rclone version_output
  system_rclone="$(type -P rclone || true)"
  if [[ -n "$system_rclone" && -x "$system_rclone" ]]; then
    RCLONE_PATH="$system_rclone"
  elif [[ -x "$DATA_HOME/bin/rclone" ]]; then
    RCLONE_PATH="$DATA_HOME/bin/rclone"
  else
    install_rclone
  fi

  version_output="$("$RCLONE_PATH" version 2>&1)" || die "rclone failed its verification check: $version_output"
  log "Using ${version_output%%$'\n'*}"
}

b64_encode() {
  command_exists base64 || die 'base64 is required to store the protected runtime configuration.'
  printf '%s' "$1" | base64 | tr -d '\n'
}

b64_decode() {
  if base64 --decode </dev/null >/dev/null 2>&1; then
    printf '%s' "$1" | base64 --decode
  else
    printf '%s' "$1" | base64 -d
  fi
}

existing_config_value() {
  local key="$1"
  awk -F= -v key="$key" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' "$CONFIG_FILE"
}

decode_existing_value() {
  local key="$1"
  local encoded
  encoded="$(existing_config_value "$key")"
  [[ -n "$encoded" ]] || return 1
  b64_decode "$encoded"
}

load_existing_runtime_config() {
  [[ -f "$CONFIG_FILE" ]] || return 0
  CONFIG_EXISTS=1
  local value public_domain

  value="$(existing_config_value PORT)"
  if valid_port "$value"; then EXISTING_PORT="$((10#$value))"; fi

  if [[ -z "$REQUESTED_USERNAME" ]] && value="$(decode_existing_value RC_USERNAME_B64 2>/dev/null)" && valid_username "$value"; then
    RC_USERNAME="$value"
  fi
  if [[ -z "$REQUESTED_PASSWORD" ]] && value="$(decode_existing_value RC_PASSWORD_B64 2>/dev/null)" && valid_password "$value"; then
    RC_PASSWORD="$value"
  fi
  if value="$(decode_existing_value PUBLIC_URL_B64 2>/dev/null)" && [[ "$value" =~ ^https://[^[:space:]]+$ ]]; then
    EXISTING_PUBLIC_URL="$value"
    if [[ "$value" =~ ^https://([A-Za-z0-9.-]+)$ ]]; then
      public_domain="${BASH_REMATCH[1]}"
      if valid_domain "$public_domain"; then
        EXISTING_PUBLIC_DOMAIN="${public_domain,,}"
      fi
    fi
  fi
}

managed_caddy_service_exists() {
  [[ -r "$CADDY_SERVICE_FILE" ]] || return 1
  grep -Fq 'Description=Rclone Cloud Commander HTTPS proxy' "$CADDY_SERVICE_FILE" || return 1
  grep -Fq -- "--config $CADDY_CONFIG_FILE --adapter caddyfile" "$CADDY_SERVICE_FILE"
}

adopt_managed_caddy() {
  managed_caddy_service_exists || return 0
  CADDY_OWNED_BY_RCC=1
  WITH_CADDY=1

  if [[ -z "$PUBLIC_DOMAIN" ]]; then
    [[ -n "$EXISTING_PUBLIC_DOMAIN" ]] || die 'The existing managed Caddy service has no recoverable HTTPS hostname. Re-run with --domain.'
    PUBLIC_DOMAIN="$EXISTING_PUBLIC_DOMAIN"
  fi
}

preflight_requested_port() {
  [[ -n "$REQUESTED_PORT" ]] || return 0
  valid_port "$REQUESTED_PORT" || die '--port must be between 1 and 65535.'

  local candidate="$((10#$REQUESTED_PORT))"
  if [[ "$candidate" != "$EXISTING_PORT" ]] && port_in_use "$candidate"; then
    die "Port $candidate is already in use by $(port_owner_description "$candidate"). Choose another --port."
  fi
}

deploy_project_files() {
  local staging_directory entry
  [[ "$SCRIPT_DIR" != "$APP_ROOT" ]] || die 'Run the installer from a source checkout, not the managed runtime directory.'
  for entry in index.html css js assets start-rcc.sh stop-rcc.sh; do
    [[ -e "$SCRIPT_DIR/$entry" ]] || die "Required project file is missing: $SCRIPT_DIR/$entry"
  done

  mkdir -p -- "$DATA_HOME"
  staging_directory="$(mktemp -d "$DATA_HOME/app.new.XXXXXX")"
  TEMP_DIRECTORIES+=("$staging_directory")
  cp -a "$SCRIPT_DIR/index.html" "$staging_directory/"
  for entry in css js assets; do
    cp -a "$SCRIPT_DIR/$entry" "$staging_directory/$entry"
  done
  cp -a "$SCRIPT_DIR/start-rcc.sh" "$staging_directory/start-rcc.sh"
  cp -a "$SCRIPT_DIR/stop-rcc.sh" "$staging_directory/stop-rcc.sh"
  chmod 700 "$staging_directory"
  chmod 755 "$staging_directory/start-rcc.sh" "$staging_directory/stop-rcc.sh"

  rm -rf -- "$APP_ROOT"
  mv -- "$staging_directory" "$APP_ROOT"
  TEMP_DIRECTORIES=("${TEMP_DIRECTORIES[@]:0:${#TEMP_DIRECTORIES[@]}-1}")
}

write_runtime_config() {
  local temporary_file
  mkdir -p -- "$CONFIG_HOME" "$STATE_HOME" "$DATA_HOME"
  chmod 700 "$CONFIG_HOME" "$STATE_HOME" "$DATA_HOME"
  temporary_file="$(mktemp "$CONFIG_HOME/rc.env.XXXXXX")"
  {
    printf 'VERSION=2\n'
    printf 'RCLONE_PATH_B64=%s\n' "$(b64_encode "$RCLONE_PATH")"
    printf 'UI_ROOT_B64=%s\n' "$(b64_encode "$APP_ROOT")"
    printf 'PORT=%s\n' "$PORT"
    printf 'BIND_ADDRESS=127.0.0.1\n'
    printf 'PUBLIC_URL_B64=%s\n' "$(b64_encode "$PUBLIC_URL")"
    printf 'RC_USERNAME_B64=%s\n' "$(b64_encode "$RC_USERNAME")"
    printf 'RC_PASSWORD_B64=%s\n' "$(b64_encode "$RC_PASSWORD")"
  } > "$temporary_file"
  chmod 600 "$temporary_file"
  mv -f -- "$temporary_file" "$CONFIG_FILE"
}

write_launcher_paths() {
  local temporary_file
  temporary_file="$(mktemp "$APP_ROOT/rcc.paths.XXXXXX")"
  {
    printf 'CONFIG_FILE_B64=%s\n' "$(b64_encode "$CONFIG_FILE")"
    printf 'STATE_HOME_B64=%s\n' "$(b64_encode "$STATE_HOME")"
  } > "$temporary_file"
  chmod 600 "$temporary_file"
  mv -f -- "$temporary_file" "$APP_ROOT/rcc.paths"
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

systemd_user_available() {
  command_exists systemctl && systemctl --user show-environment >/dev/null 2>&1
}

systemd_paths_are_safe() {
  local path
  for path in "$START_SCRIPT" "$APP_ROOT" "$HOME" "$CONFIG_HOME" "$STATE_HOME" "$DATA_HOME"; do
    [[ "$path" != *[[:space:]]* ]] || return 1
  done
}

install_systemd_user_service() {
  systemd_paths_are_safe || die 'The installation path contains whitespace, so a systemd service cannot be generated safely.'
  mkdir -p -- "$HOME/.config/systemd/user"
  cat > "$USER_SERVICE_FILE" <<EOF
[Unit]
Description=Rclone Cloud Commander
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_ROOT
ExecStart=$START_SCRIPT --foreground
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
  chmod 600 "$USER_SERVICE_FILE"
  systemctl --user daemon-reload
  if systemctl --user is-active --quiet "$SERVICE_NAME"; then
    systemctl --user restart "$SERVICE_NAME"
  else
    systemctl --user enable --now "$SERVICE_NAME"
  fi
}

install_systemd_system_service() {
  systemd_paths_are_safe || die 'The installation path contains whitespace, so a systemd service cannot be generated safely.'
  local temporary_file
  temporary_file="$(mktemp "$CONFIG_HOME/rcc-systemd.XXXXXX")"
  TEMP_DIRECTORIES+=("$temporary_file")
  cat > "$temporary_file" <<EOF
[Unit]
Description=Rclone Cloud Commander
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$INSTALL_USER
Environment=HOME=$HOME
Environment=XDG_CONFIG_HOME=$XDG_CONFIG_ROOT
Environment=XDG_STATE_HOME=$XDG_STATE_ROOT
Environment=XDG_DATA_HOME=$XDG_DATA_ROOT
WorkingDirectory=$APP_ROOT
ExecStart=$START_SCRIPT --foreground
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
  chmod 600 "$temporary_file"
  run_privileged install -D -m 644 "$temporary_file" "$SYSTEM_SERVICE_FILE"
  run_privileged systemctl daemon-reload
  if run_privileged systemctl is-active --quiet "$SERVICE_NAME"; then
    run_privileged systemctl restart "$SERVICE_NAME"
  else
    run_privileged systemctl enable --now "$SERVICE_NAME"
  fi
}

render_caddyfile() {
  printf '%s\n' '{'
  if [[ -n "$ACME_EMAIL" ]]; then printf '  email %s\n' "$ACME_EMAIL"; fi
  printf '%s\n' '  auto_https disable_redirects'
  printf '%s\n' '  admin off'
  printf '%s\n' '}'
  printf '\nhttps://%s {\n' "$PUBLIC_DOMAIN"
  printf '%s\n' '  tls {'
  printf '%s\n' '    issuer acme {'
  printf '%s\n' '      disable_http_challenge'
  printf '%s\n' '    }'
  printf '%s\n' '  }'
  printf '  reverse_proxy 127.0.0.1:%s\n' "$PORT"
  printf '%s\n' '  header {'
  printf '%s\n' '    Strict-Transport-Security "max-age=31536000"'
  printf '%s\n' '    X-Content-Type-Options "nosniff"'
  printf '%s\n' '    X-Frame-Options "DENY"'
  printf '%s\n' '    Referrer-Policy "no-referrer"'
  printf '%s\n' '    Permissions-Policy "camera=(), geolocation=(), microphone=()"'
  printf '%s\n' '    -Server'
  printf '%s\n' '  }'
  printf '%s\n' '}'
}

write_manual_caddyfile() {
  local temporary_file
  temporary_file="$(mktemp "$CONFIG_HOME/Caddyfile.XXXXXX")"
  render_caddyfile > "$temporary_file"
  chmod 600 "$temporary_file"
  mv -f -- "$temporary_file" "$MANUAL_CADDYFILE"
}

disable_stock_caddy_service() {
  command_exists systemctl || return 0

  if systemctl is-enabled --quiet caddy.service 2>/dev/null; then
    run_privileged systemctl disable caddy.service
  fi
  if systemctl is-active --quiet caddy.service 2>/dev/null; then
    run_privileged systemctl stop caddy.service
  fi
}

ensure_caddy() {
  if command_exists caddy; then
    CADDY_BINARY="$(command -v caddy)"
    return
  fi
  log 'Installing Caddy for the HTTPS proxy...'
  install_packages caddy
  disable_stock_caddy_service
  CADDY_BINARY="$(command -v caddy || true)"
  [[ -n "$CADDY_BINARY" ]] || die 'Caddy was installed but its executable was not found.'
}

install_caddy_service() {
  local caddyfile_temp service_temp
  ensure_caddy
  disable_stock_caddy_service
  [[ "$CADDY_BINARY" != *[[:space:]]* ]] || die 'The Caddy executable path contains whitespace and cannot be used safely in a systemd service.'

  caddyfile_temp="$(mktemp "$CONFIG_HOME/Caddyfile.install.XXXXXX")"
  service_temp="$(mktemp "$CONFIG_HOME/rcc-caddy-systemd.XXXXXX")"
  TEMP_DIRECTORIES+=("$caddyfile_temp" "$service_temp")
  render_caddyfile > "$caddyfile_temp"
  "$CADDY_BINARY" validate --config "$caddyfile_temp" --adapter caddyfile >/dev/null

  cat > "$service_temp" <<EOF
[Unit]
Description=Rclone Cloud Commander HTTPS proxy
After=network-online.target $SERVICE_NAME
Requires=$SERVICE_NAME
Wants=network-online.target

[Service]
Type=notify
DynamicUser=true
ExecStart=$CADDY_BINARY run --environ --config $CADDY_CONFIG_FILE --adapter caddyfile
TimeoutStopSec=5s
LimitNOFILE=1048576
NoNewPrivileges=true
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
StateDirectory=rclone-cloud-commander-caddy
StateDirectoryMode=0700
Environment=HOME=/var/lib/rclone-cloud-commander-caddy
Environment=XDG_CONFIG_HOME=/var/lib/rclone-cloud-commander-caddy
Environment=XDG_DATA_HOME=/var/lib/rclone-cloud-commander-caddy

[Install]
WantedBy=multi-user.target
EOF
  chmod 600 "$caddyfile_temp" "$service_temp"

  run_privileged install -d -m 755 "$CADDY_CONFIG_DIRECTORY"
  run_privileged install -m 644 "$caddyfile_temp" "$CADDY_CONFIG_FILE"
  run_privileged install -D -m 644 "$service_temp" "$CADDY_SERVICE_FILE"
  run_privileged systemctl daemon-reload
  if run_privileged systemctl is-active --quiet "$CADDY_SERVICE_NAME"; then
    run_privileged systemctl restart "$CADDY_SERVICE_NAME"
  else
    run_privileged systemctl enable --now "$CADDY_SERVICE_NAME"
  fi
  run_privileged systemctl is-active --quiet "$CADDY_SERVICE_NAME" || die "Caddy did not become active. Check: journalctl -u $CADDY_SERVICE_NAME"
}

preflight_caddy() {
  ((WITH_CADDY)) || return 0
  command_exists systemctl || die '--caddy requires systemd.'

  if command_exists caddy && ((CADDY_OWNED_BY_RCC == 0)); then
    die "Caddy is already installed. Use --domain without --caddy and merge $MANUAL_CADDYFILE into the existing Caddy configuration."
  fi

  if port_in_use 443; then
    if ((CADDY_OWNED_BY_RCC)) && systemctl is-active --quiet "$CADDY_SERVICE_NAME" 2>/dev/null; then
      return 0
    fi
    die "TCP port 443 is already in use by $(port_owner_description 443). RCC will not replace an existing public listener."
  fi
}

stop_existing_services() {
  ((CONFIG_EXISTS)) || return 0
  if [[ -x "$STOP_SCRIPT" ]]; then
    "$STOP_SCRIPT" --quiet
  fi
  if command_exists systemctl; then
    systemctl --user disable --now "$SERVICE_NAME" >/dev/null 2>&1 || true
    if [[ -f "$SYSTEM_SERVICE_FILE" ]] && systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
      run_privileged systemctl stop "$SERVICE_NAME"
    fi
  fi
}

open_browser_if_possible() {
  local url="$1"
  ((NO_BROWSER == 0)) || return 0
  if command_exists xdg-open && { [[ -n "${DISPLAY:-}" ]] || [[ -n "${WAYLAND_DISPLAY:-}" ]]; }; then
    xdg-open "$url" >/dev/null 2>&1 || warn "Could not open $url automatically."
  fi
}

PUBLIC_DOMAIN="${PUBLIC_DOMAIN%.}"
if [[ -n "$PUBLIC_DOMAIN" ]]; then valid_domain "$PUBLIC_DOMAIN" || die '--domain must be a DNS hostname such as rcc.example.com.'; fi
PUBLIC_DOMAIN="${PUBLIC_DOMAIN,,}"
if [[ -n "$ACME_EMAIL" ]]; then valid_email "$ACME_EMAIL" || die '--email must be a valid email address.'; fi
if [[ -n "$REQUESTED_USERNAME" ]]; then valid_username "$REQUESTED_USERNAME" || die '--rc-username may contain 1-64 letters, digits, dots, underscores, or hyphens.'; fi
if [[ -n "$REQUESTED_PASSWORD" ]]; then valid_password "$REQUESTED_PASSWORD" || die '--rc-password must be non-empty, at most 1024 characters, and contain no newlines.'; fi

load_existing_runtime_config
adopt_managed_caddy
((WITH_CADDY == 0)) || [[ -n "$PUBLIC_DOMAIN" ]] || die '--caddy requires --domain.'
[[ -z "$ACME_EMAIL" || -n "$PUBLIC_DOMAIN" ]] || die '--email requires --domain.'
[[ -z "$PUBLIC_DOMAIN" || $NO_SYSTEMD == 0 ]] || die '--no-systemd cannot be used with --domain because a VPS deployment must remain running.'
if [[ -n "$PUBLIC_DOMAIN" ]] && ! command_exists systemctl; then
  die '--domain requires systemd for a durable VPS service.'
fi
preflight_requested_port
preflight_caddy
stop_existing_services

RC_USERNAME="${REQUESTED_USERNAME:-${RC_USERNAME:-rcc}}"
RC_PASSWORD="${REQUESTED_PASSWORD:-$RC_PASSWORD}"
valid_username "$RC_USERNAME" || die 'The RC username is invalid.'
if [[ -z "$RC_PASSWORD" ]]; then
  RC_PASSWORD="$(generate_password)"
  PASSWORD_WAS_GENERATED=1
fi
valid_password "$RC_PASSWORD" || die 'The RC password is invalid.'

choose_available_port "${EXISTING_PORT:-5572}"
if [[ -n "$PUBLIC_DOMAIN" ]]; then
  PUBLIC_URL="https://$PUBLIC_DOMAIN"
elif [[ -n "$EXISTING_PUBLIC_URL" ]]; then
  PUBLIC_URL="$EXISTING_PUBLIC_URL"
else
  PUBLIC_URL="http://127.0.0.1:$PORT"
fi

if [[ -n "$PUBLIC_DOMAIN" ]]; then
  mkdir -p -- "$CONFIG_HOME"
  chmod 700 "$CONFIG_HOME"
  write_manual_caddyfile
fi
find_or_install_rclone
deploy_project_files
START_SCRIPT="$APP_ROOT/start-rcc.sh"
STOP_SCRIPT="$APP_ROOT/stop-rcc.sh"
write_runtime_config
write_launcher_paths

if [[ -n "$PUBLIC_DOMAIN" || -f "$SYSTEM_SERVICE_FILE" ]]; then
  install_systemd_system_service
  wait_for_rc_health || die "RCC did not become healthy. Check $STATE_HOME/rclone.log"
elif ((NO_SYSTEMD == 0)) && systemd_user_available; then
  if install_systemd_user_service && wait_for_rc_health; then
    :
  else
    warn 'The systemd user service did not become healthy. Falling back to a background process.'
    systemctl --user disable --now "$SERVICE_NAME" >/dev/null 2>&1 || true
    if ((NO_BROWSER)); then "$START_SCRIPT" --no-browser; else "$START_SCRIPT"; fi
    wait_for_rc_health || die "RCC did not become healthy. Check $STATE_HOME/rclone.log"
  fi
else
  if ((NO_BROWSER)); then "$START_SCRIPT" --no-browser; else "$START_SCRIPT"; fi
  wait_for_rc_health || die "RCC did not become healthy. Check $STATE_HOME/rclone.log"
fi

if ((WITH_CADDY)); then
  install_caddy_service
fi

web_setup_url="$PUBLIC_URL/#/remotes"
log ''
if ((WITH_CADDY)); then
  log "RCC is available securely at: $web_setup_url"
  log 'Caddy accepts HTTPS on TCP 443 only. Its HTTP redirect and HTTP-01 challenge are disabled.'
elif [[ -n "$PUBLIC_DOMAIN" ]]; then
  log "RCC is ready for an HTTPS reverse proxy. Generated Caddyfile: $MANUAL_CADDYFILE"
  log "After merging it into your existing proxy, open: $web_setup_url"
else
  log "RCC is available only on this machine at: $web_setup_url"
fi
log "RC username: $RC_USERNAME"
if ((PASSWORD_WAS_GENERATED)); then
  log "Generated RC password: $RC_PASSWORD"
  log 'Store this password securely. It is saved only in your user configuration with mode 0600.'
else
  log 'The RC password was saved in your user configuration with mode 0600.'
fi
log 'Configure cloud remotes in the Web UI; no terminal rclone config step is required.'
log "Stop command: $STOP_SCRIPT"
if ((WITH_CADDY)); then open_browser_if_possible "$web_setup_url"; else open_browser_if_possible "$PUBLIC_URL"; fi