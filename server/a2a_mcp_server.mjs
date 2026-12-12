/**
 * AGY A2A 雙向 MCP Server（零依賴 Node.js 實作 v1.8.0）
 *
 * 功能特色：
 * 1. Outbound（Antigravity → 遠端代理）：支援 A2A v1.0 JSON-RPC 2.0，
 *    並於遠端回傳 -32601 時自動 fallback 至 v0.3 legacy 方法。
 *    預設僅允許連線至已註冊 Peer 的內網 / VPN 位址（零 TOCTOU 連線層 DNS 綁定）。
 * 2. Inbound（遠端代理 → Antigravity）：內建 HTTP Server（預設 0.0.0.0:9999），
 *    提供 Agent Card、/health、/a2a/v1（與 /a2a），支援同步阻塞回覆與非同步輪詢。
 * 3. 獨立收發 Token：每個 Peer 各自設定 Inbound / Outbound Token（SHA-256 + timingSafeEqual）。
 * 4. 本機 Web 設定頁（/setup）：僅限本機直連 loopback（禁止反向代理轉發）存取，
 *    強制驗證 Host / Origin / CSRF Token 與每次請求隨機 CSP nonce。
 *
 * 支援獨立背景模式：`node a2a_mcp_server.mjs --daemon`
 */

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { renderSetupHtml, renderSetupUnlockHtml } from "./setup_ui.mjs";
import { AgyAcpClient, buildUntrustedPrompt } from "./acp_client.mjs";
import {
  ipInCidrs,
  isLoopbackIp,
  isLanOrVpnIp,
  checkOutboundUrlSyntax,
  safeHttpRequest,
  validateToolArgs,
  safeTokenEquals,
  sha256Hex,
  atomicWriteFile,
  atomicWriteFileSync,
  sleepSync,
  withFileLock,
  withFileLockSync,
  isFileLockHeldInProcess,
  SlidingWindowLimiter,
  analyzeNetworkExposure,
  validatePrivateAllowlistCidrs,
  hasProxyForwardingHeaders,
  extractForwardedClientIps,
  normalizeIp,
} from "./security.mjs";
import { migrateConfigObject, migrateInboxObject, migrateFiles, isValidPeerName } from "./migrate.mjs";
import { normalizeLocale, resolveLocale, formatSecurityWarningPair, tServer } from "./i18n.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, "..");

const IS_DAEMON = process.argv.includes("--daemon");
// ACP 子程序模式：由常駐 agy acp 載入時不啟動 Inbound、不執行遷移，且不提供任何 MCP 工具
const IS_ACP_CHILD =
  process.env.OPENCLAW_A2A_INBOUND_DISABLED === "1" || process.env.AGY_A2A_ACP_CHILD === "1";
const PLUGIN_VERSION = "1.10.1";

// 設定檔與收件匣檔案路徑（可由環境變數覆寫，方便測試與多環境部署）
const CONFIG_PATH = process.env.OPENCLAW_A2A_CONFIG
  ? path.resolve(process.env.OPENCLAW_A2A_CONFIG)
  : path.join(PLUGIN_ROOT, "peers.json");

const INBOX_PATH = process.env.OPENCLAW_A2A_INBOX
  ? path.resolve(process.env.OPENCLAW_A2A_INBOX)
  : path.join(PLUGIN_ROOT, "inbox.json");

const DEFAULT_RPC_PATH = "/a2a/v1";
const DEFAULT_CARD_PATH = "/.well-known/agent-card.json";
const LEGACY_CARD_PATH = "/.well-known/agent.json";
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_INBOUND_HOST = "0.0.0.0";
const DEFAULT_INBOUND_PORT = 9999;
const DEFAULT_BLOCKING_WAIT_MS = 60000;
const DEFAULT_AGY_PATH =
  process.platform === "win32"
    ? path.join(os.homedir(), "AppData", "Local", "agy", "bin", "agy.exe")
    : "agy";
const DASHBOARD_URI = "ui://antigravity-a2a/dashboard.html";
const DASHBOARD_HTML_PATH = path.join(PLUGIN_ROOT, "server", "dashboard.html");
const SETUP_CSRF_TOKEN = crypto.randomBytes(24).toString("hex");
const SETUP_KEY_PATH = `${CONFIG_PATH}.setup-key`;
const MIN_SETUP_KEY_CHARS = 32;
const SETUP_ACCESS_KEY = (() => {
  const custom = (process.env.AGY_A2A_SETUP_KEY || "").trim();
  if (custom.length >= MIN_SETUP_KEY_CHARS) return custom;
  if (custom.length > 0) {
    process.stderr.write(
      `[agy-a2a][security] AGY_A2A_SETUP_KEY 長度不足 ${MIN_SETUP_KEY_CHARS} 字元，已忽略並改用隨機金鑰\n`
    );
  }
  return crypto.randomBytes(24).toString("hex");
})();
const SETUP_SESSION_COOKIE_NAME = "agy_setup_session";
const SETUP_SESSION_COOKIE_VALUE = crypto.randomBytes(24).toString("hex");
const MAX_INBOX_TASKS = envInt("AGY_A2A_MAX_INBOX_TASKS", 200);
const MAX_INBOX_BYTES = envInt("AGY_A2A_MAX_INBOX_BYTES", 4 * 1024 * 1024);
const MAX_CONTEXT_MAP_ENTRIES = 500;
const MAX_TASK_HISTORY = 20;
const MAX_REPLY_CHARS = 65536;
const MAX_REQUEST_BODY_BYTES = 256 * 1024;
const MAX_OUTBOUND_RPC_BYTES = 512 * 1024;
const MAX_AGENT_CARD_BYTES = 64 * 1024;
const MAX_RAW_RETURN_BYTES = 16 * 1024;
const AUTH_RATE_WINDOW_MS = 60 * 1000;
const ALLOWED_EFFORTS = new Set(["low", "medium", "high", "xhigh", ""]);
const ALLOWED_MODES = new Set(["auto", "default", "accept-edits", "plan"]);
const SUPPORTED_A2A_VERSIONS = new Set(["1.0", "0.3"]);
const TERMINAL_TASK_STATES = new Set([
  "TASK_STATE_COMPLETED",
  "TASK_STATE_FAILED",
  "TASK_STATE_CANCELED",
  "TASK_STATE_REJECTED",
]);
let taskExpiryTimer = null;

function effectiveSourceIpsForSetup(remoteIp) {
  const norm = normalizeIp(String(remoteIp || ""));
  return [norm ? norm.address : "unknown"];
}

/**
 * M10：預設不再把遠端 Peer 的原始文字（text / texts / history[].text / raw）回傳給模型，
 * 只提供經 nonce 標記包裹的 untrustedText。舊版整合若仍需原文，可設定 AGY_A2A_EXPOSE_RAW_PEER_TEXT=1（過渡用，預計下個主版本移除）。
 */
function rawPeerTextExposed() {
  return process.env.AGY_A2A_EXPOSE_RAW_PEER_TEXT === "1";
}

function wrapUntrusted(peerName, text, loc) {
  return text ? buildUntrustedPrompt(peerName || "A2A", String(text), loc) : "";
}

function decorateUntrustedTask(task, loc) {
  if (!task || typeof task !== "object") return task;
  const { text, history, ...rest } = task;
  const peer = task.fromPeer || "A2A";
  const out = {
    ...rest,
    contentTrust: "untrusted_external_peer",
    untrustedText: buildUntrustedPrompt(peer, text || "", loc),
    textLength: typeof text === "string" ? text.length : 0,
  };
  if (Array.isArray(history)) {
    out.untrustedHistory = history.map((h) => ({
      role: h && h.role,
      timestamp: h && h.timestamp,
      untrustedText: wrapUntrusted(peer, h && h.text, loc),
    }));
  }
  if (rawPeerTextExposed()) {
    out.text = text;
    if (Array.isArray(history)) out.history = history;
  }
  return out;
}

/** 供 a2a_send_message / a2a_get_task 回傳：去除原始遠端文字欄位，必要時（相容旗標）才附上。 */
function peerReplyFields(parsed, peerName, loc) {
  const out = {
    untrustedText: wrapUntrusted(peerName, parsed.text, loc),
    untrustedTexts: (Array.isArray(parsed.texts) ? parsed.texts : []).map((t) => wrapUntrusted(peerName, t, loc)),
    textLength: typeof parsed.text === "string" ? parsed.text.length : 0,
  };
  if (rawPeerTextExposed()) {
    out.text = parsed.text;
    out.texts = parsed.texts;
    out.raw = truncateRawForModel(parsed.raw);
  }
  return out;
}

