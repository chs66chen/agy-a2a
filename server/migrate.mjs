#!/usr/bin/env node
/**
 * AGY A2A 設定與收件匣升級程式（自動遷移）
 *
 * 設定檔 peers.json：schema v1 → v2
 *   - 移除全域共用 Token（sharedToken / sharedTokenEnv）
 *   - 每個 Peer 改為獨立的 inboundToken / outboundToken（可各自搭配環境變數）
 *   - 舊版共用 Token 的 Peer：收發 Token 沿用原值，確保升級後連線不中斷，並提示輪替
 *   - 新增來源 IP 白名單 inbound.allowedCidrs（預設僅允許內網 / VPN 網段）與流量限制
 *
 * 收件匣 inbox.json：schema v1 → v2
 *   - 缺少 fromPeer 的舊任務標記為 legacy:unknown（任何 Peer 皆無法再讀取）
 *   - contextMap 改為 `${fromPeer}:${contextId}` 鍵值，隔離各 Peer 的 ACP Session
 *
 * 使用方式：
 *   node server/migrate.mjs [--config <peers.json>] [--inbox <inbox.json>] [--dry-run] [--no-backup] [--json]
 *
 * 伺服器啟動時也會自動執行（主程序，非 ACP 子程序）。報告內容絕不包含 Token 明文。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_ALLOWED_CIDRS,
  sanitizeCidrList,
  normalizeIp,
  atomicWriteFileSync,
  withFileLockSync,
} from "./security.mjs";
import { normalizeLocale, resolveLocale, tServer } from "./i18n.mjs";

export const CONFIG_SCHEMA_VERSION = 2;
export const INBOX_SCHEMA_VERSION = 2;
export const LEGACY_UNKNOWN_PEER = "legacy:unknown";
export const DEFAULT_LIMITS = Object.freeze({
  maxPendingTasks: 20,
  maxMessageChars: 32768,
  peerRateLimitPerMin: 30,
  taskTtlSec: 600,
  maxConnsPerIp: 8,
});

const DEFAULT_RPC_PATH = "/a2a/v1";
const DEFAULT_CARD_PATH = "/.well-known/agent-card.json";
const LEGACY_SHARED_TOKEN_ENV = "A2A_ANTIGRAVITY_TOKEN";
const PEER_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const RESERVED_NAMES = new Set(["__proto__", "constructor", "prototype"]);

export function isValidPeerName(name) {
  return typeof name === "string" && PEER_NAME_RE.test(name) && !RESERVED_NAMES.has(name);
}

function str(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function posInt(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= max ? n : fallback;
}

function normPath(value, fallback) {
  const p = str(value).trim();
  if (!p) return fallback;
  return p.startsWith("/") ? p : `/${p}`;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * 正規化單一 v2 Peer 物件（補齊預設值、清理 CIDR）。
 */
export function normalizePeerV2(input) {
  const src = isPlainObject(input) ? input : {};
  const peer = {
    url: str(src.url).trim().replace(/\/+$/, ""),
    rpcPath: normPath(src.rpcPath, DEFAULT_RPC_PATH),
    cardPath: normPath(src.cardPath, DEFAULT_CARD_PATH),
    description: str(src.description),
    inboundToken: str(src.inboundToken).trim(),
    inboundTokenEnv: str(src.inboundTokenEnv).trim(),
    outboundToken: str(src.outboundToken).trim(),
    outboundTokenEnv: str(src.outboundTokenEnv).trim(),
    allowedCidrs: sanitizeCidrList(src.allowedCidrs).cidrs,
  };
  const rl = posInt(src.rateLimitPerMin, 0);
  if (rl > 0) peer.rateLimitPerMin = rl;
  return peer;
}

/**
 * 正規化完整 v2 設定物件（單一預設值來源）。
 */
