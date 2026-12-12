/**
 * AGY A2A 共用安全工具模組
 *
 * - IP / CIDR 解析與比對（Inbound 來源白名單、內網判斷）
 * - Outbound URL SSRF 防護（協定、Metadata 位址、DNS 解析後位址檢查）
 * - MCP 工具參數 schema 驗證
 * - 原子寫檔與跨程序檔案鎖
 * - 滑動視窗速率限制器
 * - 網路曝露分析（監聽介面、公網 IP、白名單範圍）
 */

import fs from "node:fs";
import net from "node:net";
import dns from "node:dns";
import path from "node:path";
import crypto from "node:crypto";

// 預設來源白名單：RFC1918 私有網段、Tailscale / CGNAT（100.64.0.0/10）與 IPv6 ULA
export const DEFAULT_ALLOWED_CIDRS = Object.freeze([
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "fc00::/7",
]);

const LOOPBACK_CIDRS = Object.freeze(["127.0.0.0/8", "::1/128"]);
const LINK_LOCAL_CIDRS = Object.freeze(["169.254.0.0/16", "fe80::/10"]);

// Outbound 一律封鎖：未指定位址、Link-local（含雲端 Metadata）、多播、保留位址與已知 Metadata IP
export const BLOCKED_OUTBOUND_CIDRS = Object.freeze([
  "0.0.0.0/8",
  "169.254.0.0/16",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "100.100.100.200/32",
  "::/128",
  "fe80::/10",
  "ff00::/8",
  "fd00:ec2::254/128",
]);

export const BLOCKED_OUTBOUND_HOSTNAMES = Object.freeze(
  new Set([
    "metadata",
    "metadata.google.internal",
    "metadata.goog",
    "instance-data",
    "instance-data.ec2.internal",
  ])
);

/**
 * 正規化 IP 字串：移除中括號與 zone id，並將 IPv4-mapped IPv6 轉回 IPv4。
 * 回傳 { address, family } 或 null。
 */
