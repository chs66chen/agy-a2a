/**
 * Antigravity A2A 輔助側邊欄即時看板（MCP App 前端 v1.7.0）
 *
 * 使用官方 @modelcontextprotocol/ext-apps SDK 與 Antigravity 宿主通訊：
 * - 先註冊 ontoolinput / ontoolresult / onhostcontextchanged，再呼叫 connect()
 * - 透過 app.callServerTool() 呼叫後端 App 專用工具（a2a_app_*）
 * - 支援深淺色主題即時跟隨 Antigravity
 * - 支援繁體中文（zh-TW）與英文（en）即時切換
 */

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "Antigravity A2A 看板", version: "1.7.0" }, {});
const LANG_STORAGE_KEY = "agy_a2a_dashboard_locale";

const I18N = {
  "zh-TW": {
    autoRefresh: "自動更新",
    refresh: "重新整理",
    setupPage: "設定頁",
    langBtn: "EN",
    langTitle: "Switch to English",
    tabsAria: "A2A 看板分頁",
    tabStatus: "連線狀態",
    tabMessages: "溝通內容",
    tabSend: "快速發訊",
    loading: "正在載入 Antigravity A2A 狀態...",
    securityWarnings: (n) => `安全警示（${n}）`,
    localNode: "本機 Antigravity 節點",
    listening: (port) => `Port ${port} 監聽中`,
    notListening: "未監聽",
    acpRunning: (n) => `ACP 運作中 (${n})`,
    acpStandby: "ACP 待命中",
    acpDisabled: "ACP 已停用",
    statPeers: "已設定 Peers",
    statInbound: "收件總數",
    statPending: "待處理",
    statOutbound: "已發送",
    acpMode: "ACP 模式",
    remotePeers: "遠端 Peers 狀態",
    pingAll: "全部檢測",
    noPeers: "尚未設定任何 A2A Peer，請至本機設定頁新增。",
    defaultBadge: "預設",
    pingUnchecked: "未檢測",
    pingChecking: "檢測中...",
    pingOk: (ms) => `連線正常 · ${ms}ms`,
    pingFail: "無法連線",
    pingErrFallback: "連線失敗",
    btnPing: "檢測連線",
    btnQuickSend: "快速發訊",
    btnViewLog: "查看紀錄",
    stCompleted: "已完成",
    stWorking: "處理中",
    stFailed: "失敗",
    stCanceled: "已取消",
    tkDuplicate: "Inbound 重複",
    tkSameInOut: "收發同組",
    tkMissingIn: "未設 Inbound",
    tkShared: "共用 Token",
    tkIndependent: "收發獨立",
    allPeers: "全部對象",
    allDirs: "全部方向",
    onlyIn: "僅看傳入",
    onlyOut: "僅看送出",
    filterPeerAria: "篩選對象",
    filterDirAria: "篩選方向",
    countLabel: (n) => `${n} 筆`,
    dirOut: "📤 送出",
    dirIn: "📥 傳入",
    acpAutoReplied: "ACP 自動回覆",
    replyFromPeer: "對方回覆",
    replyFromAgy: "Antigravity 回覆",
    replyPlaceholder: "輸入回覆內容...",
    btnReply: "回覆",
    noMessages: "目前沒有符合篩選條件的溝通紀錄。",
    sendTitle: "主動發送 A2A 訊息",
    targetPeer: "目標代理",
    noPeerOpt: "（尚無可用 Peer）",
    msgContent: "訊息內容（Ctrl + Enter 快速送出）",
    sendPlaceholder: "輸入要傳送給 OpenClaw 或 Hermes 的訊息...",
    sendHint: "送出後會自動寫入「溝通內容」時間軸",
    btnSending: "傳送中...",
    btnSend: "送出訊息",
    refreshFailed: (e) => `更新失敗：${e}`,
    sendFailed: (e) => `送出失敗：${e}`,
    sendFailedPlain: "送出失敗",
    sendOk: (peer, text) => `已收到 ${peer} 回覆：\n${text || "（已完成）"}`,
    replyFailed: (e) => `回覆失敗：${e}`,
  },
  en: {
    autoRefresh: "Auto Refresh",
    refresh: "Refresh",
    setupPage: "Settings",
    langBtn: "中",
    langTitle: "切換至繁體中文",
    tabsAria: "A2A Dashboard Tabs",
    tabStatus: "Status",
    tabMessages: "Messages",
    tabSend: "Send",
    loading: "Loading Antigravity A2A status...",
    securityWarnings: (n) => `Security Warnings (${n})`,
    localNode: "Local Antigravity Node",
    listening: (port) => `Listening on ${port}`,
    notListening: "Not Listening",
    acpRunning: (n) => `ACP Running (${n})`,
    acpStandby: "ACP Standby",
    acpDisabled: "ACP Disabled",
    statPeers: "Configured Peers",
    statInbound: "Inbound Total",
    statPending: "Pending",
    statOutbound: "Outbound",
    acpMode: "ACP Mode",
    remotePeers: "Remote Peers",
    pingAll: "Ping All",
    noPeers: "No A2A peers configured yet. Add one in the local Settings page.",
    defaultBadge: "Default",
    pingUnchecked: "Unchecked",
    pingChecking: "Checking...",
    pingOk: (ms) => `Online · ${ms}ms`,
    pingFail: "Unreachable",
    pingErrFallback: "Connection failed",
    btnPing: "Ping",
    btnQuickSend: "Send",
    btnViewLog: "Logs",
    stCompleted: "Completed",
    stWorking: "Working",
    stFailed: "Failed",
    stCanceled: "Canceled",
    tkDuplicate: "Duplicate Inbound",
    tkSameInOut: "Same In/Out",
    tkMissingIn: "No Inbound",
    tkShared: "Shared Token",
    tkIndependent: "Independent",
    allPeers: "All Peers",
    allDirs: "All Directions",
    onlyIn: "Inbound Only",
    onlyOut: "Outbound Only",
    filterPeerAria: "Filter peer",
    filterDirAria: "Filter direction",
    countLabel: (n) => `${n} item(s)`,
    dirOut: "📤 Outbound",
    dirIn: "📥 Inbound",
    acpAutoReplied: "ACP Auto-Reply",
    replyFromPeer: "Peer Reply",
    replyFromAgy: "Antigravity Reply",
    replyPlaceholder: "Type a reply...",
    btnReply: "Reply",
    noMessages: "No messages match the current filters.",
    sendTitle: "Send A2A Message",
    targetPeer: "Target Peer",
    noPeerOpt: "(No peers available)",
    msgContent: "Message (Ctrl + Enter to send)",
    sendPlaceholder: "Type a message to send to OpenClaw or Hermes...",
    sendHint: "Sent messages are added to the Messages timeline automatically",
    btnSending: "Sending...",
    btnSend: "Send Message",
    refreshFailed: (e) => `Refresh failed: ${e}`,
    sendFailed: (e) => `Send failed: ${e}`,
    sendFailedPlain: "Send failed",
    sendOk: (peer, text) => `Reply from ${peer}:\n${text || "(Completed)"}`,
    replyFailed: (e) => `Reply failed: ${e}`,
  },
};