function parseCookies(req) {
  const out = {};
  const raw = String(req?.headers?.cookie || "");
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function isSetupAuthenticated(req) {
  const cookies = parseCookies(req);
  if (cookies[SETUP_SESSION_COOKIE_NAME] && safeTokenEquals(cookies[SETUP_SESSION_COOKIE_NAME], SETUP_SESSION_COOKIE_VALUE)) {
    return true;
  }
  const headerKey = String(req?.headers?.["x-agy-setup-key"] || "").trim();
  if (headerKey && safeTokenEquals(headerKey, SETUP_ACCESS_KEY)) {
    return true;
  }
  return false;
}

let setupKeyOwnedBySelf = false;

function persistSetupKeyFile() {
  if (IS_ACP_CHILD) return;
  try {
    atomicWriteFileSync(SETUP_KEY_PATH, `${SETUP_ACCESS_KEY}\n`, { mode: 0o600 });
    setupKeyOwnedBySelf = true;
  } catch (err) {
    process.stderr.write(`[agy-a2a] 寫入本機管理控制台金鑰檔失敗: ${err.message}\n`);
  }
}

function removeSetupKeyFile() {
  if (!setupKeyOwnedBySelf) return;
  setupKeyOwnedBySelf = false;
  try {
    if (!fs.existsSync(SETUP_KEY_PATH)) return;
    const current = fs.readFileSync(SETUP_KEY_PATH, "utf8").trim();
    if (safeTokenEquals(current, SETUP_ACCESS_KEY)) {
      fs.unlinkSync(SETUP_KEY_PATH);
    }
  } catch {}
}

function buildSetupCsp(nonce) {
  return `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
}

// loadConfig / loadInboxStore mtime 記憶體快取（避免每次請求重複同步讀檔與跑遷移）
let configCache = { key: "", config: null };
// M8/N5：peers.json 持續損毀時不覆寫、保留 last-known-good（LKG）。
// 損毀 → 以 LKG（記憶體或 peers.json.lkg）繼續服務；無 LKG → Inbound 回 503；絕不以預設值覆蓋使用者檔案。
const LKG_PATH = `${CONFIG_PATH}.lkg`;
const CORRUPT_POLICY = process.env.AGY_A2A_CORRUPT_POLICY === "503" ? "503" : "lkg";
let lastGoodConfig = null;
let lastGoodHash = "";
const configHealth = { degraded: false, reason: "", usingLkg: false, backupName: "", since: "", hash: "" };
let autoModeDowngradeLogged = false;
let inboxCache = { key: "", store: null };

// 追蹤各來源 IP 的 401 / 403 認證失敗紀錄、管理控制台解鎖失敗紀錄與各 Peer 的請求頻率
const authFailureLimiter = new SlidingWindowLimiter(AUTH_RATE_WINDOW_MS, 1000);
const setupUnlockLimiter = new SlidingWindowLimiter(30 * 1000, 32);
const peerRequestLimiter = new SlidingWindowLimiter(60 * 1000, 1000);
// 追蹤背景自動回覆執行中的任務 ID，避免追問同時觸發兩輪自動回覆造成競態
const activeAutoReplyTasks = new Set();

// 常駐 ACP Client 實例（N13：預設工作區置於使用者私有 ~/.agy-a2a/workspaces，且禁止位於設定目錄內）
const acpClient = new AgyAcpClient({
  // 測試與特殊部署可用 AGY_A2A_WORKSPACE_ROOT 指定根目錄；未設定時沿用使用者私有 ~/.agy-a2a/workspaces
  workspaceRoot:
    process.env.AGY_A2A_WORKSPACE_ROOT && process.env.AGY_A2A_WORKSPACE_ROOT.trim()
      ? path.resolve(process.env.AGY_A2A_WORKSPACE_ROOT.trim())
      : path.join(os.homedir(), ".agy-a2a", "workspaces"),
  forbiddenAncestors: [path.dirname(CONFIG_PATH)],
  forbiddenPaths: [PLUGIN_ROOT, path.dirname(INBOX_PATH)],
});

// 本機 Inbound Server 執行狀態
const serverState = {
  listening: false,
  listenHost: DEFAULT_INBOUND_HOST,
  listenPort: null,
  lastError: null,
  eaddrinuse: false,
  httpServer: null,
};

// 等待中的同步任務 Promise 解析器（taskId -> Set<resolver>）
const taskWaiters = new Map();
// 等待新傳入任務的 long-poll 解析器
const newTaskWaiters = new Set();

/**
 * 產生 256-bit 密碼學安全 Token。
 */
function generateSecureToken() {
  return `agy_a2a_${crypto.randomBytes(32).toString("hex")}`;
}

/**
 * 遮罩 Token 字串，確保 MCP 工具輸出與日誌絕不洩漏明文。
 */
function maskToken(value) {
  if (!value || typeof value !== "string") return null;
  if (value.length <= 8) return "****";
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

/**
 * 清洗錯誤訊息中可能出現的 Token 明文。
 */
function sanitizeError(err, token) {
  let msg = err instanceof Error ? err.message : String(err);
  if (token && typeof token === "string" && token.length >= 4) {
    msg = msg.split(token).join("[REDACTED]");
  }
  return msg;
}

/**
 * 使用雜湊後 timingSafeEqual 比對兩組 Token 字串（實作於 security.mjs）。
 */

/**
 * 偵測本機所有非內部 IPv4 位址（含 Tailscale 100.* 與區網 192.168.*）。
 */
function detectAllLanIps() {
  const ifaces = os.networkInterfaces();
  const result = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (info && info.family === "IPv4" && !info.internal && info.address) {
        result.push({ interface: name, address: info.address });
      }
    }
  }
  return result;
}

/**
 * 偵測本機最可能是區網位址的 IPv4（優先 192.168.* 與 10.*）。
 */
function detectLanIp() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const list of Object.values(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (info && info.family === "IPv4" && !info.internal && info.address) {
        candidates.push(info.address);
      }
    }
  }
  const preferred =
    candidates.find((ip) => ip.startsWith("192.168.")) ||
    candidates.find((ip) => ip.startsWith("10.")) ||
    candidates.find((ip) => /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) ||
    candidates[0] ||
    "127.0.0.1";
  return preferred;
}

/**
 * 判斷來源 IP 是否為本機 loopback。
 */
function isLoopbackAddress(remoteAddress) {
  if (!remoteAddress) return false;
  return isLoopbackIp(remoteAddress);
}

/**
 * 嚴格驗證本機管理控制台的 Host 標頭，防範 DNS Rebinding 攻擊。
 */
function isAllowedLocalHostHeader(req, expectedPort) {
  const rawHost = String(req.headers.host || "").trim().toLowerCase();
  if (!rawHost) return false;
  const match = /^(\[::1\]|127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/.exec(rawHost);
  if (!match) return false;
  if (expectedPort) {
    // 非 80 埠號時強制要求 Host 明確帶有正確 :port
    if (match[2] === undefined) {
      if (expectedPort !== 80) return false;
    } else {
      const portNum = Number(match[2]);
      if (!Number.isInteger(portNum) || portNum !== expectedPort) return false;
    }
  }
  return true;
}

/**
 * 驗證本機管理 API 的 Origin / Sec-Fetch-Site 標頭，防範跨站 CSRF。
 */
function isAllowedLocalOrigin(req, expectedPort) {
  const secFetchSite = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }
  const origin = String(req.headers.origin || "").trim();
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    const hostOk = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
    if (!hostOk) return false;
    const originPort = parsed.port ? Number(parsed.port) : 80;
    if (expectedPort && originPort !== expectedPort) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * 驗證 Outbound URL（協定、內嵌帳密、雲端 Metadata 主機與封鎖網段），回傳正規化 URL。
 */
function validateOutboundUrl(rawUrl) {
  return checkOutboundUrlSyntax(rawUrl);
}

/**
 * 寫入敏感設定／紀錄檔：原子寫入且於支援平台限制權限為 0o600。
 */
function getAuthRateLimitMax() {
  const envVal = process.env.AGY_A2A_AUTH_RATE_LIMIT;
  if (envVal !== undefined && envVal !== "") {
    const n = Number(envVal);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return 20;
}

function normalizeRateLimitIps(ips) {
  const arr = Array.isArray(ips) ? ips : [ips];
  const out = [];
  for (const raw of arr) {
    const norm = normalizeIp(String(raw || ""));
    const key = norm ? norm.address : "unknown";
    if (!out.includes(key)) out.push(key);
  }
  return out.length > 0 ? out : ["unknown"];
}

function isAuthRateLimited(ips) {
  const max = getAuthRateLimitMax();
  return normalizeRateLimitIps(ips).some((key) => authFailureLimiter.count(key) >= max);
}

function recordAuthFailure(ips) {
  for (const key of normalizeRateLimitIps(ips)) {
    authFailureLimiter.record(key);
  }
}

/**
 * 列出設定檔與收件匣同目錄下的遷移備份／損毀快照檔（僅回傳檔名與大小，不回傳內容）。
 */
function listMigrationBackups() {
  const found = [];
  const seen = new Set();
  for (const target of [CONFIG_PATH, INBOX_PATH]) {
    const dir = path.dirname(target);
    const base = path.basename(target);
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const isBackup =
        (name.startsWith(`${base}.v`) && name.includes(".bak-")) ||
        name.startsWith(`${base}.corrupt-`);
      if (!isBackup) continue;
      const fullPath = path.join(dir, name);
      if (seen.has(fullPath)) continue;
      seen.add(fullPath);
      try {
        const st = fs.statSync(fullPath);
        if (st.isFile()) {
          found.push({ name, fullPath, size: st.size, mtime: st.mtime.toISOString() });
        }
      } catch {}
    }
  }
  return found;
}

/**
 * 取得整數型環境變數覆寫值（無效時回傳 fallback）。
 */
function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * 解析 Peer 的 Token（環境變數優先，其次設定檔）。
 */
function resolveSecret(value, envName) {
  if (envName && typeof process.env[envName] === "string" && process.env[envName].length > 0) {
    return { token: process.env[envName], source: `env:${envName}` };
  }
  if (typeof value === "string" && value.length > 0) {
    return { token: value, source: "config" };
  }
  return { token: "", source: "none" };
}

function getPeerInbound(peer) {
  return peer ? resolveSecret(peer.inboundToken, peer.inboundTokenEnv) : { token: "", source: "none" };
}

function getPeerOutbound(peer) {
  return peer ? resolveSecret(peer.outboundToken, peer.outboundTokenEnv) : { token: "", source: "none" };
}

/**
 * 分析各 Peer 的 Token 衛生：重複的 Inbound Token、收發同一組 Token、缺少 Inbound Token。
 */
function analyzeTokenHygiene(config) {
  const byHash = new Map();
  const sameInOut = [];
  const missingInbound = [];
  for (const [name, peer] of Object.entries(config.peers || {})) {
    const inbound = getPeerInbound(peer).token;
    const outbound = getPeerOutbound(peer).token;
    if (!inbound) {
      missingInbound.push(name);
    } else {
      const h = sha256Hex(inbound);
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(name);
    }
    if (inbound && outbound && safeTokenEquals(inbound, outbound)) sameInOut.push(name);
  }
  const duplicateInbound = [...byHash.values()].filter((list) => list.length > 1);
  return { duplicateInbound, sameInOut, missingInbound };
}

/**
 * 彙整網路曝露與 Token 衛生警示（不含任何 Token 明文）。
 */
function buildSecurityWarnings(config) {
  const loc = resolveLocale(config.locale);
  const warnings = analyzeNetworkExposure({
    host: serverState.listening ? serverState.listenHost : config.inbound.host,
    allowedCidrs: config.inbound.allowedCidrs,
    interfaces: os.networkInterfaces(),
    locale: loc,
  });
  const hygiene = analyzeTokenHygiene(config);
  for (const group of hygiene.duplicateInbound) {
    const params = { peers: group, enforced: Boolean(config.inbound.rejectDuplicateTokens) };
    const messages = formatSecurityWarningPair("DUPLICATE_INBOUND_TOKEN", params);
    warnings.push({
      level: "critical",
      code: "DUPLICATE_INBOUND_TOKEN",
      params,
      message: messages[loc],
      messages,
    });
  }
  if (hygiene.sameInOut.length > 0) {
    const params = { peers: hygiene.sameInOut };
    const messages = formatSecurityWarningPair("SAME_TOKEN_BOTH_DIRECTIONS", params);
    warnings.push({
      level: "warn",
      code: "SAME_TOKEN_BOTH_DIRECTIONS",
      params,
      message: messages[loc],
      messages,
    });
  }
  if (hygiene.missingInbound.length > 0) {
    const params = { peers: hygiene.missingInbound };
    const messages = formatSecurityWarningPair("MISSING_INBOUND_TOKEN", params);
    warnings.push({
      level: "info",
      code: "MISSING_INBOUND_TOKEN",
      params,
      message: messages[loc],
      messages,
    });
  }
  if (configHealth.degraded) {
    const params = { backup: configHealth.backupName, usingLkg: configHealth.usingLkg };
    const messages = formatSecurityWarningPair("CONFIG_CORRUPT_DEGRADED", params);
    warnings.push({ level: "critical", code: "CONFIG_CORRUPT_DEGRADED", params, message: messages[loc], messages });
  }
  const backups = listMigrationBackups();
  if (backups.length > 0) {
    const params = { count: backups.length };
    const messages = formatSecurityWarningPair("MIGRATION_BACKUP_PRESENT", params);
    warnings.push({
      level: "warn",
      code: "MIGRATION_BACKUP_PRESENT",
      params,
      message: messages[loc],
      messages,
    });
  }
  if (config.autoReply && config.autoReply.autoModeDowngraded) {
    const messages = formatSecurityWarningPair("AUTO_MODE_DOWNGRADED", {});
    warnings.push({ level: "critical", code: "AUTO_MODE_DOWNGRADED", params: {}, message: messages[loc], messages });
  }
  if (config.autoReply && config.autoReply.enabled && config.autoReply.mode === "auto") {
    const messages = formatSecurityWarningPair("AUTO_REPLY_AUTO_MODE", {});
    warnings.push({
      level: "warn",
      code: "AUTO_REPLY_AUTO_MODE",
      params: {},
      message: messages[loc],
      messages,
    });
  }
  return warnings;
}

/**
 * 組合基底 URL 與路徑。
 */
function joinUrl(baseUrl, subPath) {
  const cleanBase = String(baseUrl || "").replace(/\/+$/, "");
  const cleanPath = String(subPath || "").startsWith("/") ? subPath : `/${subPath}`;
  return `${cleanBase}${cleanPath}`;
}

/**
 * 檢查候選 Peer 的 Inbound Token（解析後明文、設定檔明文或環境變數名稱）是否與其他 Peer 重複。
 * 命中時回傳衝突的 Peer 名稱，否則回傳 null。
 */
function findDuplicateInboundPeer(peers, targetName, candidatePeer) {
  if (!candidatePeer || typeof candidatePeer !== "object") return null;
  const candResolved = getPeerInbound(candidatePeer).token;
  const candInline = typeof candidatePeer.inboundToken === "string" ? candidatePeer.inboundToken.trim() : "";
  const candEnv = typeof candidatePeer.inboundTokenEnv === "string" ? candidatePeer.inboundTokenEnv.trim() : "";

  for (const [otherName, otherPeer] of Object.entries(peers || {})) {
    if (otherName === targetName || !otherPeer) continue;
    const otherResolved = getPeerInbound(otherPeer).token;
    const otherInline = typeof otherPeer.inboundToken === "string" ? otherPeer.inboundToken.trim() : "";
    const otherEnv = typeof otherPeer.inboundTokenEnv === "string" ? otherPeer.inboundTokenEnv.trim() : "";

    if (candResolved && otherResolved && safeTokenEquals(candResolved, otherResolved)) return otherName;
    if (candInline && otherInline && safeTokenEquals(candInline, otherInline)) return otherName;
    if (candInline && otherResolved && safeTokenEquals(candInline, otherResolved)) return otherName;
    if (candResolved && otherInline && safeTokenEquals(candResolved, otherInline)) return otherName;
    if (candEnv && otherEnv && candEnv === otherEnv) return otherName;
  }
  return null;
}

/**
 * 產生不與其他 Peer 衝突的 256-bit Inbound Token。
 */
function generateUniqueInboundToken(peers, targetName) {
  for (let i = 0; i < 8; i++) {
    const token = generateSecureToken();
    if (!findDuplicateInboundPeer(peers, targetName, { inboundToken: token })) return token;
  }
  return generateSecureToken();
}

/**
 * 設定檔讀取成功：清除降級狀態，並在內容變動時更新 last-known-good（記憶體 + peers.json.lkg，0600）。
 */
function isConfigUnavailable() {
  return configHealth.degraded && (!configHealth.usingLkg || CORRUPT_POLICY === "503");
}

function noteGoodConfig(rawText, config) {
  configHealth.degraded = false;
  configHealth.reason = "";
  configHealth.usingLkg = false;
  configHealth.backupName = "";
  configHealth.since = "";
  configHealth.hash = "";
  if (IS_ACP_CHILD) return config;
  const h = crypto.createHash("sha256").update(rawText, "utf8").digest("hex").slice(0, 16);
  if (h !== lastGoodHash) {
    lastGoodHash = h;
    lastGoodConfig = structuredClone(config);
    try {
      atomicWriteFileSync(LKG_PATH, rawText, { mode: 0o600 });
    } catch (err) {
      process.stderr.write(`[agy-a2a] 無法更新 last-known-good 備份：${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  return config;
}

/**
 * 取得降級時使用的設定：記憶體 LKG → 磁碟 peers.json.lkg → null。
 */
function loadLastGoodConfig() {
  if (lastGoodConfig) return structuredClone(lastGoodConfig);
  try {
    const parsed = JSON.parse(fs.readFileSync(LKG_PATH, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return migrateConfigObject(parsed).config;
    }
  } catch {
    // 無可用 LKG
  }
  return null;
}

/**
 * M8：peers.json 持續損毀時「不覆寫原檔」。僅依內容雜湊保存一份不重複的備份，切換為降級狀態並回傳 LKG（或預設值）。
 */
function handleCorruptConfigFile(rawText, reason) {
  const hash = crypto.createHash("sha256").update(rawText, "utf8").digest("hex").slice(0, 8);
  const backupName = `${path.basename(CONFIG_PATH)}.corrupt-${hash}`;
  const backupPath = path.join(path.dirname(CONFIG_PATH), backupName);
  try {
    if (!fs.existsSync(backupPath)) atomicWriteFileSync(backupPath, rawText, { mode: 0o600 });
  } catch (err) {
    process.stderr.write(`[agy-a2a] peers.json 損毀備份寫檔失敗（${reason}）：${err instanceof Error ? err.message : String(err)}\n`);
  }
  const lkg = loadLastGoodConfig();
  const changed = configHealth.hash !== hash;
  configHealth.degraded = true;
  configHealth.reason = reason;
  configHealth.usingLkg = Boolean(lkg);
  configHealth.backupName = backupName;
  configHealth.hash = hash;
  if (changed) {
    configHealth.since = new Date().toISOString();
    configCache = { key: "", config: null };
    process.stderr.write(
      `[agy-a2a] 偵測到 peers.json 損毀（${reason}）：原檔未被覆寫，備份為 ${backupName}；` +
        (lkg ? "改用 last-known-good 設定繼續運作（請修復 peers.json 或自 peers.json.lkg 還原）\n" : "尚無 last-known-good，Inbound 暫回 503\n")
    );
  }
  return lkg || migrateConfigObject({}).config;
}

/**
 * 讀取並正規化原始 peers.json（不套用環境變數覆寫與預設執行檔路徑，供安全寫回使用）。
 * 遇到 JSON 損毀或非物件結構時，自動備份並重建預設設定，避免程序崩潰。
 */
function loadRawConfig({ throwOnIoError = false, lockHeld = false } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(CONFIG_PATH, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") {
      configHealth.degraded = false;
      return migrateConfigObject({}).config;
    }
    if (throwOnIoError) {
      throw new Error(`讀取設定檔失敗 (${CONFIG_PATH}): ${err.message}`);
    }
    process.stderr.write(
      `[agy-a2a] 讀取設定檔失敗（${err && err.code ? err.code : "IO_ERROR"}），將暫以預設設定運作\n`
    );
    return migrateConfigObject({}).config;
  }

  if (!raw.trim()) {
    configHealth.degraded = false;
    return migrateConfigObject({}).config;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError("InvalidRootType");
    }
  } catch (err) {
    if (IS_ACP_CHILD) {
      return migrateConfigObject({}).config;
    }
    const reason = err instanceof TypeError ? "InvalidRootType" : err instanceof Error ? err.name : "SyntaxError";
    // N14：若本程序已持有非同步檔案鎖，直接備份重建，絕不再呼叫同步鎖造成 5 秒死鎖
    if (lockHeld || isFileLockHeldInProcess(CONFIG_PATH)) {
      return handleCorruptConfigFile(raw, reason);
    }
    // N5：在跨程序短逾時檔案鎖內等待 15ms 後重讀一次，避免外部編輯器存檔瞬間觸發誤判備份重建
    try {
      return withFileLockSync(
        CONFIG_PATH,
        () => {
          sleepSync(15);
          let retryRaw = raw;
          try {
            retryRaw = fs.readFileSync(CONFIG_PATH, "utf8");
            if (!retryRaw.trim()) return migrateConfigObject({}).config;
            const retryParsed = JSON.parse(retryRaw);
            if (retryParsed && typeof retryParsed === "object" && !Array.isArray(retryParsed)) {
              return noteGoodConfig(retryRaw, migrateConfigObject(retryParsed).config);
            }
          } catch (retryErr) {
            if (retryErr && retryErr.code === "ENOENT") {
              return migrateConfigObject({}).config;
            }
          }
          return handleCorruptConfigFile(retryRaw, reason);
        },
        { timeoutMs: 250 }
      );
    } catch {
      return loadLastGoodConfig() || migrateConfigObject({}).config;
    }
  }

  return noteGoodConfig(raw, migrateConfigObject(parsed).config);
}

/**
 * 讀取並正規化 peers.json 設定檔（任何舊版 schema 皆於記憶體內轉換為 v2，並套用執行期環境變數覆寫）。
 */
function loadConfig() {
  let statKey = "missing";
  try {
    const st = fs.statSync(CONFIG_PATH);
    // 檔案修改時間距今超過 50ms 才啟用快取，避免同一時間窗內寫入被舊快取遮蔽
    if (Date.now() - st.mtimeMs > 50) {
      statKey = `${st.mtimeMs}:${st.size}`;
    } else {
      statKey = "";
    }
  } catch (err) {
    if (!err || err.code !== "ENOENT") statKey = "";
  }

  const envSig = `${process.env.AGY_A2A_ACK_AUTO_MODE || ""}|${process.env.OPENCLAW_A2A_PORT || ""}|${process.env.OPENCLAW_A2A_AUTO_REPLY || ""}|${process.env.AGY_A2A_REJECT_DUPLICATE_TOKENS || ""}`;
  const fullKey = statKey ? `${statKey}|${envSig}` : "";
  if (fullKey && configCache.key === fullKey && configCache.config) {
    return configCache.config;
  }

  const base = loadRawConfig();
  const config = {
    ...base,
    inbound: { ...base.inbound },
    autoReply: { ...base.autoReply },
    peers: { ...base.peers },
  };

  const envPort = process.env.OPENCLAW_A2A_PORT ? Number(process.env.OPENCLAW_A2A_PORT) : null;
  if (envPort && Number.isInteger(envPort) && envPort > 0 && envPort <= 65535) {
    config.inbound.port = envPort;
  }
  const envAutoReply = process.env.OPENCLAW_A2A_AUTO_REPLY;
  if (envAutoReply === "0") config.autoReply.enabled = false;
  else if (envAutoReply === "1") config.autoReply.enabled = true;
  const envRejectDup = process.env.AGY_A2A_REJECT_DUPLICATE_TOKENS;
  if (envRejectDup === "1") config.inbound.rejectDuplicateTokens = true;
  else if (envRejectDup === "0") config.inbound.rejectDuplicateTokens = false;
  if (!config.autoReply.agyPath) config.autoReply.agyPath = DEFAULT_AGY_PATH;

  // H2：既有設定檔的 auto 模式未經使用者明確確認前，執行期降為唯讀 plan（不改寫檔案）。
  // 確認方式：/setup 重新選擇 auto 並按確認（寫入 autoModeAcknowledged:true），或無介面部署設 AGY_A2A_ACK_AUTO_MODE=1。
  config.autoReply.configuredMode = config.autoReply.mode;
  config.autoReply.autoModeAcknowledged =
    base.autoReply.autoModeAcknowledged === true || process.env.AGY_A2A_ACK_AUTO_MODE === "1";
  config.autoReply.autoModeDowngraded = false;
  if (config.autoReply.mode === "auto" && !config.autoReply.autoModeAcknowledged) {
    config.autoReply.mode = "plan";
    config.autoReply.autoModeDowngraded = true;
    if (!autoModeDowngradeLogged) {
      autoModeDowngradeLogged = true;
      process.stderr.write(
        "[agy-a2a] autoReply.mode=auto 尚未經使用者確認，執行期暫以唯讀 plan 模式運作；請至 /setup 確認，或設定 AGY_A2A_ACK_AUTO_MODE=1\n"
      );
    }
  }

  if (fullKey) {
    configCache = { key: fullKey, config };
  }
  return config;
}

/**
 * 取得流量限制值（環境變數可覆寫，但不寫回設定檔）。
 */
function getLimit(config, key, envName) {
  return envInt(envName, config.inbound[key]);
}

/**
 * 在跨程序檔案鎖內執行 peers.json「讀取 → 修改 → 原子寫回」，防止並行遺失更新與環境變數覆寫污染。
 */
async function mutateConfig(mutator) {
  let result;
  await withFileLock(CONFIG_PATH, async () => {
    const rawConfig = loadRawConfig({ throwOnIoError: true, lockHeld: true });
    if (configHealth.degraded) {
      // M8：設定檔損毀時拒絕寫入，避免以 LKG/預設值覆蓋使用者尚待修復的檔案
      throw new Error(
        `peers.json 損毀，為避免覆蓋已拒絕寫入（peers.json is corrupt; refusing to overwrite）。請修復檔案，或自 ${path.basename(LKG_PATH)} 還原；損毀內容備份於 ${configHealth.backupName}`
      );
    }
    result = await mutator(rawConfig);
    if (result === false) return;
    const payload = { ...rawConfig, schemaVersion: 2 };
    await atomicWriteFile(CONFIG_PATH, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    configCache = { key: "", config: null };
  });
  return result;
}

/**
 * 計算目前對外公開的 URL 與本機設定頁 URL。
 */
function getInboundUrls(config = loadConfig()) {
  const port = serverState.listening && serverState.listenPort ? serverState.listenPort : config.inbound.port;
  const lanIp = detectLanIp();
  const advertisedUrl = config.inbound.advertisedUrl || `http://${lanIp}:${port}`;
  return {
    lanIp,
    port,
    advertisedUrl,
    rpcUrl: joinUrl(advertisedUrl, DEFAULT_RPC_PATH),
    agentCardUrl: joinUrl(advertisedUrl, DEFAULT_CARD_PATH),
    healthUrl: joinUrl(advertisedUrl, "/health"),
    setupUrl: `http://127.0.0.1:${port}/setup`,
  };
}

/**
 * 產生預設 Peer（例如 OpenClaw）端的設定範本：
 * - Inbound Token：對方呼叫 Antigravity 時使用
 * - Outbound Token：Antigravity 呼叫對方時使用
 */
function buildOpenClawSnippets(config, includePlainToken = false) {
  const loc = resolveLocale(config.locale);
  const urls = getInboundUrls(config);
  const peerName = config.defaultPeer || "";
  const peer = peerName ? config.peers[peerName] : null;
  const inbound = getPeerInbound(peer).token;
  const outbound = getPeerOutbound(peer).token;
  const label = peerName || "peer";
  const buildEnv = (targetLocale) => {
    const show = (token) =>
      includePlainToken
        ? token || tServer(targetLocale, "snippetNotSet")
        : tServer(targetLocale, "snippetCopyHint", { setupUrl: urls.setupUrl });
    return [
      tServer(targetLocale, "snippetInboundComment", { label }),
      `AGY_A2A_INBOUND_TOKEN=${show(inbound)}`,
      tServer(targetLocale, "snippetOutboundComment", { label }),
      `AGY_A2A_OUTBOUND_TOKEN=${show(outbound)}`,
    ].join("\n");
  };
  const envByLocale = {
    "zh-TW": buildEnv("zh-TW"),
    en: buildEnv("en"),
  };
  const envSnippet = envByLocale[loc];

  const openclawJson = JSON.stringify(
    {
      channels: {
        a2a: {
          enabled: true,
          peers: {
            antigravity: {
              url: urls.rpcUrl,
              token: "${AGY_A2A_OUTBOUND_TOKEN}",
              outboundToken: "${AGY_A2A_INBOUND_TOKEN}",
            },
          },
        },
      },
    },
    null,
    2
  );

  return {
    peer: peerName,
    env: envSnippet,
    envByLocale,
    openclawJson,
  };
}

/**
 * 讀取持久化收件匣 inbox.json（自動相容舊版 schema；檔案損毀時先備份再重建）。
 */
function repairCorruptInboxFile(rawText) {
  const backupPath = `${INBOX_PATH}.corrupt-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
  try {
    atomicWriteFileSync(backupPath, rawText, { mode: 0o600 });
    atomicWriteFileSync(
      INBOX_PATH,
      `${JSON.stringify({ schemaVersion: 2, tasks: [], outbound: [], contextMap: {} })}\n`,
      { mode: 0o600 }
    );
    inboxCache = { key: "", store: null };
    process.stderr.write(`[agy-a2a] 偵測到 inbox.json 損毀，已備份至 ${path.basename(backupPath)} 並重建\n`);
  } catch {}
  return { tasks: [], outbound: [], contextMap: {} };
}

function loadInboxStore({ bypassCache = false, throwOnIoError = false, lockHeld = false } = {}) {
  let statKey = "missing";
  if (!bypassCache) {
    try {
      const st = fs.statSync(INBOX_PATH);
      if (Date.now() - st.mtimeMs > 50) {
        statKey = `${st.mtimeMs}:${st.size}`;
      } else {
        statKey = "";
      }
    } catch (err) {
      if (!err || err.code !== "ENOENT") statKey = "";
    }
    if (statKey && inboxCache.key === statKey && inboxCache.store) {
      return {
        tasks: inboxCache.store.tasks,
        outbound: inboxCache.store.outbound,
        contextMap: { ...inboxCache.store.contextMap },
      };
    }
  }

  try {
    const raw = fs.readFileSync(INBOX_PATH, "utf8");
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError("InvalidRootType");
    }
    const { inbox } = migrateInboxObject(parsed);
    const loaded = {
      tasks: inbox.tasks,
      outbound: inbox.outbound,
      contextMap: { ...inbox.contextMap },
    };
    if (statKey) {
      inboxCache = { key: statKey, store: loaded };
    }
    return {
      tasks: loaded.tasks,
      outbound: loaded.outbound,
      contextMap: { ...loaded.contextMap },
    };
  } catch (err) {
    if (err && err.code === "ENOENT") return { tasks: [], outbound: [], contextMap: {} };
    if ((err instanceof SyntaxError || err instanceof TypeError) && !IS_ACP_CHILD) {
      // N14：若本程序已持有非同步檔案鎖，直接備份重建，避免同步鎖死鎖 5 秒回 500
      if (lockHeld || isFileLockHeldInProcess(INBOX_PATH)) {
        let raw = "";
        try { raw = fs.readFileSync(INBOX_PATH, "utf8"); } catch {}
        return repairCorruptInboxFile(raw);
      }
      try {
        return withFileLockSync(
          INBOX_PATH,
          () => {
            sleepSync(15);
            let retryRaw = "";
            try {
              retryRaw = fs.readFileSync(INBOX_PATH, "utf8");
              const retryParsed = retryRaw.trim() ? JSON.parse(retryRaw) : {};
              if (retryParsed && typeof retryParsed === "object" && !Array.isArray(retryParsed)) {
                const { inbox } = migrateInboxObject(retryParsed);
                return {
                  tasks: inbox.tasks,
                  outbound: inbox.outbound,
                  contextMap: { ...inbox.contextMap },
                };
              }
            } catch (retryErr) {
              if (retryErr && retryErr.code === "ENOENT") {
                return { tasks: [], outbound: [], contextMap: {} };
              }
            }
            return repairCorruptInboxFile(retryRaw);
          },
          { timeoutMs: 250 }
        );
      } catch {
        return { tasks: [], outbound: [], contextMap: {} };
      }
    }
    if (throwOnIoError) {
      throw new Error(`讀取收件匣失敗 (${INBOX_PATH}): ${err.message}`);
    }
    process.stderr.write(`[agy-a2a] 讀取收件匣失敗: ${err.message}\n`);
    return { tasks: [], outbound: [], contextMap: {} };
  }
}

/**
 * 寫回持久化收件匣 inbox.json（schema v2、精簡 JSON、每 Peer 公平配額與 O(n) 位元組上限裁減、原子寫入並同步快取）。
 */
async function saveInboxStore(store) {
  const allTasks = Array.isArray(store.tasks) ? store.tasks : [];
  const working = allTasks.filter((t) => t && t.state === "TASK_STATE_WORKING");
  const nonWorking = allTasks.filter((t) => !t || t.state !== "TASK_STATE_WORKING");

  // N4 / N15：同時追蹤各 Peer 任務筆數與位元組用量，避免大訊息洪泛擠掉其他 Peer 已完成結果
  const taskBytes = (t) => {
    try {
      return Buffer.byteLength(JSON.stringify(t), "utf8") + 1;
    } catch {
      return 0;
    }
  };

  let keptNonWorking = [...nonWorking];
  let keptWorking = [...working];
  let trimmedOutbound = (Array.isArray(store.outbound) ? store.outbound : []).slice(-100);
  const rawCtx = store.contextMap && typeof store.contextMap === "object" ? store.contextMap : {};
  const ctxEntries = Object.entries(rawCtx);
  const trimmedCtx =
    ctxEntries.length > MAX_CONTEXT_MAP_ENTRIES
      ? Object.fromEntries(ctxEntries.slice(-MAX_CONTEXT_MAP_ENTRIES))
      : rawCtx;

  const nonWorkingSizes = keptNonWorking.map(taskBytes);
  const workingSizes = keptWorking.map(taskBytes);
  const outboundSizes = trimmedOutbound.map(taskBytes);

  const peerCounts = new Map();
  const peerBytes = new Map();
  for (let i = 0; i < keptNonWorking.length; i++) {
    const p = (keptNonWorking[i] && keptNonWorking[i].fromPeer) || "unknown";
    peerCounts.set(p, (peerCounts.get(p) || 0) + 1);
    peerBytes.set(p, (peerBytes.get(p) || 0) + nonWorkingSizes[i]);
  }
  const distinctPeers = Math.max(1, peerCounts.size);
  const perPeerCap = Math.max(10, Math.floor(MAX_INBOX_TASKS / distinctPeers));

  let estBytes =
    nonWorkingSizes.reduce((a, b) => a + b, 0) +
    workingSizes.reduce((a, b) => a + b, 0) +
    outboundSizes.reduce((a, b) => a + b, 0) +
    Buffer.byteLength(JSON.stringify(trimmedCtx), "utf8") +
    128;

  // 優先淘汰超額最多（依筆數或位元組）Peer 的最舊非處理中任務
  const removeNonWorkingFairly = (mode = "count") => {
    if (keptNonWorking.length === 0) return false;
    let targetPeer = null;
    if (mode === "bytes") {
      const perPeerByteCap = Math.max(64 * 1024, Math.floor(MAX_INBOX_BYTES / Math.max(1, peerBytes.size)));
      let maxOver = 0;
      for (const [p, b] of peerBytes.entries()) {
        const over = b - perPeerByteCap;
        if (over > maxOver) {
          maxOver = over;
          targetPeer = p;
        }
      }
      if (targetPeer === null) {
        let maxBytes = -1;
        for (const [p, b] of peerBytes.entries()) {
          if (b > maxBytes) {
            maxBytes = b;
            targetPeer = p;
          }
        }
      }
    } else {
      let maxOver = 0;
      for (const [p, c] of peerCounts.entries()) {
        const over = c - perPeerCap;
        if (over > maxOver) {
          maxOver = over;
          targetPeer = p;
        }
      }
    }
    const idx =
      targetPeer !== null
        ? keptNonWorking.findIndex((t) => ((t && t.fromPeer) || "unknown") === targetPeer)
        : 0;
    const removeIdx = idx !== -1 ? idx : 0;
    const [removed] = keptNonWorking.splice(removeIdx, 1);
    const [removedSize] = nonWorkingSizes.splice(removeIdx, 1);
    estBytes -= removedSize;
    const p = (removed && removed.fromPeer) || "unknown";
    const nextCount = (peerCounts.get(p) || 1) - 1;
    if (nextCount <= 0) peerCounts.delete(p);
    else peerCounts.set(p, nextCount);
    const nextBytes = (peerBytes.get(p) || 0) - removedSize;
    if (nextBytes <= 0) peerBytes.delete(p);
    else peerBytes.set(p, nextBytes);
    return true;
  };

  while (keptNonWorking.length + keptWorking.length > MAX_INBOX_TASKS) {
    if (!removeNonWorkingFairly("count")) {
      if (keptWorking.length > 1) {
        keptWorking.shift();
        estBytes -= workingSizes.shift() || 0;
      } else {
        break;
      }
    }
  }

  // N10 / N15：以預先計算的位元組數依 Peer 公平裁減至上限（O(n)），僅於最後序列化一次
  while (estBytes > MAX_INBOX_BYTES) {
    if (removeNonWorkingFairly("bytes")) continue;
    if (trimmedOutbound.length > 0) {
      trimmedOutbound.shift();
      estBytes -= outboundSizes.shift() || 0;
    } else if (keptWorking.length > 1) {
      keptWorking.shift();
      estBytes -= workingSizes.shift() || 0;
    } else {
      break;
    }
  }

  const trimmedTasks = [...keptNonWorking, ...keptWorking];
  const serialized = `${JSON.stringify({
    schemaVersion: 2,
    tasks: trimmedTasks,
    outbound: trimmedOutbound,
    contextMap: trimmedCtx,
  })}\n`;

  await atomicWriteFile(INBOX_PATH, serialized, { mode: 0o600 });
  try {
    const st = fs.statSync(INBOX_PATH);
    inboxCache = {
      key: `${st.mtimeMs}:${st.size}`,
      store: { tasks: trimmedTasks, outbound: trimmedOutbound, contextMap: { ...trimmedCtx } },
    };
  } catch {
    inboxCache = { key: "", store: null };
  }
}

/**
 * 在非同步檔案鎖保護下「讀取 → 修改 → 寫回」收件匣，避免跨程序遺失更新且兼顧效能。
 */
async function mutateInboxStore(mutator) {
  return withFileLock(INBOX_PATH, async () => {
    const store = loadInboxStore({ bypassCache: false, throwOnIoError: true, lockHeld: true });
    const workingCopy = {
      tasks: store.tasks.map((t) => (t ? { ...t } : t)),
      outbound: store.outbound.map((o) => (o ? { ...o } : o)),
      contextMap: { ...store.contextMap },
    };
    const result = await mutator(workingCopy);
    await saveInboxStore(workingCopy);
    return result;
  });
}

/**
 * 清理過期或重啟遺留的 TASK_STATE_WORKING 任務，避免永久佔滿並發額度導致 429。
 */
function expireStaleWorkingTasks(store, ttlMs, { expireAll = false, reason = "" } = {}) {
  const nowMs = Date.now();
  const expired = [];
  const tasks = Array.isArray(store.tasks) ? store.tasks : [];
  const message = reason || tServer(resolveLocale(loadConfig().locale), "taskExpired");

  for (const t of tasks) {
    if (!t || t.state !== "TASK_STATE_WORKING") continue;
    const refTs = new Date(t.updatedAt || t.createdAt || 0).getTime();
    const ageMs = Number.isFinite(refTs) && refTs > 0 ? nowMs - refTs : Number.POSITIVE_INFINITY;
    if (expireAll || (ttlMs > 0 && ageMs >= ttlMs)) {
      t.state = "TASK_STATE_FAILED";
      t.replyText = t.replyText || message;
      t.updatedAt = new Date(nowMs).toISOString();
      expired.push({ ...t });
    }
  }
  return expired;
}

/**
 * 截斷過長的回覆文字，避免收件匣無限膨脹。
 */
function truncateReply(text) {
  const value = String(text ?? "");
  if (value.length <= MAX_REPLY_CHARS) return value;
  return `${value.slice(0, MAX_REPLY_CHARS)}\n…（回覆過長，已截斷）`;
}

/**
 * 記錄一筆 Outbound 對話（不含任何 Token 明文），供看板即時顯示。
 */
async function recordOutboundEntry(entry) {
  try {
    await mutateInboxStore((store) => {
      store.outbound.push(entry);
      if (store.outbound.length > 100) {
        store.outbound = store.outbound.slice(-100);
      }
    });
  } catch (err) {
    process.stderr.write(`[agy-a2a] 寫入 Outbound 紀錄失敗: ${err.message}\n`);
  }
}

/**
 * 相容舊版 helper：僅讀取任務陣列。
 */
function loadInbox() {
  return loadInboxStore().tasks;
}

/**
 * 背景執行 `agy acp` 自動即時回覆並更新任務狀態（ACP Session 依 Peer 隔離）。
 */
/**
 * 計算有效任務過期時間（毫秒）：
 * 若未顯式設定 AGY_A2A_TASK_TTL_SEC，人工回覆模式至少給予 3600 秒以避免 10 分鐘即誤判過期（N11）。
 */
function getEffectiveTaskTtlMs(config) {
  if (process.env.AGY_A2A_TASK_TTL_SEC !== undefined && process.env.AGY_A2A_TASK_TTL_SEC !== "") {
    return envInt("AGY_A2A_TASK_TTL_SEC", config.inbound.taskTtlSec || 600) * 1000;
  }
  const baseSec = config.inbound.taskTtlSec || 600;
  const effectiveSec = config.autoReply && config.autoReply.enabled ? baseSec : Math.max(baseSec, 3600);
  return effectiveSec * 1000;
}

async function triggerAutoReply(task) {
  const config = loadConfig();
  if (!config.autoReply || !config.autoReply.enabled) return;

  const expectedTurn = task.turnSeq || 1;
  activeAutoReplyTasks.add(task.id);
  const contextKey = `${task.fromPeer || "unknown"}:${task.contextId}`;
  const persistedSessionId = loadInboxStore().contextMap[contextKey] || null;
  const peerSecret = getPeerInbound(config.peers[task.fromPeer]).token;
  const secretEnvNames = [];
  for (const p of Object.values(config.peers || {})) {
    if (p && p.inboundTokenEnv) secretEnvNames.push(p.inboundTokenEnv);
    if (p && p.outboundTokenEnv) secretEnvNames.push(p.outboundTokenEnv);
  }

  const loc = resolveLocale(config.locale);
  try {
    const res = await acpClient.prompt({
      contextId: contextKey,
      taskId: task.id,
      text: task.text,
      persistedSessionId,
      fromPeer: task.fromPeer || "A2A",
      config: config.autoReply,
      secretEnvNames,
      locale: loc,
    });

    const updated = await mutateInboxStore((store) => {
      const idx = store.tasks.findIndex((t) => t.id === task.id);
      // 若已被人工回覆、取消或輪次序號已變更，則不覆寫狀態（N3）
      if (
        idx === -1 ||
        store.tasks[idx].state !== "TASK_STATE_WORKING" ||
        (store.tasks[idx].turnSeq || 1) !== expectedTurn
      ) {
        return null;
      }
      if (res.sessionId) store.contextMap[contextKey] = res.sessionId;
      Object.assign(store.tasks[idx], {
        state: "TASK_STATE_COMPLETED",
        replyText: truncateReply(res.text || tServer(loc, "acpEmptyReply")),
        replyMessageId: `acp-${crypto.randomUUID().slice(0, 12)}`,
        autoReplied: true,
        acpSessionId: res.sessionId || null,
        updatedAt: new Date().toISOString(),
      });
      return { ...store.tasks[idx] };
    });
    if (updated) notifyTaskWaiters(updated);
  } catch (err) {
    const safeMsg = sanitizeError(err, peerSecret);
    process.stderr.write(`[agy-a2a][auto-reply] 任務 ${task.id} 自動回覆失敗: ${safeMsg}\n`);
    const updated = await mutateInboxStore((store) => {
      if (err && err.code === "ACP_TIMEOUT") {
        delete store.contextMap[contextKey];
      }
      const idx = store.tasks.findIndex((t) => t.id === task.id);
      if (
        idx === -1 ||
        store.tasks[idx].state !== "TASK_STATE_WORKING" ||
        (store.tasks[idx].turnSeq || 1) !== expectedTurn
      ) {
        return null;
      }
      Object.assign(store.tasks[idx], {
        state: "TASK_STATE_FAILED",
        replyText: `${tServer(loc, "acpReplyFailedPrefix")}${safeMsg}`,
        autoReplied: true,
        updatedAt: new Date().toISOString(),
      });
      return { ...store.tasks[idx] };
    });
    if (updated) notifyTaskWaiters(updated);
  } finally {
    activeAutoReplyTasks.delete(task.id);
  }
}

/**
 * 將任務轉換為標準 A2A Task JSON 物件。
 */
function toA2ATaskObject(task) {
  const obj = {
    id: task.id,
    contextId: task.contextId,
    status: {
      state: task.state,
      timestamp: task.updatedAt || task.createdAt,
    },
  };
  if (task.replyText) {
    obj.status.message = {
      messageId: task.replyMessageId || `reply-${task.id}`,
      role: "ROLE_AGENT",
      parts: [{ text: task.replyText }],
    };
    obj.artifacts = [
      {
        artifactId: `artifact-${task.id}`,
        parts: [{ text: task.replyText }],
      },
    ];
  }
  return obj;
}

/**
 * 通知等待特定 taskId 回覆的同步請求。
 */
function notifyTaskWaiters(task) {
  const waiters = taskWaiters.get(task.id);
  if (!waiters) return;
  for (const fn of waiters) {
    fn(task);
  }
  taskWaiters.delete(task.id);
}

/**
 * 通知所有長輪詢等待新任務的 a2a_inbox_wait。
 */
function notifyNewTaskWaiters() {
  for (const fn of [...newTaskWaiters]) {
    newTaskWaiters.delete(fn);
    fn();
  }
}

/**
 * 取得不含明文 Token 的 peer 摘要。
 */
function toSafePeerSummary(name, peer, defaultPeer) {
  const inbound = getPeerInbound(peer);
  const outbound = getPeerOutbound(peer);
  return {
    name,
    isDefault: name === defaultPeer,
    url: peer.url || "",
    rpcPath: peer.rpcPath || DEFAULT_RPC_PATH,
    cardPath: peer.cardPath || DEFAULT_CARD_PATH,
    hasInboundToken: Boolean(inbound.token),
    inboundTokenSource: inbound.source,
    inboundTokenEnv: peer.inboundTokenEnv || null,
    hasOutboundToken: Boolean(outbound.token),
    outboundTokenSource: outbound.source,
    outboundTokenEnv: peer.outboundTokenEnv || null,
    allowedCidrs: peer.allowedCidrs || [],
    rateLimitPerMin: peer.rateLimitPerMin || null,
    description: peer.description || "",
  };
}

/**
 * 解析已註冊 Peer 的 Outbound 連線資訊與 Token（不允許透過工具參數覆寫 URL / 路徑 / Token）。
 */
function resolveTarget(args = {}) {
  const config = loadConfig();
  const peerName = args.peer || config.defaultPeer || Object.keys(config.peers)[0] || null;
  const peer = peerName && config.peers[peerName] ? config.peers[peerName] : null;

  if (!peer || !peer.url) {
    throw new Error(
      peerName
        ? `找不到已註冊的 peer "${peerName}"（或缺少 URL），請先於本機 /setup 管理控制台或使用 a2a_configure_peer 設定。`
        : "尚未設定任何 A2A peer，請先於本機 /setup 管理控制台設定。"
    );
  }

  const rpcPath = peer.rpcPath || DEFAULT_RPC_PATH;
  const cardPath = peer.cardPath || DEFAULT_CARD_PATH;
  const timeoutMs =
    typeof args.timeout_ms === "number" && args.timeout_ms > 0
      ? Math.min(args.timeout_ms, 300000)
      : DEFAULT_TIMEOUT_MS;

  return {
    peerName,
    baseUrl: validateOutboundUrl(peer.url),
    rpcPath: rpcPath.startsWith("/") ? rpcPath : `/${rpcPath}`,
    cardPath: cardPath.startsWith("/") ? cardPath : `/${cardPath}`,
    token: getPeerOutbound(peer).token || null,
    timeoutMs,
  };
}

// ---------- Outbound A2A JSON-RPC 工具邏輯 ----------

function truncateRawForModel(raw) {
  if (raw === undefined || raw === null) return raw;
  try {
    const serialized = JSON.stringify(raw);
    if (serialized.length <= MAX_RAW_RETURN_BYTES) return raw;
    return { truncated: true, originalBytes: serialized.length, note: "原始回應過大，已省略以避免撐爆上下文" };
  } catch {
    return { truncated: true };
  }
}

async function callJsonRpc(target, method, params) {
  const endpoint = joinUrl(target.baseUrl, target.rpcPath);
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (target.token) {
    headers.Authorization = `Bearer ${target.token}`;
  }

  const requestId = crypto.randomUUID();
  const payload = { jsonrpc: "2.0", id: requestId, method, params };

  const resp = await safeHttpRequest(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    timeoutMs: target.timeoutMs,
    maxBytes: MAX_OUTBOUND_RPC_BYTES,
  });

  if (resp.status >= 300 && resp.status < 400) {
    throw new Error(`基於安全考量，拒絕跟隨遠端重導向 HTTP ${resp.status} (${endpoint})`);
  }

  const rawText = resp.text;
  let json = null;
  try {
    json = JSON.parse(rawText);
  } catch {
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} (${endpoint}): ${rawText.slice(0, 500)}`);
    }
    throw new Error(`遠端回應非合法 JSON (${endpoint}): ${rawText.slice(0, 500)}`);
  }

  if (!resp.ok && !json.error) {
    throw new Error(`HTTP ${resp.status} (${endpoint}): ${rawText.slice(0, 500)}`);
  }

  return { endpoint, json, status: resp.status };
}

