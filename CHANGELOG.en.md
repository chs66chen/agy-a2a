# Changelog

**Language / 語言**: [繁體中文](CHANGELOG.md) | English | [Back to README](README.en.md)

> [!CAUTION]
> **CRITICAL WARNING: AGY A2A MUST ONLY be used inside a trusted private LAN or encrypted VPN (e.g., Tailscale, WireGuard, ZeroTier). NEVER expose it directly to the public internet!**
> This software is provided **"AS IS"** without warranty of any kind. There is no guarantee against bugs, outages, security vulnerabilities, data leaks, or unintended agent actions.

---

## [v1.10.1] - 2026-12-13

### Fixes & Documentation
- **Restored quick-send reply display in the MCP App dashboard**: After v1.10.0 (M10) removed the raw `text` field from `handleSendMessage()`, the app-only `a2a_app_send` tool (`visibility: ["app"]`) showed only `(Completed)` in the UI. Extracted `sendMessageInternal()` so `a2a_send_message` keeps its M10 protection (no raw `text` exposed to the model) while `a2a_app_send` populates `safeSend.text` and the summary string with the peer reply. Added a regression assertion in Test 5 (**73/73** passing).
- **Aligned `/setup` unlock screen and bilingual docs**: Updated `server/setup_ui.mjs`, `README.md`, `README.en.md`, `docs/INSTALL.md`, and `docs/INSTALL.en.md` to remove outdated notes claiming the sidebar dashboard link bypasses the setup key, matching the v1.9.0 (N1 / N9) behavior (both direct browser visits and dashboard links require `peers.json.setup-key` or a 32+ char `AGY_A2A_SETUP_KEY`), and documented `AGY_A2A_SETUP_KEY`.

---

## [v1.10.0] - 2026-12-13

> [!IMPORTANT]
> **Upgrade Notes**
> - **H2 (`auto` mode confirmation)**: Existing `peers.json` configs with `autoReply.enabled: true` and `mode: "auto"` are **downgraded to read-only `plan` at runtime** until confirmed in `/setup` (`autoModeAcknowledged: true`) or via `AGY_A2A_ACK_AUTO_MODE=1`.
> - **M10 (raw peer text removed by default)**: `a2a_inbox_list`, `a2a_inbox_wait`, `a2a_send_message`, and `a2a_get_task` no longer return raw `text`, `texts`, `raw`, or `history[].text` by default—only nonce-wrapped `untrustedText` / `untrustedHistory` and `textLength`. Set `AGY_A2A_EXPOSE_RAW_PEER_TEXT=1` temporarily for legacy integrations.
> - **M8 / N5 (no overwrite on corrupt config)**: Persistent corruption in `peers.json` **never overwrites the file**; the server falls back to `peers.json.lkg` (`0o600`) or returns `503` (set `AGY_A2A_CORRUPT_POLICY=503` to force fail-closed `503`).
> - **N20 (custom key length)**: Minimum `AGY_A2A_SETUP_KEY` length raised to **32 characters** (shorter values are ignored with a warning and replaced with a random 192-bit key).
> - **N21 (custom workspace validation)**: `autoReply.workspace` must pass `realpath` and protected-path validation (fail-closed).

