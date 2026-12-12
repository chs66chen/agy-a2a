# AGY A2A — Bidirectional Multi-Agent A2A Plugin for Antigravity (v1.4.0)

**Language / 語言**: [繁體中文](README.md) | English

**AGY A2A** is a zero-runtime-dependency Node.js plugin for Antigravity that enables bidirectional communication between **Antigravity and other agents (such as OpenClaw and Hermes)** over the standard **Agent-to-Agent (A2A v1.0)** JSON-RPC 2.0 protocol (with automatic fallback to **v0.3 legacy** methods when a remote peer returns `-32601`).

It includes a built-in **auxiliary sidebar live dashboard (MCP App)**, an **Inbound HTTP server (default port `9999`)**, **persistent `agy acp` auto-reply**, and a **local Web Setup Console (`/setup`)**.

> [!CAUTION]
> **CRITICAL WARNING: MUST BE USED ONLY INSIDE A PRIVATE LAN OR ENCRYPTED VPN!**
>
> The built-in Inbound A2A Server listens on plain **HTTP** (`0.0.0.0:9999` by default) and enables `agy acp` auto-reply by default. **NEVER** expose or port-forward port `9999` to the public internet or untrusted public Wi-Fi. **There is NO guarantee that this plugin will be free of bugs, outages, security vulnerabilities, or data leaks.**
>
> Use ONLY inside:
> - **A trusted private LAN / intranet**: a trusted home or office subnet with firewall rules restricting source IPs/subnets
> - **An encrypted VPN environment**: e.g., Tailscale, WireGuard, ZeroTier, or another encrypted private overlay network
>
> If cross-network access is required, use a VPN or place it behind an HTTPS/TLS reverse proxy with strict access controls. See the [Disclaimer](#disclaimer) below.

---

## Key Features

- **Standard Bidirectional A2A v1.0 Protocol**:
  - **Outbound (Antigravity → other agents)**: Supports multiple peers (e.g., `openclaw`, `hermes`, and custom agents) for Agent Card discovery, `SendMessage`, `GetTask`, and `CancelTask`, with automatic v0.3 legacy fallback (`message/send`, `tasks/get`, `tasks/cancel`).
  - **Inbound (other agents → Antigravity)**: Built-in HTTP server (default `0.0.0.0:9999`) supporting both a shared token and per-peer independent tokens, while tracking the authenticated source in `fromPeer`.
- **Auxiliary Sidebar Live Dashboard (MCP App)**: Mountable in the right auxiliary sidebar and left primary sidebar to monitor local node & ACP status, ping peers for latency, browse the bidirectional message timeline (📥 inbound / 📤 outbound), send inline replies, and dispatch new messages.
- **Persistent `agy acp` Auto-Reply (Enabled by Default)**: Reuses a resident `agy acp` stdio subprocess to answer incoming messages without cold starts, automatically preserving multi-turn conversations via `contextId → sessionId` mapping.
- **Local Web Setup Console (`/setup`)**: Strictly restricted to loopback (`127.0.0.1` / `::1`) access. Manage peers, generate 256-bit tokens, test connectivity, tune port and ACP settings, and copy peer config snippets without editing JSON by hand.
- **Clean Lifecycle Management**: Bound to the Antigravity MCP server lifecycle — automatically starts port `9999` with Antigravity and cleanly stops the `agy acp` child process and releases the port on exit.

---

## Directory Structure

```text
agy-a2a/
├── plugin.json               # Antigravity plugin manifest
├── mcp_config.json           # MCP server launch config
├── peers.example.json        # Example config template (no real IPs or tokens)
├── README.md                 # Documentation (Traditional Chinese)
├── README.en.md              # Documentation (English — this file)
├── LICENSE                   # MIT License
├── docs/
│   ├── INSTALL.md            # Installation guide (Traditional Chinese)
│   └── INSTALL.en.md         # Installation guide (English)
├── rules/
│   └── AGENTS.md             # Antigravity usage rules & token hygiene
├── skills/
│   └── agy-a2a/
│       └── SKILL.md          # Agent skill guide
├── server/
│   ├── a2a_mcp_server.mjs    # Zero-dependency bidirectional MCP + Inbound HTTP server
│   ├── acp_client.mjs        # Persistent agy acp stdio client
│   ├── setup_ui.mjs          # Local Web Setup Console HTML generator
│   ├── dashboard.html        # Bundled self-contained MCP App dashboard
│   └── test_a2a_mcp.mjs      # 20-case end-to-end test suite
└── app/                      # MCP App dashboard source & build script
    ├── package.json
    ├── build.mjs
    └── src/
        ├── dashboard.css
        └── dashboard.js
```

> [!NOTE]
> `peers.json` (peer connections and tokens) and `inbox.json` (task inbox and `contextId → sessionId` map) are generated locally at runtime and excluded via `.gitignore`. They are **never** committed to Git.

---

## Quick Start

For detailed platform-specific setup, firewall rules, and peer integration examples, see the **[Installation Guide (docs/INSTALL.en.md)](docs/INSTALL.en.md)**.

1. **Clone into the Antigravity plugins directory**:
   - Windows (PowerShell):
     ```powershell
     git clone https://github.com/chs66chen/agy-a2a.git "$env:USERPROFILE\.gemini\config\plugins\agy-a2a"
     ```
   - macOS / Linux:
     ```bash
     git clone https://github.com/chs66chen/agy-a2a.git ~/.gemini/config/plugins/agy-a2a
     ```
2. **Restart Antigravity**: The plugin loads automatically, starts port `9999`, and generates a 256-bit shared token in `peers.json` if none is configured yet.
3. **Open the local Web Setup Console**:
   - Navigate to `http://127.0.0.1:9999/setup`
   - Add or edit your VPN / LAN peers (such as OpenClaw or Hermes) and configure firewall rules (see [docs/INSTALL.en.md](docs/INSTALL.en.md)).

---

## Auxiliary Sidebar Dashboard & Web Setup Console

- **Auxiliary Sidebar "A2A Dashboard"**:
  - Click **`+`** in the top-right corner of the right auxiliary sidebar and choose **"A2A 看板"**
  - Or click **"AGY A2A"** in the left sidebar
  - Or ask in chat to open the A2A dashboard (calls `a2a_dashboard`)
- **Local Web Setup Console**:
  - URL: `http://127.0.0.1:9999/setup` (`http://127.0.0.1:9999` redirects here automatically)
  - Restricted to loopback (`127.0.0.1` / `::1`) only; non-local requests receive `403 Forbidden`.

---

## MCP Tools Reference

### Model-Callable Tools (12)

| Tool | Category | Description |
| :--- | :--- | :--- |
| `a2a_list_peers` | Config | Lists configured peers, token sources, and local setup URL (never exposes plaintext tokens) |
| `a2a_discover` | Outbound | Fetches the Agent Card for a specified peer |
| `a2a_send_message` | Outbound | Sends a message/task to a peer (`SendMessage`, falls back to `message/send` on `-32601`) |
| `a2a_get_task` | Outbound | Retrieves remote task status (`GetTask`, fallback `tasks/get`) |
| `a2a_cancel_task` | Outbound | Cancels a remote task (`CancelTask`, fallback `tasks/cancel`) |
| `a2a_configure_peer` | Config | Creates or updates a peer (supports independent tokens) and local Inbound/ACP settings |
| `a2a_generate_token` | Config | Rotates the shared token without clearing peers that use an independent `tokenEnv` |
| `a2a_server_status` | Inbound | Reports port `9999` status, `acpRunning`, `rpcUrl`, `setupUrl`, and pending task count |
| `a2a_inbox_list` | Inbound | Lists inbox tasks along with `fromPeer` source labels |
| `a2a_inbox_wait` | Inbound | Long-polls for newly arrived inbound tasks |
| `a2a_inbox_reply` | Inbound | Manually replies to a specific `task_id` |
| `a2a_dashboard` | Dashboard | Opens the AGY A2A auxiliary sidebar live dashboard |

> Four additional app-internal tools (`a2a_app_state`, `a2a_app_ping_peer`, `a2a_app_send`, `a2a_app_reply`) are exposed with `visibility: ["app"]` for the dashboard UI only.

---

## `agy acp` Auto-Reply & Security Safeguards

Incoming A2A messages are handled by a persistent `agy acp` subprocess by default:

| Option | Default | Description |
| :--- | :--- | :--- |
| `engine` | `"acp"` | Reuses a resident subprocess to avoid cold starts |
| `effort` | `"low"` | Reasoning effort (`low` / `medium` / `high` / `xhigh`) |
| `mode` | `"auto"` | Execution mode |
| `sandbox` | `true` | Runs with `--sandbox` enabled |
| `blockingWaitMs` | `60000` | Synchronous reply wait limit (ms) |
| `timeoutSec` | `120` | Per-turn ACP timeout (seconds) |
| `continueContext` | `true` | Maps `contextId` to ACP `sessionId` for multi-turn continuity |

Built-in safeguards:
- **VPN / LAN Only**: Designed for trusted VPN overlay networks or private LANs; avoid exposing HTTP port `9999` to the public internet.
- **Constant-Time Token Comparison**: Uses `crypto.timingSafeEqual` for Bearer Token checks.
- **Hardened Setup Console (DNS Rebinding / CSRF / Clickjacking)**: `/setup` and `/api/*` enforce loopback source IPs and strict local `Host` headers. All `/api/*` calls require valid `Origin`/`Sec-Fetch-Site`, a per-launch `X-AGY-Setup-Token` CSRF token, and `application/json` for write endpoints, plus `X-Frame-Options: DENY` and `Content-Security-Policy`.
- **Web API `agyPath` Lockdown**: `autoReply.agyPath` is read-only in `/setup` and blocked from changes via `POST /api/setup`. Running Node scripts (`.js`/`.mjs`/`.cjs`) as `agyPath` is disallowed by default.
- **Per-Peer Task & Session Isolation**: `GetTask`/`CancelTask` verify `fromPeer` ownership, `SendMessage` rejects duplicate `taskId` values, and ACP sessions are isolated under `${fromPeer}:${contextId}`.
- **SSRF, Rate Limiting & File Permissions**: Outbound URLs allow only `http:`/`https:`, block common cloud metadata hosts, and refuse `3xx` redirects (`redirect: "manual"`). Repeated Inbound `401` failures trigger `429 Too Many Requests`. Sensitive files use mode `0o600` on supported platforms, and `inbox.json` caps stored `tasks` at 500 entries.
- **Anti-Recursion & Permission Isolation**: Injects `OPENCLAW_A2A_INBOUND_DISABLED=1` into the `agy acp` child process and automatically rejects/cancels reverse permission requests in unattended mode.
- **No Plaintext Token Leakage**: MCP tool outputs, dashboard snapshots, and sanitized error messages never return plaintext tokens.

---

## HTTP Endpoints

Default bind address: `0.0.0.0:9999` (configurable via `inbound.host` / `inbound.port` in `peers.json` or environment variables)

| Endpoint | Access | Description |
| :--- | :--- | :--- |
| `GET /setup` (`/` redirects here) | Loopback only | Local Web Setup Console |
| `POST /a2a/v1` (alias `/a2a`) | Bearer Token required | A2A JSON-RPC 2.0 endpoint |
| `GET /.well-known/agent-card.json` (alias `/.well-known/agent.json`) | VPN / LAN | Standard Agent Card discovery endpoint |
| `GET /health` | VPN / LAN | Health check endpoint |

### Environment Variables

| Variable | Description |
| :--- | :--- |
| `A2A_ANTIGRAVITY_TOKEN` | Overrides the global shared Bearer Token (takes precedence over `peers.json`) |
| `OPENCLAW_A2A_PORT` | Overrides the local Inbound HTTP listen port |
| `OPENCLAW_A2A_CONFIG` | Overrides the path to `peers.json` |
| `OPENCLAW_A2A_INBOX` | Overrides the path to `inbox.json` |
| `OPENCLAW_A2A_AUTO_REPLY` | Set to `0` to force-disable auto-reply, or `1` to force-enable it |
| `OPENCLAW_A2A_INBOUND_DISABLED` | Set to `1` to disable starting the Inbound HTTP server (anti-recursion) |

---

## Testing & Rebuilding the Dashboard

### Run End-to-End Tests (20 Cases)

```bash
node server/test_a2a_mcp.mjs
```

### Rebuild the Dashboard UI (Only Needed When Editing `app/src/`)

A pre-bundled `server/dashboard.html` is already included, so regular users do not need `npm install`. If you modify the frontend source:

```bash
cd app
npm install
npm run build
```

---

## Disclaimer

- **Internal Network / VPN ONLY**: This project is an experimental multi-agent integration tool and **MUST ONLY** be used inside a trusted private LAN (intranet) or encrypted VPN environment. **Never** expose this service directly to the public internet.
- **No Guarantee Against Issues**: This software is provided **"AS IS"** under the MIT License, **without warranty of any kind**, express or implied, including but not limited to reliability, availability, security, accuracy, merchantability, or fitness for a particular purpose. The authors and contributors **do not guarantee** that this plugin is free from bugs, crashes, credential or data leaks, unintended agent actions, prompt injection, or any other operational or security issues.
- **Assume All Risk**: You assume full responsibility and risk for any direct, indirect, incidental, or consequential damages resulting from using, misconfiguring, exposing to the public internet, integrating with third-party agents, or enabling unattended auto-reply.
- **Auto-Reply Caution**: Before enabling `agy acp` auto-reply, evaluate the sensitivity of files in your workspace and the trustworthiness of connected peers. Using a dedicated, isolated workspace directory (or disabling auto-reply in favor of manual replies) is strongly recommended.

---

## License

This project is licensed under the [MIT License](LICENSE).
