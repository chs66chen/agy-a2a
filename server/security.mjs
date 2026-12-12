/**
 * AGY A2A 共用安全工具模組（v1.6.0）
 *
 * - IP / CIDR 解析與比對（Inbound 來源白名單、內網 / VPN 判斷）
 * - 反向代理轉發標頭偵測與來源 IP 提取（Fail-Closed）
 * - Outbound URL SSRF 防護（僅限內網 / VPN、零 TOCTOU 連線層 DNS 綁定、串流大小上限）
 * - MCP 工具參數 schema 驗證
 * - 同步與非同步原子寫檔 / 跨程序檔案鎖
 * - 滑動視窗速率限制器
 * - 網路曝露分析（監聽介面、公網 IP、白名單範圍）
 */

import fs from "node:fs";
import net from "node:net";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import crypto from "node:crypto";
import { formatSecurityWarning, formatSecurityWarningPair } from "./i18n.mjs";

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

// 反向代理常見轉發標頭（偵測到此類標頭時，禁止存取 /setup 與 /api/*，並對轉發來源套用白名單）
export const PROXY_FORWARDING_HEADERS = Object.freeze([
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
  "via",
  "cf-connecting-ip",
  "true-client-ip",
]);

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
 * 嚴格判斷是否為私有區域網路或 VPN（RFC1918 / Tailscale CGNAT / IPv6 ULA），
 * 不包含 loopback、link-local 與已知 Metadata IP（100.100.100.200）。
 */
export function isLanOrVpnIp(ip) {
  const norm = normalizeIp(ip);
  if (!norm) return false;
  if (ipInCidrs(norm.address, BLOCKED_OUTBOUND_CIDRS)) return false;
  return ipInCidrs(norm.address, DEFAULT_ALLOWED_CIDRS);
}

/**
 * 是否為內網 / VPN / Loopback / Link-local 位址（非公網）。
 */
export function isPrivateNetworkIp(ip) {
  return ipInCidrs(ip, [...DEFAULT_ALLOWED_CIDRS, ...LOOPBACK_CIDRS, ...LINK_LOCAL_CIDRS]);
}

/**
 * 嚴格驗證單一 CIDR 是否完全落在私有內網或 VPN 網段內（不可超出 RFC1918 / CGNAT / ULA 邊界）。
 * 例如 192.168.0.0/8、172.16.0.0/9、100.64.0.0/9 都會回傳 false。
 */
export function isPrivateLanOrVpnCidr(cidr) {
  let p;
  try {
    p = parseCidr(cidr);
  } catch {
    return false;
  }
  if (!isLanOrVpnIp(p.address)) return false;
  return DEFAULT_ALLOWED_CIDRS.some((base) => {
    const b = parseCidr(base);
    return p.family === b.family && p.prefix >= b.prefix && ipInCidrs(p.address, [base]);
  });
}

/**
 * 驗證私有來源 IP 白名單（Fail-Closed）：
 * - 全域白名單不可為空
 * - 不允許加入任何非內網 / VPN 或範圍過大的網段
 */
export function validatePrivateAllowlistCidrs(list, { allowEmpty = false } = {}) {
  const cidrs = normalizeCidrListStrict(list);
  if (!allowEmpty && cidrs.length === 0) {
    throw new Error("來源 IP 白名單不可為空（基於安全考量，必須至少指定一個內網或 VPN 網段）");
  }
  const broad = [];
  for (const c of cidrs) {
    if (!isPrivateLanOrVpnCidr(c)) {
      broad.push(c);
    }
  }
  if (broad.length > 0) {
    throw new Error(`來源白名單僅允許私有內網或 VPN 網段，已拒絕：${broad.join(", ")}`);
  }
  return cidrs;
}

/**
 * 偵測 HTTP 請求是否帶有反向代理轉發標頭。
 */
export function hasProxyForwardingHeaders(headers = {}) {
  if (!headers || typeof headers !== "object") return false;
  for (const name of PROXY_FORWARDING_HEADERS) {
    const v = headers[name];
    if (v !== undefined && String(v).trim() !== "") return true;
  }
  return false;
}

/**
 * 自反向代理標頭提取用戶端來源 IP（供 Fail-Closed 白名單檢查）。
 * 回傳 { ips: string[], invalid: boolean }。
 */