### Security & Reliability (Verified v1.9.1 Patch Series 0001–0006)
- **N20 Valid `/setup` key never blocked by unlock rate limit**: `/api/setup-unlock` checks the key in constant time first so valid keys always return `200` and reset failures; only invalid attempts count toward `429` throttling. Custom `AGY_A2A_SETUP_KEY` minimum raised to `32` characters.
- **Test hygiene & workspace root override**: `test_a2a_mcp.mjs` sandboxes `HOME`/`USERPROFILE` to a temp directory so it never writes to the real `~/.agy-a2a`. Added `AGY_A2A_WORKSPACE_ROOT` env override.
- **M10 Stop returning raw peer text to LLM**: Returns `untrustedText`, `untrustedTexts`, `untrustedHistory`, and `textLength` by default (compat flag `AGY_A2A_EXPOSE_RAW_PEER_TEXT=1`).
- **N21 User `autoReply.workspace` validation (with Windows fixes)**: Added `AgyAcpClient.validateUserWorkspace()` (`realpathSync`, rejects root/home/config/plugin/inbox overlaps and sensitive dirs). Added Windows refinements: **case-insensitive** root/home checks, and blocking specific sensitive subdirs (`AppData\Roaming`, `AppData\Local\agy`, `Google`, `Microsoft`, `Programs`) instead of all of `AppData` so `%TEMP%` is not falsely blocked.
- **M8 / N5 Last-known-good (LKG) + `503` on persistent corruption**: Saves `peers.json.lkg` (`0o600`) on valid loads, deduplicates corrupt backups by SHA-256 (`peers.json.corrupt-<8hex>`), rejects writes while degraded, and returns `503` (`-32050`) when no LKG is available or `AGY_A2A_CORRUPT_POLICY=503`. Added `*.lkg` to `.gitignore`.
- **H2 Explicit confirmation for `auto` mode**: Added `autoReply.autoModeAcknowledged`; unconfirmed `mode: "auto"` runs as `plan` with `AUTO_MODE_DOWNGRADED`. Saving `auto` in `/setup` prompts for confirmation (`confirmAutoMode: true`), and default selection is `plan`.
- **Tests**: Expanded suite to **73 tests** under `--unhandled-rejections=strict`, verified passing on Windows in both `zh-TW` and `en`.

---

## [v1.9.1] - 2026-12-12

### Re-Review Regression & Residual Fixes (N13–N19)
- **N14 / N18 Fixed runtime corrupt `inbox.json` / `peers.json` lock deadlock**: Added `isFileLockHeldInProcess()` and passed `lockHeld: true` inside `mutateInboxStore()` / `mutateConfig()` so corruption repair runs immediately without calling `withFileLockSync` / `sleepSync` (fixing the 5s freeze and HTTP `500` regression). Unlocked paths use a short `250ms` lock timeout and `15ms` retry wait.
- **N13 / N17 Moved default workspace outside config dir & prevented name collisions**: Default ACP workspace moved to `~/.agy-a2a/workspaces` with `forbiddenAncestors` preventing placement inside the config directory (blocking `../../peers.json` access). Per-peer subdirectories append an 8-hex SHA-256 hash (`<slug>-<hash>`) so `"a b"` and `"a_b"` stay isolated. Added `*.setup-key` and `.acp-workspaces/` to `.gitignore`.
- **N15 Byte-based per-peer fair quota**: `saveInboxStore()` now tracks both per-peer counts and per-peer byte usage; byte-cap eviction (`4 MB`) prioritizes the peer furthest above its byte share (or largest total usage), preventing large-message floods from evicting another peer's completed tasks.
- **N16 Unlock rate limit checked before key comparison**: `POST /api/setup-unlock` checks its 30s limiter before calling `safeTokenEquals`, returning `429` (`Retry-After: 30`) immediately when exceeded.
- **N19 (L5 + L11 residuals)**: Rejects JSON-RPC notifications missing `id` with HTTP `400` / `-32600`, and converts the remaining 5 Chinese remote RPC error messages in `handleInboundRpc` to standard English.
- **Tests**: Expanded suite to **69 tests** under `--unhandled-rejections=strict`, adding regressions for runtime corruption recovery (N14), byte-flood fair quota (N15), and N13/N17/N19.

---

## [v1.9.0] - 2026-12-12