function normLang(val) {
  if (typeof val !== "string") return "";
  const s = val.trim().toLowerCase();
  if (s.startsWith("en")) return "en";
  if (s.startsWith("zh")) return "zh-TW";
  return "";
}

function readStoredLang() {
  try {
    return normLang(localStorage.getItem(LANG_STORAGE_KEY) || "");
  } catch {
    return "";
  }
}

function writeStoredLang(lang) {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {}
}

const storedLang = readStoredLang();

const state = {
  lang: storedLang || normLang(navigator.language || "") || "en",
  langOverridden: Boolean(storedLang),
  snapshot: null,
  activeTab: "status",
  filterPeer: "all",
  filterDir: "all",
  autoRefresh: true,
  refreshTimer: null,
  pingResults: {}, // peerName -> { ok, latencyMs, summaryName, version, error }
  pingBusy: {}, // peerName -> boolean
  canOpenLinks: false,
  lastSendNotice: null, // { ok, text }
  sending: false,
  errorText: "",
};

function t(key, ...args) {
  const dict = I18N[state.lang] || I18N["zh-TW"];
  const val = dict[key];
  if (typeof val === "function") return val(...args);
  return val !== undefined ? val : (I18N["zh-TW"][key] || key);
}

function formatWarning(w) {
  if (!w) return "";
  const p = w.params || {};
  const isEn = state.lang === "en";
  switch (w.code) {
    case "BIND_ALL_INTERFACES": {
      const host = p.host || "0.0.0.0";
      return isEn
        ? `Listening on ${host} (all network interfaces). Consider binding to a single VPN / LAN interface IP.`
        : `目前監聽 ${host}（所有網路介面），建議改綁單一 VPN / 內網介面 IP`;
    }
    case "PUBLIC_INTERFACE_EXPOSED": {
      const ifaces = Array.isArray(p.interfaces) ? p.interfaces.join(", ") : String(p.interfaces || "");
      return isEn
        ? `Detected public IP interface (${ifaces}) while listening on all interfaces${p.hasAllowlist ? "; the allowlist still blocks non-LAN requests, but the port remains scannable." : "; the service may be exposed to the public internet."}`
        : `偵測到公網 IP 介面（${ifaces}）且目前監聽所有介面${p.hasAllowlist ? "；來源白名單仍會擋下非內網請求，但 Port 依然可被掃描" : "，服務可能暴露於公網"}`;
    }
    case "BIND_PUBLIC_ADDRESS":
      return isEn
        ? `Directly binding to public address ${p.address || ""}, which strictly violates the LAN / VPN-only policy.`
        : `目前直接監聽公網位址 ${p.address || ""}，嚴重違反僅限內網 / VPN 使用原則`;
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
      const peers = Array.isArray(p.peers) ? p.peers.join(isEn ? ", " : "、") : String(p.peers || "");
      return isEn
        ? `Peers ${peers} share the same Inbound Token, making caller identity ambiguous. Please rotate distinct tokens for each peer.`
        : `Peer ${peers} 使用相同的 Inbound Token，無法區分來源身分，請為各 Peer 輪替獨立 Token`;
    }
    case "SAME_TOKEN_BOTH_DIRECTIONS": {
      const peers = Array.isArray(p.peers) ? p.peers.join(isEn ? ", " : "、") : String(p.peers || "");
      return isEn
        ? `Peers ${peers} use the same token for both inbound and outbound traffic. If either side leaks, both directions are compromised.`
        : `Peer ${peers} 收發使用同一組 Token，任一端外洩即雙向失守，建議分開設定`;
    }
    case "MISSING_INBOUND_TOKEN": {
      const peers = Array.isArray(p.peers) ? p.peers.join(isEn ? ", " : "、") : String(p.peers || "");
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
      return String(w.message || w.code || "");
  }
}