export function normalizeIp(raw) {
  if (typeof raw !== "string") return null;
  let ip = raw.trim();
  if (!ip) return null;
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);
  const lower = ip.toLowerCase();

  const dotted = /^(?:0{1,4}:){0,5}:?:ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted && net.isIPv4(dotted[1])) return { address: dotted[1], family: 4 };

  const hex = /^(?:0{1,4}:){0,5}:?:ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return { address: `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, family: 4 };
  }

  if (net.isIPv4(lower)) return { address: lower, family: 4 };
  if (net.isIPv6(lower)) return { address: lower, family: 6 };
  return null;
}

/**
 * 解析單一 CIDR（未帶前綴視為單一主機）。
 */
export function parseCidr(cidr) {
  if (typeof cidr !== "string" || !cidr.trim()) {
    throw new Error(`無效的 CIDR：${cidr}`);
  }
  const trimmed = cidr.trim();
  const slash = trimmed.indexOf("/");
  const addrPart = slash === -1 ? trimmed : trimmed.slice(0, slash);
  const norm = normalizeIp(addrPart);
  if (!norm) throw new Error(`無效的 CIDR：${cidr}`);
  const maxPrefix = norm.family === 4 ? 32 : 128;
  let prefix = maxPrefix;
  if (slash !== -1) {
    const p = trimmed.slice(slash + 1);
    if (!/^\d{1,3}$/.test(p)) throw new Error(`無效的 CIDR 前綴：${cidr}`);
    prefix = Number(p);
    // IPv4-mapped IPv6 搭配 IPv6 前綴（例如 ::ffff:10.0.0.0/104）轉為 IPv4 前綴
    if (norm.family === 4 && addrPart.includes(":") && prefix > 32) prefix -= 96;
    if (prefix < 0 || prefix > maxPrefix) throw new Error(`無效的 CIDR 前綴：${cidr}`);
  }
  return { address: norm.address, prefix, family: norm.family, text: `${norm.address}/${prefix}` };
}

/**
 * 清理 CIDR 清單：接受陣列或以逗號 / 空白分隔的字串，回傳 { cidrs, invalid }。
 */
export function sanitizeCidrList(list) {
  if (list === undefined || list === null || list === "") return { cidrs: [], invalid: [] };
  const arr = Array.isArray(list) ? list : String(list).split(/[,\s]+/);
  const cidrs = [];
  const invalid = [];
  for (const item of arr) {
    const s = String(item ?? "").trim();
    if (!s) continue;
    try {
      const parsed = parseCidr(s);
      if (!cidrs.includes(parsed.text)) cidrs.push(parsed.text);
    } catch {
      invalid.push(s);
    }
  }
  return { cidrs, invalid };
}

/**
 * 嚴格版：任何無效項目都會拋出錯誤（供使用者輸入驗證使用）。
 */
export function normalizeCidrListStrict(list) {
  const { cidrs, invalid } = sanitizeCidrList(list);
  if (invalid.length > 0) throw new Error(`無效的 CIDR：${invalid.join(", ")}`);
  return cidrs;
}

const blockListCache = new Map();

function getBlockList(cidrs) {
  const key = cidrs.join(",");
  let bl = blockListCache.get(key);
  if (!bl) {
    bl = new net.BlockList();
    for (const c of cidrs) {
      try {
        const p = parseCidr(c);
        bl.addSubnet(p.address, p.prefix, p.family === 4 ? "ipv4" : "ipv6");
      } catch {
        // 無效項目直接忽略（設定載入時已清理）
      }
    }
    if (blockListCache.size > 64) blockListCache.clear();
    blockListCache.set(key, bl);
  }
  return bl;
}

/**
 * 判斷 IP 是否落在 CIDR 清單內。
 */
export function ipInCidrs(ip, cidrs) {
  if (!Array.isArray(cidrs) || cidrs.length === 0) return false;
  const norm = normalizeIp(ip);
  if (!norm) return false;
  return getBlockList(cidrs).check(norm.address, norm.family === 4 ? "ipv4" : "ipv6");
}

export function isLoopbackIp(ip) {
  return ipInCidrs(ip, LOOPBACK_CIDRS);
}

/**
 * 是否為內網 / VPN / Loopback / Link-local 位址（非公網）。
 */
export function isPrivateNetworkIp(ip) {
  return ipInCidrs(ip, [...DEFAULT_ALLOWED_CIDRS, ...LOOPBACK_CIDRS, ...LINK_LOCAL_CIDRS]);
}

/**
 * 同步檢查 Outbound URL（協定、內嵌帳密、Metadata 主機名稱與 IP 位址）。
 * 回傳正規化後（去除結尾斜線）的 URL 字串。
 */
export function checkOutboundUrlSyntax(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl ?? "").trim());
  } catch {
    throw new Error(`無效的 URL：${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`基於安全考量，僅允許 http:// 或 https:// 協定（收到 ${parsed.protocol}）`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("基於安全考量，URL 不可內嵌帳號或密碼");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (BLOCKED_OUTBOUND_HOSTNAMES.has(host)) {
    throw new Error(`基於安全考量，禁止連線至雲端 Metadata 主機：${host}`);
  }
  const norm = normalizeIp(host);
  if (norm && ipInCidrs(norm.address, BLOCKED_OUTBOUND_CIDRS)) {
    throw new Error(`基於安全考量，禁止連線至受封鎖位址：${norm.address}`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

/**
 * 非同步完整檢查 Outbound URL：除語法檢查外，主機名稱會先經 DNS 解析，
 * 任一解析結果落在封鎖範圍即拒絕（防止網域名稱指向 Metadata 位址）。
 */
export async function assertOutboundUrlAllowed(rawUrl, { lookup = dns.promises.lookup } = {}) {
  const normalized = checkOutboundUrlSyntax(rawUrl);
  const host = new URL(normalized).hostname.replace(/^\[|\]$/g, "");
  if (normalizeIp(host)) return normalized;

  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`無法解析主機名稱 ${host}：${err && (err.code || err.message)}`);
  }
  const list = Array.isArray(addresses) ? addresses : [addresses];
  for (const entry of list) {
    const addr = entry && typeof entry === "object" ? entry.address : entry;
    if (addr && ipInCidrs(addr, BLOCKED_OUTBOUND_CIDRS)) {
      throw new Error(`基於安全考量，主機 ${host} 解析至受封鎖位址 ${addr}`);
    }
  }
  return normalized;
}

/**
 * 依 MCP 工具 inputSchema 驗證並過濾參數（不允許未宣告欄位、型別與 enum 檢查、必填檢查）。
 */
export function validateToolArgs(schema, args) {
  const input = args === undefined || args === null ? {} : args;
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new Error("工具參數必須為物件");
  }
  const props = (schema && schema.properties) || {};
  const allowExtra = !schema || schema.additionalProperties !== false;
  const out = {};
  const unknown = [];

  for (const [key, value] of Object.entries(input)) {
    if (!Object.prototype.hasOwnProperty.call(props, key)) {
      if (!allowExtra) unknown.push(key);
      continue;
    }
    if (value === undefined || value === null) continue;
    const def = props[key] || {};
    if (def.type === "string" && typeof value !== "string") throw new Error(`參數 ${key} 必須為字串`);
    if (def.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
      throw new Error(`參數 ${key} 必須為數字`);
    }
    if (def.type === "boolean" && typeof value !== "boolean") throw new Error(`參數 ${key} 必須為布林值`);
    if (def.type === "array" && !Array.isArray(value)) throw new Error(`參數 ${key} 必須為陣列`);
    if (Array.isArray(def.enum) && !def.enum.includes(value)) {
      throw new Error(`參數 ${key} 必須為下列其中之一：${def.enum.join(", ")}`);
    }
    if (typeof value === "string" && typeof def.maxLength === "number" && value.length > def.maxLength) {
      throw new Error(`參數 ${key} 長度超過上限 ${def.maxLength}`);
    }
    out[key] = value;
  }

  if (unknown.length > 0) {
    throw new Error(
      `不允許的參數：${unknown.join(", ")}（敏感設定請改用本機 /setup 管理控制台或手動編輯 peers.json）`
    );
  }
  for (const req of (schema && schema.required) || []) {
    if (out[req] === undefined) throw new Error(`缺少必要參數：${req}`);
  }
  return out;
}

/**
 * 以 SHA-256 摘要做常數時間 Token 比對（不洩漏長度資訊）。
 */
export function safeTokenEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

export function sleepSync(ms) {
  Atomics.wait(sleepBuffer, 0, 0, Math.max(0, ms));
}

/**
 * 原子寫檔：先寫入同目錄暫存檔再 rename，避免寫到一半當機造成 JSON 損毀。
 * 於支援平台將權限設為 0o600。
 */
export function atomicWriteFileSync(filePath, content, { mode = 0o600 } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });

  let lastErr = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (!err || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) break;
      sleepSync(25 * (attempt + 1));
    }
  }

  if (lastErr) {
    // 最後手段：Windows 防毒或其他程序短暫鎖定目標檔時直接覆寫
    try {
      fs.writeFileSync(filePath, content, { encoding: "utf8", mode });
    } finally {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }

  if (process.platform !== "win32") {
    try { fs.chmodSync(filePath, mode); } catch {}
  }
}