function extractTextFromParts(parts) {
  if (!Array.isArray(parts)) return [];
  const texts = [];
  for (const part of parts) {
    if (part && typeof part.text === "string" && part.text.length > 0) {
      texts.push(part.text);
    }
  }
  return texts;
}

function parseA2AResult(result) {
  if (!result || typeof result !== "object") {
    return { taskId: null, contextId: null, state: null, texts: [], text: "", raw: result };
  }

  const taskObj = result.task && typeof result.task === "object" ? result.task : result;
  const taskId = taskObj.id || result.taskId || result.id || null;
  const contextId = taskObj.contextId || result.contextId || null;
  const state = (taskObj.status && taskObj.status.state) || taskObj.state || null;

  const texts = [];
  if (Array.isArray(taskObj.artifacts)) {
    for (const artifact of taskObj.artifacts) {
      texts.push(...extractTextFromParts(artifact && artifact.parts));
    }
  }
  if (taskObj.status && taskObj.status.message) {
    texts.push(...extractTextFromParts(taskObj.status.message.parts));
  }
  if (result.message) {
    texts.push(...extractTextFromParts(result.message.parts));
  }
  texts.push(...extractTextFromParts(result.parts));

  const uniqueTexts = [];
  const seen = new Set();
  for (const t of texts) {
    if (!seen.has(t)) {
      seen.add(t);
      uniqueTexts.push(t);
    }
  }

  return {
    taskId,
    contextId,
    state,
    texts: uniqueTexts,
    text: uniqueTexts.join("\n"),
    raw: result,
  };
}