function syncLangFromSnapshot(snap, hostLocale = "") {
  if (state.langOverridden || !snap) return;
  const fromSnap = normLang(snap.locale === "auto" ? "" : snap.locale || "");
  const fromHost = normLang(hostLocale || "");
  const fromResolved = normLang(snap.resolvedLocale || "");
  const next = fromSnap || fromHost || fromResolved || state.lang;
  if (next && next !== state.lang) state.lang = next;
}

function escapeHtml(val) {
  return String(val ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

function formatTime(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(state.lang === "en" ? "en-US" : "zh-TW", { hour12: false });
}

function statusPill(st) {
  if (st === "TASK_STATE_COMPLETED") return `<span class="pill ok">${escapeHtml(t("stCompleted"))}</span>`;
  if (st === "TASK_STATE_WORKING") return `<span class="pill warn">${escapeHtml(t("stWorking"))}</span>`;
  if (st === "TASK_STATE_FAILED") return `<span class="pill err">${escapeHtml(t("stFailed"))}</span>`;
  if (st === "TASK_STATE_CANCELED") return `<span class="pill">${escapeHtml(t("stCanceled"))}</span>`;
  return `<span class="pill">${escapeHtml(st || "-")}</span>`;
}

function tokenModePill(mode) {
  if (mode === "duplicate") return `<span class="pill err">${escapeHtml(t("tkDuplicate"))}</span>`;
  if (mode === "same_in_out") return `<span class="pill warn">${escapeHtml(t("tkSameInOut"))}</span>`;
  if (mode === "missing_inbound") return `<span class="pill warn">${escapeHtml(t("tkMissingIn"))}</span>`;
  if (mode === "shared") return `<span class="pill warn">${escapeHtml(t("tkShared"))}</span>`;
  return `<span class="pill ok">${escapeHtml(t("tkIndependent"))}</span>`;
}

function renderStatusTab(snap) {
  const srv = snap.server || {};
  const ar = snap.autoReply || {};
  const stats = snap.stats || {};
  const addrs = Array.isArray(snap.localAddresses) ? snap.localAddresses : [];
  const peers = Array.isArray(snap.peers) ? snap.peers : [];
  const warnings = Array.isArray(snap.securityWarnings) ? snap.securityWarnings : [];

  const warnHtml = warnings.length
    ? `<div class="card" style="display:flex;flex-direction:column;gap:5px;border-color:var(--warn)">
         <strong style="font-size:12px;color:var(--warn)">${escapeHtml(t("securityWarnings", warnings.length))}</strong>
         ${warnings.map((w) => {
           const cls = w.level === "critical" ? "err" : (w.level === "warn" ? "warn" : "");
           const icon = w.level === "critical" ? "⛔" : (w.level === "warn" ? "⚠️" : "ℹ️");
           return `<div style="display:flex;align-items:flex-start;gap:6px;font-size:11.5px">
                     <span class="pill ${cls}" style="flex-shrink:0">${icon}</span>
                     <span>${escapeHtml(formatWarning(w))}</span>
                   </div>`;
         }).join("")}
       </div>`
    : "";

  const localKv = addrs.length
    ? addrs.map((a) => `<div class="kv-k">${escapeHtml(a.interface)}</div><div class="kv-v">${escapeHtml(a.rpcUrl)}</div>`).join("")
    : `<div class="kv-k">RPC URL</div><div class="kv-v">${escapeHtml(srv.rpcUrl || "-")}</div>`;

  const peerCards = peers.length
    ? peers.map((p) => {
        const pr = state.pingResults[p.name];
        const busy = Boolean(state.pingBusy[p.name]);
        let badge = `<span class="pill">${escapeHtml(t("pingUnchecked"))}</span>`;
        let detail = "";
        if (busy) {
          badge = `<span class="pill warn">${escapeHtml(t("pingChecking"))}</span>`;
        } else if (pr) {
          badge = pr.ok
            ? `<span class="pill ok">${escapeHtml(t("pingOk", pr.latencyMs))}</span>`
            : `<span class="pill err">${escapeHtml(t("pingFail"))}</span>`;
          detail = pr.ok
            ? `<div class="peer-url">${escapeHtml(pr.summaryName || p.name)} (v${escapeHtml(pr.version || "-")})</div>`
            : `<div class="peer-url" style="color:var(--err)">${escapeHtml(pr.error || t("pingErrFallback"))}</div>`;
        }
        return `
          <div class="peer-card">
            <div class="card-head" style="margin-bottom:0">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <strong style="font-size:13px">${escapeHtml(p.name)}</strong>
                ${p.isDefault ? `<span class="pill accent">${escapeHtml(t("defaultBadge"))}</span>` : ""}
                ${tokenModePill(p.tokenMode)}
              </div>
              ${badge}
            </div>
            <div class="peer-url">${escapeHtml(p.url)}${escapeHtml(p.rpcPath || "/a2a/v1")}</div>
            ${detail}
            <div style="display:flex;gap:6px;margin-top:2px">
              <button class="sm" data-ping="${escapeHtml(p.name)}" ${busy ? "disabled" : ""}>${escapeHtml(t("btnPing"))}</button>
              <button class="sm" data-jump-send="${escapeHtml(p.name)}">${escapeHtml(t("btnQuickSend"))}</button>
              <button class="sm" data-jump-log="${escapeHtml(p.name)}">${escapeHtml(t("btnViewLog"))}</button>
            </div>
          </div>`;
      }).join("")
    : `<div class="empty">${escapeHtml(t("noPeers"))}</div>`;

  return `
    ${warnHtml}
    <div class="card">
      <div class="card-head">
        <h2 class="card-title">${escapeHtml(t("localNode"))}</h2>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <span class="pill ${srv.listening ? "ok" : "err"}">${escapeHtml(srv.listening ? t("listening", srv.listenPort) : t("notListening"))}</span>
          <span class="pill ${ar.acpRunning ? "ok" : (ar.enabled ? "warn" : "")}">
            ${escapeHtml(ar.acpRunning ? t("acpRunning", ar.activeJobs || 0) : (ar.enabled ? t("acpStandby") : t("acpDisabled")))}
          </span>
        </div>
      </div>
      <div class="stats">
        <div class="stat"><div class="stat-label">${escapeHtml(t("statPeers"))}</div><div class="stat-value">${stats.peerCount ?? peers.length}</div></div>
        <div class="stat"><div class="stat-label">${escapeHtml(t("statInbound"))}</div><div class="stat-value">${stats.inboundTotal ?? 0}</div></div>
        <div class="stat"><div class="stat-label">${escapeHtml(t("statPending"))}</div><div class="stat-value">${stats.pendingInbound ?? 0}</div></div>
        <div class="stat"><div class="stat-label">${escapeHtml(t("statOutbound"))}</div><div class="stat-value">${stats.outboundTotal ?? 0}</div></div>
      </div>
      <div class="kv">
        ${localKv}
        <div class="kv-k">${escapeHtml(t("acpMode"))}</div>
        <div class="kv-v">${escapeHtml(ar.effort || "default")} / ${escapeHtml(ar.mode || "auto")} ${ar.sandbox ? "(sandbox)" : ""}</div>
      </div>
    </div>

    <div class="card-head" style="margin-bottom:0">
      <h2 class="card-title">${escapeHtml(t("remotePeers"))}</h2>
      <button class="sm" id="btn-ping-all">${escapeHtml(t("pingAll"))}</button>
    </div>
    <div class="peer-grid">${peerCards}</div>
  `;
}

function renderMessagesTab(snap) {
  const peers = Array.isArray(snap.peers) ? snap.peers : [];
  const allMsgs = Array.isArray(snap.messages) ? snap.messages : [];
  const filtered = allMsgs.filter((m) => {
    if (state.filterDir !== "all" && m.direction !== state.filterDir) return false;
    if (state.filterPeer !== "all" && m.peer !== state.filterPeer) return false;
    return true;
  });

  const peerOptions = [`<option value="all">${escapeHtml(t("allPeers"))}</option>`]
    .concat(peers.map((p) => `<option value="${escapeHtml(p.name)}" ${state.filterPeer === p.name ? "selected" : ""}>${escapeHtml(p.name)}</option>`))
    .join("");

  const listHtml = filtered.length
    ? filtered.map((m) => {
        const isOut = m.direction === "outbound";
        const dirBadge = isOut
          ? `<span class="pill accent">${escapeHtml(t("dirOut"))}</span>`
          : `<span class="pill in">${escapeHtml(t("dirIn"))}</span>`;
        const peerBadge = m.peer ? `<span class="pill">${escapeHtml(m.peer)}</span>` : "";
        const acpBadge = m.autoReplied ? `<span class="pill ok">${escapeHtml(t("acpAutoReplied"))}</span>` : "";
        const replyBlock = m.replyText
          ? `<div class="msg-reply">
               <div class="msg-reply-label"><span>${escapeHtml(isOut ? t("replyFromPeer") : t("replyFromAgy"))}</span>${m.elapsedMs ? `<span>${m.elapsedMs}ms</span>` : ""}</div>
               <div>${escapeHtml(m.replyText)}</div>
             </div>`
          : "";
        const inlineReply = !isOut && m.state === "TASK_STATE_WORKING"
          ? `<div class="inline-reply">
               <input type="text" data-reply-input="${escapeHtml(m.id)}" placeholder="${escapeHtml(t("replyPlaceholder"))}" />
               <button class="sm primary" data-reply-send="${escapeHtml(m.id)}">${escapeHtml(t("btnReply"))}</button>
             </div>`
          : "";

        return `
          <article class="msg ${isOut ? "outbound" : "inbound"}">
            <div class="msg-meta">
              ${dirBadge}
              ${peerBadge}
              ${statusPill(m.state)}
              ${acpBadge}
              <span class="msg-time">${escapeHtml(formatTime(m.createdAt))}</span>
            </div>
            <div class="msg-body">${escapeHtml(m.text)}</div>
            ${replyBlock}
            ${inlineReply}
          </article>`;
      }).join("")
    : `<div class="empty">${escapeHtml(t("noMessages"))}</div>`;

  return `
    <div class="filters">
      <select id="filter-peer" aria-label="${escapeHtml(t("filterPeerAria"))}">${peerOptions}</select>
      <select id="filter-dir" aria-label="${escapeHtml(t("filterDirAria"))}">
        <option value="all" ${state.filterDir === "all" ? "selected" : ""}>${escapeHtml(t("allDirs"))}</option>
        <option value="inbound" ${state.filterDir === "inbound" ? "selected" : ""}>${escapeHtml(t("onlyIn"))}</option>
        <option value="outbound" ${state.filterDir === "outbound" ? "selected" : ""}>${escapeHtml(t("onlyOut"))}</option>
      </select>
      <span class="pill" style="margin-left:auto">${escapeHtml(t("countLabel", filtered.length))}</span>
    </div>
    <div class="timeline">${listHtml}</div>
  `;
}

function renderSendTab(snap) {
  const peers = Array.isArray(snap.peers) ? snap.peers : [];
  if (!state.sendPeer && peers.length > 0) {
    const def = peers.find((p) => p.isDefault) || peers[0];
    state.sendPeer = def.name;
  }
  const options = peers.map((p) =>
    `<option value="${escapeHtml(p.name)}" ${state.sendPeer === p.name ? "selected" : ""}>${escapeHtml(p.name)} (${escapeHtml(p.url)})</option>`
  ).join("");

  const noticeHtml = state.lastSendNotice
    ? `<div class="send-result ${state.lastSendNotice.ok ? "ok" : "err"}">${escapeHtml(state.lastSendNotice.text)}</div>`
    : "";

  return `
    <div class="card" style="display:flex;flex-direction:column;gap:8px">
      <h2 class="card-title">${escapeHtml(t("sendTitle"))}</h2>
      <label for="send-peer" style="font-size:11.5px;color:var(--text-sub)">${escapeHtml(t("targetPeer"))}</label>
      <select id="send-peer">${options || `<option value="">${escapeHtml(t("noPeerOpt"))}</option>`}</select>
      <label for="send-text" style="font-size:11.5px;color:var(--text-sub)">${escapeHtml(t("msgContent"))}</label>
      <textarea id="send-text" placeholder="${escapeHtml(t("sendPlaceholder"))}">${escapeHtml(state.draftText || "")}</textarea>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <span style="font-size:11px;color:var(--text-sub)">${escapeHtml(t("sendHint"))}</span>
        <button class="primary" id="btn-send-msg" ${state.sending || !peers.length ? "disabled" : ""}>
          ${escapeHtml(state.sending ? t("btnSending") : t("btnSend"))}
        </button>
      </div>
      ${noticeHtml}
    </div>
  `;
}

function render() {
  const root = document.getElementById("app-root");
  if (!root) return;
  document.documentElement.lang = state.lang === "en" ? "en" : "zh-Hant";

  const snap = state.snapshot;
  const listening = Boolean(snap?.server?.listening);

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <span class="dot ${snap ? (listening ? "" : "off") : "warn"}"></span>
          <h1>Antigravity A2A</h1>
        </div>
        <div class="toolbar">
          <label class="auto-toggle">
            <input type="checkbox" id="chk-auto" ${state.autoRefresh ? "checked" : ""} />
            ${escapeHtml(t("autoRefresh"))}
          </label>
          <button class="sm" id="btn-refresh">${escapeHtml(t("refresh"))}</button>
          <button class="sm" id="btn-lang" type="button" title="${escapeHtml(t("langTitle"))}">${escapeHtml(t("langBtn"))}</button>
          ${state.canOpenLinks && snap?.setupUrl ? `<button class="sm" id="btn-setup">${escapeHtml(t("setupPage"))}</button>` : ""}
        </div>
      </header>

      <div class="banner ${state.errorText ? "show" : ""}">${escapeHtml(state.errorText)}</div>

      <nav class="tabs" role="tablist" aria-label="${escapeHtml(t("tabsAria"))}">
        <button class="tab" role="tab" data-tab="status" aria-selected="${state.activeTab === "status"}">${escapeHtml(t("tabStatus"))}</button>
        <button class="tab" role="tab" data-tab="messages" aria-selected="${state.activeTab === "messages"}">${escapeHtml(t("tabMessages"))}</button>
        <button class="tab" role="tab" data-tab="send" aria-selected="${state.activeTab === "send"}">${escapeHtml(t("tabSend"))}</button>
      </nav>

      ${snap ? `
        <section class="panel ${state.activeTab === "status" ? "active" : ""}" role="tabpanel">${renderStatusTab(snap)}</section>
        <section class="panel ${state.activeTab === "messages" ? "active" : ""}" role="tabpanel">${renderMessagesTab(snap)}</section>
        <section class="panel ${state.activeTab === "send" ? "active" : ""}" role="tabpanel">${renderSendTab(snap)}</section>
      ` : `<div class="empty">${escapeHtml(t("loading"))}</div>`}
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  document.getElementById("btn-refresh")?.addEventListener("click", () => refreshState());
  document.getElementById("btn-lang")?.addEventListener("click", () => {
    state.lang = state.lang === "en" ? "zh-TW" : "en";
    state.langOverridden = true;
    writeStoredLang(state.lang);
    render();
  });
  document.getElementById("chk-auto")?.addEventListener("change", (e) => {
    state.autoRefresh = Boolean(e.target.checked);
    syncAutoRefreshTimer();
  });
  document.getElementById("btn-setup")?.addEventListener("click", () => {
    if (state.snapshot?.setupUrl) {
      app.openLink({ url: state.snapshot.setupUrl }).catch(() => {});
    }
  });

  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.getAttribute("data-tab") || "status";
      render();
    });
  });

  document.getElementById("btn-ping-all")?.addEventListener("click", async () => {
    const peers = state.snapshot?.peers || [];
    await Promise.all(peers.map((p) => pingPeer(p.name)));
  });

  document.querySelectorAll("[data-ping]").forEach((btn) => {
    btn.addEventListener("click", () => pingPeer(btn.getAttribute("data-ping")));
  });
  document.querySelectorAll("[data-jump-send]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.sendPeer = btn.getAttribute("data-jump-send");
      state.activeTab = "send";
      render();
    });
  });
  document.querySelectorAll("[data-jump-log]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filterPeer = btn.getAttribute("data-jump-log") || "all";
      state.activeTab = "messages";
      render();
    });
  });

  document.getElementById("filter-peer")?.addEventListener("change", (e) => {
    state.filterPeer = e.target.value;
    render();
  });
  document.getElementById("filter-dir")?.addEventListener("change", (e) => {
    state.filterDir = e.target.value;
    render();
  });

  document.querySelectorAll("[data-reply-send]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const taskId = btn.getAttribute("data-reply-send");
      const input = document.querySelector(`[data-reply-input="${CSS.escape(taskId)}"]`);
      const text = input?.value?.trim();
      if (text) replyTask(taskId, text);
    });
  });

  const sendPeerEl = document.getElementById("send-peer");
  if (sendPeerEl) {
    sendPeerEl.addEventListener("change", (e) => { state.sendPeer = e.target.value; });
  }
  const sendTextEl = document.getElementById("send-text");
  if (sendTextEl) {
    sendTextEl.addEventListener("input", (e) => { state.draftText = e.target.value; });
    sendTextEl.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        sendMessage();
      }
    });
  }
  document.getElementById("btn-send-msg")?.addEventListener("click", () => sendMessage());
}