const heldLocks = new Map();

/**
 * 跨程序檔案鎖（同步、可重入）：以 <檔名>.lock 搭配 O_EXCL 建立，逾時自動清除過期鎖。
 */
export function withFileLockSync(filePath, fn, { timeoutMs = 5000, staleMs = 15000 } = {}) {
  const lockPath = `${path.resolve(filePath)}.lock`;
  const depth = heldLocks.get(lockPath) || 0;
  if (depth > 0) {
    heldLocks.set(lockPath, depth + 1);
    try {
      return fn();
    } finally {
      heldLocks.set(lockPath, heldLocks.get(lockPath) - 1);
    }
  }

  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const start = Date.now();
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, "wx", 0o600);
      try { fs.writeSync(fd, String(process.pid)); } catch {}
    } catch (err) {
      if (!err || err.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {}
      if (Date.now() - start > timeoutMs) {
        throw new Error(`取得檔案鎖逾時：${path.basename(filePath)}`);
      }
      sleepSync(15);
    }
  }

  heldLocks.set(lockPath, 1);
  try {
    return fn();
  } finally {
    heldLocks.delete(lockPath);
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

/**
 * 滑動視窗速率限制器（以 key 區分，例如來源 IP 或 Peer 名稱）。
 */
export class SlidingWindowLimiter {
  constructor(windowMs = 60000, maxKeys = 1000) {
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.hits = new Map();
  }

  _fresh(key, now) {
    const list = (this.hits.get(key) || []).filter((ts) => now - ts < this.windowMs);
    if (list.length > 0) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  count(key) {
    return this._fresh(key, Date.now()).length;
  }

  record(key) {
    const now = Date.now();
    const list = this._fresh(key, now);
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > this.maxKeys) this.prune();
    return list.length;
  }

  tryConsume(key, limit) {
    const now = Date.now();
    const list = this._fresh(key, now);
    if (list.length >= limit) return false;
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > this.maxKeys) this.prune();
    return true;
  }

  reset(key) {
    this.hits.delete(key);
  }

  prune() {
    const now = Date.now();
    for (const key of [...this.hits.keys()]) this._fresh(key, now);
  }
}