async function callWithLegacyFallback(target, primaryMethod, primaryParams, legacyMethod, legacyParams) {
  let { endpoint, json } = await callJsonRpc(target, primaryMethod, primaryParams);
  let protocolUsed = "v1.0";
  let methodUsed = primaryMethod;

  if (json.error && json.error.code === -32601) {
    const fallbackRes = await callJsonRpc(target, legacyMethod, legacyParams);
    endpoint = fallbackRes.endpoint;
    json = fallbackRes.json;
    protocolUsed = "v0.3-legacy";
    methodUsed = legacyMethod;
  }

  if (json.error) {
    const code = json.error.code ?? "unknown";
    const msg = json.error.message || JSON.stringify(json.error);
    throw new Error(`A2A JSON-RPC 錯誤 [${code}] (${methodUsed} @ ${endpoint}): ${msg}`);
  }

  return { endpoint, protocolUsed, methodUsed, result: json.result };
}

// ---------- Inbound HTTP Server（OpenClaw → Antigravity + 本機 /setup UI） ----------

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on("data", (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_REQUEST_BODY_BYTES) {
        aborted = true;
        // 僅暫停讀取，讓外層能先完整送出 HTTP 413 回應再關閉 socket
        req.pause();
        const tooLarge = new Error(`Request body 過大（超過 ${Math.round(MAX_REQUEST_BODY_BYTES / 1024)}KB）`);
        tooLarge.code = "BODY_TOO_LARGE";
        reject(tooLarge);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!aborted) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (!aborted) reject(err);
    });
  });
}

function sendTooLargeAndClose(req, res, payload) {
  res.once("finish", () => {
    try { req.socket && req.socket.destroy(); } catch {}
  });
  sendJson(res, 413, payload, { Connection: "close" });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function buildSetupApiPayload() {
  const config = loadConfig();
  const urls = getInboundUrls(config);
  const port = serverState.listening && serverState.listenPort ? serverState.listenPort : config.inbound.port;

  // 彙整本機所有可用 IPv4 位址（VPN / 區網）
  const localAddresses = detectAllLanIps().map((item) => ({
    interface: item.interface,
    address: item.address,
    rpcUrl: `http://${item.address}:${port}${DEFAULT_RPC_PATH}`,
    agentCardUrl: `http://${item.address}:${port}${DEFAULT_CARD_PATH}`,
    healthUrl: `http://${item.address}:${port}/health`,
  }));

  const hygiene = analyzeTokenHygiene(config);
  const duplicateNames = new Set(hygiene.duplicateInbound.flat());

  // 完整 Peer 清單（僅透過 loopback + CSRF 保護的 API 回傳供本機管理控制台編輯）
  const peers = Object.entries(config.peers || {}).map(([name, p]) => {
    const inbound = getPeerInbound(p);
    const outbound = getPeerOutbound(p);
    return {
      name,
      isDefault: name === config.defaultPeer,
      url: p.url || "",
      rpcPath: p.rpcPath || DEFAULT_RPC_PATH,
      cardPath: p.cardPath || DEFAULT_CARD_PATH,
      description: p.description || "",
      inboundToken: p.inboundToken || "",
      inboundTokenEnv: p.inboundTokenEnv || "",
      inboundTokenSource: inbound.source,
      outboundToken: p.outboundToken || "",
      outboundTokenEnv: p.outboundTokenEnv || "",
      outboundTokenSource: outbound.source,
      allowedCidrs: p.allowedCidrs || [],
      rateLimitPerMin: p.rateLimitPerMin || null,
      duplicateInbound: duplicateNames.has(name),
      sameTokenBothDirections: hygiene.sameInOut.includes(name),
    };
  });

  return {
    configPath: CONFIG_PATH,
    schemaVersion: config.schemaVersion,
    locale: config.locale || "auto",
    resolvedLocale: resolveLocale(config.locale),
    defaultPeer: config.defaultPeer,
    inbound: config.inbound,
    autoReply: {
      ...config.autoReply,
      // H2：設定頁顯示「已設定的」模式；實際生效模式見 effectiveMode
      mode: config.autoReply.configuredMode || config.autoReply.mode,
      effectiveMode: config.autoReply.mode,
      acpRunning: acpClient.isRunning(),
      activeJobs: acpClient.getActiveJobsCount(),
    },
    peers,
    localAddresses,
    server: {
      listening: serverState.listening,
      listenHost: serverState.listenHost,
      listenPort: serverState.listenPort || config.inbound.port,
      eaddrinuse: serverState.eaddrinuse,
      lastError: serverState.lastError,
    },
    urls,
    securityWarnings: buildSecurityWarnings(config),
    backupFiles: listMigrationBackups().map((b) => ({ name: b.name, size: b.size, mtime: b.mtime })),
    snippets: buildOpenClawSnippets(config, true),
  };
}

/**
 * 等待任務完成或逾時（同時監聽記憶體通知與 inbox.json 跨程序更新）。
 */
function waitForTaskCompletion(taskId, waitMs) {
  if (waitMs <= 0) return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (task) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearInterval(pollTimer);
      const set = taskWaiters.get(taskId);
      if (set) {
        set.delete(finish);
        if (set.size === 0) taskWaiters.delete(taskId);
      }
      resolve(task);
    };

    if (!taskWaiters.has(taskId)) taskWaiters.set(taskId, new Set());
    taskWaiters.get(taskId).add(finish);

    const pollTimer = setInterval(async () => {
      if (settled) return;
      try {
        const raw = await fs.promises.readFile(INBOX_PATH, "utf8");
        const parsed = JSON.parse(raw);
        const tasks = parsed && Array.isArray(parsed.tasks) ? parsed.tasks : [];
        const found = tasks.find((t) => t.id === taskId);
        if (found && found.state !== "TASK_STATE_WORKING") {
          finish(found);
        }
      } catch {}
    }, 1000);

    const timeoutTimer = setTimeout(() => {
      const tasks = loadInbox();
      const found = tasks.find((t) => t.id === taskId) || null;
      finish(found);
    }, waitMs);
  });
}

/**
 * 驗證 Inbound Bearer Token（每個 Peer 使用各自的 Inbound Token），並套用 Peer 專屬來源白名單。
 * 回傳 { ok, peerName, reason, ambiguous }。
 */
function authenticateInboundToken(suppliedToken, config, sourceIps) {
  if (!suppliedToken) {
    return { ok: false, peerName: null, reason: "missing" };
  }

  const matches = [];
  for (const [peerName, peer] of Object.entries(config.peers || {})) {
    const { token } = getPeerInbound(peer);
    if (token && safeTokenEquals(suppliedToken, token)) matches.push(peerName);
  }
  if (matches.length === 0) {
    return { ok: false, peerName: null, reason: "invalid" };
  }
  if (matches.length > 1 && Boolean(config?.inbound?.rejectDuplicateTokens)) {
    // 啟用 rejectDuplicateTokens 時，執行期偵測到重複 Inbound Token 一律 Fail-Closed 拒絕
    return { ok: false, peerName: null, reason: "duplicate", ambiguous: true, matchedPeers: matches };
  }

  const checkIps = Array.isArray(sourceIps) ? sourceIps : [sourceIps];
  const permitted = matches.filter((name) => {
    const cidrs = config.peers[name].allowedCidrs || [];
    return cidrs.length === 0 || checkIps.every((ip) => ipInCidrs(ip, cidrs));
  });
  if (permitted.length === 0) {
    return { ok: false, peerName: null, reason: "cidr" };
  }

  permitted.sort();
  const peerName = permitted.includes(config.defaultPeer) ? config.defaultPeer : permitted[0];
  return { ok: true, peerName, reason: null, ambiguous: matches.length > 1 };
}

const ID_INPUT_RE = /^[A-Za-z0-9._:@-]{1,128}$/;

/**
 * 處理 Inbound A2A JSON-RPC 請求。
 */
async function handleInboundRpc(req, res, sourceIps = []) {
  const remoteIp = req.socket.remoteAddress || "unknown";
  const effectiveSourceIps = sourceIps.length > 0 ? sourceIps : [remoteIp];
  const config = loadConfig();
  if (isConfigUnavailable()) {
    req.resume();
    sendJson(
      res,
      503,
      { jsonrpc: "2.0", id: null, error: { code: -32050, message: "Service Unavailable: server configuration is corrupt; owner action required" } },
      { "Retry-After": "30" }
    );
    return;
  }
  const authHeader = req.headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const suppliedToken = match ? match[1].trim() : "";

  // 先驗證 Token；NAT 友善限流僅阻擋無效認證請求，不因合法請求重置失敗計數，也不誤鎖同 IP 合法 Peer
  const auth = authenticateInboundToken(suppliedToken, config, effectiveSourceIps);
  if (!auth.ok) {
    req.resume();
    if (isAuthRateLimited(effectiveSourceIps)) {
      sendJson(
        res,
        429,
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32029, message: "Too Many Requests: Too many authentication failures; please retry later" },
        },
        { "Retry-After": "60" }
      );
      return;
    }
    recordAuthFailure(effectiveSourceIps);
    if (auth.reason === "duplicate") {
      process.stderr.write(
        `[agy-a2a][security] 已拒絕重複 Inbound Token 連線（衝突 Peer：${(auth.matchedPeers || []).join(", ")}）\n`
      );
      sendJson(res, 401, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32041, message: "Unauthorized: Invalid or missing Bearer token" },
      });
      return;
    }
    if (auth.reason === "cidr") {
      sendJson(res, 403, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32043, message: "Forbidden: Peer connection from this source IP is not allowed" },
      });
      return;
    }
    sendJson(res, 401, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32041, message: "Unauthorized: Invalid or missing Bearer token" },
    });
    return;
  }
  const peer = config.peers[auth.peerName] || {};

  // M4：檢查 A2A-Version 標頭並於回應標記支援版本
  const reqA2aVersion = String(req.headers["a2a-version"] || "").trim();
  if (reqA2aVersion && !SUPPORTED_A2A_VERSIONS.has(reqA2aVersion)) {
    req.resume();
    sendJson(
      res,
      200,
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32009,
          message: `VersionNotSupportedError: Unsupported A2A-Version '${reqA2aVersion.slice(0, 32)}'; supported versions: 1.0, 0.3`,
        },
      },
      { "A2A-Version": "1.0" }
    );
    return;
  }
  res.setHeader("A2A-Version", "1.0");

  let rpc;
  try {
    const raw = await readRequestBody(req);
    rpc = JSON.parse(raw);
  } catch (err) {
    if (err && err.code === "BODY_TOO_LARGE") {
      sendTooLargeAndClose(req, res, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: Request body exceeds size limit" },
      });
      return;
    }
    // L4：不回顯原始 JSON 內容片段
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error: Invalid JSON payload" },
    });
    return;
  }

  // L5：嚴格驗證 JSON-RPC 2.0 必填欄位並拒絕缺少 id 的通知請求
  if (
    !rpc ||
    typeof rpc !== "object" ||
    Array.isArray(rpc) ||
    rpc.jsonrpc !== "2.0" ||
    typeof rpc.method !== "string" ||
    !rpc.method.trim()
  ) {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: rpc && typeof rpc === "object" && !Array.isArray(rpc) && rpc.id !== undefined ? rpc.id : null,
      error: {
        code: -32600,
        message: "Invalid Request: Expected JSON-RPC 2.0 object with a non-empty string method",
      },
    });
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(rpc, "id") || rpc.id === undefined) {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32600,
        message: "Invalid Request: JSON-RPC notifications (missing 'id') are not supported",
      },
    });
    return;
  }

  const id = rpc.id === undefined ? null : rpc.id;
  const method = rpc.method;
  const params = rpc.params && typeof rpc.params === "object" ? rpc.params : {};

  // 所有已認證 A2A RPC 方法（SendMessage / GetTask / CancelTask / 未知方法）皆受 Peer 頻率上限控管
  const rateLimit =
    peer.rateLimitPerMin || getLimit(config, "peerRateLimitPerMin", "AGY_A2A_PEER_RATE_LIMIT");
  if (!peerRequestLimiter.tryConsume(auth.peerName, rateLimit)) {
    sendJson(
      res,
      429,
      {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32029,
          message: `Too Many Requests: Peer ${auth.peerName} exceeded rate limit (${rateLimit}/min)`,
        },
      },
      { "Retry-After": "60" }
    );
    return;
  }

  if (method === "SendMessage" || method === "message/send") {
    const message = params.message && typeof params.message === "object" ? params.message : {};
    const text = extractTextFromParts(message.parts).join("\n").trim();
    if (!text) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Invalid params: params.message.parts must contain at least one text part" },
      });
      return;
    }

    const maxChars = getLimit(config, "maxMessageChars", "AGY_A2A_MAX_MESSAGE_CHARS");
    if (text.length > maxChars) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Invalid params: Message length ${text.length} exceeds limit (${maxChars} characters)` },
      });
      return;
    }

    const taskIdInput = message.taskId === undefined || message.taskId === null ? null : message.taskId;
    const contextIdInput =
      message.contextId === undefined || message.contextId === null ? null : message.contextId;
    if (
      (taskIdInput !== null && (typeof taskIdInput !== "string" || !ID_INPUT_RE.test(taskIdInput))) ||
      (contextIdInput !== null && (typeof contextIdInput !== "string" || !ID_INPUT_RE.test(contextIdInput)))
    ) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Invalid params: Invalid taskId / contextId format (1-128 characters: A-Za-z0-9._:@-)" },
      });
      return;
    }

    const maxPending = getLimit(config, "maxPendingTasks", "AGY_A2A_MAX_PENDING");
    const taskTtlMs = getEffectiveTaskTtlMs(config);
    const now = new Date().toISOString();
    let rejection = null;
    let task = null;
    let expiredTasks = [];

    await mutateInboxStore((store) => {
      expiredTasks = expireStaleWorkingTasks(store, taskTtlMs);
      if (taskIdInput) {
        const existingIdx = store.tasks.findIndex((t) => t.id === taskIdInput);
        if (existingIdx === -1) {
          // M2：不支援由客戶端指定不存在的新 taskId
          rejection = {
            status: 200,
            code: -32001,
            message: `TaskNotFoundError: Task not found: ${taskIdInput}`,
          };
          return;
        }
        const existing = store.tasks[existingIdx];
        if (existing.fromPeer !== auth.peerName) {
          rejection = {
            status: 200,
            code: -32001,
            message: `TaskNotFoundError: Task not found: ${taskIdInput}`,
          };
          return;
        }
        if (TERMINAL_TASK_STATES.has(existing.state)) {
          rejection = {
            status: 200,
            code: -32004,
            message: `UnsupportedOperationError: Task is in terminal state (${existing.state}): ${taskIdInput}`,
          };
          return;
        }
        // N3：若自動回覆仍在處理中，拒絕並發追問避免回覆錯位丟失
        if (activeAutoReplyTasks.has(existing.id)) {
          rejection = {
            status: 200,
            code: -32004,
            message: `UnsupportedOperationError: Task has an in-flight auto-reply; wait for completion before sending a follow-up: ${taskIdInput}`,
          };
          return;
        }
        // 既有非終態任務：依 A2A v1.0 規格附加追問訊息、遞增輪次並保留歷史
        const history = Array.isArray(existing.history) ? [...existing.history] : [];
        if (history.length === 0 && existing.text) {
          history.push({ role: "ROLE_USER", text: existing.text, timestamp: existing.createdAt || now });
        }
        history.push({ role: "ROLE_USER", text, timestamp: now });
        existing.history = history.slice(-MAX_TASK_HISTORY);
        existing.text = text;
        existing.replyText = null;
        existing.state = "TASK_STATE_WORKING";
        existing.turnSeq = (existing.turnSeq || 1) + 1;
        existing.updatedAt = now;
        task = { ...existing };
        return;
      }
      const pending = store.tasks.filter((t) => t.state === "TASK_STATE_WORKING").length;
      if (pending >= maxPending) {
        rejection = {
          status: 429,
          code: -32029,
          message: `Too Many Requests: Pending task limit (${maxPending}) reached; retry later`,
        };
        return;
      }
      task = {
        id: `task-${crypto.randomUUID().slice(0, 12)}`,
        contextId: contextIdInput || `ctx-${crypto.randomUUID().slice(0, 12)}`,
        state: "TASK_STATE_WORKING",
        turnSeq: 1,
        text,
        history: [{ role: "ROLE_USER", text, timestamp: now }],
        replyText: null,
        createdAt: now,
        updatedAt: now,
        source: remoteIp,
        fromPeer: auth.peerName,
      };
      store.tasks.push(task);
    });

    for (const exp of expiredTasks) notifyTaskWaiters(exp);

    if (rejection) {
      sendJson(
        res,
        rejection.status,
        { jsonrpc: "2.0", id, error: { code: rejection.code, message: rejection.message } },
        rejection.status === 429 ? { "Retry-After": "30" } : {}
      );
      return;
    }

    notifyNewTaskWaiters();

    // 若啟用 ACP 自動即時回覆，背景立即觸發處理
    if (config.autoReply && config.autoReply.enabled) {
      triggerAutoReply(task).catch(() => {});
    }

    const wrapResult = (taskObj) =>
      method === "SendMessage" ? { task: toA2ATaskObject(taskObj) } : toA2ATaskObject(taskObj);

    const cfg = params.configuration && typeof params.configuration === "object" ? params.configuration : {};
    const returnImmediately = cfg.returnImmediately === true || cfg.blocking === false;

    if (!returnImmediately && config.inbound.blockingWaitMs > 0) {
      const finished = await waitForTaskCompletion(task.id, config.inbound.blockingWaitMs);
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: wrapResult(finished || task),
      });
      return;
    }

    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: wrapResult(task),
    });
    return;
  }

  if (method === "GetTask" || method === "tasks/get") {
    const taskId = params.id;
    const found = loadInbox().find((t) => t.id === taskId);
    // 僅允許任務建立者（同一 Peer）讀取；不存在與無權限回傳相同錯誤（A2A v1.0 TaskNotFoundError = -32001）
    if (!found || found.fromPeer !== auth.peerName) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32001, message: `TaskNotFoundError: Task not found: ${taskId}` },
      });
      return;
    }
    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: toA2ATaskObject(found),
    });
    return;
  }

  if (method === "CancelTask" || method === "tasks/cancel") {
    const taskId = params.id;
    let cancelErr = null;
    const canceled = await mutateInboxStore((store) => {
      const idx = store.tasks.findIndex((t) => t.id === taskId);
      if (idx === -1 || store.tasks[idx].fromPeer !== auth.peerName) {
        cancelErr = { code: -32001, message: `TaskNotFoundError: Task not found: ${taskId}` };
        return null;
      }
      if (TERMINAL_TASK_STATES.has(store.tasks[idx].state)) {
        cancelErr = {
          code: -32002,
          message: `TaskNotCancelableError: Task is in terminal state (${store.tasks[idx].state}): ${taskId}`,
        };
        return null;
      }
      store.tasks[idx].state = "TASK_STATE_CANCELED";
      store.tasks[idx].updatedAt = new Date().toISOString();
      return { ...store.tasks[idx] };
    });
    if (cancelErr || !canceled) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: cancelErr || { code: -32001, message: `TaskNotFoundError: Task not found: ${taskId}` },
      });
      return;
    }
    acpClient.cancelTask(taskId);
    notifyTaskWaiters(canceled);

    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: toA2ATaskObject(canceled),
    });
    return;
  }

  sendJson(res, 200, {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${String(method).slice(0, 100)}` },
  });
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const JSON_BODY_API_PATHS = new Set([
  "/api/setup",
  "/api/peers",
  "/api/generate-token",
  "/api/cleanup-backups",
]);

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * 讀取並解析本機管理 API 的 JSON 物件請求內容；失敗時直接回應錯誤並回傳 null。
 */
