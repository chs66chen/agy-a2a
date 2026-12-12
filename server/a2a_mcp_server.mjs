/**
 * OpenClaw A2A 雙向 MCP Server（零依賴 Node.js 實作 v1.1.0）
 *
 * 功能特色：
 * 1. Outbound（Antigravity → OpenClaw）：支援 A2A v1.0 JSON-RPC 2.0，
 *    並於遠端回傳 -32601 時自動 fallback 至 v0.3 legacy 方法。
 * 2. Inbound（OpenClaw → Antigravity）：內建 HTTP Server（預設 0.0.0.0:9999），
 *    提供 Agent Card、/health、/a2a/v1（與 /a2a），支援同步阻塞回覆與非同步輪詢。
 * 3. 共用連線 Token：Inbound 與 Outbound 預設共用同一組 Token，使用 timingSafeEqual 驗證；
 *    若未設定則於啟動時自動產生 256-bit 安全 Token 並寫回 peers.json。
 * 4. 本機 Web 設定頁（/setup）：僅限 loopback（127.0.0.1 / ::1）存取，提供欄位輸入、
 *    一鍵自動產生 Token 與即時 OpenClaw 設定範本複製。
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
import { renderSetupHtml } from "./setup_ui.mjs";
import { AgyAcpClient } from "./acp_client.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, "..");

const IS_DAEMON = process.argv.includes("--daemon");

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
const DEFAULT_TOKEN_ENV = "A2A_ANTIGRAVITY_TOKEN";
const DEFAULT_AGY_PATH =
  process.platform === "win32"
    ? path.join(os.homedir(), "AppData", "Local", "agy", "bin", "agy.exe")
    : "agy";
const DEFAULT_WORKSPACE = "";
const DASHBOARD_URI = "ui://antigravity-a2a/dashboard.html";
const DASHBOARD_HTML_PATH = path.join(PLUGIN_ROOT, "server", "dashboard.html");
const SETUP_CSRF_TOKEN = crypto.randomBytes(24).toString("hex");
const MAX_INBOX_TASKS = 500;
const MAX_CONTEXT_MAP_ENTRIES = 500;
const AUTH_RATE_WINDOW_MS = 60 * 1000;
const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "100.100.100.200",
  "fd00:ec2::254",
]);
const SETUP_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

// 追蹤各來源 IP 的 401 認證失敗紀錄（ip -> number[] timestamps）
const authFailures = new Map();

// 常駐 ACP Client 實例（供自動即時回覆使用）
const acpClient = new AgyAcpClient();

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
 * 使用 timingSafeEqual 比對兩組 Token 字串。
 */
function safeTokenEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length === 0 || b.length === 0) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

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
  return (
    remoteAddress === "127.0.0.1" ||
    remoteAddress === "::1" ||
    remoteAddress === "::ffff:127.0.0.1"
  );
}

/**
 * 嚴格驗證本機管理控制台的 Host 標頭，防範 DNS Rebinding 攻擊。
 */