/**
 * 分析目前監聽設定與網卡位址的網路曝露風險，回傳警示清單。
 */
export function analyzeNetworkExposure({ host, allowedCidrs = [], interfaces = {} } = {}) {
  const warnings = [];
  const bindHost = String(host ?? "").trim().toLowerCase();
  const bindAll4 = bindHost === "" || bindHost === "0.0.0.0";
  const bindAll6 = bindHost === "::" || bindHost === "[::]";
  const hasAllowlist = Array.isArray(allowedCidrs) && allowedCidrs.length > 0;

  const ifaceAddrs = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (info && !info.internal && info.address) {
        ifaceAddrs.push({ name, address: info.address, family: info.family === "IPv6" || info.family === 6 ? 6 : 4 });
      }
    }
  }

  if (bindAll4 || bindAll6) {
    warnings.push({
      level: "warn",
      code: "BIND_ALL_INTERFACES",
      message: `目前監聽 ${host || "0.0.0.0"}（所有網路介面），建議改綁單一 VPN / 內網介面 IP`,
    });
    const publicIfaces = ifaceAddrs.filter((a) => {
      if (a.family === 6 && !bindAll6) return false;
      if (a.family === 4 && !(bindAll4 || bindAll6)) return false;
      return !isPrivateNetworkIp(a.address);
    });
    if (publicIfaces.length > 0) {
      warnings.push({
        level: hasAllowlist ? "warn" : "critical",
        code: "PUBLIC_INTERFACE_EXPOSED",
        message: `偵測到公網 IP 介面（${publicIfaces.map((a) => `${a.name}=${a.address}`).join(", ")}）且目前監聽所有介面${hasAllowlist ? "；來源白名單仍會擋下非內網請求，但 Port 依然可被掃描" : "，服務可能暴露於公網"}`,
      });
    }
  }

  const bindNorm = normalizeIp(bindHost);
  if (bindNorm && !isPrivateNetworkIp(bindNorm.address)) {
    warnings.push({
      level: "critical",
      code: "BIND_PUBLIC_ADDRESS",
      message: `目前直接監聽公網位址 ${bindNorm.address}，嚴重違反僅限內網 / VPN 使用原則`,
    });
  }

  if (!hasAllowlist) {
    warnings.push({
      level: "critical",
      code: "NO_SOURCE_ALLOWLIST",
      message: "未設定來源 IP 白名單（inbound.allowedCidrs），任何可連線的來源皆可嘗試存取",
    });
  } else {
    const broad = allowedCidrs.filter((c) => {
      try {
        const p = parseCidr(c);
        return p.prefix < (p.family === 4 ? 8 : 7) || !isPrivateNetworkIp(p.address);
      } catch {
        return true;
      }
    });
    if (broad.length > 0) {
      warnings.push({
        level: "critical",
        code: "ALLOWLIST_INCLUDES_PUBLIC",
        message: `來源白名單包含非內網或範圍過大的網段：${broad.join(", ")}`,
      });
    }
  }

  return warnings;
}