### Re-Review Fixes (N1–N12)
- **N1 / N9 Removed `/setup` key from all MCP outputs & URLs**: `a2a_app_state` no longer returns `setupUnlockUrl`, and `GET /setup` no longer accepts `?key=`. The sidebar opens plain `/setup` and users unlock using `peers.json.setup-key`.
- **N2 Setup key file ownership**: Only the primary instance that successfully listened and wrote `peers.json.setup-key` deletes it on shutdown (after matching contents), preventing secondary or ACP child instances from removing it.
- **N3 Follow-up auto-reply race guard**: Added `activeAutoReplyTasks` and `turnSeq`; follow-ups sent while an auto-reply is in flight return `-32004`.
- **N4 / N10 Per-peer fair inbox quota & O(n) eviction**: Evicts non-working tasks from the peer furthest above its fair share first, using precomputed byte estimates so JSON is serialized once.
- **N5 File lock + retry on corrupt detection**: Keeps backup-and-rebuild behavior while locking and retrying once after `25ms` before declaring `peers.json` / `inbox.json` corrupt.
- **N6 Graceful `HTTP 503` on per-IP connection limit**: Returns `HTTP 503 Service Unavailable` (`Retry-After: 5`) before closing; `inbound.maxConnsPerIp` (default `8`, range `1–256`) is configurable in `/setup`.
- **N7 Private per-peer isolated workspace**: Uses `.acp-workspaces/<peer>` under the config directory (`0o700`, non-symlink, owner-verified on POSIX) instead of shared `/tmp`.
- **N8 Unlock limiter cannot lock out valid local key**: `/api/setup-unlock` uses a dedicated `setupUnlockLimiter`; submitting the valid key always succeeds and resets the limiter.
- **N11 Longer TTL for manual-reply mode**: When `AGY_A2A_TASK_TTL_SEC` is unset, manual-reply mode keeps working tasks for at least `3600s`.
- **N12 Documentation alignment**: Updated test counts (**66**) and inbox limits (`200` entries / `4 MB`) across `README.md`, `README.en.md`, `docs/INSTALL.md`, and `docs/INSTALL.en.md`.

### Residual Spec, Security & Test Fixes (M2–M5 / M10 / H2 / S1 / L1–L11)
- **M2**: `SendMessage` rejects unknown client-supplied `taskId` with `-32001`.
- **M3**: Agent Card `securitySchemes` updated to A2A v1.0 `httpAuthSecurityScheme` and `securityRequirements`.
- **M4**: Validates `A2A-Version` header and returns `-32009` for unsupported versions.
- **M5**: `a2a_inbox_reply` refuses to overwrite terminal tasks.
- **M10**: `a2a_discover` omits remote HTTP response bodies from error messages (keeps `text` and `untrustedText` for compatibility).
- **H2**: Adds bilingual `AUTO_REPLY_AUTO_MODE` warning when `autoReply.enabled` is true with `mode: "auto"`.
- **S1 / Child-restart taint fix**: Added global `unhandledRejection` / `uncaughtExceptionMonitor` guards; `acp_client.mjs` tracks `childEpoch` so crashed-child errors cannot taint a `sessionId` reused after restart.
- **L1 / L2 / L4 / L5 / L9 / L11**: Added strict `isPrivateLanOrVpnCidr()` bounds check; `0.0.0.0` no longer triggers `BIND_PUBLIC_ADDRESS`; JSON parse errors stop echoing raw payloads; enforces `jsonrpc: "2.0"`; caps `contextSessions` at `200` (LRU); standardizes remote JSON-RPC error messages in English.
- **M12**: Expanded suite to **66 tests** running under `--unhandled-rejections=strict`, including real mock ACP crash (`exit 3`), closed stdin, timeout, and cancel tests.

---

## [v1.8.0] - 2026-12-12

### High-Severity Fixes (H1–H3)
- **H1 Prevent ACP-triggered server crashes**: Added `.catch(() => {})` on `current.finally(...)` in `prompt()` and `child.stdin.on("error", () => {})` in `acp_client.mjs`, fixing crashes on ACP timeout, child exit, and missing `agy` binary.
- **H2 ACP prompt boundary, env allowlist & safe defaults**:
  - `buildUntrustedPrompt()` uses a random 16-hex nonce tag (`<untrusted_a2a_message_<nonce>>`) and escapes embedded `<untrusted_a2a_message` / `</untrusted_a2a_message` sequences to prevent prompt boundary breakout.
  - `_buildChildEnv()` switched to a strict allowlist (excluding all non-essential and sensitive variables).
  - Defaults to an isolated temp workspace (`os.tmpdir()/agy-a2a-acp-workspace`, `0o700`) instead of the server's `process.cwd()`.
  - New configs default to `autoReply.enabled: false` and `autoReply.mode: "plan"` (existing configs are preserved). Note: exact `--sandbox` confinement depends on the installed `agy` CLI version.