function isAllowedLocalHostHeader(req, expectedPort) {
  const rawHost = String(req.headers.host || "").trim().toLowerCase();
  if (!rawHost) return false;
  const match = /^(\[::1\]|127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/.exec(rawHost);
  if (!match) return false;
  if (match[2] !== undefined && expectedPort) {
    const portNum = Number(match[2]);
    if (!Number.isInteger(portNum) || portNum !== expectedPort) return false;
  }
  return true;
}

/**
 * 驗證本機管理 API 的 Origin / Sec-Fetch-Site 標頭，防範跨站 CSRF。
 */
function isAllowedLocalOrigin(req) {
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
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

/**
 * 驗證 Outbound URL 僅允許 http/https，並封鎖常見雲端 Metadata 位址（基礎 SSRF 防護）。
 */
function validateOutboundUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error(`無效的 URL：${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`基於安全考量，僅允許 http:// 或 https:// 協定（收到 ${parsed.protocol}）`);
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (BLOCKED_METADATA_HOSTS.has(hostname)) {
    throw new Error(`基於安全考量，禁止連線至雲端 Metadata 位址：${hostname}`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

/**
 * 寫入敏感設定／紀錄檔，於支援平台限制權限為僅擁有者可讀寫（0o600）。
 */
function writeSensitiveFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    try { fs.chmodSync(filePath, 0o600); } catch {}
  }
}

/**
 * 檢查來源 IP 是否超過 401 認證失敗速率限制。
 */
function getAuthRateLimitMax() {
  const envVal = process.env.AGY_A2A_AUTH_RATE_LIMIT;
  if (envVal !== undefined && envVal !== "") {
    const n = Number(envVal);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return 20;
}

function isAuthRateLimited(remoteIp) {
  const key = remoteIp || "unknown";
  const now = Date.now();
  const limit = getAuthRateLimitMax();
  const list = authFailures.get(key);
  if (!list || list.length === 0) return false;
  const fresh = list.filter((ts) => now - ts < AUTH_RATE_WINDOW_MS);
  if (fresh.length === 0) {
    authFailures.delete(key);
    return false;
  }
  authFailures.set(key, fresh);
  return fresh.length >= limit;
}

function recordAuthFailure(remoteIp) {
  const key = remoteIp || "unknown";
  const now = Date.now();
  const list = (authFailures.get(key) || []).filter((ts) => now - ts < AUTH_RATE_WINDOW_MS);
  list.push(now);
  authFailures.set(key, list);
  if (authFailures.size > 500) {
    for (const [k, timestamps] of authFailures.entries()) {
      const kept = timestamps.filter((ts) => now - ts < AUTH_RATE_WINDOW_MS);
      if (kept.length === 0) authFailures.delete(k);
    }
  }
}

function clearAuthFailures(remoteIp) {
  if (remoteIp) authFailures.delete(remoteIp);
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
 * 讀取並正規化 peers.json 設定檔。
 */
function loadConfig() {
  let parsed = {};
  try {
    const raw = fs.readFileSync(CONFIG_PATH, "utf8");
    parsed = JSON.parse(raw) || {};
  } catch (err) {
    if (!err || err.code !== "ENOENT") {
      throw new Error(`讀取設定檔失敗 (${CONFIG_PATH}): ${err.message}`);
    }
  }

  const inboundRaw = parsed.inbound && typeof parsed.inbound === "object" ? parsed.inbound : {};
  const autoReplyRaw = parsed.autoReply && typeof parsed.autoReply === "object" ? parsed.autoReply : {};
  const envPort = process.env.OPENCLAW_A2A_PORT ? Number(process.env.OPENCLAW_A2A_PORT) : null;
  const envAutoReply = process.env.OPENCLAW_A2A_AUTO_REPLY;
  const configuredPort =
    Number.isInteger(Number(inboundRaw.port)) && Number(inboundRaw.port) > 0
      ? Number(inboundRaw.port)
      : DEFAULT_INBOUND_PORT;

  const autoReplyEnabled =
    envAutoReply === "0"
      ? false
      : envAutoReply === "1"
        ? true
        : autoReplyRaw.enabled !== false;

  return {
    defaultPeer: parsed.defaultPeer || "openclaw",
    sharedTokenEnv: parsed.sharedTokenEnv || DEFAULT_TOKEN_ENV,
    sharedToken: typeof parsed.sharedToken === "string" ? parsed.sharedToken : "",
    inbound: {
      enabled: inboundRaw.enabled !== false,
      host: inboundRaw.host || DEFAULT_INBOUND_HOST,
      port: envPort && Number.isInteger(envPort) && envPort > 0 ? envPort : configuredPort,
      advertisedUrl: typeof inboundRaw.advertisedUrl === "string" ? inboundRaw.advertisedUrl.replace(/\/+$/, "") : "",
      agentName: inboundRaw.agentName || "Antigravity",
      agentDescription:
        inboundRaw.agentDescription || "Google Antigravity Agent (A2A v1.0 Bidirectional Endpoint)",
      blockingWaitMs:
        typeof inboundRaw.blockingWaitMs === "number" && inboundRaw.blockingWaitMs >= 0
          ? inboundRaw.blockingWaitMs
          : DEFAULT_BLOCKING_WAIT_MS,
    },
    autoReply: {
      enabled: autoReplyEnabled,
      engine: autoReplyRaw.engine || "acp",
      agyPath: typeof autoReplyRaw.agyPath === "string" ? autoReplyRaw.agyPath : DEFAULT_AGY_PATH,
      workspace: typeof autoReplyRaw.workspace === "string" ? autoReplyRaw.workspace : DEFAULT_WORKSPACE,
      model: typeof autoReplyRaw.model === "string" ? autoReplyRaw.model : "",
      effort: typeof autoReplyRaw.effort === "string" ? autoReplyRaw.effort : "low",
      mode: typeof autoReplyRaw.mode === "string" ? autoReplyRaw.mode : "auto",
      sandbox: autoReplyRaw.sandbox !== false,
      timeoutSec:
        typeof autoReplyRaw.timeoutSec === "number" && autoReplyRaw.timeoutSec > 0
          ? autoReplyRaw.timeoutSec
          : 120,
      continueContext: autoReplyRaw.continueContext !== false,
    },
    peers: parsed.peers && typeof parsed.peers === "object" ? parsed.peers : {},
  };
}

/**
 * 寫回 peers.json 設定檔。
 */
function saveConfig(config) {
  writeSensitiveFile(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
}

/**
 * 取得目前生效的共用 Token（優先環境變數，其次設定檔 sharedToken）。
 */
function getEffectiveSharedToken(config = loadConfig()) {
  const envName = config.sharedTokenEnv || DEFAULT_TOKEN_ENV;
  if (envName && process.env[envName]) {
    return { token: process.env[envName], source: `env:${envName}`, envName };
  }
  if (config.sharedToken) {
    return { token: config.sharedToken, source: "config:sharedToken", envName };
  }
  return { token: "", source: "none", envName };
}

/**
 * 若尚未設定任何共用 Token，啟動時自動產生 256-bit Token 並寫入 peers.json。
 */
function ensureSharedToken() {
  const config = loadConfig();
  const current = getEffectiveSharedToken(config);
  if (!current.token) {
    config.sharedToken = generateSecureToken();
    saveConfig(config);
    process.stderr.write("[openclaw-a2a] 未偵測到共用 Token，已自動產生並寫入 peers.json\n");
  }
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
 * 產生 OpenClaw 端（.env 與 openclaw.json）設定範本。
 */
function buildOpenClawSnippets(config, includePlainToken = false) {
  const urls = getInboundUrls(config);
  const { token, envName } = getEffectiveSharedToken(config);
  const tokenDisplay = includePlainToken ? token : `<請由 ${urls.setupUrl} 複製>`;

  const envSnippet = `${envName}=${tokenDisplay}`;
  const openclawJson = JSON.stringify(
    {
      channels: {
        a2a: {
          enabled: true,
          peers: {
            antigravity: {
              url: urls.rpcUrl,
              token: `\${${envName}}`,
              outboundToken: `\${${envName}}`,
            },
          },
        },
      },
    },
    null,
    2
  );

  return {
    env: envSnippet,
    openclawJson,
  };
}

/**
 * 讀取持久化收件匣 inbox.json（包含 tasks、outbound 紀錄與 contextId → ACP sessionId 映射）。
 */
function loadInboxStore() {
  try {
    const raw = fs.readFileSync(INBOX_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return {
      tasks: parsed && Array.isArray(parsed.tasks) ? parsed.tasks : [],
      outbound: parsed && Array.isArray(parsed.outbound) ? parsed.outbound : [],
      contextMap:
        parsed && parsed.contextMap && typeof parsed.contextMap === "object"
          ? parsed.contextMap
          : {},
    };
  } catch (err) {
    if (err && err.code === "ENOENT") return { tasks: [], outbound: [], contextMap: {} };
    process.stderr.write(`[openclaw-a2a] 讀取收件匣失敗: ${err.message}\n`);
    return { tasks: [], outbound: [], contextMap: {} };
  }
}

/**
 * 寫回持久化收件匣 inbox.json（完整保留 outbound 與 contextMap）。
 */
function saveInboxStore(store) {
  const allTasks = Array.isArray(store.tasks) ? store.tasks : [];
  let trimmedTasks = allTasks;
  if (allTasks.length > MAX_INBOX_TASKS) {
    const working = allTasks.filter((t) => t && t.state === "TASK_STATE_WORKING");
    const nonWorking = allTasks.filter((t) => !t || t.state !== "TASK_STATE_WORKING");
    const keepCount = Math.max(0, MAX_INBOX_TASKS - working.length);
    trimmedTasks = [...nonWorking.slice(-keepCount), ...working].slice(-MAX_INBOX_TASKS);
  }
  const rawCtx = store.contextMap && typeof store.contextMap === "object" ? store.contextMap : {};
  const ctxEntries = Object.entries(rawCtx);
  const trimmedCtx =
    ctxEntries.length > MAX_CONTEXT_MAP_ENTRIES
      ? Object.fromEntries(ctxEntries.slice(-MAX_CONTEXT_MAP_ENTRIES))
      : rawCtx;

  writeSensitiveFile(
    INBOX_PATH,
    `${JSON.stringify({
      tasks: trimmedTasks,
      outbound: (store.outbound || []).slice(-100),
      contextMap: trimmedCtx,
    }, null, 2)}\n`
  );
}

/**
 * 記錄一筆 Outbound 對話（不含任何 Token 明文），供看板即時顯示。
 */
function recordOutboundEntry(entry) {
  try {
    const store = loadInboxStore();
    store.outbound.push(entry);
    if (store.outbound.length > 100) {
      store.outbound = store.outbound.slice(-100);
    }
    saveInboxStore(store);
  } catch (err) {
    process.stderr.write(`[openclaw-a2a] 寫入 Outbound 紀錄失敗: ${err.message}\n`);
  }
}

/**
 * 相容舊版 helper：僅讀取任務陣列。
 */
function loadInbox() {
  return loadInboxStore().tasks;
}

/**
 * 相容舊版 helper：更新任務陣列並保留既有 contextMap。
 */
function saveInbox(tasks) {
  const store = loadInboxStore();
  store.tasks = tasks;
  saveInboxStore(store);
}

/**
 * 背景執行 `agy acp` 自動即時回覆並更新任務狀態。
 */
async function triggerAutoReply(task) {
  const config = loadConfig();
  if (!config.autoReply || !config.autoReply.enabled) return;

  const storeBefore = loadInboxStore();
  const contextKey = `${task.fromPeer || "unknown"}:${task.contextId}`;
  const persistedSessionId = storeBefore.contextMap[contextKey] || null;
  const shared = getEffectiveSharedToken(config);

  try {
    const res = await acpClient.prompt({
      contextId: contextKey,
      taskId: task.id,
      text: task.text,
      persistedSessionId,
      fromPeer: task.fromPeer || "A2A",
      config: config.autoReply,
    });

    const storeAfter = loadInboxStore();
    const idx = storeAfter.tasks.findIndex((t) => t.id === task.id);
    if (idx === -1) return;

    // 若已被人工回覆或取消，則不覆寫狀態
    if (storeAfter.tasks[idx].state !== "TASK_STATE_WORKING") return;

    if (res.sessionId) {
      storeAfter.contextMap[contextKey] = res.sessionId;
    }
    storeAfter.tasks[idx].state = "TASK_STATE_COMPLETED";
    storeAfter.tasks[idx].replyText = res.text || "（已完成處理，無額外文字輸出）";
    storeAfter.tasks[idx].replyMessageId = `acp-${crypto.randomUUID().slice(0, 12)}`;
    storeAfter.tasks[idx].autoReplied = true;
    storeAfter.tasks[idx].acpSessionId = res.sessionId || null;
    storeAfter.tasks[idx].updatedAt = new Date().toISOString();

    saveInboxStore(storeAfter);
    notifyTaskWaiters(storeAfter.tasks[idx]);
  } catch (err) {
    const storeErr = loadInboxStore();
    const idx = storeErr.tasks.findIndex((t) => t.id === task.id);
    if (idx === -1) return;
    if (storeErr.tasks[idx].state !== "TASK_STATE_WORKING") return;

    const safeMsg = sanitizeError(err, shared.token);
    process.stderr.write(`[openclaw-a2a][auto-reply] 任務 ${task.id} 自動回覆失敗: ${safeMsg}\n`);
    storeErr.tasks[idx].state = "TASK_STATE_FAILED";
    storeErr.tasks[idx].replyText = `自動回覆失敗：${safeMsg}`;
    storeErr.tasks[idx].autoReplied = true;
    storeErr.tasks[idx].updatedAt = new Date().toISOString();

    saveInboxStore(storeErr);
    notifyTaskWaiters(storeErr.tasks[idx]);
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
function toSafePeerSummary(name, peer, defaultPeer, config) {
  const envName = peer.tokenEnv || null;
  const envHasToken = Boolean(envName && process.env[envName]);
  const peerFileHasToken = Boolean(peer.token);
  const shared = getEffectiveSharedToken(config);
  let tokenSource = "none";
  if (envHasToken) tokenSource = `env:${envName}`;
  else if (peerFileHasToken) tokenSource = "config:peer.token";
  else if (shared.token) tokenSource = shared.source;

  return {
    name,
    isDefault: name === defaultPeer,
    url: peer.url || "",
    rpcPath: peer.rpcPath || DEFAULT_RPC_PATH,
    cardPath: peer.cardPath || DEFAULT_CARD_PATH,
    tokenEnv: envName,
    hasToken: tokenSource !== "none",
    tokenSource,
    description: peer.description || "",
  };
}

/**
 * 解析 Outbound 目標連線資訊與 Token。
 * Token 優先序：參數 token > peer.tokenEnv 環境變數 > peer.token > sharedTokenEnv 環境變數 > sharedToken。
 */
function resolveTarget(args = {}) {
  const config = loadConfig();
  const peerName = args.peer || config.defaultPeer || Object.keys(config.peers)[0] || null;
  const peer = peerName && config.peers[peerName] ? config.peers[peerName] : null;

  const baseUrl = args.url || (peer && peer.url) || "";
  if (!baseUrl) {
    throw new Error(
      peerName
        ? `找不到 peer "${peerName}" 的 URL，請先使用 a2a_configure_peer 設定或直接傳入 url 參數。`
        : "尚未設定任何 A2A peer，請先使用 a2a_configure_peer 設定或直接傳入 url 參數。"
    );
  }

  const rpcPath = args.rpc_path || (peer && peer.rpcPath) || DEFAULT_RPC_PATH;
  const cardPath = args.card_path || (peer && peer.cardPath) || DEFAULT_CARD_PATH;
  const timeoutMs =
    typeof args.timeout_ms === "number" && args.timeout_ms > 0
      ? args.timeout_ms
      : DEFAULT_TIMEOUT_MS;

  const shared = getEffectiveSharedToken(config);
  let token = null;
  if (typeof args.token === "string" && args.token.length > 0) {
    token = args.token;
  } else if (peer && peer.tokenEnv && process.env[peer.tokenEnv]) {
    token = process.env[peer.tokenEnv];
  } else if (peer && typeof peer.token === "string" && peer.token.length > 0) {
    token = peer.token;
  } else if (shared.token) {
    token = shared.token;
  }

  const validatedBaseUrl = validateOutboundUrl(baseUrl);

  return {
    peerName: peer ? peerName : args.peer || null,
    baseUrl: validatedBaseUrl,
    rpcPath: rpcPath.startsWith("/") ? rpcPath : `/${rpcPath}`,
    cardPath: cardPath.startsWith("/") ? cardPath : `/${cardPath}`,
    token,
    timeoutMs,
  };
}

// ---------- Outbound A2A JSON-RPC 工具邏輯 ----------

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`請求逾時（${timeoutMs} ms）：${url}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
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

  const resp = await fetchWithTimeout(
    endpoint,
    { method: "POST", headers, body: JSON.stringify(payload), redirect: "manual" },
    target.timeoutMs
  );

  if (resp.status >= 300 && resp.status < 400) {
    throw new Error(`基於安全考量，拒絕跟隨遠端重導向 HTTP ${resp.status} (${endpoint})`);
  }

  const rawText = await resp.text();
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
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error("Request body 過大（超過 2MB）"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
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
  const shared = getEffectiveSharedToken(config);
  const urls = getInboundUrls(config);
  const defaultPeerName = config.defaultPeer || "openclaw";
  const peer = config.peers[defaultPeerName] || {};
  const port = serverState.listening && serverState.listenPort ? serverState.listenPort : config.inbound.port;

  // 彙整本機所有可用 IPv4 位址（Tailscale / 區網）
  const localAddresses = detectAllLanIps().map((item) => ({
    interface: item.interface,
    address: item.address,
    rpcUrl: `http://${item.address}:${port}${DEFAULT_RPC_PATH}`,
    agentCardUrl: `http://${item.address}:${port}${DEFAULT_CARD_PATH}`,
    healthUrl: `http://${item.address}:${port}/health`,
  }));

  // 完整 Peer 清單（僅透過 loopback API 回傳供本機管理控制台編輯）
  const peers = Object.entries(config.peers || {}).map(([name, p]) => {
    const usesShared =
      !p.token && (!p.tokenEnv || p.tokenEnv === config.sharedTokenEnv);
    return {
      name,
      isDefault: name === defaultPeerName,
      url: p.url || "",
      rpcPath: p.rpcPath || DEFAULT_RPC_PATH,
      cardPath: p.cardPath || DEFAULT_CARD_PATH,
      tokenEnv: p.tokenEnv || "",
      token: typeof p.token === "string" ? p.token : "",
      useSharedToken: usesShared,
      description: p.description || "",
    };
  });

  return {
    configPath: CONFIG_PATH,
    defaultPeer: defaultPeerName,
    sharedToken: shared.token,
    sharedTokenEnv: shared.envName,
    tokenSource: shared.source,
    inbound: config.inbound,
    autoReply: {
      ...config.autoReply,
      acpRunning: acpClient.isRunning(),
      activeJobs: acpClient.getActiveJobsCount(),
    },
    peer: {
      name: defaultPeerName,
      url: peer.url || "",
      rpcPath: peer.rpcPath || DEFAULT_RPC_PATH,
      cardPath: peer.cardPath || DEFAULT_CARD_PATH,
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
 * 驗證 Inbound Bearer Token，支援多 Peer 獨立專屬 Token 與全域共用 Token。
 * 回傳 { ok: boolean, peerName: string | null }。
 */
function authenticateInboundToken(suppliedToken, config) {
  if (!suppliedToken) {
    return { ok: false, peerName: null };
  }

  // 1. 優先比對各 peer 獨立的專屬 Token（環境變數或 peer.token，且非 sharedTokenEnv）
  for (const [peerName, peer] of Object.entries(config.peers || {})) {
    if (!peer || typeof peer !== "object") continue;
    const isIndependentEnv = Boolean(peer.tokenEnv && peer.tokenEnv !== config.sharedTokenEnv);
    const envToken = isIndependentEnv && process.env[peer.tokenEnv] ? process.env[peer.tokenEnv] : "";
    const fileToken = typeof peer.token === "string" && peer.token.length > 0 ? peer.token : "";

    if (envToken && safeTokenEquals(suppliedToken, envToken)) {
      return { ok: true, peerName };
    }
    if (fileToken && safeTokenEquals(suppliedToken, fileToken)) {
      return { ok: true, peerName };
    }
  }

  // 2. 比對全域共用 Token（如 openclaw 共用 Token）
  const shared = getEffectiveSharedToken(config);
  if (shared.token && safeTokenEquals(suppliedToken, shared.token)) {
    return { ok: true, peerName: config.defaultPeer || "shared" };
  }

  return { ok: false, peerName: null };
}

/**
 * 處理 Inbound A2A JSON-RPC 請求。
 */
async function handleInboundRpc(req, res) {
  const remoteIp = req.socket.remoteAddress || "unknown";
  if (isAuthRateLimited(remoteIp)) {
    sendJson(
      res,
      429,
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32029, message: "Too Many Requests: 認證失敗次數過多，請稍後再試" },
      },
      { "Retry-After": "60" }
    );
    return;
  }

  const config = loadConfig();
  const authHeader = req.headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const suppliedToken = match ? match[1].trim() : "";

  const auth = authenticateInboundToken(suppliedToken, config);
  if (!auth.ok) {
    recordAuthFailure(remoteIp);
    sendJson(res, 401, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32001, message: "Unauthorized: Bearer token 無效或缺失" },
    });
    return;
  }
  clearAuthFailures(remoteIp);

  let rpc;
  try {
    const raw = await readRequestBody(req);
    rpc = JSON.parse(raw);
  } catch (err) {
    sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: `Parse error: ${err.message}` },
    });
    return;
  }

  const { id, method, params = {} } = rpc || {};

  if (method === "SendMessage" || method === "message/send") {
    const message = params.message || {};
    const text = extractTextFromParts(message.parts).join("\n").trim();
    if (!text) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "params.message.parts 必須包含至少一段文字內容" },
      });
      return;
    }

    const existingTasks = loadInbox();
    if (message.taskId && existingTasks.some((t) => t.id === message.taskId)) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `任務 ID 已存在：${message.taskId}` },
      });
      return;
    }

    const now = new Date().toISOString();
    const task = {
      id: message.taskId || `task-${crypto.randomUUID().slice(0, 12)}`,
      contextId: message.contextId || `ctx-${crypto.randomUUID().slice(0, 12)}`,
      state: "TASK_STATE_WORKING",
      text,
      replyText: null,
      createdAt: now,
      updatedAt: now,
      source: req.socket.remoteAddress || "unknown",
      fromPeer: auth.peerName,
    };

    existingTasks.push(task);
    saveInbox(existingTasks);
    notifyNewTaskWaiters();

    // 若啟用 ACP 自動即時回覆，背景立即觸發處理
    if (config.autoReply && config.autoReply.enabled) {
      triggerAutoReply(task).catch(() => {});
    }

    const cfg = params.configuration || {};
    const returnImmediately =
      cfg.returnImmediately === true || cfg.blocking === false;

    if (!returnImmediately && config.inbound.blockingWaitMs > 0) {
      const finished = await waitForTaskCompletion(task.id, config.inbound.blockingWaitMs);
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: toA2ATaskObject(finished || task),
      });
      return;
    }

    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: toA2ATaskObject(task),
    });
    return;
  }

  if (method === "GetTask" || method === "tasks/get") {
    const taskId = params.id;
    const tasks = loadInbox();
    const found = tasks.find((t) => t.id === taskId);
    if (!found || (found.fromPeer && found.fromPeer !== auth.peerName)) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32004, message: `找不到任務：${taskId}` },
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
    const tasks = loadInbox();
    const idx = tasks.findIndex((t) => t.id === taskId);
    if (idx === -1 || (tasks[idx].fromPeer && tasks[idx].fromPeer !== auth.peerName)) {
      sendJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32004, message: `找不到任務：${taskId}` },
      });
      return;
    }
    tasks[idx].state = "TASK_STATE_CANCELED";
    tasks[idx].updatedAt = new Date().toISOString();
    saveInbox(tasks);
    acpClient.cancelTask(taskId);
    notifyTaskWaiters(tasks[idx]);

    sendJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: toA2ATaskObject(tasks[idx]),
    });
    return;
  }

  sendJson(res, 200, {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `不支援的 A2A 方法：${method}` },
  });
}