export function normalizeConfigV2(input) {
  const raw = isPlainObject(input) ? input : {};
  const inb = isPlainObject(raw.inbound) ? raw.inbound : {};
  const ar = isPlainObject(raw.autoReply) ? raw.autoReply : {};

  const peers = {};
  for (const [name, p] of Object.entries(isPlainObject(raw.peers) ? raw.peers : {})) {
    if (!isValidPeerName(name)) continue;
    peers[name] = normalizePeerV2(p);
  }

  const allowedCidrs =
    inb.allowedCidrs === undefined ? [...DEFAULT_ALLOWED_CIDRS] : sanitizeCidrList(inb.allowedCidrs).cidrs;

  const defaultPeer = str(raw.defaultPeer);

  const rawHost = str(inb.host).trim() || "0.0.0.0";
  const hostNorm = normalizeIp(rawHost);
  const normalizedHost = hostNorm ? hostNorm.address : rawHost;

  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    locale: normalizeLocale(raw.locale) || "auto",
    defaultPeer: defaultPeer && peers[defaultPeer] ? defaultPeer : Object.keys(peers)[0] || defaultPeer || "",
    inbound: {
      enabled: inb.enabled !== false,
      host: normalizedHost,
      port: posInt(inb.port, 9999, 65535),
      advertisedUrl: str(inb.advertisedUrl).trim().replace(/\/+$/, ""),
      agentName: str(inb.agentName).trim() || "Antigravity",
      agentDescription:
        str(inb.agentDescription).trim() || "Google Antigravity Agent (A2A v1.0 Bidirectional Endpoint)",
      blockingWaitMs:
        typeof inb.blockingWaitMs === "number" && Number.isFinite(inb.blockingWaitMs) && inb.blockingWaitMs >= 0
          ? Math.round(inb.blockingWaitMs)
          : 60000,
      allowedCidrs,
      maxPendingTasks: posInt(inb.maxPendingTasks, DEFAULT_LIMITS.maxPendingTasks),
      maxMessageChars: posInt(inb.maxMessageChars, DEFAULT_LIMITS.maxMessageChars),
      peerRateLimitPerMin: posInt(inb.peerRateLimitPerMin, DEFAULT_LIMITS.peerRateLimitPerMin),
      taskTtlSec: posInt(inb.taskTtlSec, DEFAULT_LIMITS.taskTtlSec, 86400),
      maxConnsPerIp: posInt(inb.maxConnsPerIp, DEFAULT_LIMITS.maxConnsPerIp, 256),
      rejectDuplicateTokens: inb.rejectDuplicateTokens === true,
      allowMcpPeerRegistration: inb.allowMcpPeerRegistration === true,
    },
    autoReply: {
      // 安全預設值：新設定檔預設關閉自動回覆，並採用唯讀 plan 模式
      enabled: ar.enabled === true,
      engine: str(ar.engine) || "acp",
      agyPath: str(ar.agyPath),
      workspace: str(ar.workspace),
      model: str(ar.model),
      effort: typeof ar.effort === "string" ? ar.effort : "low",
      mode: str(ar.mode) || "plan",
      // H2：auto 模式需使用者明確確認；舊設定檔沒有此欄位 → false → 執行期降為 plan
      autoModeAcknowledged: ar.autoModeAcknowledged === true,
      sandbox: ar.sandbox !== false,
      timeoutSec: posInt(ar.timeoutSec, 120),
      continueContext: ar.continueContext !== false,
      maxConcurrency: posInt(ar.maxConcurrency, 2, 16),
    },
    peers,
  };
}

/**
 * 將任意版本的設定物件遷移為 v2（純函式、可重複執行）。
 */
export function migrateConfigObject(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const fromVersion = Number.isInteger(src.schemaVersion) && src.schemaVersion > 0 ? src.schemaVersion : 1;
  const notes = [];
  const peerReports = [];

  if (fromVersion >= CONFIG_SCHEMA_VERSION) {
    return { config: normalizeConfigV2(src), fromVersion, toVersion: CONFIG_SCHEMA_VERSION, changed: false, notes, peerReports };
  }

  const sharedTokenEnv = str(src.sharedTokenEnv).trim() || LEGACY_SHARED_TOKEN_ENV;
  const sharedToken = str(src.sharedToken).trim();
  const peersOut = {};
  let sharedUsed = false;

  for (const [name, p] of Object.entries(isPlainObject(src.peers) ? src.peers : {})) {
    if (!isValidPeerName(name)) {
      notes.push(`已略過名稱不合法的 Peer：${JSON.stringify(name).slice(0, 80)}`);
      continue;
    }
    const peer = isPlainObject(p) ? p : {};
    const legacyEnv = str(peer.tokenEnv).trim();
    const fileToken = str(peer.token).trim();
    const usesShared = !fileToken && (!legacyEnv || legacyEnv === sharedTokenEnv);

    let token;
    let env;
    if (usesShared) {
      token = sharedToken;
      env = sharedTokenEnv;
      sharedUsed = true;
    } else {
      token = fileToken;
      env = legacyEnv && legacyEnv !== sharedTokenEnv ? legacyEnv : "";
    }

    peersOut[name] = {
      url: peer.url,
      rpcPath: peer.rpcPath,
      cardPath: peer.cardPath,
      description: peer.description,
      inboundToken: token,
      inboundTokenEnv: env,
      outboundToken: token,
      outboundTokenEnv: env,
      allowedCidrs: [],
    };

    peerReports.push({
      name,
      mode: usesShared ? "legacy-shared" : "independent",
      tokenEnv: env || null,
      hasFileToken: Boolean(token),
    });

    notes.push(
      usesShared
        ? `Peer「${name}」沿用舊版共用 Token（收發同一組，且可能與其他 Peer 重複），請盡快至 /setup 輪替為獨立的 Inbound / Outbound Token`
        : `Peer「${name}」原本使用獨立 Token，已同時設為 Inbound 與 Outbound（收發同一組），建議日後分開輪替`
    );
  }

  if (sharedToken && !sharedUsed) {
    notes.push("舊版全域共用 Token 未被任何 Peer 使用，已於遷移後移除");
  }

  const draft = { ...src, schemaVersion: CONFIG_SCHEMA_VERSION, peers: peersOut };
  delete draft.sharedToken;
  delete draft.sharedTokenEnv;

  if (!isPlainObject(src.inbound) || src.inbound.allowedCidrs === undefined) {
    notes.push(`已套用預設來源 IP 白名單（僅允許內網 / VPN）：${DEFAULT_ALLOWED_CIDRS.join(", ")}`);
  }

  return {
    config: normalizeConfigV2(draft),
    fromVersion,
    toVersion: CONFIG_SCHEMA_VERSION,
    changed: true,
    notes,
    peerReports,
  };
}