async function readJsonBody(req, res) {
  try {
    const raw = await readRequestBody(req);
    const body = raw.trim() ? JSON.parse(raw) : {};
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("請求內容必須為 JSON 物件");
    }
    return body;
  } catch (err) {
    if (err && err.code === "BODY_TOO_LARGE") {
      sendTooLargeAndClose(req, res, { error: "Request body exceeds size limit" });
      return null;
    }
    sendJson(res, 400, {
      error: "Invalid JSON body",
    });
    return null;
  }
}

/**
 * 處理 Inbound HTTP 路由。
 */
async function handleHttpRequest(req, res) {
  const urlObj = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = urlObj.pathname;
  const remoteIp = req.socket.remoteAddress || "";
  const isLoopback = isLoopbackAddress(remoteIp);
  const hasProxyHeaders = hasProxyForwardingHeaders(req.headers);
  const isDirectLoopback = isLoopback && !hasProxyHeaders;
  const effectivePort = serverState.listening && serverState.listenPort ? serverState.listenPort : null;

  const sourceIps = [];
  const normRemote = normalizeIp(remoteIp);
  if (normRemote) sourceIps.push(normRemote.address);

  // Fail-Closed 來源 IP 白名單（所有非本機直連流量皆適用，含反向代理轉發來源）
  if (!isDirectLoopback) {
    const allowed = loadConfig().inbound.allowedCidrs || [];
    if (allowed.length === 0) {
      req.resume();
      sendJson(res, 403, { error: "Forbidden: 尚未設定來源 IP 白名單（Fail-Closed）" });
      return;
    }
    const checkIps = [];
    if (!isLoopback) checkIps.push(remoteIp);
    if (hasProxyHeaders) {
      const extracted = extractForwardedClientIps(req.headers);
      if (extracted.invalid || extracted.ips.length === 0) {
        req.resume();
        sendJson(res, 403, { error: "Forbidden: 無法驗證反向代理轉發來源 IP（Fail-Closed）" });
        return;
      }
      checkIps.push(...extracted.ips);
      for (const fip of extracted.ips) {
        if (!sourceIps.includes(fip)) sourceIps.push(fip);
      }
    }
    for (const ip of checkIps) {
      if (!isLanOrVpnIp(ip) || !ipInCidrs(ip, allowed)) {
        req.resume();
        sendJson(res, 403, { error: "Forbidden: 來源 IP 不在允許的內網 / VPN 白名單內" });
        return;
      }
    }
  }

  // 本機瀏覽器直連根路徑時，自動導向 /setup 管理控制台（同步驗證 Host 防 DNS Rebinding）
  if (req.method === "GET" && pathname === "/" && isDirectLoopback && isAllowedLocalHostHeader(req, effectivePort)) {
    res.writeHead(302, {
      Location: "/setup",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    });
    res.end();
    return;
  }

  // 健康檢查：僅本機直連且 Host 合法時回傳狀態細節，防範 DNS Rebinding 讀取內部狀態
  if (req.method === "GET" && pathname === "/health") {
    const payload = { ok: true, name: "antigravity-a2a", version: PLUGIN_VERSION };
    loadConfig();
    if (configHealth.degraded) payload.configDegraded = true;
    if (isDirectLoopback && isAllowedLocalHostHeader(req, effectivePort)) {
      const config = loadConfig();
      const urls = getInboundUrls(config);
      Object.assign(payload, {
        port: urls.port,
        advertisedUrl: urls.advertisedUrl,
        pendingTasks: loadInbox().filter((t) => t.state === "TASK_STATE_WORKING").length,
        autoReplyEnabled: Boolean(config.autoReply && config.autoReply.enabled),
        acpRunning: acpClient.isRunning(),
      });
    }
    sendJson(res, 200, payload);
    return;
  }

  // Agent Card（v1.0 與 legacy v0.3 路徑）
  if (req.method === "GET" && (pathname === DEFAULT_CARD_PATH || pathname === LEGACY_CARD_PATH)) {
    const config = loadConfig();
    if (isConfigUnavailable()) {
      sendJson(res, 503, { error: "Service Unavailable: server configuration is corrupt" }, { "Retry-After": "30" });
      return;
    }
    const urls = getInboundUrls(config);
    sendJson(res, 200, {
      name: config.inbound.agentName,
      description: config.inbound.agentDescription,
      url: urls.rpcUrl,
      version: PLUGIN_VERSION,
      supportedInterfaces: [
        {
          url: urls.rpcUrl,
          protocolBinding: "JSONRPC",
          protocolVersion: "1.0",
        },
      ],
      capabilities: {
        streaming: false,
        pushNotifications: false,
      },
      securitySchemes: {
        bearerAuth: {
          httpAuthSecurityScheme: {
            scheme: "bearer",
            bearerFormat: "opaque",
            description: "Peer-specific Bearer token configured in AGY A2A",
          },
        },
      },
      securityRequirements: [{ schemes: { bearerAuth: { list: [] } } }],
      defaultInputModes: ["text/plain"],
      defaultOutputModes: ["text/plain"],
      skills: [
        {
          id: "general-task",
          name: "General Task Execution",
          description: "接收來自 OpenClaw、Hermes 等代理的 A2A 任務並交付 Antigravity 處理回覆",
          tags: ["antigravity", "openclaw", "hermes", "a2a"],
        },
      ],
    });
    return;
  }

  // A2A JSON-RPC 端點（需 Bearer Token）
  if (req.method === "POST" && (pathname === DEFAULT_RPC_PATH || pathname === "/a2a")) {
    await handleInboundRpc(req, res, sourceIps);
    return;
  }

  // 本機設定頁與管理 API（僅限本機直連 loopback IP，並要求本機金鑰 / HttpOnly Session Cookie）
  const isLocalApiPath =
    pathname === "/setup" ||
    pathname === "/api/setup-unlock" ||
    pathname === "/api/setup" ||
    pathname === "/api/generate-token" ||
    pathname === "/api/generate-peer-token" ||
    pathname === "/api/cleanup-backups" ||
    pathname === "/api/inbox" ||
    pathname === "/api/peers" ||
    pathname.startsWith("/api/peers/");

  if (isLocalApiPath) {
    if (hasProxyHeaders) {
      sendJson(res, 403, { error: "Forbidden: 偵測到代理轉發標頭，管理介面禁止透過反向代理存取" });
      return;
    }
    if (!isLoopback) {
      sendJson(res, 403, { error: "Forbidden: 設定介面僅限本機（127.0.0.1 / ::1）存取" });
      return;
    }
    if (!isAllowedLocalHostHeader(req, effectivePort)) {
      sendJson(res, 403, { error: "Forbidden: 不允許的 Host 標頭（DNS Rebinding 防護）" });
      return;
    }

    if (req.method === "POST" && pathname === "/api/setup-unlock") {
      if (!isAllowedLocalOrigin(req, effectivePort)) {
        sendJson(res, 403, { error: "Forbidden: 不允許的跨站 Origin 請求" });
        return;
      }
      // N20：先比對金鑰（常數時間），合法金鑰永遠可解鎖並重置計數；只有「未通過比對」的嘗試才計入限流。
      // 限流只負責：超過門檻後把錯誤嘗試回成 429 並寫一次稽核日誌；猜測成本由 192-bit 金鑰（自訂金鑰至少 32 字元）保證。
      // 註：經 TCP 轉發的連線在伺服器看來與本機相同（皆為 loopback），無法可靠區分，因此不依來源另設金鑰。
      const body = await readJsonBody(req, res);
      if (!body) return;
      const providedKey = typeof body.key === "string" ? body.key.trim() : "";
      if (providedKey && safeTokenEquals(providedKey, SETUP_ACCESS_KEY)) {
        setupUnlockLimiter.reset("local");
        sendJson(
          res,
          200,
          { ok: true },
          {
            "Set-Cookie": `${SETUP_SESSION_COOKIE_NAME}=${SETUP_SESSION_COOKIE_VALUE}; HttpOnly; SameSite=Strict; Path=/`,
          }
        );
        return;
      }
      const failures = setupUnlockLimiter.record("local");
      const failMax = getAuthRateLimitMax();
      if (failures === failMax + 1) {
        process.stderr.write(
          "[agy-a2a][security] /setup 解鎖連續失敗已超過門檻，後續錯誤嘗試回 429（合法金鑰不受影響）\n"
        );
      }
      if (failures > failMax) {
        sendJson(res, 429, { error: "Too Many Requests: 解鎖失敗次數過多，請稍後再試" }, { "Retry-After": "30" });
        return;
      }
      const loc = resolveLocale(loadConfig().locale);
      sendJson(res, 401, { error: tServer(loc, "errSetupKeyInvalid") });
      return;
    }

    if (req.method === "GET" && pathname === "/setup") {
      const cspNonce = crypto.randomBytes(16).toString("base64");
      const rawLang = urlObj.searchParams.get("lang") || "";
      const normLang = normalizeLocale(rawLang);
      const initialLang = normLang === "zh-TW" || normLang === "en" ? normLang : "";
      // N9：移除網址 ?key= 解鎖，避免金鑰進入瀏覽器歷史或系統日誌
      const headers = {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": buildSetupCsp(cspNonce),
      };
      if (!isSetupAuthenticated(req)) {
        res.writeHead(200, headers);
        res.end(renderSetupUnlockHtml(cspNonce, initialLang, path.basename(SETUP_KEY_PATH)));
        return;
      }

      res.writeHead(200, headers);
      res.end(renderSetupHtml(SETUP_CSRF_TOKEN, cspNonce, initialLang));
      return;
    }

    // 所有 /api/* 端點強制驗證本機金鑰 Session Cookie / X-AGY-Setup-Key
    if (!isSetupAuthenticated(req)) {
      const loc = resolveLocale(loadConfig().locale);
      sendJson(res, 401, { error: tServer(loc, "errSetupUnlockRequired") });
      return;
    }

    // 所有 /api/* 端點強制驗證 Origin / Sec-Fetch-Site 與隨機 CSRF Token
    if (!isAllowedLocalOrigin(req, effectivePort)) {
      sendJson(res, 403, { error: "Forbidden: 不允許的跨站 Origin 請求" });
      return;
    }
    const providedCsrf = String(req.headers["x-agy-setup-token"] || "");
    if (!safeTokenEquals(providedCsrf, SETUP_CSRF_TOKEN)) {
      sendJson(res, 403, { error: "Forbidden: 缺少或無效的 X-AGY-Setup-Token（CSRF 防護）" });
      return;
    }

    if (req.method === "POST" && JSON_BODY_API_PATHS.has(pathname)) {
      const contentType = String(req.headers["content-type"] || "").toLowerCase();
      if (!contentType.includes("application/json")) {
        sendJson(res, 415, { error: "Unsupported Media Type: 必須使用 application/json" });
        return;
      }
    }

    if (req.method === "GET" && pathname === "/api/setup") {
      sendJson(res, 200, buildSetupApiPayload());
      return;
    }

    if (req.method === "GET" && pathname === "/api/inbox") {
      const tasks = loadInbox().slice(-50).reverse();
      sendJson(res, 200, { tasks });
      return;
    }

    // 輪替指定 Peer 的 Inbound Token
    if (req.method === "POST" && pathname === "/api/generate-token") {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const peerName = typeof body.peer === "string" ? body.peer.trim() : "";
      const missing = await mutateConfig((config) => {
        if (!peerName || !config.peers[peerName]) return false;
        config.peers[peerName].inboundToken = generateUniqueInboundToken(config.peers, peerName);
        config.peers[peerName].inboundTokenEnv = "";
        return true;
      });
      if (missing === false) {
        sendJson(res, 404, { error: `找不到 Peer：${peerName}` });
        return;
      }
      sendJson(res, 200, buildSetupApiPayload());
      return;
    }

    // 清除遷移備份檔與損毀快照檔
    if (req.method === "POST" && pathname === "/api/cleanup-backups") {
      const backups = listMigrationBackups();
      const removed = [];
      for (const item of backups) {
        try {
          await fs.promises.unlink(item.fullPath);
          removed.push(item.name);
        } catch {}
      }
      sendJson(res, 200, { ...buildSetupApiPayload(), removedBackups: removed });
      return;
    }

    if (req.method === "POST" && pathname === "/api/generate-peer-token") {
      sendJson(res, 200, { token: generateSecureToken() });
      return;
    }

    // 新增或更新指定 Peer（每個 Peer 擁有獨立的 Inbound / Outbound Token 與來源白名單）
    if (req.method === "POST" && pathname === "/api/peers") {
      const body = await readJsonBody(req, res);
      if (!body) return;

      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!isValidPeerName(name)) {
        sendJson(res, 400, { error: "Peer 名稱不可為空，且僅限 1～64 個英數、點、底線與連字號" });
        return;
      }
      const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
      if (!rawUrl) {
        sendJson(res, 400, { error: "Peer URL 為必填" });
        return;
      }
      let safeUrl;
      try {
        safeUrl = validateOutboundUrl(rawUrl);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        return;
      }

      const peerErr = await mutateConfig((config) => {
        const isNew = !config.peers[name];
        const peer = isNew ? {} : { ...config.peers[name] };
        peer.url = safeUrl;
        const rpcPathRaw = typeof body.rpcPath === "string" ? body.rpcPath.trim() : "";
        peer.rpcPath = rpcPathRaw ? (rpcPathRaw.startsWith("/") ? rpcPathRaw : `/${rpcPathRaw}`) : peer.rpcPath || DEFAULT_RPC_PATH;
        const cardPathRaw = typeof body.cardPath === "string" ? body.cardPath.trim() : "";
        peer.cardPath = cardPathRaw ? (cardPathRaw.startsWith("/") ? cardPathRaw : `/${cardPathRaw}`) : peer.cardPath || DEFAULT_CARD_PATH;
        if (typeof body.description === "string") peer.description = body.description.trim().slice(0, 500);

        const tokenFields = [
          ["inboundToken", false],
          ["outboundToken", false],
          ["inboundTokenEnv", true],
          ["outboundTokenEnv", true],
        ];
        for (const [field, isEnv] of tokenFields) {
          if (typeof body[field] !== "string") continue;
          const value = body[field].trim();
          if (isEnv && value && !ENV_NAME_RE.test(value)) {
            sendJson(res, 400, { error: `${field} 環境變數名稱格式不正確` });
            return false;
          }
          if (!isEnv && value.length > 4096) {
            sendJson(res, 400, { error: `${field} 長度超過上限` });
            return false;
          }
          peer[field] = value;
        }

        if (body.generateInboundToken === true) {
          peer.inboundToken = generateUniqueInboundToken(config.peers, name);
          peer.inboundTokenEnv = "";
        } else if (isNew && !peer.inboundToken && !peer.inboundTokenEnv) {
          peer.inboundToken = generateUniqueInboundToken(config.peers, name);
        }

        const touchesInbound =
          isNew ||
          body.generateInboundToken === true ||
          typeof body.inboundToken === "string" ||
          typeof body.inboundTokenEnv === "string";
        if (touchesInbound && Boolean(config.inbound.rejectDuplicateTokens)) {
          const conflictPeer = findDuplicateInboundPeer(config.peers, name, peer);
          if (conflictPeer) {
            const loc = resolveLocale(config.locale);
            sendJson(res, 409, {
              error: tServer(loc, "errDuplicateInboundToken", { otherPeer: conflictPeer }),
            });
            return false;
          }
        }

        if (body.allowedCidrs !== undefined) {
          try {
            peer.allowedCidrs = validatePrivateAllowlistCidrs(body.allowedCidrs, { allowEmpty: true });
          } catch (err) {
            sendJson(res, 400, { error: err.message });
            return false;
          }
        }

        if (body.rateLimitPerMin === "" || body.rateLimitPerMin === null) {
          delete peer.rateLimitPerMin;
        } else if (body.rateLimitPerMin !== undefined) {
          const n = Number(body.rateLimitPerMin);
          if (!Number.isInteger(n) || n < 1 || n > 10000) {
            sendJson(res, 400, { error: "rateLimitPerMin 必須為 1～10000 的整數" });
            return false;
          }
          peer.rateLimitPerMin = n;
        }

        config.peers[name] = peer;
        if (body.setDefault === true || !config.defaultPeer || !config.peers[config.defaultPeer]) {
          config.defaultPeer = name;
        }
        return true;
      });
      if (peerErr === false) return;
      sendJson(res, 200, buildSetupApiPayload());
      return;
    }

    // 測試指定 Peer 連通性（Agent Card 探索）
    const testMatch = /^\/api\/peers\/([^/]+)\/test$/.exec(pathname);
    if (req.method === "POST" && testMatch) {
      const peerName = safeDecodeURIComponent(testMatch[1]);
      if (peerName === null) {
        sendJson(res, 400, { error: "Peer 名稱編碼不正確" });
        return;
      }
      try {
        const result = await handleDiscover({ peer: peerName, timeout_ms: 10000 });
        sendJson(res, 200, {
          ok: true,
          peer: peerName,
          cardUrl: result.cardUrl,
          summary: result.summary,
        });
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          peer: peerName,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    // 刪除指定 Peer
    const deleteMatch = /^\/api\/peers\/([^/]+)$/.exec(pathname);
    if (req.method === "DELETE" && deleteMatch) {
      const peerName = safeDecodeURIComponent(deleteMatch[1]);
      if (peerName === null) {
        sendJson(res, 400, { error: "Peer 名稱編碼不正確" });
        return;
      }
      const deleted = await mutateConfig((config) => {
        if (!config.peers[peerName]) return false;
        delete config.peers[peerName];
        if (config.defaultPeer === peerName) {
          config.defaultPeer = Object.keys(config.peers)[0] || "";
        }
        return true;
      });
      if (deleted === false) {
        sendJson(res, 404, { error: `找不到 Peer：${peerName}` });
        return;
      }
      sendJson(res, 200, buildSetupApiPayload());
      return;
    }

    if (req.method === "POST" && pathname === "/api/setup") {
      const body = await readJsonBody(req, res);
      if (!body) return;
      const fail = (message, status = 400) => sendJson(res, status, { error: message });

      const updatedOk = await mutateConfig((config) => {
        const loc = resolveLocale(body.locale !== undefined ? body.locale : config.locale);
        if (body.locale !== undefined) {
          const nextLocale = normalizeLocale(body.locale);
          if (!nextLocale) {
            fail(tServer(loc, "errInvalidLocale"));
            return false;
          }
          config.locale = nextLocale;
        }
        if (typeof body.agentName === "string" && body.agentName.trim().length > 0) {
          config.inbound.agentName = body.agentName.trim().slice(0, 100);
        }
        if (typeof body.inboundHost === "string" && body.inboundHost.trim().length > 0) {
          const host = body.inboundHost.trim();
          if (host === "localhost") {
            config.inbound.host = "localhost";
          } else {
            const normHost = normalizeIp(host);
            if (!normHost) {
              fail(tServer(loc, "errInvalidHost"));
              return false;
            }
            config.inbound.host = normHost.address;
          }
        }
        if (body.inboundPort !== undefined && body.inboundPort !== "") {
          const portNum = Number(body.inboundPort);
          if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
            fail(tServer(loc, "errInvalidPort"));
            return false;
          }
          config.inbound.port = portNum;
        }
        if (typeof body.advertisedUrl === "string") {
          const value = body.advertisedUrl.trim();
          if (value) {
            try {
              const u = new URL(value);
              if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("protocol");
            } catch {
              fail(tServer(loc, "errInvalidAdvertisedUrl"));
              return false;
            }
          }
          config.inbound.advertisedUrl = value.replace(/\/+$/, "");
        }
        if (body.blockingWaitMs !== undefined && body.blockingWaitMs !== "") {
          const waitNum = Number(body.blockingWaitMs);
          if (!Number.isFinite(waitNum) || waitNum < 0 || waitNum > 300000) {
            fail(tServer(loc, "errInvalidBlockingWait"));
            return false;
          }
          config.inbound.blockingWaitMs = Math.round(waitNum);
        }
        if (body.allowedCidrs !== undefined) {
          try {
            config.inbound.allowedCidrs = validatePrivateAllowlistCidrs(body.allowedCidrs, {
              allowEmpty: false,
            });
          } catch (err) {
            fail(err.message);
            return false;
          }
        }
        if (typeof body.rejectDuplicateTokens === "boolean") {
          config.inbound.rejectDuplicateTokens = body.rejectDuplicateTokens;
        }
        if (typeof body.allowMcpPeerRegistration === "boolean") {
          config.inbound.allowMcpPeerRegistration = body.allowMcpPeerRegistration;
        }
        if (body.taskTtlSec !== undefined && body.taskTtlSec !== "") {
          const ttl = Number(body.taskTtlSec);
          if (!Number.isInteger(ttl) || ttl < 30 || ttl > 86400) {
            fail(tServer(loc, "errInvalidTaskTtl"));
            return false;
          }
          config.inbound.taskTtlSec = ttl;
        }
        if (body.maxConnsPerIp !== undefined && body.maxConnsPerIp !== "") {
          const maxConns = Number(body.maxConnsPerIp);
          if (!Number.isInteger(maxConns) || maxConns < 1 || maxConns > 256) {
            fail(tServer(loc, "errInvalidMaxConnsPerIp"));
            return false;
          }
          config.inbound.maxConnsPerIp = maxConns;
        }
        const limitFields = [
          ["maxPendingTasks", 1, 1000],
          ["maxMessageChars", 256, 1000000],
          ["peerRateLimitPerMin", 1, 10000],
        ];
        for (const [field, min, max] of limitFields) {
          if (body[field] === undefined || body[field] === "") continue;
          const n = Number(body[field]);
          if (!Number.isInteger(n) || n < min || n > max) {
            fail(tServer(loc, "errInvalidLimit", { field, min, max }));
            return false;
          }
          config.inbound[field] = n;
        }

        // 更新 agy ACP 自動回覆設定（禁止透過 Web API 修改 agyPath 以防 RCE；允許回傳預設路徑但不寫入檔案）
        if (body.autoReply && typeof body.autoReply === "object") {
          const ar = body.autoReply;
          if (typeof ar.agyPath === "string") {
            const requestedPath = ar.agyPath.trim();
            const rawPath = String(config.autoReply.agyPath || "").trim();
            const allowedDefault = rawPath === "" && requestedPath === DEFAULT_AGY_PATH;
            if (requestedPath !== rawPath && !allowedDefault) {
              fail(tServer(loc, "errAgyPathReadonly"), 403);
              return false;
            }
          }
          if (typeof ar.enabled === "boolean") config.autoReply.enabled = ar.enabled;
          if (typeof ar.workspace === "string") {
            const wsReq = ar.workspace.trim();
            if (wsReq) {
              try {
                acpClient.validateUserWorkspace(wsReq);
              } catch (wsErr) {
                fail(String(wsErr && wsErr.message ? wsErr.message : wsErr), 400);
                return false;
              }
            }
            config.autoReply.workspace = wsReq;
          }
          if (typeof ar.model === "string") config.autoReply.model = ar.model.trim().slice(0, 200);
          if (typeof ar.effort === "string") {
            const eff = ar.effort.trim();
            if (!ALLOWED_EFFORTS.has(eff)) {
              fail(tServer(loc, "errInvalidEffort"));
              return false;
            }
            config.autoReply.effort = eff;
          }
          if (typeof ar.mode === "string") {
            const modeVal = ar.mode.trim();
            if (!ALLOWED_MODES.has(modeVal)) {
              fail(tServer(loc, "errInvalidMode"));
              return false;
            }
            const alreadyConfirmedAuto = config.autoReply.mode === "auto" && config.autoReply.autoModeAcknowledged === true;
            if (modeVal === "auto" && !alreadyConfirmedAuto && ar.confirmAutoMode !== true) {
              fail(tServer(loc, "errAutoModeConfirm"), 400);
              return false;
            }
            config.autoReply.mode = modeVal;
            config.autoReply.autoModeAcknowledged = modeVal === "auto";
          }
          if (typeof ar.sandbox === "boolean") config.autoReply.sandbox = ar.sandbox;
          if (typeof ar.continueContext === "boolean") {
            config.autoReply.continueContext = ar.continueContext;
          }
          if (ar.timeoutSec !== undefined && ar.timeoutSec !== "") {
            const sec = Number(ar.timeoutSec);
            if (!Number.isInteger(sec) || sec < 5 || sec > 600) {
              fail(tServer(loc, "errInvalidTimeoutSec"));
              return false;
            }
            config.autoReply.timeoutSec = sec;
          }
          if (ar.maxConcurrency !== undefined && ar.maxConcurrency !== "") {
            const n = Number(ar.maxConcurrency);
            if (!Number.isInteger(n) || n < 1 || n > 16) {
              fail(tServer(loc, "errInvalidMaxConcurrency"));
              return false;
            }
            config.autoReply.maxConcurrency = n;
          }
        }
        return true;
      });
      if (updatedOk === false) return;
      sendJson(res, 200, buildSetupApiPayload());
      return;
    }
  }

  sendJson(res, 404, { error: `Not Found: ${pathname}` });
}