/**
 * 處理 Inbound HTTP 路由。
 */
async function handleHttpRequest(req, res) {
  const urlObj = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = urlObj.pathname;
  const effectivePort = serverState.listening && serverState.listenPort ? serverState.listenPort : null;

  // 本機瀏覽器開啟根路徑時，自動導向 /setup 管理控制台（同步驗證 Host 防 DNS Rebinding）
  if (
    req.method === "GET" &&
    pathname === "/" &&
    isLoopbackAddress(req.socket.remoteAddress) &&
    isAllowedLocalHostHeader(req, effectivePort)
  ) {
    res.writeHead(302, {
      Location: "/setup",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    });
    res.end();
    return;
  }

  // 公開端點：健康檢查
  if (req.method === "GET" && pathname === "/health") {
    const config = loadConfig();
    const urls = getInboundUrls(config);
    const pendingCount = loadInbox().filter((t) => t.state === "TASK_STATE_WORKING").length;
    sendJson(res, 200, {
      ok: true,
      name: "antigravity-a2a",
      version: "1.4.0",
      port: urls.port,
      advertisedUrl: urls.advertisedUrl,
      pendingTasks: pendingCount,
      autoReplyEnabled: Boolean(config.autoReply && config.autoReply.enabled),
      acpRunning: acpClient.isRunning(),
    });
    return;
  }

  // 公開端點：Agent Card（v1.0 與 legacy v0.3 路徑）
  if (
    req.method === "GET" &&
    (pathname === DEFAULT_CARD_PATH || pathname === LEGACY_CARD_PATH)
  ) {
    const config = loadConfig();
    const urls = getInboundUrls(config);
    sendJson(res, 200, {
      name: config.inbound.agentName,
      description: config.inbound.agentDescription,
      url: urls.rpcUrl,
      version: "1.4.0",
      capabilities: {
        streaming: false,
        pushNotifications: false,
      },
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
        },
      },
      security: [{ bearerAuth: [] }],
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
    await handleInboundRpc(req, res);
    return;
  }

  // 本機設定頁與管理 API（僅限 loopback IP 存取）
  const isLocalApiPath =
    pathname === "/setup" ||
    pathname === "/api/setup" ||
    pathname === "/api/generate-token" ||
    pathname === "/api/generate-peer-token" ||
    pathname === "/api/inbox" ||
    pathname === "/api/peers" ||
    pathname.startsWith("/api/peers/");

  if (isLocalApiPath) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendJson(res, 403, { error: "Forbidden: 設定介面僅限本機（127.0.0.1 / ::1）存取" });
      return;
    }
    if (!isAllowedLocalHostHeader(req, effectivePort)) {
      sendJson(res, 403, { error: "Forbidden: 不允許的 Host 標頭（DNS Rebinding 防護）" });
      return;
    }

    if (req.method === "GET" && pathname === "/setup") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": SETUP_CSP,
      });
      res.end(renderSetupHtml(SETUP_CSRF_TOKEN));
      return;
    }

    // 所有 /api/* 端點強制驗證 Origin / Sec-Fetch-Site 與隨機 CSRF Token
    if (!isAllowedLocalOrigin(req)) {
      sendJson(res, 403, { error: "Forbidden: 不允許的跨站 Origin 請求" });
      return;
    }
    const providedCsrf = String(req.headers["x-agy-setup-token"] || "");
    if (!safeTokenEquals(providedCsrf, SETUP_CSRF_TOKEN)) {
      sendJson(res, 403, { error: "Forbidden: 缺少或無效的 X-AGY-Setup-Token（CSRF 防護）" });
      return;
    }

    if (req.method === "POST" && (pathname === "/api/setup" || pathname === "/api/peers")) {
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

    if (req.method === "POST" && pathname === "/api/generate-token") {
      const config = loadConfig();
      config.sharedToken = generateSecureToken();
      // 僅清空使用共用 Token 的 peer，保留獨立專屬 Token（如 hermes）
      for (const [name, p] of Object.entries(config.peers || {})) {
        if (!p || typeof p !== "object") continue;
        const usesShared =
          name === config.defaultPeer ||
          !p.tokenEnv ||
          p.tokenEnv === config.sharedTokenEnv;
        if (usesShared) {
          p.token = "";
        }
      }
      saveConfig(config);
      sendJson(res, 200, buildSetupApiPayload());
      return;
    }

    if (req.method === "POST" && pathname === "/api/generate-peer-token") {
      sendJson(res, 200, { token: generateSecureToken() });
      return;
    }

    // 新增或更新指定 Peer
    if (req.method === "POST" && pathname === "/api/peers") {
      let body;
      try {
        body = JSON.parse(await readRequestBody(req));
      } catch (err) {
        sendJson(res, 400, { error: `JSON 格式錯誤：${err.message}` });
        return;
      }

      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name || !/^[a-zA-Z0-9._-]+$/.test(name)) {
        sendJson(res, 400, { error: "Peer 名稱不可為空，且僅限英數、點、底線與連字號" });
        return;
      }
      const url = typeof body.url === "string" ? body.url.trim().replace(/\/+$/, "") : "";
      if (!url) {
        sendJson(res, 400, { error: "Peer URL 為必填" });
        return;
      }
      let safeUrl;
      try {
        safeUrl = validateOutboundUrl(url);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        return;
      }

      const config = loadConfig();
      const existing = config.peers[name] ? { ...config.peers[name] } : {};
      existing.url = safeUrl;
      const rpcPathRaw = typeof body.rpcPath === "string" ? body.rpcPath.trim() : "";
      existing.rpcPath = rpcPathRaw ? (rpcPathRaw.startsWith("/") ? rpcPathRaw : `/${rpcPathRaw}`) : DEFAULT_RPC_PATH;
      const cardPathRaw = typeof body.cardPath === "string" ? body.cardPath.trim() : "";
      existing.cardPath = cardPathRaw ? (cardPathRaw.startsWith("/") ? cardPathRaw : `/${cardPathRaw}`) : DEFAULT_CARD_PATH;
      existing.description = typeof body.description === "string" ? body.description.trim() : (existing.description || "");

      const useShared = body.useSharedToken === true;
      if (useShared) {
        existing.token = "";
        existing.tokenEnv = config.sharedTokenEnv || DEFAULT_TOKEN_ENV;
      } else {
        existing.tokenEnv =
          typeof body.tokenEnv === "string" && body.tokenEnv.trim()
            ? body.tokenEnv.trim()
            : (existing.tokenEnv || `${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_A2A_TOKEN`);
        if (body.generateToken === true) {
          existing.token = generateSecureToken();
        } else if (typeof body.token === "string") {
          existing.token = body.token.trim();
        }
      }

      config.peers[name] = existing;
      if (body.setDefault === true || !config.defaultPeer) {
        config.defaultPeer = name;
      }
      saveConfig(config);
      sendJson(res, 200, buildSetupApiPayload());
      return;
    }

    // 測試指定 Peer 連通性（Agent Card 探索）
    const testMatch = /^\/api\/peers\/([^/]+)\/test$/.exec(pathname);
    if (req.method === "POST" && testMatch) {
      const peerName = decodeURIComponent(testMatch[1]);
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
      const peerName = decodeURIComponent(deleteMatch[1]);
      const config = loadConfig();
      if (!config.peers[peerName]) {
        sendJson(res, 404, { error: `找不到 Peer：${peerName}` });
        return;
      }
      delete config.peers[peerName];
      if (config.defaultPeer === peerName) {
        config.defaultPeer = Object.keys(config.peers)[0] || "";
      }
      saveConfig(config);
      sendJson(res, 200, buildSetupApiPayload());
      return;
    }

    if (req.method === "POST" && pathname === "/api/setup") {
      let body;
      try {
        body = JSON.parse(await readRequestBody(req));
      } catch (err) {
        sendJson(res, 400, { error: `JSON 格式錯誤：${err.message}` });
        return;
      }

      const config = loadConfig();
      if (typeof body.sharedToken === "string" && body.sharedToken.trim().length > 0) {
        config.sharedToken = body.sharedToken.trim();
      }
      if (typeof body.agentName === "string" && body.agentName.trim().length > 0) {
        config.inbound.agentName = body.agentName.trim();
      }
      if (typeof body.inboundHost === "string" && body.inboundHost.trim().length > 0) {
        config.inbound.host = body.inboundHost.trim();
      }
      if (body.inboundPort !== undefined && body.inboundPort !== "") {
        const portNum = Number(body.inboundPort);
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
          sendJson(res, 400, { error: "inboundPort 必須為 1～65535 的整數" });
          return;
        }
        config.inbound.port = portNum;
      }
      if (typeof body.advertisedUrl === "string") {
        config.inbound.advertisedUrl = body.advertisedUrl.trim().replace(/\/+$/, "");
      }
      if (body.blockingWaitMs !== undefined && body.blockingWaitMs !== "") {
        const waitNum = Number(body.blockingWaitMs);
        if (!Number.isFinite(waitNum) || waitNum < 0) {
          sendJson(res, 400, { error: "blockingWaitMs 必須為大於等於 0 的數字" });
          return;
        }
        config.inbound.blockingWaitMs = Math.round(waitNum);
      }

      // 更新 agy ACP 自動回覆設定（禁止透過 Web API 修改 agyPath 以防 RCE）
      if (body.autoReply && typeof body.autoReply === "object") {
        const ar = body.autoReply;
        if (typeof ar.agyPath === "string") {
          const requestedPath = ar.agyPath.trim();
          const currentPath = String(config.autoReply.agyPath || "").trim();
          if (requestedPath !== currentPath) {
            sendJson(res, 403, {
              error: "基於安全考量，agyPath 不可透過 Web API 修改，請手動編輯本機 peers.json",
            });
            return;
          }
        }
        if (typeof ar.enabled === "boolean") config.autoReply.enabled = ar.enabled;
        if (typeof ar.workspace === "string") config.autoReply.workspace = ar.workspace.trim();
        if (typeof ar.model === "string") config.autoReply.model = ar.model.trim();
        if (typeof ar.effort === "string") config.autoReply.effort = ar.effort.trim();
        if (typeof ar.mode === "string") config.autoReply.mode = ar.mode.trim();
        if (typeof ar.sandbox === "boolean") config.autoReply.sandbox = ar.sandbox;
        if (typeof ar.continueContext === "boolean") {
          config.autoReply.continueContext = ar.continueContext;
        }
        if (ar.timeoutSec !== undefined && ar.timeoutSec !== "") {
          const sec = Number(ar.timeoutSec);
          if (Number.isFinite(sec) && sec > 0) config.autoReply.timeoutSec = Math.round(sec);
        }
      }

      // 向後相容：僅當請求明確帶有 peerUrl 時才更新 defaultPeer
      if (typeof body.peerUrl === "string" && body.peerUrl.trim().length > 0) {
        let safePeerUrl;
        try {
          safePeerUrl = validateOutboundUrl(body.peerUrl);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
          return;
        }
        const peerName = config.defaultPeer || "openclaw";
        const peer = config.peers[peerName] ? { ...config.peers[peerName] } : {};
        peer.url = safePeerUrl;
        if (typeof body.peerRpcPath === "string" && body.peerRpcPath.trim().length > 0) {
          const p = body.peerRpcPath.trim();
          peer.rpcPath = p.startsWith("/") ? p : `/${p}`;
        }
        if (typeof body.peerCardPath === "string" && body.peerCardPath.trim().length > 0) {
          const p = body.peerCardPath.trim();
          peer.cardPath = p.startsWith("/") ? p : `/${p}`;
        }
        peer.token = "";
        peer.tokenEnv = config.sharedTokenEnv || DEFAULT_TOKEN_ENV;
        config.peers[peerName] = peer;
      }

      saveConfig(config);
      sendJson(res, 200, buildSetupApiPayload());
      return;
    }
  }

  sendJson(res, 404, { error: `Not Found: ${pathname}` });
}