async function refreshState() {
  try {
    const res = await app.callServerTool({ name: "a2a_app_state", arguments: {} });
    if (res?.structuredContent) {
      state.snapshot = res.structuredContent;
      syncLangFromSnapshot(state.snapshot, app.getHostContext()?.locale || "");
      state.errorText = "";
    }
  } catch (err) {
    state.errorText = t("refreshFailed", err?.message || err);
  }
  // 正在打字時避免在背景刷新中搶走焦點
  const activeTag = document.activeElement?.tagName;
  if (activeTag === "TEXTAREA" || activeTag === "INPUT") {
    return;
  }
  render();
}

async function pingPeer(peerName) {
  if (!peerName) return;
  state.pingBusy[peerName] = true;
  render();
  try {
    const res = await app.callServerTool({ name: "a2a_app_ping_peer", arguments: { peer: peerName } });
    const data = res?.structuredContent || {};
    state.pingResults[peerName] = {
      ok: Boolean(data.ok),
      latencyMs: data.latencyMs ?? 0,
      summaryName: data.summary?.name || peerName,
      version: data.summary?.version || "",
      error: data.error || "",
    };
  } catch (err) {
    state.pingResults[peerName] = { ok: false, latencyMs: 0, error: err?.message || String(err) };
  } finally {
    state.pingBusy[peerName] = false;
    render();
  }
}

