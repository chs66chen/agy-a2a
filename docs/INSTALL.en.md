# AGY A2A Installation & Configuration Guide

**Language / 語言**: [繁體中文](INSTALL.md) | English | [Back to README](../README.en.md)

This guide covers how to install, configure, verify, and connect **AGY A2A** (Bidirectional Multi-Agent A2A Plugin for Antigravity, v1.4.0) on **Windows**, **macOS**, and **Linux**.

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

- **Node.js**: **18.0 or later** (zero external runtime dependencies; uses Node.js built-in modules only)
- **Antigravity Desktop / CLI (`agy`)**: installed and runnable
- **Git**: for cloning and updating the plugin (or download the ZIP archive manually)

Check your Node.js version:

```bash
node --version
```

---

## 2. Download & Install the Plugin

Clone this repository into the Antigravity global plugins directory (`~/.gemini/config/plugins/agy-a2a`):

### Windows (PowerShell)

```powershell
$pluginDir = "$env:USERPROFILE\.gemini\config\plugins\agy-a2a"
git clone https://github.com/chs66chen/agy-a2a.git $pluginDir
```

### macOS / Linux

```bash
git clone https://github.com/chs66chen/agy-a2a.git ~/.gemini/config/plugins/agy-a2a
```

After cloning, **restart Antigravity**. Through `mcp_config.json`, the plugin lifecycle is tied directly to Antigravity:
- Starting Antigravity automatically launches the Inbound HTTP server on port `9999`.
- Closing Antigravity cleanly stops the `agy acp` child process and releases port `9999`.

> [!TIP]
> If you previously installed the older `openclaw-a2a` plugin, disable or remove it first to avoid a port `9999` conflict (back up any peer settings you want to migrate first).

---

## 3. Initial Configuration & Token Setup

You can initialize your local `peers.json` in either of two ways:

### Option A: Automatic Initialization (Recommended)

On first launch, if `peers.json` or a shared token is missing, the plugin automatically generates a **256-bit cryptographically secure token** and writes it to `peers.json` inside the plugin directory.

### Option B: Copy the Example Template

Copy `peers.example.json` to `peers.json` and customize it for your VPN or LAN peers:

- Windows (PowerShell):
  ```powershell
  Copy-Item "$env:USERPROFILE\.gemini\config\plugins\agy-a2a\peers.example.json" `
            "$env:USERPROFILE\.gemini\config\plugins\agy-a2a\peers.json"
  ```
- macOS / Linux:
  ```bash
  cp ~/.gemini/config/plugins/agy-a2a/peers.example.json ~/.gemini/config/plugins/agy-a2a/peers.json
  ```

> [!IMPORTANT]
> `peers.json` and `inbox.json` store local runtime state and secrets. They are listed in `.gitignore` and must never be committed to Git or shared publicly.

---

## 4. Configure via the Local Web Setup Console (`/setup`)

Open in your local browser:

```text
http://127.0.0.1:9999/setup
```

(`http://127.0.0.1:9999` redirects to `/setup` automatically. For security, this console is strictly restricted to loopback `127.0.0.1` / `::1`.)

From the console you can (changes are saved to `peers.json` immediately; most take effect without restart):

1. **View local addresses**: Lists detected IPv4 interfaces (such as VPN or LAN adapters) for easy copying to remote peers.
2. **Manage the shared token**: View, copy, or rotate `A2A_ANTIGRAVITY_TOKEN` (rotating it will not affect peers using an independent token).
3. **Add / edit / test peers**:
   - Enter the peer name (e.g., `openclaw`, `hermes`), target VPN/LAN URL, and JSON-RPC path (`/a2a/v1` is common for OpenClaw; `/` for Hermes).
   - Choose either the shared token or an independent per-peer token.
   - Click **Test** to verify the remote peer's Agent Card is reachable.
4. **Tune Inbound & `agy acp` options**:
   - **Listen Host**: Defaults to `0.0.0.0`. To bind strictly to a single VPN or LAN interface, enter that interface's IP (restart Antigravity after changing Host or Port).
   - **Advertised URL**: Leave blank to auto-detect, or set your VPN/LAN URL explicitly (e.g., `http://192.0.2.10:9999`).
   - **`agy` executable path & workspace directory**: Leave blank to auto-detect system defaults.
   - **Reasoning effort (`effort`) & mode (`mode`)**: Defaults to `low` / `auto` with `--sandbox` enabled.

