/**
 * AGY A2A 共用多語系模組（繁體中文 zh-TW / 英文 en）
 *
 * - 語系設定正規化（auto / zh-TW / en）
 * - 系統語系自動偵測
 * - 安全警示雙語格式化（全部 9 種警示碼）
 * - 後端訊息雙語輔助函式
 */

export const VALID_LOCALES = Object.freeze(["auto", "zh-TW", "en"]);

/**
 * 正規化語系代碼。
 * - "" / "auto" -> "auto"
 * - "en" / "en-US" / "en_GB" -> "en"
 * - "zh" / "zh-TW" / "zh-CN" / "zh_HK" -> "zh-TW"
 * - 其他無效值 -> null
 */
export function normalizeLocale(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") return "auto";
  if (/^en(?:[-_]|$)/i.test(trimmed)) return "en";
  if (/^zh(?:[-_]|$)/i.test(trimmed)) return "zh-TW";
  return null;
}

/**
 * 自動偵測執行環境語系（AGY_A2A_LOCALE -> POSIX 環境變數 -> Intl 系統語系）。
 * 非中文環境一律回退為 "en"。
 */
export function detectSystemLocale() {
  const envOverride = normalizeLocale(process.env.AGY_A2A_LOCALE || "");
  if (envOverride === "zh-TW" || envOverride === "en") return envOverride;

  const posixLocale = String(
    process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || ""
  ).trim();
  if (posixLocale) {
    if (/^zh/i.test(posixLocale)) return "zh-TW";
    if (/^en/i.test(posixLocale)) return "en";
  }

  try {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale || "";
    if (/^zh/i.test(intlLocale)) return "zh-TW";
  } catch {
    // 忽略 Intl 例外並回退為英文
  }
  return "en";
}

/**
 * 將設定值解析為實際使用語系（僅回傳 "zh-TW" 或 "en"）。
 */
export function resolveLocale(configLocale) {
  const norm = normalizeLocale(configLocale);
  if (norm === "zh-TW" || norm === "en") return norm;
  return detectSystemLocale();
}

/**
 * 格式化安全警示訊息（支援繁體中文與英文）。
 */
export function formatSecurityWarning(code, params = {}, locale = "zh-TW") {
  const isEn = locale === "en";
  const p = params && typeof params === "object" ? params : {};

  switch (code) {
    case "BIND_ALL_INTERFACES": {
      const host = p.host || "0.0.0.0";
      return isEn
        ? `Listening on ${host} (all network interfaces). Consider binding to a single VPN / LAN interface IP.`
        : `目前監聽 ${host}（所有網路介面），建議改綁單一 VPN / 內網介面 IP`;
    }
    case "PUBLIC_INTERFACE_EXPOSED": {
      const interfaces = Array.isArray(p.interfaces)
        ? p.interfaces.join(", ")
        : String(p.interfaces || "");
      if (isEn) {
        return p.hasAllowlist
          ? `Detected public IP interface (${interfaces}) while listening on all interfaces; the allowlist still blocks non-LAN requests, but the port remains scannable.`
          : `Detected public IP interface (${interfaces}) while listening on all interfaces; the service may be exposed to the public internet.`;
      }
      return `偵測到公網 IP 介面（${interfaces}）且目前監聽所有介面${
        p.hasAllowlist
          ? "；來源白名單仍會擋下非內網請求，但 Port 依然可被掃描"
          : "，服務可能暴露於公網"
      }`;
    }
    case "BIND_PUBLIC_ADDRESS": {
      const address = p.address || "";
      return isEn
        ? `Directly binding to public address ${address}, which strictly violates the LAN / VPN-only policy.`
        : `目前直接監聽公網位址 ${address}，嚴重違反僅限內網 / VPN 使用原則`;
    }
    case "NO_SOURCE_ALLOWLIST":
      return isEn
        ? "No source IP allowlist configured (inbound.allowedCidrs). Non-local connections will be denied (Fail-Closed)."
        : "未設定來源 IP 白名單（inbound.allowedCidrs），非本機連線將被 Fail-Closed 拒絕";
    case "ALLOWLIST_INCLUDES_PUBLIC": {
      const cidrs = Array.isArray(p.cidrs) ? p.cidrs.join(", ") : String(p.cidrs || "");
      return isEn
        ? `Source IP allowlist contains non-private or overly broad CIDRs: ${cidrs}`
        : `來源白名單包含非內網或範圍過大的網段：${cidrs}`;
    }
    case "DUPLICATE_INBOUND_TOKEN": {
      const peers = Array.isArray(p.peers)
        ? p.peers.join(isEn ? ", " : "、")
        : String(p.peers || "");
      return isEn
        ? `Peers ${peers} share the same Inbound Token, making caller identity ambiguous. Please rotate distinct tokens for each peer.`
        : `Peer ${peers} 使用相同的 Inbound Token，無法區分來源身分，請為各 Peer 輪替獨立 Token`;
    }
    case "SAME_TOKEN_BOTH_DIRECTIONS": {
      const peers = Array.isArray(p.peers)
        ? p.peers.join(isEn ? ", " : "、")
        : String(p.peers || "");
      return isEn
        ? `Peers ${peers} use the same token for both inbound and outbound traffic. If either side leaks, both directions are compromised.`
        : `Peer ${peers} 收發使用同一組 Token，任一端外洩即雙向失守，建議分開設定`;
    }
    case "MISSING_INBOUND_TOKEN": {
      const peers = Array.isArray(p.peers)
        ? p.peers.join(isEn ? ", " : "、")
        : String(p.peers || "");
      return isEn
        ? `Peers ${peers} do not have an Inbound Token configured, so they cannot call this host.`
        : `Peer ${peers} 尚未設定 Inbound Token，對方無法呼叫本機`;
    }
    case "MIGRATION_BACKUP_PRESENT": {
      const count = Number(p.count) || 0;
      return isEn
        ? `Detected ${count} legacy migration backup file(s) containing plaintext tokens. Remove or archive them securely after verifying the upgrade.`
        : `偵測到 ${count} 個舊版遷移備份檔（內含明文 Token），確認升級正常後請於管理控制台清除或妥善封存`;
    }
    default:
      return String(p.message || code || "");
  }
}