export function extractForwardedClientIps(headers = {}) {
  const ips = [];
  let sawAny = false;
  let invalid = false;

  const pushCandidate = (raw) => {
    let token = String(raw || "").trim();
    if (!token) return;
    if (token.startsWith('"') && token.endsWith('"')) token = token.slice(1, -1);
    if (token.startsWith("[")) {
      const end = token.indexOf("]");
      if (end !== -1) token = token.slice(1, end);
    } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(token)) {
      token = token.slice(0, token.lastIndexOf(":"));
    }
    const norm = normalizeIp(token);
    if (norm) ips.push(norm.address);
    else invalid = true;
  };

  for (const hdr of ["x-forwarded-for", "x-real-ip", "cf-connecting-ip", "true-client-ip"]) {
    const raw = headers[hdr];
    if (raw === undefined || String(raw).trim() === "") continue;
    sawAny = true;
    for (const part of String(raw).split(",")) pushCandidate(part);
  }

  const forwarded = headers.forwarded;
  if (forwarded !== undefined && String(forwarded).trim() !== "") {
    sawAny = true;
    for (const entry of String(forwarded).split(",")) {
      const m = /(?:^|;)\s*for\s*=\s*("?\[?[^;\s",]+\]?[^;\s",]*"?)/i.exec(entry);
      if (m && m[1]) pushCandidate(m[1]);
      else invalid = true;
    }
  }

  if (sawAny && ips.length === 0) invalid = true;
  return { ips, invalid };
}

/**
 * 判斷 Outbound IP 是否允許連線：
 * - BLOCKED_OUTBOUND_CIDRS（Metadata / Link-local / Multicast / 未指定位址）一律拒絕
 * - 私有內網 / VPN 位址一律允許
 * - Loopback 預設拒絕（除非顯式設定 allowLoopback 或 AGY_A2A_ALLOW_LOOPBACK_OUTBOUND=1）
 * - 公網 IP 預設拒絕（除非顯式設定 allowPublic 或 AGY_A2A_ALLOW_PUBLIC_OUTBOUND=1）
 */
export function isAllowedOutboundIp(ip, options = {}) {
  const allowLoopback =
    options.allowLoopback !== undefined
      ? Boolean(options.allowLoopback)
      : process.env.AGY_A2A_ALLOW_LOOPBACK_OUTBOUND === "1";
  const allowPublic =
    options.allowPublic !== undefined
      ? Boolean(options.allowPublic)
      : process.env.AGY_A2A_ALLOW_PUBLIC_OUTBOUND === "1";

  const norm = normalizeIp(ip);
  if (!norm) return false;
  if (ipInCidrs(norm.address, BLOCKED_OUTBOUND_CIDRS)) return false;
  if (isLoopbackIp(norm.address)) return allowLoopback;
  if (isLanOrVpnIp(norm.address)) return true;
  return allowPublic;
}

/**
 * 同步檢查 Outbound URL（協定、內嵌帳密、Metadata 主機名稱與 IP 位址）。
 * 回傳正規化後（去除結尾斜線）的 URL 字串。
 */
export function checkOutboundUrlSyntax(rawUrl, options = {}) {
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
  if (norm && !isAllowedOutboundIp(norm.address, options)) {
    throw new Error(
      `基於安全考量，Outbound 僅允許內網 / VPN 位址，已封鎖：${norm.address}`
    );
  }
  return parsed.toString().replace(/\/+$/, "");
}

/**
 * 非同步完整檢查 Outbound URL：除語法檢查外，主機名稱會先經 DNS 解析，
 * 任一解析結果不在允許範圍即拒絕。
 */
export async function assertOutboundUrlAllowed(rawUrl, options = {}) {
  const lookup = options.lookup || dns.promises.lookup;
  const normalized = checkOutboundUrlSyntax(rawUrl, options);
  const host = new URL(normalized).hostname.replace(/^\[|\]$/g, "");
  if (normalizeIp(host)) return normalized;

  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`無法解析主機名稱 ${host}：${err && (err.code || err.message)}`);
  }
  const list = Array.isArray(addresses) ? addresses : [addresses];
  if (list.length === 0) {
    throw new Error(`無法解析主機名稱 ${host}：查無位址`);
  }
  for (const entry of list) {
    const addr = entry && typeof entry === "object" ? entry.address : entry;
    if (!addr || !isAllowedOutboundIp(addr, options)) {
      throw new Error(`基於安全考量，主機 ${host} 解析至受封鎖位址 ${addr}`);
    }
  }
  return normalized;
}

/**
 * 零 TOCTOU 安全 HTTP/HTTPS 請求：
 * - 使用自訂 lookup callback 在建立 socket 前於同一次 DNS 解析完成 IP 白名單檢查
 * - agent: false 避免重用過期 Keep-Alive 連線
 * - 不跟隨任何 3xx 重導向
 * - 串流累計回應位元組，超過 maxBytes 立即中斷連線
 */