/**
 * 啟動時自動遷移舊版設定與收件匣（僅主程序執行，ACP 子程序略過）。
 */
function runStartupMigration() {
  if (IS_ACP_CHILD) return null;
  try {
    const report = migrateFiles({ configPath: CONFIG_PATH, inboxPath: INBOX_PATH });
    for (const part of [report.config, report.inbox]) {
      if (!part || !part.changed || !part.written) continue;
      process.stderr.write(
        `[agy-a2a][migrate] ${path.basename(part.path)} 已由 schema v${part.fromVersion} 升級至 v${part.toVersion}` +
          `${part.backupPath ? `（備份：${path.basename(part.backupPath)}）` : ""}\n`
      );
      for (const note of part.notes || []) {
        process.stderr.write(`[agy-a2a][migrate]   - ${note}\n`);
      }
    }
    return report;
  } catch (err) {
    process.stderr.write(`[agy-a2a][migrate] 自動遷移失敗，將以記憶體內轉換繼續運作：${err.message}\n`);
    return null;
  }
}

/**
 * 啟動內建 Inbound HTTP Server。若遇到 EADDRINUSE 則優雅降級為共用檔案模式。
 */
function startInboundServer() {
  // 由 agy acp 子程序載入的 MCP 外掛不可重複監聽 Inbound Port，避免遞迴衝突
  if (IS_ACP_CHILD) {
    return Promise.resolve();
  }
  const config = loadConfig();
  if (!config.inbound.enabled) {
    return Promise.resolve();
  }

  const host = config.inbound.host || DEFAULT_INBOUND_HOST;
  const port = config.inbound.port || DEFAULT_INBOUND_PORT;

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      handleHttpRequest(req, res).catch((err) => {
        process.stderr.write(`[agy-a2a] HTTP 處理錯誤: ${err.message}\n`);
        if (!res.headersSent) {
          sendJson(res, 500, { error: "Internal Server Error" });
        }
      });
    });

    server.headersTimeout = 5000;
    server.keepAliveTimeout = 10000;
    server.requestTimeout = 330000;
    server.maxConnections = envInt("AGY_A2A_MAX_CONNECTIONS", 128);

    // 單一來源 IP 同時連線數上限（N6：超過上限時回應 HTTP 503 後關閉，而非無聲重置連線）
    const activeConnsByIp = new Map();
    server.on("connection", (socket) => {
      const rawAddr = socket.remoteAddress || "unknown";
      const norm = normalizeIp(rawAddr);
      const key = norm ? norm.address : rawAddr;
      const maxConnsPerIp = Math.max(
        1,
        Math.min(256, envInt("AGY_A2A_MAX_CONNS_PER_IP", loadConfig().inbound.maxConnsPerIp || 8))
      );
      if (!isLoopbackIp(rawAddr)) {
        const cur = activeConnsByIp.get(key) || 0;
        if (cur >= maxConnsPerIp) {
          socket.on("error", () => {});
          const body = JSON.stringify({ error: "Service Unavailable: Per-IP connection limit exceeded" });
          socket.end(
            `HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json; charset=utf-8\r\nRetry-After: 5\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
          );
          const dropTimer = setTimeout(() => {
            try { socket.destroy(); } catch {}
          }, 200);
          if (typeof dropTimer.unref === "function") dropTimer.unref();
          return;
        }
        activeConnsByIp.set(key, cur + 1);
        socket.once("close", () => {
          const left = (activeConnsByIp.get(key) || 1) - 1;
          if (left <= 0) activeConnsByIp.delete(key);
          else activeConnsByIp.set(key, left);
        });
      }
      socket.setTimeout(15000, () => {
        socket.destroy();
      });
    });

    server.on("error", (err) => {
      if (err && err.code === "EADDRINUSE") {
        serverState.listening = false;
        serverState.eaddrinuse = true;
        serverState.listenHost = host;
        serverState.listenPort = port;
        serverState.lastError = `Port ${port} 已被另一實例佔用，改以共用 inbox.json/peers.json 模式運作`;
        process.stderr.write(`[agy-a2a] ${serverState.lastError}\n`);
      } else {
        serverState.listening = false;
        serverState.lastError = err.message;
        process.stderr.write(`[agy-a2a] Inbound Server 啟動失敗: ${err.message}\n`);
      }
      resolve();
    });

    server.listen(port, host, async () => {
      const addr = server.address();
      serverState.listening = true;
      serverState.eaddrinuse = false;
      serverState.listenHost = host;
      serverState.listenPort = addr && typeof addr === "object" ? addr.port : port;
      serverState.httpServer = server;
      serverState.lastError = null;
      persistSetupKeyFile();
      // 啟動時清理前次重啟遺留的孤兒 TASK_STATE_WORKING 任務，並定期掃描過期任務
      try {
        const loc = resolveLocale(loadConfig().locale);
        const orphanExpired = await mutateInboxStore((store) =>
          expireStaleWorkingTasks(store, 0, {
            expireAll: true,
            reason: tServer(loc, "taskOrphanExpired"),
          })
        );
        if (orphanExpired.length > 0) {
          process.stderr.write(`[agy-a2a] 啟動已清理 ${orphanExpired.length} 筆重啟遺留的未完成任務\n`);
        }
      } catch {}
      if (taskExpiryTimer) clearInterval(taskExpiryTimer);
      taskExpiryTimer = setInterval(() => {
        const cfg = loadConfig();
        const ttlMs = getEffectiveTaskTtlMs(cfg);
        const hasWorking = loadInbox().some((t) => t && t.state === "TASK_STATE_WORKING");
        if (!hasWorking) return;
        mutateInboxStore((store) => expireStaleWorkingTasks(store, ttlMs))
          .then((list) => {
            for (const exp of list || []) notifyTaskWaiters(exp);
          })
          .catch(() => {});
      }, 60 * 1000);
      if (typeof taskExpiryTimer.unref === "function") taskExpiryTimer.unref();

      process.stderr.write(
        `[agy-a2a] Inbound Server 已啟動於 http://${host}:${serverState.listenPort}（設定頁：http://127.0.0.1:${serverState.listenPort}/setup，金鑰檔：${SETUP_KEY_PATH}）\n`
      );
      try {
        for (const w of buildSecurityWarnings(loadConfig())) {
          if (w.level !== "info") {
            process.stderr.write(`[agy-a2a][security][${w.level}] ${w.message}\n`);
          }
        }
      } catch {}
      resolve();
    });
  });
}

// ---------- MCP 工具實作（11 個工具） ----------

async function handleListPeers() {
  const config = loadConfig();
  const urls = getInboundUrls(config);
  const peers = Object.entries(config.peers).map(([name, peer]) =>
    toSafePeerSummary(name, peer, config.defaultPeer)
  );
  return {
    configPath: CONFIG_PATH,
    schemaVersion: config.schemaVersion,
    locale: config.locale || "auto",
    resolvedLocale: resolveLocale(config.locale),
    defaultPeer: config.defaultPeer,
    inboundPort: urls.port,
    setupUrl: urls.setupUrl,
    allowedCidrs: config.inbound.allowedCidrs,
    peers,
    securityWarnings: buildSecurityWarnings(config),
  };
}

function sanitizeAgentCard(card) {
  if (!card || typeof card !== "object") return {};
  const skills = Array.isArray(card.skills)
    ? card.skills.slice(0, 50).map((s) => ({
        id: s && typeof s.id === "string" ? s.id.slice(0, 128) : null,
        name: s && typeof s.name === "string" ? s.name.slice(0, 200) : null,
        description: s && typeof s.description === "string" ? s.description.slice(0, 500) : "",
        tags: s && Array.isArray(s.tags) ? s.tags.slice(0, 20).map((t) => String(t).slice(0, 64)) : [],
      }))
    : [];
  const supportedInterfaces = Array.isArray(card.supportedInterfaces)
    ? card.supportedInterfaces.slice(0, 10).map((it) => ({
        url: it && typeof it.url === "string" ? it.url.slice(0, 512) : null,
        protocolBinding: it && typeof it.protocolBinding === "string" ? it.protocolBinding.slice(0, 64) : null,
        protocolVersion: it && typeof it.protocolVersion === "string" ? it.protocolVersion.slice(0, 32) : null,
      }))
    : undefined;
  return {
    name: typeof card.name === "string" ? card.name.slice(0, 200) : null,
    description: typeof card.description === "string" ? card.description.slice(0, 1000) : "",
    url: typeof card.url === "string" ? card.url.slice(0, 512) : null,
    version: typeof card.version === "string" ? card.version.slice(0, 64) : null,
    ...(supportedInterfaces ? { supportedInterfaces } : {}),
    skills,
  };
}

async function handleDiscover(args) {
  const target = resolveTarget(args);

  const candidates = [target.cardPath];
  if (target.cardPath !== LEGACY_CARD_PATH) {
    candidates.push(LEGACY_CARD_PATH);
  }

  const headers = { Accept: "application/json" };
  let lastError = null;

  for (const candidatePath of candidates) {
    const url = joinUrl(target.baseUrl, candidatePath);
    let resp;
    try {
      resp = await safeHttpRequest(url, {
        method: "GET",
        headers,
        timeoutMs: target.timeoutMs,
        maxBytes: MAX_AGENT_CARD_BYTES,
      });
    } catch (err) {
      if (err && err.code === "RESPONSE_TOO_LARGE") {
        throw err;
      }
      lastError = err;
      continue;
    }

    if (resp.status >= 300 && resp.status < 400) {
      throw new Error(`基於安全考量，拒絕跟隨 Agent Card 重導向 HTTP ${resp.status} (${url})`);
    }
    if (resp.status === 404 && candidatePath !== candidates[candidates.length - 1]) {
      continue;
    }

    const rawText = resp.text;
    if (!resp.ok) {
      // M10：不將遠端 HTTP 錯誤回應本文放入錯誤訊息，防止洩漏敏感資訊或間接注入
      lastError = new Error(`HTTP ${resp.status} (${url})`);
      continue;
    }

    let card;
    try {
      card = JSON.parse(rawText);
    } catch {
      lastError = new Error(`Agent Card 不是合法 JSON (${url})`);
      continue;
    }

    const summary = sanitizeAgentCard(card);
    const loc = resolveLocale(loadConfig().locale);
    return {
      peer: target.peerName,
      cardUrl: url,
      contentTrust: "untrusted_external_peer",
      securityNotice: tServer(loc, "untrustedNotice"),
      summary,
      agentCard: summary,
    };
  }

  throw new Error(
    `探索 Agent Card 失敗（已嘗試 ${candidates.join(", ")}）：${sanitizeError(lastError, target.token)}`
  );
}