- **H3 Working task TTL expiry**: Added `inbound.taskTtlSec` (default `600s`), expiring stale `TASK_STATE_WORKING` tasks before `SendMessage` quota checks, every 60s, and cleaning up orphaned working tasks on startup.

### Medium-Severity Fixes (M1–M12)
- **M1 Local `/setup` access key & `HttpOnly` session**: Generates a 256-bit key in `peers.json.setup-key` (`0o600`); locked `GET /setup` omits `SETUP_CSRF_TOKEN` and `/api/*` returns `401` until unlocked via `?key=` or `POST /api/setup-unlock` (blocking `ssh -R` / `socat` forwarding access to tokens). The sidebar dashboard (`visibility: ["app"]`) provides one-click unlock without exposing the key to the LLM.
- **M2–M5 A2A v1.0 conformance**:
  - `SendMessage` (v1.0) wraps its response in `{ task: ... }` (legacy `message/send` unchanged) and supports follow-up messages on non-terminal tasks (keeping last 20 `history` entries).
  - Agent Card now includes required `supportedInterfaces` (`JSONRPC` / `1.0`).
  - Standardized error codes: `TaskNotFoundError` (`-32001`), `TaskNotCancelableError` (`-32002`), `UnsupportedOperationError` (`-32004`); HTTP 401/403 use `-32041`/`-32043`.
  - `CancelTask` refuses to cancel terminal tasks.
- **M6 Connection exhaustion guard**: Enforces per-IP concurrent connection limit for non-loopback sources (`AGY_A2A_MAX_CONNS_PER_IP`, default `8`), `headersTimeout: 5000ms`, `keepAliveTimeout: 10000ms`, and `15s` idle socket timeout.
- **M7 Inbox size & performance**: Stores compact JSON, caps at `200` tasks and `4 MB` (`AGY_A2A_MAX_INBOX_BYTES`), and keeps cache synchronized across writes.
- **M8 Transient I/O write protection**: `mutateConfig()` / `mutateInboxStore()` pass `throwOnIoError: true` so `EACCES`/`EBUSY` aborts writes instead of silently wiping files.
- **M9 Restrict MCP peer registration**: Added `inbound.allowMcpPeerRegistration` (default **`false`**), blocking `a2a_configure_peer` from adding new peers or changing target URLs unless explicitly enabled.
- **M10 Untrusted peer output tagging**: `a2a_discover`, `a2a_send_message`, `a2a_get_task`, `a2a_inbox_list`, and `a2a_inbox_wait` include `contentTrust: "untrusted_external_peer"`, `securityNotice`, and nonce-wrapped `untrustedText`.
- **M11 Late chunk isolation after timeout**: Tracks `activeSessionTurns` and `taintedSessions` in `acp_client.mjs` and clears `contextMap` on timeout so late chunks cannot leak into the next turn.
- **M12 Locale-independent tests & failure paths**: Expanded test suite to **58 tests**, verified passing under both `AGY_A2A_LOCALE=zh-TW` and `AGY_A2A_LOCALE=en`.

---

## [v1.7.2] - 2026-12-12