export function safeHttpRequest(
  rawUrl,
  {
    method = "GET",
    headers = {},
    body = null,
    timeoutMs = 30000,
    maxBytes = 512 * 1024,
    allowLoopback,
    allowPublic,
    lookupFn = dns.lookup,
  } = {}
) {
  const policyOpts = { allowLoopback, allowPublic };
  const normalized = checkOutboundUrlSyntax(rawUrl, policyOpts);
  const parsedUrl = new URL(normalized);
  const isHttps = parsedUrl.protocol === "https:";
  const transport = isHttps ? https : http;

  const reqHeaders = { ...headers };
  let bodyBuf = null;
  if (body !== null && body !== undefined) {
    bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
    if (reqHeaders["Content-Length"] === undefined && reqHeaders["content-length"] === undefined) {
      reqHeaders["Content-Length"] = String(bodyBuf.length);
    }
  }

  const guardedLookup = (hostname, opts, cb) => {
    const hostNorm = normalizeIp(hostname);
    if (hostNorm) {
      if (!isAllowedOutboundIp(hostNorm.address, policyOpts)) {
        cb(new Error(`基於安全考量，Outbound 僅允許內網 / VPN 位址，已封鎖：${hostNorm.address}`));
        return;
      }
      if (opts && opts.all) cb(null, [{ address: hostNorm.address, family: hostNorm.family }]);
      else cb(null, hostNorm.address, hostNorm.family);
      return;
    }

    lookupFn(hostname, { all: true, verbatim: true }, (err, results) => {
      if (err) {
        cb(err);
        return;
      }
      const list = Array.isArray(results) ? results : [results];
      if (list.length === 0) {
        cb(new Error(`無法解析主機名稱 ${hostname}：查無位址`));
        return;
      }
      const validated = [];
      for (const entry of list) {
        const addr = entry && typeof entry === "object" ? entry.address : entry;
        const norm = normalizeIp(addr);
        if (!norm || !isAllowedOutboundIp(norm.address, policyOpts)) {
          cb(new Error(`基於安全考量，主機 ${hostname} 解析至受封鎖位址 ${addr}`));
          return;
        }
        validated.push({ address: norm.address, family: norm.family });
      }
      if (opts && opts.all) cb(null, validated);
      else cb(null, validated[0].address, validated[0].family);
    });
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };

    const req = transport.request(
      parsedUrl,
      {
        method,
        headers: reqHeaders,
        agent: false,
        lookup: guardedLookup,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            const tooLarge = new Error(
              `遠端回應過大（超過 ${Math.round(maxBytes / 1024)}KB）：${parsedUrl.origin}${parsedUrl.pathname}`
            );
            tooLarge.code = "RESPONSE_TOO_LARGE";
            req.destroy(tooLarge);
            finish(tooLarge);
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const status = res.statusCode || 0;
          finish(null, {
            status,
            ok: status >= 200 && status < 300,
            headers: res.headers || {},
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", (err) => finish(err));
      }
    );

    const timer = setTimeout(() => {
      const abortErr = new Error(`請求逾時（${timeoutMs} ms）：${parsedUrl.origin}${parsedUrl.pathname}`);
      abortErr.name = "AbortError";
      req.destroy(abortErr);
      finish(abortErr);
    }, timeoutMs);

    req.on("error", (err) => finish(err));
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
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

function sleepAsync(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * 原子寫檔（同步版，僅供啟動期遷移與 CLI 使用）。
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

/**
 * 原子寫檔（非同步版，絕不阻塞事件迴圈）。
 */
export async function atomicWriteFile(filePath, content, { mode = 0o600 } = {}) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fs.promises.writeFile(tmpPath, content, { encoding: "utf8", mode });

  let lastErr = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await fs.promises.rename(tmpPath, filePath);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (!err || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) break;
      await sleepAsync(25 * (attempt + 1));
    }
  }

  if (lastErr) {
    try {
      await fs.promises.writeFile(filePath, content, { encoding: "utf8", mode });
    } finally {
      try { await fs.promises.unlink(tmpPath); } catch {}
    }
  }

  if (process.platform !== "win32") {
    try { await fs.promises.chmod(filePath, mode); } catch {}
  }
}

const heldLocks = new Map();

/**
 * 跨程序檔案鎖（同步、可重入，僅供啟動期遷移與 CLI 使用）。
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

const asyncQueues = new Map();
const activeAsyncLocks = new Set();

/**
 * 判斷本程序目前是否已持有指定檔案的同步或非同步跨程序檔案鎖（供損毀復原重入使用）。
 */
export function isFileLockHeldInProcess(filePath) {
  const lockPath = `${path.resolve(filePath)}.lock`;
  return (heldLocks.get(lockPath) || 0) > 0 || activeAsyncLocks.has(lockPath);
}

/**
 * 非同步跨程序檔案鎖（程序內 Promise FIFO 佇列 + 跨程序 O_EXCL 非同步退避，絕不使用 Atomics.wait）。
 */
export function withFileLock(filePath, fn, { timeoutMs = 5000, staleMs = 15000 } = {}) {
  const lockPath = `${path.resolve(filePath)}.lock`;
  const prev = asyncQueues.get(lockPath) || Promise.resolve();

  const run = prev
    .catch(() => {})
    .then(async () => {
      await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
      const start = Date.now();
      let handle = null;
      while (!handle) {
        try {
          handle = await fs.promises.open(lockPath, "wx", 0o600);
          try { await handle.writeFile(String(process.pid), "utf8"); } catch {}
        } catch (err) {
          if (!err || err.code !== "EEXIST") throw err;
          try {
            const st = await fs.promises.stat(lockPath);
            if (Date.now() - st.mtimeMs > staleMs) {
              await fs.promises.unlink(lockPath);
              continue;
            }
          } catch {}
          if (Date.now() - start > timeoutMs) {
            throw new Error(`取得檔案鎖逾時：${path.basename(filePath)}`);
          }
          await sleepAsync(20);
        }
      }

      activeAsyncLocks.add(lockPath);
      try {
        return await fn();
      } finally {
        activeAsyncLocks.delete(lockPath);
        try { await handle.close(); } catch {}
        try { await fs.promises.unlink(lockPath); } catch {}
      }
    });

  asyncQueues.set(lockPath, run);
  run
    .finally(() => {
      if (asyncQueues.get(lockPath) === run) asyncQueues.delete(lockPath);
    })
    .catch(() => {});
  return run;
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

  _enforceCap() {
    if (this.hits.size <= this.maxKeys) return;
    this.prune();
    // 若視窗內仍湧入超過上限的不重複 key，依插入順序驅逐最舊項目以防 O(N^2) 與記憶體膨脹
    while (this.hits.size > this.maxKeys) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey === undefined) break;
      this.hits.delete(oldestKey);
    }
  }

  record(key) {
    const now = Date.now();
    const list = this._fresh(key, now);
    list.push(now);
    this.hits.set(key, list);
    this._enforceCap();
    return list.length;
  }

  tryConsume(key, limit) {
    const now = Date.now();
    const list = this._fresh(key, now);
    if (list.length >= limit) return false;
    list.push(now);
    this.hits.set(key, list);
    this._enforceCap();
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
export function analyzeNetworkExposure({ host, allowedCidrs = [], interfaces = {}, locale = "zh-TW" } = {}) {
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
    const params = { host: host || "0.0.0.0" };
    const messages = formatSecurityWarningPair("BIND_ALL_INTERFACES", params);
    warnings.push({
      level: "warn",
      code: "BIND_ALL_INTERFACES",
      params,
      message: messages[locale === "en" ? "en" : "zh-TW"],
      messages,
    });
    const publicIfaces = ifaceAddrs.filter((a) => {
      if (a.family === 6 && !bindAll6) return false;
      if (a.family === 4 && !(bindAll4 || bindAll6)) return false;
      return !isPrivateNetworkIp(a.address);
    });
    if (publicIfaces.length > 0) {
      const pubParams = {
        interfaces: publicIfaces.map((a) => `${a.name}=${a.address}`),
        hasAllowlist,
      };
      const pubMessages = formatSecurityWarningPair("PUBLIC_INTERFACE_EXPOSED", pubParams);
      warnings.push({
        level: hasAllowlist ? "warn" : "critical",
        code: "PUBLIC_INTERFACE_EXPOSED",
        params: pubParams,
        message: pubMessages[locale === "en" ? "en" : "zh-TW"],
        messages: pubMessages,
      });
    }
  }

  const bindNorm = normalizeIp(bindHost);
  if (!bindAll4 && !bindAll6 && bindNorm && !isPrivateNetworkIp(bindNorm.address)) {
    const params = { address: bindNorm.address };
    const messages = formatSecurityWarningPair("BIND_PUBLIC_ADDRESS", params);
    warnings.push({
      level: "critical",
      code: "BIND_PUBLIC_ADDRESS",
      params,
      message: messages[locale === "en" ? "en" : "zh-TW"],
      messages,
    });
  }

  if (!hasAllowlist) {
    const messages = formatSecurityWarningPair("NO_SOURCE_ALLOWLIST", {});
    warnings.push({
      level: "critical",
      code: "NO_SOURCE_ALLOWLIST",
      params: {},
      message: messages[locale === "en" ? "en" : "zh-TW"],
      messages,
    });
  } else {
    const broad = allowedCidrs.filter((c) => !isPrivateLanOrVpnCidr(c));
    if (broad.length > 0) {
      const params = { cidrs: broad };
      const messages = formatSecurityWarningPair("ALLOWLIST_INCLUDES_PUBLIC", params);
      warnings.push({
        level: "critical",
        code: "ALLOWLIST_INCLUDES_PUBLIC",
        params,
        message: messages[locale === "en" ? "en" : "zh-TW"],
        messages,
      });
    }
  }

  return warnings;
}