async function sendMessage() {
  const peer = state.sendPeer;
  const text = (state.draftText || "").trim();
  if (!peer || !text || state.sending) return;
  state.sending = true;
  state.lastSendNotice = null;
  render();
  try {
    const res = await app.callServerTool({ name: "a2a_app_send", arguments: { peer, text } });
    const sc = res?.structuredContent;
    if (sc?.snapshot) state.snapshot = sc.snapshot;
    if (res?.isError) {
      state.lastSendNotice = { ok: false, text: res.content?.[0]?.text || t("sendFailedPlain") };
    } else {
      state.draftText = "";
      state.lastSendNotice = {
        ok: true,
        text: t("sendOk", peer, sc?.sendResult?.text || ""),
      };
    }
  } catch (err) {
    state.lastSendNotice = { ok: false, text: t("sendFailed", err?.message || err) };
  } finally {
    state.sending = false;
    render();
  }
}

async function replyTask(taskId, text) {
  try {
    const res = await app.callServerTool({
      name: "a2a_app_reply",
      arguments: { task_id: taskId, text, state: "completed" },
    });
    if (res?.structuredContent?.snapshot) {
      state.snapshot = res.structuredContent.snapshot;
    }
    state.errorText = "";
  } catch (err) {
    state.errorText = t("replyFailed", err?.message || err);
  }
  render();
}

