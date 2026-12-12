# AGY A2A — Bidirectional Multi-Agent A2A Plugin for Antigravity (v1.10.1)

**Language / 語言**: [繁體中文](README.md) | English | [Changelog](CHANGELOG.en.md)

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
  - **Inbound (other agents → Antigravity)**: Built-in HTTP server (default `0.0.0.0:9999`). Each peer has **separate Inbound / Outbound tokens** and an optional per-peer source allowlist; the authenticated source is tracked in `fromPeer`.
- **LAN / VPN-Only Source Allowlist**: By default only RFC1918 private ranges, Tailscale (`100.64.0.0/10`), and IPv6 ULA are accepted; all other sources receive `403`.
- **Automatic Upgrade Migration**: Legacy configs are converted to schema v2 on startup (with backups and atomic writes); `node server/migrate.mjs` previews or applies the migration manually.
- **Auxiliary Sidebar Live Dashboard (MCP App)**: Mountable in the right auxiliary sidebar and left primary sidebar to monitor local node & ACP status, ping peers for latency, browse the bidirectional message timeline (📥 inbound / 📤 outbound), send inline replies, and dispatch new messages.
- **Persistent `agy acp` Auto-Reply (Enabled by Default)**: Reuses a resident `agy acp` stdio subprocess to answer incoming messages without cold starts, automatically preserving multi-turn conversations via `contextId → sessionId` mapping.
- **Local Web Setup Console (`/setup`)**: Strictly restricted to loopback (`127.0.0.1` / `::1`) access. Manage peers, generate 256-bit tokens, test connectivity, tune port and ACP settings, and copy peer config snippets without editing JSON by hand.
- **Bilingual UI & Auto-Reply (`zh-TW` / `en`)**: Instant language switching in the local Web Setup Console (`/setup` header toggle or `?lang=en|zh-TW`), the auxiliary sidebar dashboard (`中 / EN` button with host locale auto-detection), and `agy acp` auto-reply prompts, persisted via `locale` (`auto` / `zh-TW` / `en`) in `peers.json`.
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
├── CHANGELOG.md              # Release notes & changelog (Traditional Chinese)
├── CHANGELOG.en.md           # Release notes & changelog (English)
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
│   ├── i18n.mjs              # Shared i18n module (zh-TW / en, security warning formatting)
│   ├── security.mjs          # Shared security module (CIDR, SSRF, arg validation, atomic writes, rate limiting)
│   ├── migrate.mjs           # Config & inbox upgrade program (automatic / CLI)
│   ├── acp_client.mjs        # Persistent agy acp stdio client
│   ├── setup_ui.mjs          # Local Web Setup Console HTML generator
│   ├── dashboard.html        # Bundled self-contained MCP App dashboard
│   └── test_a2a_mcp.mjs      # 73-case end-to-end, security, migration & i18n test suite
└── app/                      # MCP App dashboard source & build script
    ├── package.json
    ├── build.mjs
    └── src/
        ├── dashboard.css
        └── dashboard.js
```

> [!NOTE]
> `peers.json` (peer connections and tokens), `inbox.json` (task inbox and session map), migration backups (`*.bak-*`), and temp/lock files are local runtime files excluded via `.gitignore`. They are **never** committed to Git.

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
2. **Restart Antigravity**: The plugin loads automatically and starts port `9999`. Legacy configs are backed up and migrated to schema v2 automatically.
3. **Open the local Web Setup Console**:
   - Navigate to `http://127.0.0.1:9999/setup`
   - Add your VPN / LAN peers (such as OpenClaw or Hermes): the Inbound Token is auto-generated for you to hand to the peer, and the Outbound Token is the value the peer gives you. Then configure the firewall and source allowlist (see [docs/INSTALL.en.md](docs/INSTALL.en.md)).

---

## Upgrading from Older Versions (Automatic Migration)

Starting with v1.5.0 the config uses **schema v2**: the global shared token is removed in favor of separate per-peer Inbound / Outbound tokens, plus a source IP allowlist and traffic limits.

- **Automatic**: On startup, legacy `peers.json` / `inbox.json` files are backed up as `*.v1.bak-<timestamp>` and rewritten atomically. Peers that used the legacy shared token keep the same value, so **remote agents keep working without changes**.
- **Manual**: Preview with `node server/migrate.mjs --dry-run`, apply with `node server/migrate.mjs` (output never includes plaintext tokens).
- **After upgrading**: Follow the warnings in `/setup` to rotate a unique Inbound Token per peer and request a different Outbound Token from each peer.