async function sendMessageInternal(args) {
  if (!args || typeof args.text !== "string" || args.text.trim().length === 0) {
    throw new Error("參數 text 為必填，且不可為空字串。");
  }
  const outboundLimit = getLimit(loadConfig(), "maxMessageChars", "AGY_A2A_MAX_MESSAGE_CHARS");
  if (args.text.length > outboundLimit) {
    throw new Error(`訊息長度 ${args.text.length} 字元超過上限 ${outboundLimit} 字元。`);
  }

  const target = resolveTarget(args);
  const messageId = crypto.randomUUID();

  const v1Message = {
    messageId,
    role: "ROLE_USER",
    parts: [{ text: args.text }],
  };
  if (args.context_id) v1Message.contextId = args.context_id;
  if (args.task_id) v1Message.taskId = args.task_id;

  const v1Params = {
    message: v1Message,
    configuration: { returnImmediately: Boolean(args.return_immediately) },
  };

  const legacyMessage = {
    messageId,
    role: "user",
    parts: [{ kind: "text", text: args.text }],
  };
  if (args.context_id) legacyMessage.contextId = args.context_id;
  if (args.task_id) legacyMessage.taskId = args.task_id;

  const legacyParams = {
    message: legacyMessage,
    configuration: { blocking: !args.return_immediately },
  };

  const startedAt = Date.now();
  const createdAt = new Date().toISOString();

  try {
    const res = await callWithLegacyFallback(
      target,
      "SendMessage",
      v1Params,
      "message/send",
      legacyParams
    );
    const parsed = parseA2AResult(res.result);
    const elapsedMs = Date.now() - startedAt;

    await recordOutboundEntry({
      id: parsed.taskId || `out-${crypto.randomUUID().slice(0, 12)}`,
      peer: target.peerName || target.baseUrl,
      text: args.text,
      replyText: parsed.text || null,
      state: parsed.state || "TASK_STATE_COMPLETED",
      protocol: res.protocolUsed,
      contextId: parsed.contextId || args.context_id || null,
      elapsedMs,
      createdAt,
      updatedAt: new Date().toISOString(),
    });

    const loc = resolveLocale(loadConfig().locale);
    const result = {
      peer: target.peerName,
      endpoint: res.endpoint,
      protocol: res.protocolUsed,
      method: res.methodUsed,
      contentTrust: "untrusted_external_peer",
      securityNotice: tServer(loc, "untrustedNotice"),
      taskId: parsed.taskId,
      contextId: parsed.contextId,
      state: parsed.state,
      ...peerReplyFields(parsed, target.peerName, loc),
    };
    return { result, replyText: parsed.text || "" };
  } catch (err) {
    const safeErr = sanitizeError(err, target.token);
    await recordOutboundEntry({
      id: `out-err-${crypto.randomUUID().slice(0, 10)}`,
      peer: target.peerName || target.baseUrl,
      text: args.text,
      replyText: safeErr,
      state: "TASK_STATE_FAILED",
      protocol: null,
      contextId: args.context_id || null,
      elapsedMs: Date.now() - startedAt,
      createdAt,
      updatedAt: new Date().toISOString(),
    });
    throw new Error(safeErr);
  }
}

async function handleSendMessage(args) {
  const { result } = await sendMessageInternal(args);
  return result;
}

async function handleGetTask(args) {
  if (!args || typeof args.task_id !== "string" || args.task_id.trim().length === 0) {
    throw new Error("參數 task_id 為必填。");
  }

  const target = resolveTarget(args);
  const params = { id: args.task_id };
  if (typeof args.history_length === "number" && args.history_length >= 0) {
    params.historyLength = args.history_length;
  }

  try {
    const res = await callWithLegacyFallback(target, "GetTask", params, "tasks/get", params);
    const parsed = parseA2AResult(res.result);
    const loc = resolveLocale(loadConfig().locale);
    return {
      peer: target.peerName,
      endpoint: res.endpoint,
      protocol: res.protocolUsed,
      method: res.methodUsed,
      contentTrust: "untrusted_external_peer",
      securityNotice: tServer(loc, "untrustedNotice"),
      taskId: parsed.taskId || args.task_id,
      contextId: parsed.contextId,
      state: parsed.state,
      ...peerReplyFields(parsed, target.peerName, loc),
    };
  } catch (err) {
    throw new Error(sanitizeError(err, target.token));
  }
}

async function handleCancelTask(args) {
  if (!args || typeof args.task_id !== "string" || args.task_id.trim().length === 0) {
    throw new Error("參數 task_id 為必填。");
  }

  const target = resolveTarget(args);
  const params = { id: args.task_id };

  try {
    const res = await callWithLegacyFallback(target, "CancelTask", params, "tasks/cancel", params);
    const parsed = parseA2AResult(res.result);
    return {
      peer: target.peerName,
      endpoint: res.endpoint,
      protocol: res.protocolUsed,
      method: res.methodUsed,
      taskId: parsed.taskId || args.task_id,
      contextId: parsed.contextId,
      state: parsed.state,
      raw: truncateRawForModel(parsed.raw),
    };
  } catch (err) {
    throw new Error(sanitizeError(err, target.token));
  }
}

async function handleConfigurePeer(args) {
  if (!args || typeof args.peer !== "string" || args.peer.trim().length === 0) {
    throw new Error("參數 peer 為必填。");
  }

  const peerName = args.peer.trim();
  if (!isValidPeerName(peerName)) {
    throw new Error("peer 名稱僅限 1～64 個英數、點、底線與連字號。");
  }
  const notes = [];
  await mutateConfig((config) => {
    const isNew = !config.peers[peerName];
    const existing = isNew ? {} : { ...config.peers[peerName] };
    const allowPeerReg =
      Boolean(config.inbound.allowMcpPeerRegistration) ||
      process.env.AGY_A2A_ALLOW_MCP_PEER_REGISTRATION === "1";

    if (typeof args.url === "string" && args.url.trim().length > 0) {
      const newUrl = validateOutboundUrl(args.url);
      let urlChanged = isNew;
      if (!isNew && existing.url) {
        try {
          urlChanged = new URL(existing.url).origin !== new URL(newUrl).origin;
        } catch {
          urlChanged = true;
        }
      }
      if ((isNew || urlChanged) && !allowPeerReg) {
        throw new Error(tServer(resolveLocale(config.locale), "errMcpPeerRegDisabled"));
      }
      if (!isNew && existing.url && typeof args.outbound_token !== "string") {
        if (urlChanged && (existing.outboundToken || existing.outboundTokenEnv)) {
          // 變更目標主機時清除既有 Outbound Token，防止 Token 被導向新主機（提示詞注入防護）
          existing.outboundToken = "";
          existing.outboundTokenEnv = "";
          notes.push("目標主機已變更，基於安全考量已清除此 Peer 原有的 Outbound Token，請重新設定");
        }
      }
      existing.url = newUrl;
    } else if (isNew && !allowPeerReg) {
      throw new Error(tServer(resolveLocale(config.locale), "errMcpPeerRegDisabled"));
    }
    if (typeof args.rpc_path === "string" && args.rpc_path.trim().length > 0) {
      const p = args.rpc_path.trim();
      existing.rpcPath = p.startsWith("/") ? p : `/${p}`;
    } else if (!existing.rpcPath) {
      existing.rpcPath = DEFAULT_RPC_PATH;
    }
    if (typeof args.card_path === "string" && args.card_path.trim().length > 0) {
      const p = args.card_path.trim();
      existing.cardPath = p.startsWith("/") ? p : `/${p}`;
    } else if (!existing.cardPath) {
      existing.cardPath = DEFAULT_CARD_PATH;
    }
    if (typeof args.outbound_token === "string") {
      existing.outboundToken = args.outbound_token.trim();
    }
    if (args.generate_inbound_token === true) {
      existing.inboundToken = generateUniqueInboundToken(config.peers, peerName);
      existing.inboundTokenEnv = "";
      notes.push("已產生新的 Inbound Token（明文請至本機 /setup 檢視並提供給對方）");
    } else if (isNew && !existing.inboundToken) {
      existing.inboundToken = generateUniqueInboundToken(config.peers, peerName);
      notes.push("新 Peer 已自動產生 Inbound Token（明文請至本機 /setup 檢視並提供給對方）");
    }
    if (typeof args.description === "string") {
      existing.description = args.description;
    }

    // 僅允許少量非敏感的本機設定；沙盒、工作區、模式、監聽 Host 與 Token 環境變數僅能於 /setup 或 peers.json 修改
    if (args.inbound_port !== undefined) {
      const portNum = Number(args.inbound_port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        throw new Error("inbound_port 必須為 1～65535 的整數。");
      }
      config.inbound.port = portNum;
    }
    if (typeof args.advertised_url === "string") {
      const value = args.advertised_url.trim();
      if (value) {
        let parsedUrl;
        try {
          parsedUrl = new URL(value);
        } catch {
          throw new Error("advertised_url 必須為合法網址。");
        }
        if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
          throw new Error("advertised_url 必須為 http:// 或 https:// 開頭。");
        }
      }
      config.inbound.advertisedUrl = value.replace(/\/+$/, "");
    }
    if (args.blocking_wait_ms !== undefined) {
      const waitNum = Number(args.blocking_wait_ms);
      if (!Number.isFinite(waitNum) || waitNum < 0 || waitNum > 300000) {
        throw new Error("blocking_wait_ms 必須為 0～300000 的數字。");
      }
      config.inbound.blockingWaitMs = Math.round(waitNum);
    }
    if (typeof args.auto_reply_enabled === "boolean") {
      if (args.auto_reply_enabled === true && !config.autoReply.enabled) {
        throw new Error("基於安全考量，啟用 ACP 自動回覆僅能透過本機 /setup 管理控制台操作。");
      }
      config.autoReply.enabled = args.auto_reply_enabled;
    }
    if (typeof args.auto_reply_effort === "string") {
      config.autoReply.effort = args.auto_reply_effort.trim();
    }
    if (typeof args.auto_reply_model === "string") {
      config.autoReply.model = args.auto_reply_model.trim();
    }
    if (args.auto_reply_timeout_sec !== undefined) {
      const sec = Number(args.auto_reply_timeout_sec);
      if (!Number.isInteger(sec) || sec < 5 || sec > 600) {
        throw new Error("auto_reply_timeout_sec 必須為 5～600 的整數。");
      }
      config.autoReply.timeoutSec = sec;
    }
    if (typeof args.auto_reply_continue_context === "boolean") {
      config.autoReply.continueContext = args.auto_reply_continue_context;
    }

    if (!existing.url) {
      throw new Error(`peer "${peerName}" 缺少 url，新增 peer 時請提供 url 參數。`);
    }

    config.peers[peerName] = existing;
    if (args.set_default || !config.defaultPeer || !config.peers[config.defaultPeer]) {
      config.defaultPeer = peerName;
    }
  });

  const saved = loadConfig();
  const urls = getInboundUrls(saved);
  return {
    saved: true,
    configPath: CONFIG_PATH,
    peer: toSafePeerSummary(peerName, saved.peers[peerName], saved.defaultPeer),
    notes,
    inbound: {
      host: saved.inbound.host,
      port: saved.inbound.port,
      advertisedUrl: urls.advertisedUrl,
      setupUrl: urls.setupUrl,
    },
  };
}

async function handleGenerateToken(args = {}) {
  const peerName = typeof args.peer === "string" ? args.peer.trim() : "";
  let newToken = "";
  let hadEnv = false;
  await mutateConfig((config) => {
    if (!peerName || !config.peers[peerName]) {
      throw new Error(`找不到 peer「${peerName}」，請指定已設定的 Peer 名稱。`);
    }
    newToken = generateUniqueInboundToken(config.peers, peerName);
    hadEnv = Boolean(config.peers[peerName].inboundTokenEnv);
    config.peers[peerName].inboundToken = newToken;
    config.peers[peerName].inboundTokenEnv = "";
  });

  const urls = getInboundUrls(loadConfig());
  return {
    generated: true,
    peer: peerName,
    direction: "inbound",
    tokenMasked: maskToken(newToken),
    tokenSource: "config",
    configPath: CONFIG_PATH,
    setupUrl: urls.setupUrl,
    note:
      `已為 Peer「${peerName}」輪替 Inbound Token${hadEnv ? "（原環境變數設定已停用）" : ""}。` +
      "基於安全規範，此處不輸出明文，請開啟 setupUrl 查看並提供給對方。",
  };
}

async function handleServerStatus() {
  const config = loadConfig();
  const urls = getInboundUrls(config);
  const tasks = loadInbox();
  const workingCount = tasks.filter((t) => t.state === "TASK_STATE_WORKING").length;

  return {
    listening: serverState.listening,
    eaddrinuse: serverState.eaddrinuse,
    lastError: serverState.lastError,
    listenHost: serverState.listenHost,
    listenPort: serverState.listenPort || config.inbound.port,
    configuredPort: config.inbound.port,
    advertisedUrl: urls.advertisedUrl,
    rpcUrl: urls.rpcUrl,
    agentCardUrl: urls.agentCardUrl,
    healthUrl: urls.healthUrl,
    setupUrl: urls.setupUrl,
    schemaVersion: config.schemaVersion,
    allowedCidrs: config.inbound.allowedCidrs,
    limits: {
      maxPendingTasks: getLimit(config, "maxPendingTasks", "AGY_A2A_MAX_PENDING"),
      maxMessageChars: getLimit(config, "maxMessageChars", "AGY_A2A_MAX_MESSAGE_CHARS"),
      peerRateLimitPerMin: getLimit(config, "peerRateLimitPerMin", "AGY_A2A_PEER_RATE_LIMIT"),
      maxConnections: envInt("AGY_A2A_MAX_CONNECTIONS", 64),
    },
    securityWarnings: buildSecurityWarnings(config),
    inboxPath: INBOX_PATH,
    blockingWaitMs: config.inbound.blockingWaitMs,
    totalTasks: tasks.length,
    pendingTasks: workingCount,
    autoReply: {
      enabled: config.autoReply.enabled,
      engine: config.autoReply.engine,
      acpRunning: acpClient.isRunning(),
      activeJobs: acpClient.getActiveJobsCount(),
      effort: config.autoReply.effort,
      mode: config.autoReply.mode,
      model: config.autoReply.model,
      sandbox: config.autoReply.sandbox,
      timeoutSec: config.autoReply.timeoutSec,
      continueContext: config.autoReply.continueContext,
      maxConcurrency: config.autoReply.maxConcurrency,
    },
  };
}

async function handleInboxList(args = {}) {
  const statusFilter = args.status || "working";
  const limit =
    typeof args.limit === "number" && args.limit > 0 ? Math.min(args.limit, 200) : 50;

  let tasks = loadInbox();
  if (statusFilter === "working") {
    tasks = tasks.filter((t) => t.state === "TASK_STATE_WORKING");
  }
  const sliced = tasks.slice(-limit);
  const loc = resolveLocale(loadConfig().locale);
  return {
    filter: statusFilter,
    contentTrust: "untrusted_external_peer",
    securityNotice: tServer(loc, "untrustedNotice"),
    count: sliced.length,
    tasks: sliced.map((t) => decorateUntrustedTask(t, loc)),
  };
}

async function handleInboxWait(args = {}) {
  const timeoutMs =
    typeof args.timeout_ms === "number" && args.timeout_ms >= 0
      ? Math.min(args.timeout_ms, 60000)
      : DEFAULT_BLOCKING_WAIT_MS;

  const findWorking = () => loadInbox().filter((t) => t.state === "TASK_STATE_WORKING");
  const loc = resolveLocale(loadConfig().locale);
  let working = findWorking();
  if (working.length > 0 || timeoutMs === 0) {
    return {
      timedOut: working.length === 0,
      contentTrust: "untrusted_external_peer",
      securityNotice: tServer(loc, "untrustedNotice"),
      count: working.length,
      tasks: working.map((t) => decorateUntrustedTask(t, loc)),
    };
  }

  await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      newTaskWaiters.delete(finish);
      resolve();
    };
    newTaskWaiters.add(finish);
    const poll = setInterval(async () => {
      if (done) return;
      try {
        const raw = await fs.promises.readFile(INBOX_PATH, "utf8");
        const parsed = JSON.parse(raw);
        const tasks = parsed && Array.isArray(parsed.tasks) ? parsed.tasks : [];
        if (tasks.some((t) => t.state === "TASK_STATE_WORKING")) finish();
      } catch {}
    }, 1000);
    const timer = setTimeout(finish, timeoutMs);
  });

  working = findWorking();
  return {
    timedOut: working.length === 0,
    contentTrust: "untrusted_external_peer",
    securityNotice: tServer(loc, "untrustedNotice"),
    count: working.length,
    tasks: working.map((t) => decorateUntrustedTask(t, loc)),
  };
}

async function handleInboxReply(args = {}) {
  if (!args || typeof args.task_id !== "string" || !args.task_id.trim()) {
    throw new Error("參數 task_id 為必填。");
  }
  if (typeof args.text !== "string") {
    throw new Error("參數 text 為必填。");
  }

  const taskId = args.task_id.trim();
  const state = args.state === "failed" ? "TASK_STATE_FAILED" : "TASK_STATE_COMPLETED";
  const loc = resolveLocale(loadConfig().locale);
  const outcome = await mutateInboxStore((store) => {
    const idx = store.tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return { notFound: true };
    // M5：已處於終態的任務不可被人工回覆覆寫
    if (TERMINAL_TASK_STATES.has(store.tasks[idx].state)) {
      return { terminalState: store.tasks[idx].state };
    }
    Object.assign(store.tasks[idx], {
      state,
      replyText: truncateReply(args.text),
      replyMessageId: `reply-${crypto.randomUUID().slice(0, 12)}`,
      updatedAt: new Date().toISOString(),
    });
    return { task: { ...store.tasks[idx] } };
  });

  if (outcome.notFound) {
    throw new Error(`找不到收件匣任務：${args.task_id}`);
  }
  if (outcome.terminalState) {
    throw new Error(tServer(loc, "errInboxReplyTerminal", { taskId, state: outcome.terminalState }));
  }
  const updated = outcome.task;
  notifyTaskWaiters(updated);

  return {
    replied: true,
    taskId: updated.id,
    contextId: updated.contextId,
    state: updated.state,
    replyText: updated.replyText,
  };
}

/**
 * 建立供 MCP App 輔助側邊欄看板渲染的安全快照（不含任何 Token 明文）。
 */