function syncAutoRefreshTimer() {
  if (state.refreshTimer) {
    clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }
  if (state.autoRefresh) {
    state.refreshTimer = setInterval(() => {
      if (document.visibilityState !== "hidden") {
        refreshState();
      }
    }, 5000);
  }
}

function applyTheme(ctx) {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx?.locale && !state.langOverridden) {
    const next = normLang(ctx.locale);
    if (next && next !== state.lang) {
      state.lang = next;
      render();
    }
  }
}

// 必須在 connect() 前註冊事件處理器，避免遺漏初始通知
app.ontoolinput = ({ arguments: args }) => {
  if (args?.tab && ["status", "messages", "send"].includes(args.tab)) {
    state.activeTab = args.tab;
  }
  if (args?.peer) {
    state.filterPeer = args.peer;
    state.sendPeer = args.peer;
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    state.snapshot = result.structuredContent;
    syncLangFromSnapshot(state.snapshot, app.getHostContext()?.locale || "");
    state.errorText = "";
    render();
  }
};

app.onhostcontextchanged = (ctx) => applyTheme(ctx);

render();

await app.connect();
const hostCtx = app.getHostContext();
applyTheme(hostCtx);
if (state.snapshot) {
  syncLangFromSnapshot(state.snapshot, hostCtx?.locale || "");
}
state.canOpenLinks = Boolean(app.getHostCapabilities()?.openLinks);

if (!state.snapshot) {
  await refreshState();
} else {
  render();
}
syncAutoRefreshTimer();