/**
 * 將任意版本的收件匣物件遷移為 v2（純函式、可重複執行）。
 */
export function migrateInboxObject(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const fromVersion = Number.isInteger(src.schemaVersion) && src.schemaVersion > 0 ? src.schemaVersion : 1;
  const tasks = Array.isArray(src.tasks) ? src.tasks.filter((t) => isPlainObject(t)) : [];
  const outbound = Array.isArray(src.outbound) ? src.outbound.filter((o) => isPlainObject(o)) : [];
  const ctxSrc = isPlainObject(src.contextMap) ? src.contextMap : {};

  if (fromVersion >= INBOX_SCHEMA_VERSION) {
    return {
      inbox: { schemaVersion: INBOX_SCHEMA_VERSION, tasks, outbound, contextMap: ctxSrc },
      fromVersion,
      toVersion: INBOX_SCHEMA_VERSION,
      changed: false,
      notes: [],
    };
  }

  const notes = [];
  let legacyTasks = 0;
  const migratedTasks = tasks.map((t) => {
    if (typeof t.fromPeer === "string" && t.fromPeer) return t;
    legacyTasks++;
    return { ...t, fromPeer: LEGACY_UNKNOWN_PEER };
  });

  const prefixedKeys = new Set();
  const ownersByContext = new Map();
  for (const t of migratedTasks) {
    if (typeof t.contextId !== "string" || !t.contextId) continue;
    prefixedKeys.add(`${t.fromPeer}:${t.contextId}`);
    if (!ownersByContext.has(t.contextId)) ownersByContext.set(t.contextId, new Set());
    ownersByContext.get(t.contextId).add(t.fromPeer);
  }

  const contextMap = {};
  let remapped = 0;
  let dropped = 0;
  for (const [key, sessionId] of Object.entries(ctxSrc)) {
    if (typeof sessionId !== "string" || RESERVED_NAMES.has(key)) {
      dropped++;
      continue;
    }
    if (prefixedKeys.has(key)) {
      contextMap[key] = sessionId;
      continue;
    }
    const owners = ownersByContext.get(key);
    if (owners && owners.size === 1) {
      const owner = [...owners][0];
      if (owner !== LEGACY_UNKNOWN_PEER) {
        contextMap[`${owner}:${key}`] = sessionId;
        remapped++;
        continue;
      }
    }
    if (!owners && key.includes(":")) {
      contextMap[key] = sessionId;
      continue;
    }
    dropped++;
  }

  if (legacyTasks > 0) notes.push(`${legacyTasks} 筆缺少來源的舊任務已標記為 ${LEGACY_UNKNOWN_PEER}（任何 Peer 皆無法讀取）`);
  if (remapped > 0) notes.push(`${remapped} 筆 ACP Session 對應已改為依 Peer 隔離的鍵值`);
  if (dropped > 0) notes.push(`${dropped} 筆無法判定來源的 ACP Session 對應已移除（下次對話將建立新 Session）`);

  return {
    inbox: { schemaVersion: INBOX_SCHEMA_VERSION, tasks: migratedTasks, outbound, contextMap },
    fromVersion,
    toVersion: INBOX_SCHEMA_VERSION,
    changed: true,
    notes,
  };
}