function buildDashboardSnapshot() {
  const config = loadConfig();
  const urls = getInboundUrls(config);
  const store = loadInboxStore();
  const port = serverState.listening && serverState.listenPort ? serverState.listenPort : config.inbound.port;

  const localAddresses = detectAllLanIps().map((item) => ({
    interface: item.interface,
    address: item.address,
    rpcUrl: `http://${item.address}:${port}${DEFAULT_RPC_PATH}`,
    agentCardUrl: `http://${item.address}:${port}${DEFAULT_CARD_PATH}`,
  }));

  const hygiene = analyzeTokenHygiene(config);
  const dupNames = new Set(hygiene.duplicateInbound.flat());
  const sameNames = new Set(hygiene.sameInOut);
  const missNames = new Set(hygiene.missingInbound);
  const peers = Object.entries(config.peers || {}).map(([name, p]) => {
    let tokenMode = "independent";
    if (dupNames.has(name)) tokenMode = "duplicate";
    else if (sameNames.has(name)) tokenMode = "same_in_out";
    else if (missNames.has(name)) tokenMode = "missing_inbound";
    return {
      name,
      isDefault: name === config.defaultPeer,
      url: p.url || "",
      rpcPath: p.rpcPath || DEFAULT_RPC_PATH,
      cardPath: p.cardPath || DEFAULT_CARD_PATH,
      tokenMode,
      description: p.description || "",
    };
  });

  const inboundMessages = (store.tasks || []).map((t) => ({
    id: t.id,
    direction: "inbound",
    peer: t.fromPeer || t.source || "unknown",
    text: t.text || "",
    replyText: t.replyText || null,
    state: t.state || "TASK_STATE_WORKING",
    autoReplied: Boolean(t.autoReplied),
    contextId: t.contextId || null,
    elapsedMs: null,
    createdAt: t.createdAt || null,
    updatedAt: t.updatedAt || t.createdAt || null,
  }));

  const outboundMessages = (store.outbound || []).map((o) => ({
    id: o.id,
    direction: "outbound",
    peer: o.peer || "unknown",
    text: o.text || "",
    replyText: o.replyText || null,
    state: o.state || "TASK_STATE_COMPLETED",
    autoReplied: false,
    contextId: o.contextId || null,
    elapsedMs: o.elapsedMs ?? null,
    createdAt: o.createdAt || null,
    updatedAt: o.updatedAt || o.createdAt || null,
  }));

  const messages = [...inboundMessages, ...outboundMessages]
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
    .slice(0, 80);

  const pendingInbound = (store.tasks || []).filter((t) => t.state === "TASK_STATE_WORKING").length;

  return {
    version: PLUGIN_VERSION,
    locale: config.locale || "auto",
    resolvedLocale: resolveLocale(config.locale),
    generatedAt: new Date().toISOString(),
    setupUrl: urls.setupUrl,
    securityWarnings: buildSecurityWarnings(config),
    localAddresses,
    server: {
      listening: serverState.listening,
      listenHost: serverState.listenHost,
      listenPort: port,
      rpcUrl: urls.rpcUrl,
      agentCardUrl: urls.agentCardUrl,
    },
    autoReply: {
      enabled: config.autoReply.enabled,
      engine: config.autoReply.engine,
      acpRunning: acpClient.isRunning(),
      activeJobs: acpClient.getActiveJobsCount(),
      effort: config.autoReply.effort,
      mode: config.autoReply.mode,
      sandbox: config.autoReply.sandbox,
    },
    peers,
    stats: {
      peerCount: peers.length,
      inboundTotal: (store.tasks || []).length,
      pendingInbound,
      outboundTotal: (store.outbound || []).length,
    },
    messages,
  };
}

function makeAppResult(summaryText, structuredContent, isError = false) {
  return {
    __mcpResult: true,
    isError,
    content: [{ type: "text", text: summaryText }],
    structuredContent,
  };
}

async function handleDashboard() {
  const snapshot = buildDashboardSnapshot();
  const summary = tServer(snapshot.resolvedLocale, "dashboardOpened", {
    port: snapshot.server.listenPort,
    peerCount: snapshot.stats.peerCount,
    inboundTotal: snapshot.stats.inboundTotal,
    pendingInbound: snapshot.stats.pendingInbound,
    outboundTotal: snapshot.stats.outboundTotal,
  });
  return makeAppResult(summary, snapshot);
}

async function handleAppState() {
  const snapshot = buildDashboardSnapshot();
  // N1：絕不將 /setup 解鎖金鑰放入任何 MCP 工具回傳（包含 app 專用工具）
  return makeAppResult(`ok (${snapshot.generatedAt})`, snapshot);
}

async function handleAppPingPeer(args = {}) {
  const loc = resolveLocale(loadConfig().locale);
  const peer = typeof args.peer === "string" ? args.peer.trim() : "";
  if (!peer) {
    const errText = tServer(loc, "appMissingPeer");
    return makeAppResult(errText, { ok: false, error: errText }, true);
  }
  const t0 = Date.now();
  try {
    const res = await handleDiscover({ peer, timeout_ms: 10000 });
    const latencyMs = Date.now() - t0;
    const data = {
      ok: true,
      peer,
      latencyMs,
      cardUrl: res.cardUrl,
      summary: {
        name: res.summary?.name || peer,
        version: res.summary?.version || "",
        skillCount: Array.isArray(res.summary?.skills) ? res.summary.skills.length : 0,
      },
    };
    return makeAppResult(tServer(loc, "appPingOk", { peer, latencyMs }), data);
  } catch (err) {
    const latencyMs = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    return makeAppResult(tServer(loc, "appPingFail", { peer, msg }), { ok: false, peer, latencyMs, error: msg });
  }
}

async function handleAppSend(args = {}) {
  try {
    // 看板專用工具（visibility: ["app"]）直接回傳純文字回覆給使用者介面顯示，不改變對模型可見的 a2a_send_message 輸出
    const { result: sendResult, replyText } = await sendMessageInternal(args);
    const snapshot = buildDashboardSnapshot();
    const safeSend = {
      peer: sendResult.peer,
      taskId: sendResult.taskId,
      contextId: sendResult.contextId,
      state: sendResult.state,
      text: replyText,
    };
    return makeAppResult(
      tServer(snapshot.resolvedLocale, "appSentOk", { peer: sendResult.peer, text: replyText }),
      { sendResult: safeSend, snapshot }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return makeAppResult(msg, { error: msg, snapshot: buildDashboardSnapshot() }, true);
  }
}

async function handleAppReply(args = {}) {
  try {
    const replyResult = await handleInboxReply(args);
    const snapshot = buildDashboardSnapshot();
    return makeAppResult(
      tServer(snapshot.resolvedLocale, "appRepliedOk", { taskId: replyResult.taskId }),
      { replyResult, snapshot }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return makeAppResult(msg, { error: msg, snapshot: buildDashboardSnapshot() }, true);
  }
}

/**
 * 讀取看板 HTML 資源（單檔自包含）。
 */
function readDashboardHtml() {
  try {
    return fs.readFileSync(DASHBOARD_HTML_PATH, "utf8");
  } catch (err) {
    throw new Error(`讀取看板檔案失敗 (${DASHBOARD_HTML_PATH}): ${err.message}`);
  }
}

// ---------- 工具定義清單（16 個：11 核心 + 1 看板 + 4 App 專用） ----------

const TOOLS = [
  {
    name: "a2a_list_peers",
    description: "列出目前已設定的 A2A peers、獨立收發 Token 狀態、來源白名單與安全警示（不含 Token 明文）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "a2a_discover",
    description:
      "探索已註冊 A2A Peer 的 Agent Card（/.well-known/agent-card.json，404 時 fallback /.well-known/agent.json）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "peers.json 中的 peer 名稱（省略則使用預設 peer）。", maxLength: 64 },
        timeout_ms: { type: "number", description: "逾時毫秒數（預設 30000）。" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "a2a_send_message",
    description:
      "透過 A2A v1.0 SendMessage 發送任務給已註冊的 Peer（遠端回 -32601 時自動 fallback 至 v0.3 message/send）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "目標 peer 名稱。", maxLength: 64 },
        text: { type: "string", description: "要傳送的任務內容。" },
        context_id: { type: "string", description: "選填：對話脈絡 ID。", maxLength: 128 },
        task_id: { type: "string", description: "選填：既有任務 ID。", maxLength: 128 },
        return_immediately: { type: "boolean", description: "若為 true 則非同步立即回傳 taskId。" },
        timeout_ms: { type: "number", description: "逾時毫秒數。" },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_get_task",
    description: "查詢已註冊 Peer 的遠端 A2A 任務狀態與產出內容（GetTask，fallback tasks/get）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "目標 peer 名稱。", maxLength: 64 },
        task_id: { type: "string", description: "任務 ID。", maxLength: 128 },
        history_length: { type: "number", description: "帶回歷史訊息筆數上限。" },
        timeout_ms: { type: "number", description: "逾時毫秒數。" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_cancel_task",
    description: "取消已註冊 Peer 上執行中的 A2A 任務（CancelTask，fallback tasks/cancel）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "目標 peer 名稱。", maxLength: 64 },
        task_id: { type: "string", description: "任務 ID。", maxLength: 128 },
        timeout_ms: { type: "number", description: "逾時毫秒數。" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_configure_peer",
    description:
      "新增或更新 A2A peer（URL、路徑、Outbound Token、輪替 Inbound Token）與少量非敏感本機設定。" +
      "基於安全考量，沙盒、工作區、執行模式、監聽 Host、來源白名單與 Token 環境變數僅能透過本機 /setup 或手動編輯 peers.json 修改；" +
      "變更既有 Peer 的目標主機會清除其 Outbound Token。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "要新增或更新的 peer 名稱（英數、點、底線、連字號）。", maxLength: 64 },
        url: { type: "string", description: "遠端基底 URL（http/https）。", maxLength: 2048 },
        rpc_path: { type: "string", description: "JSON-RPC 端點路徑。", maxLength: 512 },
        card_path: { type: "string", description: "Agent Card 路徑。", maxLength: 512 },
        description: { type: "string", description: "說明文字。", maxLength: 500 },
        set_default: { type: "boolean", description: "是否設為預設 peer。" },
        outbound_token: {
          type: "string",
          description: "Antigravity 呼叫此 Peer 時使用的 Bearer Token（由對方提供）。",
          maxLength: 4096,
        },
        generate_inbound_token: {
          type: "boolean",
          description: "為此 Peer 產生新的 Inbound Token（對方呼叫本機時使用；明文僅於本機 /setup 顯示）。",
        },
        inbound_port: { type: "number", description: "設定本機 Inbound A2A Port（1~65535）。" },
        advertised_url: { type: "string", description: "設定對外 Advertised URL。", maxLength: 2048 },
        blocking_wait_ms: { type: "number", description: "同步等待回覆上限毫秒數（0~300000）。" },
        auto_reply_enabled: { type: "boolean", description: "僅允許停用（false）；啟用請至本機 /setup。" },
        auto_reply_effort: {
          type: "string",
          enum: ["low", "medium", "high", "xhigh", ""],
          description: "ACP 思考強度。",
        },
        auto_reply_model: { type: "string", description: "ACP 指定模型（留空使用預設）。", maxLength: 200 },
        auto_reply_timeout_sec: { type: "number", description: "ACP 單輪回覆逾時秒數。" },
        auto_reply_continue_context: { type: "boolean", description: "是否延續同一 contextId 對話。" },
      },
      required: ["peer"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_generate_token",
    description:
      "為指定 Peer 輪替新的 256-bit Inbound Token（對方呼叫本機時使用），回傳遮罩摘要與設定頁網址（不回傳明文）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "要輪替 Inbound Token 的 peer 名稱。", maxLength: 64 },
      },
      required: ["peer"],
      additionalProperties: false,
    },
  },

  {
    name: "a2a_server_status",
    description: "查詢本機 A2A Inbound Server 監聽狀態、Port、RPC URL、Agent Card URL、設定頁 URL 與待處理任務數。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "a2a_inbox_list",
    description: "列出遠端代理透過 A2A 傳入本機收件匣的任務。",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["working", "all"], description: "篩選狀態（預設 working）。" },
        limit: { type: "number", description: "回傳筆數上限（預設 50）。" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "a2a_inbox_wait",
    description: "長輪詢等待遠端代理透過 A2A 傳入新任務。",
    inputSchema: {
      type: "object",
      properties: {
        timeout_ms: { type: "number", description: "最多等待毫秒數（預設 25000，上限 60000）。" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "a2a_inbox_reply",
    description: "回覆收件匣中的 A2A 任務（立即喚醒同步請求或更新非同步任務狀態）。",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "目標任務 ID。" },
        text: { type: "string", description: "回覆文字內容。" },
        state: { type: "string", enum: ["completed", "failed"], description: "最終狀態（預設 completed）。" },
      },
      required: ["task_id", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_dashboard",
    title: "A2A 看板",
    description: "開啟 Antigravity A2A 輔助側邊欄即時看板，檢視連線狀態、Port、ACP 引擎與雙向溝通紀錄（OpenClaw / Hermes）。",
    inputSchema: {
      type: "object",
      properties: {
        tab: { type: "string", enum: ["status", "messages", "send"], description: "選填：預設開啟的分頁。" },
        peer: { type: "string", description: "選填：預先篩選或選取的 Peer 名稱。" },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { resourceUri: DASHBOARD_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "A2A 看板" },
          { type: "global", title: "Antigravity A2A" },
        ],
      },
    },
  },
  {
    name: "a2a_app_state",
    description: "（看板 App 專用）取得最新 A2A 連線狀態與雙向溝通快照。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "a2a_app_ping_peer",
    description: "（看板 App 專用）檢測指定 Peer 的 Agent Card 連通性與延遲。",
    inputSchema: {
      type: "object",
      properties: { peer: { type: "string" } },
      required: ["peer"],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "a2a_app_send",
    description: "（看板 App 專用）從看板主動發送 A2A 訊息給指定 Peer。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string" },
        text: { type: "string" },
        context_id: { type: "string" },
      },
      required: ["peer", "text"],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "a2a_app_reply",
    description: "（看板 App 專用）從看板直接回覆收件匣任務。",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        text: { type: "string" },
        state: { type: "string", enum: ["completed", "failed"] },
      },
      required: ["task_id", "text"],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ["app"] } },
  },
];

const TOOL_HANDLERS = {
  a2a_list_peers: handleListPeers,
  a2a_discover: handleDiscover,
  a2a_send_message: handleSendMessage,
  a2a_get_task: handleGetTask,
  a2a_cancel_task: handleCancelTask,
  a2a_configure_peer: handleConfigurePeer,
  a2a_generate_token: handleGenerateToken,
  a2a_server_status: handleServerStatus,
  a2a_inbox_list: handleInboxList,
  a2a_inbox_wait: handleInboxWait,
  a2a_inbox_reply: handleInboxReply,
  a2a_dashboard: handleDashboard,
  a2a_app_state: handleAppState,
  a2a_app_ping_peer: handleAppPingPeer,
  a2a_app_send: handleAppSend,
  a2a_app_reply: handleAppReply,
};

// ---------- MCP stdio 訊息迴圈 ----------

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;

  try {
    if (method === "initialize") {
      const requestedVersion =
        params && typeof params.protocolVersion === "string"
          ? params.protocolVersion
          : "2024-11-05";
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "antigravity-a2a", version: PLUGIN_VERSION },
        },
      });
      return;
    }

    if (method === "ping") {
      writeMessage({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (IS_ACP_CHILD && (method === "resources/list" || method === "resources/read")) {
      writeMessage(
        method === "resources/list"
          ? { jsonrpc: "2.0", id, result: { resources: [] } }
          : { jsonrpc: "2.0", id, error: { code: -32002, message: "ACP 子程序模式不提供資源" } }
      );
      return;
    }

    if (method === "resources/list") {
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          resources: [
            {
              uri: DASHBOARD_URI,
              name: "Antigravity A2A 看板",
              description: "輔助側邊欄即時連線狀態與雙向溝通看板",
              mimeType: "text/html;profile=mcp-app",
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        },
      });
      return;
    }

    if (method === "resources/read") {
      const reqUri = params && params.uri;
      if (reqUri !== DASHBOARD_URI) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          error: { code: -32002, message: `找不到資源：${reqUri}` },
        });
        return;
      }
      const html = readDashboardHtml();
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: DASHBOARD_URI,
              mimeType: "text/html;profile=mcp-app",
              text: html,
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        },
      });
      return;
    }

    if (method === "tools/list") {
      writeMessage({ jsonrpc: "2.0", id, result: { tools: IS_ACP_CHILD ? [] : TOOLS } });
      return;
    }

    if (method === "tools/call") {
      const toolName = params && params.name;
      if (IS_ACP_CHILD) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "ACP 子程序模式不提供任何 A2A 工具（防止提示詞注入提權）" },
        });
        return;
      }

      const handler = Object.prototype.hasOwnProperty.call(TOOL_HANDLERS, toolName)
        ? TOOL_HANDLERS[toolName]
        : null;
      const toolDef = TOOLS.find((t) => t.name === toolName);

      if (!handler || !toolDef) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `未知的工具：${toolName}` },
        });
        return;
      }

      let toolArgs;
      try {
        toolArgs = validateToolArgs(toolDef.inputSchema, params && params.arguments);
      } catch (err) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
            isError: true,
          },
        });
        return;
      }

      try {
        const result = await handler(toolArgs);
        if (result && result.__mcpResult === true) {
          writeMessage({
            jsonrpc: "2.0",
            id,
            result: {
              content: result.content,
              structuredContent: result.structuredContent,
              isError: Boolean(result.isError),
            },
          });
        } else {
          writeMessage({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              isError: false,
            },
          });
        }
      } catch (err) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
            isError: true,
          },
        });
      }
      return;
    }

    writeMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `不支援的 MCP 方法：${method}` },
    });
  } catch (err) {
    process.stderr.write(`[agy-a2a] 未預期錯誤: ${err instanceof Error ? err.stack : String(err)}\n`);
    writeMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
    });
  }
}

// 防重複關閉旗標
let isShuttingDown = false;

/**
 * 優雅關閉 Inbound HTTP Server 與所有等待中的輪詢，確保 Port 立即釋放不殘留背景程序。
 */
function shutdown(reason) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  process.stderr.write(`[agy-a2a] 收到關閉信號 (${reason})，正在停止服務並釋放 Port...\n`);

  // 立即解除所有等待中的 taskWaiters 與 newTaskWaiters
  for (const [, waiters] of taskWaiters.entries()) {
    for (const fn of waiters) {
      try { fn(null); } catch {}
    }
  }
  taskWaiters.clear();
  for (const fn of [...newTaskWaiters]) {
    newTaskWaiters.delete(fn);
    try { fn(); } catch {}
  }

  // 一併關閉常駐 agy acp 子程序、過期掃描計時器與本機解鎖金鑰檔
  if (taskExpiryTimer) {
    clearInterval(taskExpiryTimer);
    taskExpiryTimer = null;
  }
  removeSetupKeyFile();
  try { acpClient.close(); } catch {}

  if (serverState.httpServer) {
    const forceTimer = setTimeout(() => process.exit(0), 500);
    if (typeof forceTimer.unref === "function") forceTimer.unref();
    if (typeof serverState.httpServer.closeAllConnections === "function") {
      serverState.httpServer.closeAllConnections();
    }
    serverState.httpServer.close(() => {
      serverState.listening = false;
      process.exit(0);
    });
    return;
  }

  process.exit(0);
}

// 註冊系統終止信號與全域未處理例外監聽（S1：嚴格模式測試時不吞噬 unhandledRejection）
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGHUP", () => shutdown("SIGHUP"));
process.on("disconnect", () => shutdown("disconnect"));
if (process.env.AGY_A2A_STRICT_REJECTIONS !== "1") {
  process.on("unhandledRejection", (reason) => {
    process.stderr.write(`[agy-a2a][fatal-guard] Unhandled promise rejection: ${sanitizeError(reason)}\n`);
  });
}
process.on("uncaughtExceptionMonitor", (err) => {
  process.stderr.write(`[agy-a2a][fatal-guard] Uncaught exception: ${sanitizeError(err)}\n`);
});

// 啟動前自動遷移舊版設定與收件匣，再啟動 Inbound Server（背景模式與 MCP 模式皆會自動啟動）
runStartupMigration();
await startInboundServer();

if (!IS_DAEMON) {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      process.stderr.write(`[agy-a2a] JSON 解析失敗: ${err.message}\n`);
      return;
    }
    handleRequest(parsed);
  });

  // Antigravity 關閉時 stdin 會關閉，立即同步優雅關閉並釋放本機 A2A Port
  rl.on("close", () => shutdown("stdin-eof"));
  process.stdin.on("end", () => shutdown("stdin-end"));
  process.stdin.on("close", () => shutdown("stdin-close"));
}