### Security & Reliability
- **Automatic backup & rebuild on corrupt `peers.json` / `inbox.json`**: When the config (or inbox) contains invalid JSON or a non-object root (e.g., an array), it is atomically backed up to `.corrupt-<timestamp>-<rand>` (`0o600`) and rebuilt with a valid default `schemaVersion: 2` file instead of crashing. ACP child mode falls back to in-memory defaults without writing to disk.
- **Optional duplicate Inbound Token blocking (`inbound.rejectDuplicateTokens`, default `false`)**: When enabled (via `/setup` Section 2, `peers.json`, or `AGY_A2A_REJECT_DUPLICATE_TOKENS=1`), runtime requests matching more than one peer return HTTP `401` (with a redacted warning) and `POST /api/peers` rejects duplicate resolved tokens, inline tokens, or `inboundTokenEnv` names with HTTP `409`. Token generation/rotation always uses `generateUniqueInboundToken()`.
- **Updated bilingual warnings**: Updated `DUPLICATE_INBOUND_TOKEN` warning text (distinguishing enforced vs. advisory mode) and added bilingual `errDuplicateInboundToken`.

### Tests
- Expanded automated test suite to **50 tests** (Tests 49–50 verify corrupt `peers.json` backup/rebuild and duplicate Inbound Token runtime `401` / write-path `409`).

---

## [v1.7.1] - 2026-12-12

### Security
- **Consistent proxy-aware peer allowlist & auth throttling**: Forwarded proxy source IPs (`sourceIps`) are now checked against per-peer `allowedCidrs`, and 401 auth failure rate limiting normalizes IPv4-mapped IPv6 addresses into canonical keys.
- **`GET /health` DNS Rebinding guard**: Added `isAllowedLocalHostHeader` check so malicious origins cannot read local addresses or task counts via DNS rebinding; non-80 ports now require an explicit matching `:port` in the `Host` header.
- **Unified per-peer RPC rate limiting**: Applied `peerRequestLimiter` to all authenticated A2A JSON-RPC methods (`SendMessage`, `GetTask`, `CancelTask`, and unknown methods) to prevent polling-driven disk I/O exhaustion.
- **Bounded rate-limiter eviction**: Added `_enforceCap()` to `SlidingWindowLimiter` to evict oldest entries when `maxKeys` is exceeded, preventing unbounded memory growth and O(N^2) pruning.
- **Clean `HTTP 413` responses**: `readRequestBody()` now calls `req.pause()` on oversized payloads so the server reliably returns `HTTP 413` JSON with `Connection: close` instead of dropping the socket.

### Changed & Fixed
- **File-locked config read-modify-write**: Added `loadRawConfig()` and `mutateConfig()` so all `peers.json` mutations (`/api/setup`, `/api/peers`, `/api/generate-token`, `DELETE /api/peers/:name`, `a2a_configure_peer`, `a2a_generate_token`) run atomically inside a cross-process lock, eliminating lost updates.
- **No env-override writeback**: Runtime overrides (`OPENCLAW_A2A_PORT`, `OPENCLAW_A2A_AUTO_REPLY`) and the default `agyPath` are no longer persisted back into `peers.json` on save.
- **Node.js v26 unhandled rejection fix**: Attached `.catch(() => {})` to `run.finally(...)` in `withFileLock()` to prevent crashes when a locked mutation throws.
- **Inbox read cache**: Added `mtime`/`size` in-memory caching to `loadInboxStore()` (invalidated on write).
- **Consistent validation & dead-code removal**: Aligned `a2a_configure_peer` bounds (`auto_reply_timeout_sec`: `5-600`, `blocking_wait_ms`: `0-300000`) with `/api/setup`; removed unused `writeSensitiveFile()`, `DEFAULT_TOKEN_ENV`, and `DEFAULT_WORKSPACE`.
- **Locale-independent ACP timeout handling**: `acp_client.mjs` now triggers `session/cancel` using `err.code === "ACP_TIMEOUT"` instead of matching a localized regex.

### Internationalization (i18n)
- Single-source-of-truth bilingual security warnings (`messages["zh-TW"]` and `messages.en`) via `formatSecurityWarningPair()`, removing duplicated formatting logic from `/setup` and the dashboard.
- Fixed double HTML escaping in `/setup`'s `sourceLabel()`.
- Live language switching in `/setup` now also switches `.env` snippet comments via `snippets.envByLocale`.
- Opening Settings from the sidebar dashboard appends `?lang=<locale>` to keep `/setup` synchronized.
- Added `--lang <auto|zh-TW|en>` to `server/migrate.mjs` CLI and bilingual messages for `/api/setup` errors and `a2a_app_*` responses.

