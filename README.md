# Rclone Cloud Commander

## Secure VPS deployment

Use the HTTPS deployment path for a public VPS. Before running it, point the
hostname's DNS A/AAAA record to the VPS and allow only TCP 443 in the VPS and
cloud firewall. Leave TCP 80 and the private RC port closed.

```bash
bash install.sh --domain rcc.example.com --caddy --email admin@example.com
```

The installer is non-interactive apart from the operating system's `sudo`
authentication when it needs to install packages or create system services. It:

- generates RC Basic Auth credentials unless supplied with command-line options;
- binds rclone RC only to `127.0.0.1`, so its port is never publicly reachable;
- installs a durable system service for rclone;
- installs an isolated Caddy service that proxies only `https://rcc.example.com`
  to the loopback RC listener;
- disables Caddy's automatic HTTP redirect and HTTP-01 challenge, so Caddy does
  not serve the application over HTTP or open port 80 for it; TLS uses ALPN on
  port 443;
- opens the Web UI's remote-configuration route after startup.

After the command finishes, open the printed URL in the form below. The browser
will ask for the RC Basic Auth credentials. The installer prints the username
and a generated password; if you supplied a password, use that value instead.

```text
https://rcc.example.com/#/remotes
```

Create and edit storage remotes from the Web UI. On the first page, select a
storage type, give the remote a name, complete its required fields, create it,
then use **Test** before moving files. The installer deliberately skips
`rclone config`; no terminal remote-configuration step is required.

### Existing Caddy

If Caddy already serves other sites, do not pass `--caddy`; RCC will not replace
that configuration. Run the installer with the public hostname instead:

```bash
bash install.sh --domain rcc.example.com
```

It writes a standalone secure Caddyfile to
`~/.config/rclone-cloud-commander/Caddyfile`. Do not paste its global options
into a shared Caddyfile: `auto_https disable_redirects` changes HTTP behavior
for every site. Adapt the `https://...` site block to the existing proxy and
make that proxy and firewall reject HTTP for the RCC hostname. A shared Caddy
listener on TCP 80 cannot provide the managed installer's strict no-HTTP
guarantee. The rclone service remains loopback-only until a TLS proxy is
configured.

### Local-only deployment

For a machine-local installation, run:

```bash
bash install.sh
```

The UI is available only at the printed `http://127.0.0.1:<port>/#/remotes`
address. This private loopback HTTP hop is intentional; it is never exposed to
the network. Use the HTTPS VPS mode for remote access.

### Useful options

```bash
bash install.sh --domain rcc.example.com --caddy --port 8818
bash install.sh --domain rcc.example.com --caddy --rc-username admin
bash install.sh --no-browser --no-systemd
```

Runtime credentials are stored with mode `0600` in
`~/.config/rclone-cloud-commander/rc.env` (or the configured
`XDG_CONFIG_HOME`). The config uses Base64 for safe storage, not encryption; the
file permissions protect it. Do not commit it.

## Verify the VPS deployment

```bash
sudo systemctl status rclone-cloud-commander.service
sudo systemctl status rclone-cloud-commander-caddy.service
sudo caddy validate --config /etc/rclone-cloud-commander/Caddyfile --adapter caddyfile
ss -ltnp | grep ':<private-port>'
curl -fsS --max-time 5 -u 'USER:PASSWORD' -H 'Content-Type: application/json' -d '{}' https://rcc.example.com/core/version
! curl -sS --max-time 5 -o /dev/null http://rcc.example.com
```

The RC listener must show `127.0.0.1:<port>`, not `0.0.0.0:<port>`. The HTTPS
POST must succeed with Basic Auth. The HTTP request must fail to connect or time
out; it must not return the RCC application or an HTTP-to-HTTPS redirect.
Also test from a separate host that `http://<vps-ip>:<private-port>` cannot be
reached.