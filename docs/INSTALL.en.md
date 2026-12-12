# AGY A2A Installation & Configuration Guide

**Language / 語言**: [繁體中文](INSTALL.md) | English | [Back to README](../README.en.md)

This guide covers installing, upgrading, configuring, verifying, and connecting **AGY A2A** (Bidirectional Multi-Agent A2A Plugin for Antigravity, v1.10.1) on **Windows**, **macOS**, and **Linux**.

> [!CAUTION]
> **CRITICAL WARNING: MUST BE USED ONLY INSIDE A TRUSTED PRIVATE LAN OR ENCRYPTED VPN!**
>
> AGY A2A's built-in Inbound HTTP server listens on plain **HTTP** (port `9999` by default) and enables `agy acp` auto-reply by default. **NEVER** expose or port-forward port `9999` directly to the public internet. Use ONLY inside:
> - **A trusted private LAN / intranet**: a trusted home or office subnet (with firewall rules restricting source IPs)
> - **An encrypted VPN environment**: e.g., Tailscale, WireGuard, ZeroTier, or another encrypted private overlay network
>
> **Disclaimer**: This software is provided **"AS IS"** without warranty of any kind. **There is NO guarantee against bugs, outages, security vulnerabilities, data leaks, or unintended agent actions.** You assume all risks. See the full [Disclaimer in README.en.md](../README.en.md#disclaimer).

---

## 1. Prerequisites

- **Node.js**: **18.0 or later**. The plugin has zero external runtime dependencies and uses only Node.js built-in modules.
- **Antigravity Desktop / CLI (`agy`)**: installed and runnable
- **Git**: for cloning and updating the plugin (or download the ZIP archive)

```bash
node --version
```

---

## 2. Download & Install

Clone the repository into the Antigravity global plugins directory (`~/.gemini/config/plugins/agy-a2a`):

### Windows (PowerShell)

```powershell
$pluginDir = "$env:USERPROFILE\.gemini\config\plugins\agy-a2a"
git clone https://github.com/chs66chen/agy-a2a.git $pluginDir
```

### macOS / Linux

```bash
git clone https://github.com/chs66chen/agy-a2a.git ~/.gemini/config/plugins/agy-a2a
```

**Restart Antigravity** after cloning. The plugin's lifecycle is tied to Antigravity through `mcp_config.json`:

- **Starting Antigravity** launches the Inbound server on port `9999`.
- **Closing Antigravity** stops the `agy acp` child process and releases the port.

> [!TIP]
> If you previously installed the older `openclaw-a2a` plugin, disable or remove it first to avoid a port `9999` conflict. You can copy its existing config files into the new directory; they are migrated automatically on startup (see Section 3).

---

## 3. Upgrading from Older Versions (Automatic Migration)

Starting with v1.5.0, the config uses **schema v2**:

- The global shared token is removed.
- Each peer now has its own **Inbound Token** (the token the peer uses to call Antigravity).
- Each peer also has its own **Outbound Token** (the token Antigravity uses to call the peer).
- A source IP allowlist and traffic limits are added.

### Automatic Migration (Default)

On startup, the plugin detects legacy `peers.json` / `inbox.json` files and upgrades them:

- **Automatic backups**: `peers.json.v1.bak-<timestamp>` and `inbox.json.v1.bak-<timestamp>` are created before the new files are written atomically.
- **No connection downtime**: peers that used the legacy shared token keep the same value for both directions, so remote agents keep working without changes.
- **Default source allowlist**: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` (Tailscale), and `fc00::/7`. Only LAN/VPN sources are accepted.
- **Inbox isolation**:
  - Legacy tasks without a source are tagged `legacy:unknown`, so no peer can read them.
  - ACP session mappings are re-keyed per peer.

### Manual Migration (CLI)

Preview first, then apply. The output never contains plaintext tokens.

```bash
cd ~/.gemini/config/plugins/agy-a2a

# Preview without writing anything
node server/migrate.mjs --dry-run

# Apply the migration (backups are created automatically)
node server/migrate.mjs

# Custom paths or a JSON report
node server/migrate.mjs --config ./peers.json --inbox ./inbox.json --json
```

> [!IMPORTANT]
> After migration, the Setup Console warns when multiple peers share the same Inbound Token, or when a peer uses the same token in both directions.
> - **Rotate** each peer's **Inbound Token** in `/setup`.
> - **Ask** each peer for a **different Outbound Token**.
>
> Backup files contain plaintext tokens. Store them securely or delete them once the upgrade is confirmed.

---

## 4. Initial Configuration & Token Model

### Fresh Installs

No tokens are pre-created. When you add a peer through `/setup` or `a2a_configure_peer`, a **256-bit Inbound Token is generated automatically** for that peer.

### From the Example Template

- Windows (PowerShell):
  ```powershell
  Copy-Item "$env:USERPROFILE\.gemini\config\plugins\agy-a2a\peers.example.json" `
            "$env:USERPROFILE\.gemini\config\plugins\agy-a2a\peers.json"
  ```
- macOS / Linux:
  ```bash
  cp ~/.gemini/config/plugins/agy-a2a/peers.example.json ~/.gemini/config/plugins/agy-a2a/peers.json
  ```

### Token Fields

| Field | Direction | Description |
| :--- | :--- | :--- |
| `inboundToken` / `inboundTokenEnv` | Peer → Antigravity | Bearer token the peer must send when calling Antigravity (generated locally, handed to the peer) |
| `outboundToken` / `outboundTokenEnv` | Antigravity → Peer | Bearer token Antigravity sends when calling the peer (provided by the peer) |

Rules for tokens:

- When a `*TokenEnv` variable is set and defined, its value takes precedence over the file value.
- Every peer must have a unique Inbound Token. Otherwise the caller identity cannot be distinguished.
- Inbound and Outbound tokens should differ, so a single leak does not compromise both directions.

> [!IMPORTANT]
> `peers.json`, `inbox.json`, and migration backups stay on your machine and are excluded via `.gitignore`. Never commit them or share tokens publicly.

---

## 5. Local Web Setup Console (`/setup`)

Open the console in your local browser:

```text
http://127.0.0.1:9999/setup
```

For security (v1.9.0+), the console accepts direct loopback connections only (`127.0.0.1` / `::1`) and enforces strict `Host` and `Origin` validation plus a per-launch CSRF token. Both direct browser visits and links opened from the sidebar dashboard require unlocking on first visit with the access key from `peers.json.setup-key` (or an `AGY_A2A_SETUP_KEY` env var of 32+ chars).

What you can do there (changes are saved to `peers.json` immediately; most take effect without a restart):

1. **Local addresses**: lists detected IPv4 interfaces (VPN / LAN) to share with peers.
2. **Security status & allowlist**:
   - Shows network-exposure and token-hygiene warnings, such as binding to all interfaces, public IP interfaces, duplicate tokens, or the same token used in both directions.
   - Lets you edit the global `allowedCidrs`, the pending-task cap, the message-size cap, and the default per-peer rate limit.
3. **Peer management**:
   - Add, edit, test, and delete peers.
   - Set Inbound and Outbound tokens (or env variable names) separately, plus a per-peer allowlist and rate limit.
   - Use the one-click **Rotate Inbound** button.
4. **Inbound & `agy acp` options**:
   - Listen host (a VPN / LAN interface IP is recommended), port, advertised URL, workspace, model, effort, mode, timeout, and max concurrency.
   - `agyPath` is read-only and can only be changed by editing `peers.json` manually.

> [!NOTE]
> To mitigate prompt injection, the following **cannot be changed through the AI chat tool (`a2a_configure_peer`)**: sandbox, workspace, mode, listen host, source allowlist, and token env variables. Use `/setup` or edit `peers.json` manually. The chat tool can only **disable** auto-reply, never enable it.

---

## 6. Network & Firewall (LAN / VPN Only)

Use both layers:

1. **Built-in source allowlist** (`inbound.allowedCidrs`): every request from outside the allowlist, including `/health`, receives `403`.
2. **OS firewall**: allow only your VPN or LAN subnets.

### Windows Firewall (Elevated PowerShell)

Allow the **Private** profile only:

```powershell
New-NetFirewallRule `
  -DisplayName "AGY A2A Inbound (LAN/VPN)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 9999 `
  -Profile Private `
  -Action Allow
```

Restrict to a specific subnet (replace `<YOUR_SUBNET>`):

```powershell
New-NetFirewallRule `
  -DisplayName "AGY A2A Inbound (Restricted Subnet)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 9999 `
  -RemoteAddress <YOUR_SUBNET> `
  -Action Allow
```

### Linux (UFW Example)

```bash
sudo ufw allow from <YOUR_SUBNET> to any port 9999 proto tcp
```

> [!TIP]
> Set **Listen Host** in `/setup` to your VPN interface IP (for example, your Tailscale `100.x.y.z` address) so the server binds to a single interface.

---

## 7. Connecting Remote Peers

The examples below use RFC 5737 documentation addresses (`192.0.2.10`, `192.0.2.20`) and placeholders. Replace them with the **VPN / LAN IP** and tokens shown in `/setup`.

### OpenClaw Example

1. In `/setup`, add a peer named `openclaw`:
   - **URL**: OpenClaw's address
   - **Outbound Token**: the token provided by OpenClaw
   - **Inbound Token**: leave empty to auto-generate
2. Add the tokens to `~/.openclaw/.env` on the OpenClaw host:
   ```env
   # OpenClaw → Antigravity (this peer's Inbound Token on the Antigravity side)
   AGY_A2A_INBOUND_TOKEN=<YOUR_INBOUND_TOKEN>
   # Antigravity → OpenClaw (this peer's Outbound Token on the Antigravity side)
   AGY_A2A_OUTBOUND_TOKEN=<YOUR_OUTBOUND_TOKEN>
   ```
3. Add the following under `channels.a2a` in `~/.openclaw/openclaw.json`. Field semantics may vary by OpenClaw version, so check its documentation.
   ```json
   {
     "channels": {
       "a2a": {
         "enabled": true,
         "peers": {
           "antigravity": {
             "url": "http://192.0.2.10:9999/a2a/v1",
             "token": "${AGY_A2A_OUTBOUND_TOKEN}",
             "outboundToken": "${AGY_A2A_INBOUND_TOKEN}"
           }
         }
       }
     }
   }
   ```

### Hermes or Other A2A v1.0 Compatible Agents

Add a peer (for example, `hermes`) in `/setup`:

- **Target URL**: the peer's VPN / LAN address (for example, `http://192.0.2.20:9900`)
- **JSON-RPC Path**: `/`, or the path the peer exposes
- **Inbound Token**: auto-generated; give it to the peer
- **Outbound Token**: the token provided by the peer
- **Per-peer allowlist** (optional): for example, `100.64.0.0/10`

The peer calls back to Antigravity with:

- **RPC URL**: `http://192.0.2.10:9999/a2a/v1`
- **Agent Card URL**: `http://192.0.2.10:9999/.well-known/agent-card.json`
- **Authorization Header**: `Bearer <HERMES_INBOUND_TOKEN>`

---

## 8. Verify the Installation

```bash
# Health check (detailed locally; minimal for remote callers)
curl http://127.0.0.1:9999/health

# Agent Card discovery
curl http://127.0.0.1:9999/.well-known/agent-card.json
```

> If you place a reverse proxy (such as Caddy or Nginx) in front of AGY A2A for HTTPS, **forward only `/a2a/v1` and `/.well-known/agent-card.json`**. Never proxy `/`, `/setup`, or `/api/*` (the server also blocks management endpoints whenever proxy forwarding headers are present).

Run the full end-to-end, security, and migration test suite (73 cases):

```bash
cd ~/.gemini/config/plugins/agy-a2a
node server/test_a2a_mcp.mjs
```

On Windows PowerShell, use `$env:USERPROFILE\.gemini\config\plugins\agy-a2a` instead. A healthy installation passes all 73 tests and exits with code `0`.

---

## 9. Troubleshooting

| Issue | Resolution |
| :--- | :--- |
| **Port `9999` already in use (`EADDRINUSE`)** | Check for an older `openclaw-a2a` instance or another process. You can also change `inbound.port` or set `OPENCLAW_A2A_PORT`. |
| **Peer receives `403` (allowlist)** | The peer IP is not in `inbound.allowedCidrs` or in that peer's `allowedCidrs`. Make sure both hosts share the same VPN or LAN, then adjust the allowlist in `/setup`. |
| **Peer receives `401 Unauthorized`** | The peer must send **its Inbound Token** as configured on Antigravity, not the Outbound Token. Check for stray whitespace or newlines. |
| **Peer receives `429 Too Many Requests`** | Possible causes: too many auth failures, the per-peer rate limit was exceeded, or the pending-task cap was reached. Wait and retry, or adjust the limits in `/setup`. |
| **Connection broke after upgrading** | Run `node server/migrate.mjs --dry-run` to inspect the migration. If needed, restore from `peers.json.v1.bak-*` and migrate again. |
| **`agy acp` fails to start** | Make sure `agy` is installed and on your `PATH`, or set `autoReply.agyPath` manually in `peers.json`. |
| **`/setup` returns `403 Forbidden`** | `/setup` requires a loopback connection and a `Host` header of `127.0.0.1` or `localhost`. Open it on the machine running Antigravity. |
| **Dashboard changes in `app/src/` do not show up** | Run `cd app && npm install && npm run build` to regenerate `server/dashboard.html`, then restart Antigravity. |