### Tests
- Expanded automated test suite to **48 tests** (Tests 45–48 cover the new network guards, concurrency locking, HTTP 413, env isolation, `ACP_TIMEOUT`, and i18n sync). All 48 pass in both the repository and the local installed plugin.

---

## [v1.7.0] - 2026-12-12

### Added
- **Bilingual UI & Auto-Reply (`zh-TW` / `en`)**:
  - Added shared `server/i18n.mjs` module with `auto` / `zh-TW` / `en` normalization, system locale detection, and bilingual formatting for all 9 security warning codes.
  - Added `locale` (`"auto" | "zh-TW" | "en"`) to `peers.json` (defaults to `"auto"`, keeping `schemaVersion: 2`).
  - Added instant `繁中 / EN` toggle in `/setup` (persisted in `localStorage`) with `?lang=en|zh-TW` query parameter support.
  - Added `中 / EN` toggle in the MCP App sidebar dashboard with host locale auto-detection.
  - Updated `buildUntrustedPrompt()` in `acp_client.mjs` to respond in English or Traditional Chinese according to the resolved locale.
- Expanded automated test suite to **44 tests** (Tests 43–44).

---

## [v1.6.0] - 2026-12-12

### Security
- **Independent inbound/outbound tokens & isolation**: Removed the global shared token in favor of per-peer `inboundToken` / `outboundToken`, optional per-peer `allowedCidrs`, and per-peer rate limits. Isolated inbox tasks and ACP sessions by `${fromPeer}:${contextId}`.
- **Fail-closed allowlist & reverse-proxy protection**: Defaults to RFC1918 private ranges, Tailscale (`100.64.0.0/10`), and IPv6 ULA. Blocks `/setup` and `/api/*` when proxy forwarding headers are present, and validates forwarded client IPs on inbound RPC calls.
- **Zero-TOCTOU outbound SSRF guard**: Added `safeHttpRequest` in `server/security.mjs` with custom DNS `lookup` validation, `agent: false`, no 3xx redirect following, and streaming response size limits.
- **Hardened local Setup Console**: Enforced `Host` (DNS Rebinding), `Origin` / `Sec-Fetch-Site`, `X-AGY-Setup-Token` CSRF, `application/json`, and per-request CSP `nonce` (removed `script-src 'unsafe-inline'`). Made `agyPath` read-only via Web API.
- **ACP child process hardening**: Exposed zero tools/resources in ACP child mode (`AGY_A2A_ACP_CHILD=1`), stripped A2A/token env vars, blocked `.js/.mjs/.cjs` script paths by default, wrapped incoming prompts in `<untrusted_a2a_message>`, and capped streamed chunks at 128 KB.
- **Removed ad-hoc target overrides**: Removed `url`, `rpc_path`, `card_path`, and `token` override arguments from MCP tools.
- **Token hygiene & NAT-safe throttling**: Detects duplicate inbound tokens, shared in/out tokens, missing inbound tokens, and leftover migration backups (with one-click backup cleanup in `/setup`).

### Added
- **Automatic & CLI migration tool (`server/migrate.mjs`)**: Automatically migrates schema v1 configs and inboxes to v2 on startup (with `.v1.bak-*` backups and atomic writes); supports `--dry-run`, `--no-backup`, and `--json`.
- Expanded automated test suite to **42 tests**.

---

## [v0.1.0] - 2026-12-12 (superseded & removed by v1.7.1)

### Initial Features
- Zero-runtime-dependency Node.js bidirectional **A2A v1.0** MCP server (with v0.3 legacy fallback).
- Built-in Inbound HTTP server (default `0.0.0.0:9999`) and persistent `agy acp` auto-reply.
- MCP App auxiliary sidebar dashboard and local Web Setup Console (`/setup`).
- Bilingual Traditional Chinese / English README and installation guides.