---

## 5. Firewall Rules for VPN / Private LAN

Restrict port `9999` so that only devices on your VPN or private LAN can reach it:

### Windows Firewall (Elevated PowerShell)

Allow **Private** network profiles only:

```powershell
New-NetFirewallRule `
  -DisplayName "AGY A2A Inbound (LAN/VPN)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 9999 `
  -Profile Private `
  -Action Allow
```

Or restrict strictly to a specific VPN or LAN subnet (replace `<YOUR_SUBNET>` with your actual subnet):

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

Allow only your VPN / LAN subnet:

```bash
sudo ufw allow from <YOUR_SUBNET> to any port 9999 proto tcp
```

---

## 6. Connecting Remote Peers

The examples below use RFC 5737 documentation IP addresses (`192.0.2.10`, `192.0.2.20`) and `<YOUR_TOKEN>` placeholders. Replace them with the actual **VPN / LAN IP** and **Bearer Token** copied from `http://127.0.0.1:9999/setup`.

### OpenClaw Example

1. Add to `~/.openclaw/.env` on the OpenClaw host:
   ```env
   A2A_ANTIGRAVITY_TOKEN=<YOUR_TOKEN>
   ```
2. Add under `channels.a2a` in `~/.openclaw/openclaw.json`:
   ```json
   {
     "channels": {
       "a2a": {
         "enabled": true,
         "peers": {
           "antigravity": {
             "url": "http://192.0.2.10:9999/a2a/v1",
             "token": "${A2A_ANTIGRAVITY_TOKEN}",
             "outboundToken": "${A2A_ANTIGRAVITY_TOKEN}"
           }
         }
       }
     }
   }
   ```

### Hermes or Other A2A v1.0 Compatible Agents

Add a new peer (e.g., `hermes`) in the Setup Console:
- **Target URL**: the remote agent's VPN/LAN address (e.g., `http://192.0.2.20:9900`)
- **JSON-RPC Path**: `/` (or the endpoint path provided by that agent)
- **Token Mode**: uncheck "Use shared token" and configure an independent env var name (e.g., `HERMES_A2A_TOKEN`) plus its dedicated token.
- Configure the remote agent to call back to Antigravity using:
  - **RPC URL**: `http://192.0.2.10:9999/a2a/v1`
  - **Agent Card URL**: `http://192.0.2.10:9999/.well-known/agent-card.json`
  - **Authorization Header**: `Bearer <HERMES_INDEPENDENT_TOKEN>`

---

## 7. Verify the Installation

### Check Local Endpoints

```bash
# Health check
curl http://127.0.0.1:9999/health

# Agent Card discovery
curl http://127.0.0.1:9999/.well-known/agent-card.json
```

### Run the End-to-End Test Suite (20 Cases)

```bash
cd ~/.gemini/config/plugins/agy-a2a
node server/test_a2a_mcp.mjs
```

(On Windows PowerShell, use `$env:USERPROFILE\.gemini\config\plugins\agy-a2a`.)

A healthy installation passes all 20 tests with exit code `0`.

---

## 8. Troubleshooting

| Issue | Resolution |
| :--- | :--- |
| **Port `9999` already in use (`EADDRINUSE`)** | Check whether an older `openclaw-a2a` instance or another process is listening on `9999`. You can also change `inbound.port` in `peers.json` or set `OPENCLAW_A2A_PORT`. |
| **Remote peer cannot reach Antigravity** | Confirm both hosts are on the same VPN or LAN subnet, firewall rules allow TCP `9999` from that subnet, and the peer uses the correct `rpcUrl`. |
| **`401 Unauthorized`** | Ensure the peer's `Authorization: Bearer <TOKEN>` matches the shared token or that peer's independent token in `/setup` with no extra whitespace or newlines. |
| **`agy acp` fails to start or executable not found** | Verify `agy` is installed and in your `PATH`, or specify the full executable path in `/setup`. |
| **`/setup` returns `403 Forbidden`** | By design, `/setup` is restricted to loopback (`127.0.0.1` / `::1`). Open it in a browser on the same machine running Antigravity. |
| **Dashboard changes in `app/src/` do not show up** | Run `cd app && npm install && npm run build` to regenerate `server/dashboard.html`, then restart Antigravity. |
