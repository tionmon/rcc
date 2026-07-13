import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const [installer, launcher, stopper, readme, state, api, settings] = await Promise.all([
  read('../install.sh'),
  read('../start-rcc.sh'),
  read('../stop-rcc.sh'),
  read('../README.md'),
  read('../js/state.js'),
  read('../js/api.js'),
  read('../js/pages/settings.js'),
]);

assert.match(installer, /BIND_ADDRESS='127\.0\.0\.1'/, 'installer must use a loopback-only RC listener');
assert.match(installer, /printf 'BIND_ADDRESS=127\.0\.0\.1\\n'/, 'runtime config must persist the loopback listener');
assert.doesNotMatch(installer, /read -r -p/, 'installer must not prompt for setup choices');
assert.doesNotMatch(installer, /"\$RCLONE_PATH" config/, 'remote configuration must stay in the Web UI');
assert.match(installer, /--domain DOMAIN/, 'installer must support a public HTTPS hostname');
assert.match(installer, /--caddy/, 'installer must support managed Caddy deployment');
assert.match(installer, /auto_https disable_redirects/, 'Caddy must not create an HTTP redirect listener');
assert.match(installer, /disable_http_challenge/, 'Caddy must use TLS-ALPN instead of HTTP-01');
assert.match(installer, /https:\/\/%s \{/, 'Caddy site must be HTTPS-only');
assert.match(installer, /admin off/, 'managed Caddy must not expose its localhost admin API');
assert.match(installer, /reverse_proxy 127\.0\.0\.1:%s/, 'Caddy must proxy only to loopback RC');
assert.match(installer, /rclone-cloud-commander-caddy\.service/, 'Caddy needs an isolated service');
assert.match(installer, /User=\$INSTALL_USER/, 'public deployments must run rclone as the installing user');
assert.doesNotMatch(installer, /--rc-no-auth/, 'installer must never launch an unauthenticated RC server');
assert.match(installer, /\(\(WITH_CADDY == 0\)\) \|\| \[\[ -n "\$PUBLIC_DOMAIN" \]\] \|\| die '--caddy requires --domain\.'/, 'Caddy domain validation must use a string test outside arithmetic evaluation');
assert.doesNotMatch(installer, /\(\(WITH_CADDY == 0 \|\| -n "\$PUBLIC_DOMAIN"\)\)/, 'Caddy domain validation must not evaluate -n as arithmetic');
assert.match(installer, /load_existing_runtime_config\(\) \{\s+\[\[ -f "\$CONFIG_FILE" \]\] \|\| return 0/, 'a missing runtime config must be a successful first-install no-op');
assert.match(installer, /adopt_managed_caddy\(\) \{\s+managed_caddy_service_exists \|\| return 0/, 'no managed Caddy must be a successful no-op');
assert.match(installer, /preflight_requested_port\(\) \{\s+\[\[ -n "\$REQUESTED_PORT" \]\] \|\| return 0/, 'an omitted port must be a successful no-op');
assert.match(installer, /preflight_caddy\(\) \{\s+\(\(WITH_CADDY\)\) \|\| return 0/, 'an omitted Caddy option must be a successful no-op');
assert.match(installer, /stop_existing_services\(\) \{\s+\(\(CONFIG_EXISTS\)\) \|\| return 0/, 'a fresh installation must not fail while skipping service shutdown');

const managedCaddyAdoption = installer.indexOf('adopt_managed_caddy\n');
const stopExisting = installer.indexOf('stop_existing_services\n\nRC_USERNAME');
const selectPort = installer.indexOf('choose_available_port "${EXISTING_PORT:-5572}"');
assert.ok(managedCaddyAdoption >= 0, 'installer must adopt an existing RCC-managed Caddy deployment');
assert.ok(stopExisting >= 0 && stopExisting < selectPort, 'managed rclone must stop before selecting an upgrade port');
assert.match(installer, /EXISTING_PUBLIC_DOMAIN/, 'managed Caddy reruns must recover the existing public hostname');
assert.match(installer, /CADDY_OWNED_BY_RCC=1\n\s+WITH_CADDY=1/, 'managed Caddy reruns must retain proxy ownership');

const installCaddy = installer.indexOf('install_packages caddy');
const disableStockCaddy = installer.indexOf('disable_stock_caddy_service', installCaddy);
const validateCaddy = installer.indexOf('"$CADDY_BINARY" validate');
assert.ok(disableStockCaddy > installCaddy && disableStockCaddy < validateCaddy, 'stock Caddy must stop before validating or installing the RCC proxy');
assert.match(installer, /Requires=\$SERVICE_NAME/, 'Caddy must stop with its required rclone service');
assert.match(installer, /DynamicUser=true/, 'Caddy must not run as root');
assert.match(installer, /AmbientCapabilities=CAP_NET_BIND_SERVICE/, 'unprivileged Caddy must retain only the HTTPS bind capability');
assert.match(installer, /CapabilityBoundingSet=CAP_NET_BIND_SERVICE/, 'Caddy capability set must be constrained');
assert.match(installer, /StateDirectoryMode=0700/, 'Caddy ACME state must not be world-readable');
assert.match(installer, /Environment=HOME=\/var\/lib\/rclone-cloud-commander-caddy/, 'Caddy must have a writable home directory');
assert.match(installer, /Environment=XDG_CONFIG_HOME=\/var\/lib\/rclone-cloud-commander-caddy/, 'Caddy autosave state must remain inside its protected state directory');

if (process.platform !== 'win32') {
  const installerPath = fileURLToPath(new URL('../install.sh', import.meta.url));
  const syntax = spawnSync('bash', ['-n', installerPath], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, `install.sh must parse: ${syntax.stderr || syntax.error?.message || 'unknown error'}`);

  const caddyWithoutDomain = spawnSync('bash', [
    '-c',
    'uname() { echo Linux; }; HOME=/tmp source "$1" --caddy',
    'bash',
    installerPath,
  ], { encoding: 'utf8' });
  assert.notEqual(caddyWithoutDomain.status, 0, 'Caddy without a domain must fail before installation');
  assert.match(`${caddyWithoutDomain.stdout}${caddyWithoutDomain.stderr}`, /--caddy requires --domain\./);
}

assert.match(launcher, /\[\[ "\$BIND_ADDRESS" == '127\.0\.0\.1' \]\]/, 'launcher must reject legacy public bind addresses');
assert.doesNotMatch(launcher, /0\.0\.0\.0/, 'launcher must not allow a public RC bind address');
assert.match(launcher, /systemctl is-active --quiet "\$SERVICE_NAME"/, 'launcher must recognize the VPS system service');
assert.match(launcher, /system_service_exists\(\)/, 'launcher must detect an installed but inactive VPS system service');
assert.match(launcher, /\[\[ "\$load_state" == 'loaded' \]\]/, 'launcher must treat only loaded system units as startable');
assert.doesNotMatch(launcher, /\|\| "\$load_state" == 'masked'/, 'launcher must not start deliberately masked units');
assert.match(launcher, /run_privileged systemctl start "\$SERVICE_NAME"/, 'launcher must start an inactive VPS system service through systemd');
assert.match(launcher, /CADDY_SERVICE_NAME='rclone-cloud-commander-caddy\.service'/, 'launcher must target only the managed HTTPS proxy unit');
assert.match(launcher, /run_privileged systemctl start "\$CADDY_SERVICE_NAME"/, 'launcher must revive an inactive managed HTTPS proxy service');
assert.match(launcher, /if systemctl is-active --quiet "\$SERVICE_NAME"[^\n]+\r?\n\s+start_managed_caddy_service/, 'launcher must revive the managed proxy when RCC is already running');
assert.match(launcher, /system_service_exists "\$CADDY_SERVICE_NAME" && ! systemctl is-active --quiet "\$CADDY_SERVICE_NAME"/, 'launcher must leave an already-active managed HTTPS proxy untouched');
assert.match(stopper, /run_privileged systemctl stop "\$SERVICE_NAME"/, 'stop script must stop the VPS system service');
assert.match(stopper, /CADDY_SERVICE_NAME='rclone-cloud-commander-caddy\.service'/, 'stop script must identify the managed HTTPS proxy service');
assert.match(stopper, /run_privileged systemctl stop "\$CADDY_SERVICE_NAME"/, 'stop script must stop the managed HTTPS proxy service');
assert.match(stopper, /fi\r?\n\r?\nstop_managed_caddy_service\r?\n\r?\nif command -v systemctl[^\n]+systemctl --user/, 'stop script must close an active managed proxy when the system RCC service is unavailable');

assert.match(readme, /TCP 80 and the private RC port closed/, 'documentation must require closed HTTP and RC ports');
assert.match(readme, /#\/remotes/, 'documentation must send first-run users to Web remote setup');
assert.doesNotMatch(readme, /rclone rcd --rc-no-auth/, 'documentation must not instruct users to expose an unauthenticated RC server');

assert.match(state, /function sanitizeApiUrl/, 'persisted API settings must be sanitized');
assert.match(state, /location\.protocol === 'http:' && !isLoopbackHost\(location\.hostname\)/, 'public HTTP origins must not become the default API endpoint');
assert.match(api, /function defaultBaseUrl/, 'API client must use a safe same-origin fallback');
assert.match(api, /parsed\.protocol === 'https:'/, 'API client must require HTTPS for non-loopback endpoints');
assert.match(settings, /function apiUrlSecurityMessage/, 'settings must validate API transport security');
assert.match(settings, /Remote RC API endpoints must use HTTPS/, 'settings must explain the HTTP restriction');
assert.match(settings, /placeholder="https:\/\/rcc\.example\.com"/, 'settings must guide users toward HTTPS');

console.log('Installer security contracts passed.');