/**
 * 後端雙語訊息字典。
 */
export const SERVER_TEXTS = Object.freeze({
  "zh-TW": {
    acpEmptyReply: "（已完成處理，無額外文字輸出）",
    acpReplyFailedPrefix: "自動回覆失敗：",
    dashboardOpened: ({ port, peerCount, inboundTotal, pendingInbound, outboundTotal }) =>
      `Antigravity A2A 看板已開啟（Port ${port}，${peerCount} 個 Peers，收件 ${inboundTotal} 筆 / 待處理 ${pendingInbound} 筆，已發送 ${outboundTotal} 筆）。`,
    snippetNotSet: "<尚未設定>",
    snippetCopyHint: ({ setupUrl }) => `<請由 ${setupUrl} 複製>`,
    snippetInboundComment: ({ label }) =>
      `# ${label} → Antigravity（對方呼叫本機時使用，對應本機此 Peer 的 Inbound Token）`,
    snippetOutboundComment: ({ label }) =>
      `# Antigravity → ${label}（本機呼叫對方時使用，對應本機此 Peer 的 Outbound Token）`,
  },
  en: {
    acpEmptyReply: "(Completed with no additional text output)",
    acpReplyFailedPrefix: "Auto-reply failed: ",
    dashboardOpened: ({ port, peerCount, inboundTotal, pendingInbound, outboundTotal }) =>
      `Antigravity A2A dashboard opened (Port ${port}, ${peerCount} peer(s), ${inboundTotal} inbound / ${pendingInbound} pending, ${outboundTotal} outbound).`,
    snippetNotSet: "<not set>",
    snippetCopyHint: ({ setupUrl }) => `<copy from ${setupUrl}>`,
    snippetInboundComment: ({ label }) =>
      `# ${label} -> Antigravity (used when the peer calls this host; matches this peer's Inbound Token)`,
    snippetOutboundComment: ({ label }) =>
      `# Antigravity -> ${label} (used when this host calls the peer; matches this peer's Outbound Token)`,
  },
});

/**
 * 取得後端雙語文案。
 */
export function tServer(locale, key, params = {}) {
  const dict = locale === "en" ? SERVER_TEXTS.en : SERVER_TEXTS["zh-TW"];
  const entry = dict[key];
  if (typeof entry === "function") return entry(params);
  return entry || String(key);
}