See [docs/INSTALL.en.md, Section 3](docs/INSTALL.en.md#3-upgrading-from-older-versions-automatic-migration) for details.

---

## Auxiliary Sidebar Dashboard & Web Setup Console

- **Auxiliary Sidebar "A2A Dashboard"**:
  - Click **`+`** in the top-right corner of the right auxiliary sidebar and choose **"A2A 看板"**
  - Or click **"AGY A2A"** in the left sidebar
  - Or ask in chat to open the A2A dashboard (calls `a2a_dashboard`)
- **Local Web Setup Console**:
  - URL: `http://127.0.0.1:9999/setup` (`http://127.0.0.1:9999` redirects here automatically)
  - Restricted to loopback (`127.0.0.1` / `::1`) only; non-local requests receive `403 Forbidden`.
  - Both direct browser visits and links opened from the sidebar dashboard require unlocking with the access key from `peers.json.setup-key` (or an `AGY_A2A_SETUP_KEY` env var of 32+ chars); once unlocked, an `HttpOnly; SameSite=Strict` session cookie keeps you signed in for the current launch.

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
| `a2a_configure_peer` | Config | Creates or updates a peer (URL, paths, Outbound Token, Inbound Token rotation) and a few non-sensitive settings; sensitive settings are `/setup`-only |
| `a2a_generate_token` | Config | Rotates a specific peer's Inbound Token (masked summary only; plaintext is shown in `/setup`) |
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
| `maxConcurrency` | `2` | Global maximum number of concurrent ACP prompts |

Built-in safeguards:
- **VPN / LAN Only**: Designed for trusted VPN overlay networks or private LANs; avoid exposing HTTP port `9999` to the public internet.
- **Constant-Time Token Comparison**: Uses `crypto.timingSafeEqual` for Bearer Token checks.
- **Hardened Setup Console (DNS Rebinding / CSRF / Clickjacking / Reverse Proxy)**: `/setup` and `/api/*` require **direct** loopback connections (`127.0.0.1` / `::1`; requests carrying `Forwarded` / `X-Forwarded-For` etc. receive `403`) and strict local `Host` headers. All `/api/*` calls enforce `Origin`/`Sec-Fetch-Site`, a per-launch `X-AGY-Setup-Token`, and `application/json`, plus `X-Frame-Options: DENY` and a per-request CSP `nonce` (no `script-src 'unsafe-inline'`).
- **Web API `agyPath` Lockdown**: `autoReply.agyPath` is read-only in `/setup` and blocked from changes via `POST /api/setup`. Running Node scripts (`.js`/`.mjs`/`.cjs`) as `agyPath` is disallowed by default.
- **Per-Peer Task & Session Isolation**: `GetTask`/`CancelTask` verify `fromPeer` ownership, `SendMessage` rejects duplicate `taskId` values, and ACP sessions are isolated under `${fromPeer}:${contextId}`.
- **SSRF, Rate Limiting & File Permissions**: Outbound URLs allow only `http:`/`https:`, block common cloud metadata hosts, and refuse `3xx` redirects (`redirect: "manual"`). Repeated Inbound `401` failures trigger `429 Too Many Requests`. Sensitive files use mode `0o600` on supported platforms, and `inbox.json` caps stored `tasks` at 200 entries / 4 MB with per-peer fair quotas.
- **Anti-Recursion & Permission Isolation (Prompt-Injection Defense)**: Injects `OPENCLAW_A2A_INBOUND_DISABLED=1` and `AGY_A2A_ACP_CHILD=1` into the `agy acp` child process, where this plugin exposes **no MCP tools or resources**, and automatically rejects/cancels reverse permission requests in unattended mode.
- **Separate Per-Peer Inbound / Outbound Tokens**: Duplicate inbound tokens or the same token used in both directions trigger warnings in `/setup` and `a2a_server_status`.
- **Source IP Allowlist**: Global `inbound.allowedCidrs` (LAN/VPN only by default) plus per-peer `allowedCidrs`; warnings are raised for `0.0.0.0` binding, public IP interfaces, or overly broad allowlists.
- **Outbound Exfiltration & Zero-TOCTOU SSRF Defense**: Ad-hoc `url`/`rpc_path`/`card_path`/`token` override arguments are removed from MCP tools so only registered peers can be called. Outbound requests allow LAN/VPN IPs only by default (blocking public and loopback IPs), validate DNS inside a custom `lookup` callback on socket creation, and enforce streaming response caps (64KB Agent Card / 512KB RPC).
- **Fail-Closed Allowlist & NAT-Safe Rate Limiting**: Global `allowedCidrs` cannot be cleared or contain public ranges. Auth failure throttling only blocks invalid tokens, never resets failure counters on valid calls, and does not lock out legitimate peers behind the same NAT IP.
- **Child Env Scrubbing & Dynamic Session Options**: Before spawning `agy acp`, all A2A and peer token env vars are stripped, inbound text is wrapped in `<untrusted_a2a_message>`, and existing sessions dynamically re-apply changed `effort`/`mode` options.
- **Migration Backup Cleanup**: `/setup` detects leftover `*.bak-*` / `*.corrupt-*` files and provides a one-click cleanup button.
- **MCP Argument Allowlist & Sensitive Settings Protection**: The server rejects undeclared tool arguments; sandbox, workspace, mode, listen host, allowlist, and token env variables cannot be changed via chat, and the chat tool can only disable auto-reply.
- **Traffic & Resource Limits**: Message size, per-peer requests per minute, pending tasks, HTTP connections, and ACP concurrency are all capped; `inbox.json` / `peers.json` use atomic writes and cross-process file locks.
- **No Plaintext Token Leakage**: MCP tool outputs, dashboard snapshots, and sanitized error messages never return plaintext tokens.

---

## HTTP Endpoints

Default bind address: `0.0.0.0:9999` (configurable via `inbound.host` / `inbound.port` in `peers.json` or environment variables). **All endpoints are subject to the source IP allowlist** (loopback excepted).

| Endpoint | Access | Description |
| :--- | :--- | :--- |
| `GET /setup` (`/` redirects here) | Loopback only + local key (`peers.json.setup-key`) + Host / Origin / CSRF checks | Local Web Setup Console |
| `POST /a2a/v1` (alias `/a2a`) | Allowlist + peer Inbound Token | A2A JSON-RPC 2.0 endpoint |
| `GET /.well-known/agent-card.json` (alias `/.well-known/agent.json`) | Allowlisted sources | Standard Agent Card discovery endpoint |
| `GET /health` | Allowlisted sources (minimal info for remote callers) | Health check endpoint |

### Environment Variables

| Variable | Description |
| :--- | :--- |
| `A2A_ANTIGRAVITY_TOKEN` | Legacy shared-token variable; after migration, affected peers reference it via `inboundTokenEnv` / `outboundTokenEnv` |
| `OPENCLAW_A2A_PORT` | Overrides the local Inbound HTTP listen port |
| `OPENCLAW_A2A_CONFIG` | Overrides the path to `peers.json` |
| `OPENCLAW_A2A_INBOX` | Overrides the path to `inbox.json` |
| `OPENCLAW_A2A_AUTO_REPLY` | Set to `0` to force-disable auto-reply, or `1` to force-enable it |
| `OPENCLAW_A2A_INBOUND_DISABLED` / `AGY_A2A_ACP_CHILD` | Set to `1` for ACP child mode: no Inbound server, no migration, and no tools (to simply disable Inbound, set `inbound.enabled: false`) |
| `AGY_A2A_MAX_PENDING` | Overrides the pending-task cap (default 20) |
| `AGY_A2A_MAX_MESSAGE_CHARS` | Overrides the per-message size cap (default 32768) |
| `AGY_A2A_PEER_RATE_LIMIT` | Overrides the default per-peer requests per minute (default 30) |
| `AGY_A2A_AUTH_RATE_LIMIT` | Overrides auth failures allowed per source IP per minute (default 20) |
| `AGY_A2A_MAX_CONNECTIONS` | Overrides the maximum HTTP connections (default 64) |
| `AGY_A2A_ACP_CONCURRENCY` | Overrides global ACP concurrency (`autoReply.maxConcurrency` takes precedence) |
| `AGY_A2A_SETUP_KEY` | Custom `/setup` console access key (32+ chars; ignored if shorter, falling back to a random key written to `peers.json.setup-key`) |

---

## Testing & Rebuilding the Dashboard

### Run End-to-End, Security & Migration Tests (73 Cases)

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