/**
 * 啟動內建 Inbound HTTP Server。若遇到 EADDRINUSE 則優雅降級為共用檔案模式。
 */
function startInboundServer() {
  // 由 agy acp 子程序載入的 MCP 外掛不可重複監聽 Inbound Port，避免遞迴衝突
  if (process.env.OPENCLAW_A2A_INBOUND_DISABLED === "1") {
    return Promise.resolve();
  }
  ensureSharedToken();
  const config = loadConfig();
  if (!config.inbound.enabled) {
    return Promise.resolve();
  }

  const host = config.inbound.host || DEFAULT_INBOUND_HOST;
  const port = config.inbound.port || DEFAULT_INBOUND_PORT;

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      handleHttpRequest(req, res).catch((err) => {
        process.stderr.write(`[openclaw-a2a] HTTP 處理錯誤: ${err.message}\n`);
        if (!res.headersSent) {
          sendJson(res, 500, { error: "Internal Server Error" });
        }
      });
    });

    server.headersTimeout = 15000;
    server.keepAliveTimeout = 30000;
    server.requestTimeout = 330000;

    server.on("error", (err) => {
      if (err && err.code === "EADDRINUSE") {
        serverState.listening = false;
        serverState.eaddrinuse = true;
        serverState.listenHost = host;
        serverState.listenPort = port;
        serverState.lastError = `Port ${port} 已被另一實例佔用，改以共用 inbox.json/peers.json 模式運作`;
        process.stderr.write(`[openclaw-a2a] ${serverState.lastError}\n`);
      } else {
        serverState.listening = false;
        serverState.lastError = err.message;
        process.stderr.write(`[openclaw-a2a] Inbound Server 啟動失敗: ${err.message}\n`);
      }
      resolve();
    });

    server.listen(port, host, () => {
      const addr = server.address();
      serverState.listening = true;
      serverState.eaddrinuse = false;
      serverState.listenHost = host;
      serverState.listenPort = addr && typeof addr === "object" ? addr.port : port;
      serverState.httpServer = server;
      serverState.lastError = null;
      process.stderr.write(
        `[openclaw-a2a] Inbound Server 已啟動於 http://${host}:${serverState.listenPort}（設定頁：http://127.0.0.1:${serverState.listenPort}/setup）\n`
      );
      resolve();
    });
  });
}