function timestampTag(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function migrateOneFile(filePath, migrateFn, { dryRun, backup }) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { path: filePath || null, exists: false, changed: false, notes: [] };
  }

  return withFileLockSync(filePath, () => {
    const rawText = fs.readFileSync(filePath, "utf8");
    let parsed = {};
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch (err) {
        throw new Error(`無法解析 ${path.basename(filePath)}：${err.message}`);
      }
      if (!isPlainObject(parsed)) {
        throw new Error(`根結構不是 JSON 物件：${path.basename(filePath)}`);
      }
    }

    const result = migrateFn(parsed);
    const report = {
      path: filePath,
      exists: true,
      fromVersion: result.fromVersion,
      toVersion: result.toVersion,
      changed: result.changed,
      notes: result.notes,
      peerReports: result.peerReports || undefined,
      backupPath: null,
      written: false,
    };

    if (result.changed && !dryRun) {
      if (backup) {
        const backupPath = `${filePath}.v${result.fromVersion}.bak-${timestampTag()}`;
        atomicWriteFileSync(backupPath, rawText);
        report.backupPath = backupPath;
      }
      const payload = result.config || result.inbox;
      atomicWriteFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`);
      report.written = true;
    }
    return report;
  });
}

/**
 * 遷移設定檔與收件匣檔案（含備份與原子寫入）。
 */
export function migrateFiles({ configPath, inboxPath, dryRun = false, backup = true } = {}) {
  return {
    dryRun,
    config: configPath ? migrateOneFile(configPath, migrateConfigObject, { dryRun, backup }) : null,
    inbox: inboxPath ? migrateOneFile(inboxPath, migrateInboxObject, { dryRun, backup }) : null,
  };
}

// ---------- CLI ----------

function printUsage(locale) {
  process.stdout.write(tServer(locale, "migrateUsage"));
}

function parseCliArgs(argv, defaultLocale) {
  const opts = { dryRun: false, backup: true, json: false, help: false, config: null, inbox: null, lang: "auto" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--no-backup") opts.backup = false;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--config") opts.config = argv[++i];
    else if (arg === "--inbox") opts.inbox = argv[++i];
    else if (arg === "--lang") {
      const next = argv[++i];
      const norm = normalizeLocale(next);
      if (!norm) throw new Error(tServer(defaultLocale, "migrateInvalidLang", { lang: next }));
      opts.lang = norm;
    } else throw new Error(tServer(defaultLocale, "migrateUnknownArg", { arg }));
  }
  return opts;
}

function formatPartReport(label, part, locale) {
  const lines = [];
  if (!part) return lines;
  if (!part.exists) {
    lines.push(tServer(locale, "migrateMissing", { label, filePath: part.path }));
    return lines;
  }
  if (!part.changed) {
    lines.push(tServer(locale, "migrateUpToDate", { label, version: part.toVersion, filePath: part.path }));
    return lines;
  }
  lines.push(
    tServer(locale, "migrateHeader", {
      label,
      written: part.written,
      fromVersion: part.fromVersion,
      toVersion: part.toVersion,
      filePath: part.path,
    })
  );
  if (part.backupPath) lines.push(tServer(locale, "migrateBackup", { backupPath: part.backupPath }));
  for (const pr of part.peerReports || []) {
    lines.push(tServer(locale, "migratePeerLine", pr));
  }
  for (const note of part.notes || []) lines.push(`  * ${note}`);
  return lines;
}

async function runCli() {
  const defaultLocale = resolveLocale("auto");
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2), defaultLocale);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    printUsage(defaultLocale);
    process.exit(2);
  }
  const locale = resolveLocale(opts.lang);
  if (opts.help) {
    printUsage(locale);
    return;
  }

  const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const configPath = path.resolve(opts.config || process.env.OPENCLAW_A2A_CONFIG || path.join(pluginRoot, "peers.json"));
  const inboxPath = path.resolve(opts.inbox || process.env.OPENCLAW_A2A_INBOX || path.join(pluginRoot, "inbox.json"));

  try {
    const report = migrateFiles({ configPath, inboxPath, dryRun: opts.dryRun, backup: opts.backup });
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const lines = [tServer(locale, opts.dryRun ? "migratePreviewTitle" : "migrateResultTitle")];
      lines.push(...formatPartReport(tServer(locale, "migrateLabelConfig"), report.config, locale));
      lines.push(...formatPartReport(tServer(locale, "migrateLabelInbox"), report.inbox, locale));
      if (!opts.dryRun && (report.config?.written || report.inbox?.written)) {
        lines.push(tServer(locale, "migrateDone"));
      }
      process.stdout.write(`${lines.join("\n")}\n`);
    }
  } catch (err) {
    process.stderr.write(`${tServer(locale, "migrateFailed", { msg: err.message })}\n`);
    process.exit(1);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runCli();
}