// ---------- MCP 工具實作（11 個工具） ----------

async function handleListPeers() {
  const config = loadConfig();
  const shared = getEffectiveSharedToken(config);
  const urls = getInboundUrls(config);
  const peers = Object.entries(config.peers).map(([name, peer]) =>
    toSafePeerSummary(name, peer, config.defaultPeer, config)
  );
  return {
    configPath: CONFIG_PATH,
    defaultPeer: config.defaultPeer,
    hasSharedToken: Boolean(shared.token),
    sharedTokenEnv: shared.envName,
    sharedTokenSource: shared.source,
    inboundPort: urls.port,
    setupUrl: urls.setupUrl,
    peers,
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
    try {
      const resp = await fetchWithTimeout(url, { method: "GET", headers }, target.timeoutMs);
      if (resp.status === 404 && candidatePath !== candidates[candidates.length - 1]) {
        continue;
      }
      const rawText = await resp.text();
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} (${url}): ${rawText.slice(0, 500)}`);
      }
      const card = JSON.parse(rawText);
      const skills = Array.isArray(card.skills)
        ? card.skills.map((s) => ({
            id: s.id || null,
            name: s.name || null,
            description: s.description || "",
            tags: Array.isArray(s.tags) ? s.tags : [],
          }))
        : [];

      return {
        peer: target.peerName,
        cardUrl: url,
        summary: {
          name: card.name || null,
          description: card.description || "",
          url: card.url || null,
          version: card.version || null,
          skills,
        },
        agentCard: card,
      };
    } catch (err) {
      lastError = err;
    }
  }

  throw new Error(
    `探索 Agent Card 失敗（已嘗試 ${candidates.join(", ")}）：${sanitizeError(lastError, target.token)}`
  );
}

async function handleSendMessage(args) {
  if (!args || typeof args.text !== "string" || args.text.trim().length === 0) {
    throw new Error("參數 text 為必填，且不可為空字串。");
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

    recordOutboundEntry({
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

    return {
      peer: target.peerName,
      endpoint: res.endpoint,
      protocol: res.protocolUsed,
      method: res.methodUsed,
      taskId: parsed.taskId,
      contextId: parsed.contextId,
      state: parsed.state,
      text: parsed.text,
      texts: parsed.texts,
      raw: parsed.raw,
    };
  } catch (err) {
    const safeErr = sanitizeError(err, target.token);
    recordOutboundEntry({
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
    return {
      peer: target.peerName,
      endpoint: res.endpoint,
      protocol: res.protocolUsed,
      method: res.methodUsed,
      taskId: parsed.taskId || args.task_id,
      contextId: parsed.contextId,
      state: parsed.state,
      text: parsed.text,
      texts: parsed.texts,
      raw: parsed.raw,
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
      raw: parsed.raw,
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
  const config = loadConfig();
  const existing = config.peers[peerName] ? { ...config.peers[peerName] } : {};

  if (typeof args.url === "string" && args.url.trim().length > 0) {
    existing.url = validateOutboundUrl(args.url);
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
  if (typeof args.token_env === "string") {
    existing.tokenEnv = args.token_env.trim();
  }
  if (typeof args.token === "string") {
    if (args.sync_shared_token !== false) {
      config.sharedToken = args.token.trim();
      existing.token = "";
    } else {
      existing.token = args.token.trim();
    }
  }
  if (typeof args.description === "string") {
    existing.description = args.description;
  }

  // 允許同步更新本機 Inbound 設定（例如 Port、Host、Advertised URL）
  if (args.inbound_port !== undefined) {
    const portNum = Number(args.inbound_port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error("inbound_port 必須為 1～65535 的整數。");
    }
    config.inbound.port = portNum;
  }
  if (typeof args.inbound_host === "string" && args.inbound_host.trim().length > 0) {
    config.inbound.host = args.inbound_host.trim();
  }
  if (typeof args.advertised_url === "string") {
    config.inbound.advertisedUrl = args.advertised_url.trim().replace(/\/+$/, "");
  }
  if (args.blocking_wait_ms !== undefined) {
    const waitNum = Number(args.blocking_wait_ms);
    if (Number.isFinite(waitNum) && waitNum >= 0) {
      config.inbound.blockingWaitMs = Math.round(waitNum);
    }
  }
  if (typeof args.auto_reply_enabled === "boolean") {
    config.autoReply.enabled = args.auto_reply_enabled;
  }
  if (typeof args.auto_reply_effort === "string") {
    config.autoReply.effort = args.auto_reply_effort.trim();
  }
  if (typeof args.auto_reply_model === "string") {
    config.autoReply.model = args.auto_reply_model.trim();
  }
  if (typeof args.auto_reply_mode === "string") {
    config.autoReply.mode = args.auto_reply_mode.trim();
  }
  if (typeof args.auto_reply_sandbox === "boolean") {
    config.autoReply.sandbox = args.auto_reply_sandbox;
  }
  if (typeof args.auto_reply_workspace === "string") {
    config.autoReply.workspace = args.auto_reply_workspace.trim();
  }
  if (args.auto_reply_timeout_sec !== undefined) {
    const sec = Number(args.auto_reply_timeout_sec);
    if (Number.isFinite(sec) && sec > 0) config.autoReply.timeoutSec = Math.round(sec);
  }
  if (typeof args.auto_reply_continue_context === "boolean") {
    config.autoReply.continueContext = args.auto_reply_continue_context;
  }

  if (!existing.url) {
    throw new Error(`peer "${peerName}" 缺少 url，新增 peer 時請提供 url 參數。`);
  }

  config.peers[peerName] = existing;
  if (args.set_default || !config.defaultPeer) {
    config.defaultPeer = peerName;
  }

  saveConfig(config);

  const summary = toSafePeerSummary(peerName, existing, config.defaultPeer, config);
  const shared = getEffectiveSharedToken(config);
  const urls = getInboundUrls(config);
  return {
    saved: true,
    configPath: CONFIG_PATH,
    peer: {
      ...summary,
      tokenMasked: maskToken(existing.token || shared.token),
    },
    inbound: {
      host: config.inbound.host,
      port: config.inbound.port,
      advertisedUrl: urls.advertisedUrl,
      setupUrl: urls.setupUrl,
    },
  };
}

async function handleGenerateToken() {
  const config = loadConfig();
  const newToken = generateSecureToken();
  config.sharedToken = newToken;

  // 僅清空使用共用 Token 的 peer，保留擁有獨立 tokenEnv 的專屬 peer（例如 hermes）
  for (const name of Object.keys(config.peers)) {
    const peer = config.peers[name];
    if (peer && typeof peer === "object") {
      const usesShared =
        name === config.defaultPeer ||
        !peer.tokenEnv ||
        peer.tokenEnv === config.sharedTokenEnv;
      if (usesShared) {
        peer.token = "";
      }
    }
  }

  saveConfig(config);

  const urls = getInboundUrls(config);
  return {
    generated: true,
    tokenMasked: maskToken(newToken),
    tokenSource: "config:sharedToken",
    configPath: CONFIG_PATH,
    setupUrl: urls.setupUrl,
    note: "新 Token 已同步套用至本機 Inbound 與 Outbound。基於安全規範，此處不輸出明文，請開啟 setupUrl 查看與複製。",
    snippets: buildOpenClawSnippets(config, false),
  };
}

async function handleServerStatus() {
  const config = loadConfig();
  const urls = getInboundUrls(config);
  const shared = getEffectiveSharedToken(config);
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
    hasSharedToken: Boolean(shared.token),
    sharedTokenEnv: shared.envName,
    sharedTokenSource: shared.source,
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
  return {
    filter: statusFilter,
    count: sliced.length,
    tasks: sliced,
  };
}

async function handleInboxWait(args = {}) {
  const timeoutMs =
    typeof args.timeout_ms === "number" && args.timeout_ms >= 0
      ? Math.min(args.timeout_ms, 60000)
      : DEFAULT_BLOCKING_WAIT_MS;

  const findWorking = () => loadInbox().filter((t) => t.state === "TASK_STATE_WORKING");
  let working = findWorking();
  if (working.length > 0 || timeoutMs === 0) {
    return { timedOut: working.length === 0, count: working.length, tasks: working };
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
    const poll = setInterval(() => {
      if (findWorking().length > 0) finish();
    }, 250);
    const timer = setTimeout(finish, timeoutMs);
  });

  working = findWorking();
  return { timedOut: working.length === 0, count: working.length, tasks: working };
}

async function handleInboxReply(args = {}) {
  if (!args || typeof args.task_id !== "string" || !args.task_id.trim()) {
    throw new Error("參數 task_id 為必填。");
  }
  if (typeof args.text !== "string") {
    throw new Error("參數 text 為必填。");
  }

  const tasks = loadInbox();
  const idx = tasks.findIndex((t) => t.id === args.task_id.trim());
  if (idx === -1) {
    throw new Error(`找不到收件匣任務：${args.task_id}`);
  }

  const state = args.state === "failed" ? "TASK_STATE_FAILED" : "TASK_STATE_COMPLETED";
  tasks[idx].state = state;
  tasks[idx].replyText = args.text;
  tasks[idx].replyMessageId = `reply-${crypto.randomUUID().slice(0, 12)}`;
  tasks[idx].updatedAt = new Date().toISOString();

  saveInbox(tasks);
  notifyTaskWaiters(tasks[idx]);

  return {
    replied: true,
    taskId: tasks[idx].id,
    contextId: tasks[idx].contextId,
    state: tasks[idx].state,
    replyText: tasks[idx].replyText,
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

  const peers = Object.entries(config.peers || {}).map(([name, p]) => {
    const usesShared = !p.token && (!p.tokenEnv || p.tokenEnv === config.sharedTokenEnv);
    return {
      name,
      isDefault: name === config.defaultPeer,
      url: p.url || "",
      rpcPath: p.rpcPath || DEFAULT_RPC_PATH,
      cardPath: p.cardPath || DEFAULT_CARD_PATH,
      tokenMode: usesShared ? "shared" : "independent",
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
    version: "1.4.0",
    generatedAt: new Date().toISOString(),
    setupUrl: urls.setupUrl,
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
  const summary =
    `Antigravity A2A 看板已開啟（Port ${snapshot.server.listenPort}，${snapshot.stats.peerCount} 個 Peers，收件 ${snapshot.stats.inboundTotal} 筆 / 待處理 ${snapshot.stats.pendingInbound} 筆，已發送 ${snapshot.stats.outboundTotal} 筆）。`;
  return makeAppResult(summary, snapshot);
}

async function handleAppState() {
  const snapshot = buildDashboardSnapshot();
  return makeAppResult(`ok (${snapshot.generatedAt})`, snapshot);
}

async function handleAppPingPeer(args = {}) {
  const peer = typeof args.peer === "string" ? args.peer.trim() : "";
  if (!peer) {
    return makeAppResult("缺少 peer 參數", { ok: false, error: "缺少 peer 參數" }, true);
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
    return makeAppResult(`${peer} 連線正常（${latencyMs}ms）`, data);
  } catch (err) {
    const latencyMs = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    return makeAppResult(`${peer} 無法連線：${msg}`, { ok: false, peer, latencyMs, error: msg });
  }
}

async function handleAppSend(args = {}) {
  try {
    const sendResult = await handleSendMessage(args);
    const snapshot = buildDashboardSnapshot();
    const safeSend = {
      peer: sendResult.peer,
      taskId: sendResult.taskId,
      contextId: sendResult.contextId,
      state: sendResult.state,
      text: sendResult.text,
    };
    return makeAppResult(`已發送給 ${sendResult.peer}：${sendResult.text || "（完成）"}`, {
      sendResult: safeSend,
      snapshot,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return makeAppResult(msg, { error: msg, snapshot: buildDashboardSnapshot() }, true);
  }
}

async function handleAppReply(args = {}) {
  try {
    const replyResult = await handleInboxReply(args);
    const snapshot = buildDashboardSnapshot();
    return makeAppResult(`已回覆任務 ${replyResult.taskId}`, { replyResult, snapshot });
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
    description: "列出目前已設定的 A2A peers、共用 Token 狀態與本機 Port/設定頁資訊（不含 Token 明文）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "a2a_discover",
    description:
      "探索遠端 A2A 代理的 Agent Card（/.well-known/agent-card.json，404 時 fallback /.well-known/agent.json）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "peers.json 中的 peer 名稱（省略則使用預設 peer）。" },
        url: { type: "string", description: "直接指定遠端基底 URL。" },
        card_path: { type: "string", description: "自訂 Agent Card 路徑。" },
        timeout_ms: { type: "number", description: "逾時毫秒數（預設 30000）。" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "a2a_send_message",
    description:
      "透過 A2A v1.0 SendMessage 發送任務給 OpenClaw（遠端回 -32601 時自動 fallback 至 v0.3 message/send）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "目標 peer 名稱。" },
        text: { type: "string", description: "要傳送的任務內容。" },
        context_id: { type: "string", description: "選填：對話脈絡 ID。" },
        task_id: { type: "string", description: "選填：既有任務 ID。" },
        return_immediately: { type: "boolean", description: "若為 true 則非同步立即回傳 taskId。" },
        timeout_ms: { type: "number", description: "逾時毫秒數。" },
        url: { type: "string", description: "覆寫遠端基底 URL。" },
        rpc_path: { type: "string", description: "覆寫 JSON-RPC 路徑。" },
        token: { type: "string", description: "暫時覆寫 Bearer Token（不寫入設定檔）。" },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_get_task",
    description: "查詢遠端 A2A 任務狀態與產出內容（GetTask，fallback tasks/get）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "目標 peer 名稱。" },
        task_id: { type: "string", description: "任務 ID。" },
        history_length: { type: "number", description: "帶回歷史訊息筆數上限。" },
        timeout_ms: { type: "number", description: "逾時毫秒數。" },
        url: { type: "string", description: "覆寫遠端基底 URL。" },
        rpc_path: { type: "string", description: "覆寫 JSON-RPC 路徑。" },
        token: { type: "string", description: "暫時覆寫 Bearer Token。" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_cancel_task",
    description: "取消遠端執行中的 A2A 任務（CancelTask，fallback tasks/cancel）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "目標 peer 名稱。" },
        task_id: { type: "string", description: "任務 ID。" },
        timeout_ms: { type: "number", description: "逾時毫秒數。" },
        url: { type: "string", description: "覆寫遠端基底 URL。" },
        rpc_path: { type: "string", description: "覆寫 JSON-RPC 路徑。" },
        token: { type: "string", description: "暫時覆寫 Bearer Token。" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_configure_peer",
    description: "新增或更新 A2A peer 與本機 Inbound Port 設定，預設同步雙向共用 Token（回傳自動遮罩）。",
    inputSchema: {
      type: "object",
      properties: {
        peer: { type: "string", description: "要新增或更新的 peer 名稱。" },
        url: { type: "string", description: "遠端基底 URL。" },
        rpc_path: { type: "string", description: "JSON-RPC 端點路徑。" },
        card_path: { type: "string", description: "Agent Card 路徑。" },
        token: { type: "string", description: "Bearer Token。" },
        token_env: { type: "string", description: "Token 環境變數名稱。" },
        sync_shared_token: { type: "boolean", description: "是否將 token 同步為雙向共用 Token（預設 true）。" },
        description: { type: "string", description: "說明文字。" },
        set_default: { type: "boolean", description: "是否設為預設 peer。" },
        inbound_port: { type: "number", description: "設定本機 Inbound A2A Port（1~65535）。" },
        inbound_host: { type: "string", description: "設定本機 Inbound 監聽 Host。" },
        advertised_url: { type: "string", description: "設定對外 Advertised URL。" },
        blocking_wait_ms: { type: "number", description: "同步等待回覆上限毫秒數。" },
        auto_reply_enabled: { type: "boolean", description: "啟用/停用 agy ACP 自動即時回覆。" },
        auto_reply_effort: { type: "string", description: "ACP 思考強度（low/medium/high/xhigh）。" },
        auto_reply_model: { type: "string", description: "ACP 指定模型（留空使用預設）。" },
        auto_reply_mode: { type: "string", description: "ACP 執行模式（auto/default/accept-edits/plan）。" },
        auto_reply_sandbox: { type: "boolean", description: "是否啟用 --sandbox 安全沙盒。" },
        auto_reply_workspace: { type: "string", description: "ACP 工作區目錄路徑。" },
        auto_reply_timeout_sec: { type: "number", description: "ACP 單輪回覆逾時秒數。" },
        auto_reply_continue_context: { type: "boolean", description: "是否延續同一 contextId 對話。" },
      },
      required: ["peer"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_generate_token",
    description: "自動產生新的 256-bit 雙向共用 Token 寫入 peers.json，回傳遮罩摘要與設定頁網址（不回傳明文）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "a2a_server_status",
    description: "查詢本機 A2A Inbound Server 監聽狀態、Port、RPC URL、Agent Card URL、設定頁 URL 與待處理任務數。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "a2a_inbox_list",
    description: "列出 OpenClaw 透過 A2A 傳入本機收件匣的任務。",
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
    description: "長輪詢等待 OpenClaw 透過 A2A 傳入新任務。",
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
    description: "回覆收件匣中的 OpenClaw A2A 任務（立即喚醒同步請求或更新非同步任務狀態）。",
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
          serverInfo: { name: "antigravity-a2a", version: "1.4.0" },
        },
      });
      return;
    }

    if (method === "ping") {
      writeMessage({ jsonrpc: "2.0", id, result: {} });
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
      writeMessage({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }

    if (method === "tools/call") {
      const toolName = params && params.name;
      const toolArgs = (params && params.arguments) || {};
      const handler = Object.prototype.hasOwnProperty.call(TOOL_HANDLERS, toolName)
        ? TOOL_HANDLERS[toolName]
        : null;

      if (!handler) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `未知的工具：${toolName}` },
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
    process.stderr.write(`[openclaw-a2a] 未預期錯誤: ${err instanceof Error ? err.stack : String(err)}\n`);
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
  process.stderr.write(`[openclaw-a2a] 收到關閉信號 (${reason})，正在停止服務並釋放 Port...\n`);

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

  // 一併關閉常駐 agy acp 子程序，避免殘留背景行程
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

// 註冊系統終止信號監聽
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGHUP", () => shutdown("SIGHUP"));
process.on("disconnect", () => shutdown("disconnect"));

// 啟動 Inbound Server（背景模式與 MCP 模式皆會自動啟動）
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
      process.stderr.write(`[openclaw-a2a] JSON 解析失敗: ${err.message}\n`);
      return;
    }
    handleRequest(parsed);
  });

  // Antigravity 關閉時 stdin 會關閉，立即同步優雅關閉並釋放本機 A2A Port
  rl.on("close", () => shutdown("stdin-eof"));
  process.stdin.on("end", () => shutdown("stdin-end"));
  process.stdin.on("close", () => shutdown("stdin-close"));
}
