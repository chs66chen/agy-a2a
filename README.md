# AGY A2A — Antigravity 雙向多代理外掛（v1.4.0）

**語言 / Language**: 繁體中文 | [English](README.en.md)

**AGY A2A** 是一個零執行期依賴（Zero-dependency Node.js）的 Antigravity 外掛，透過標準 **Agent-to-Agent (A2A v1.0)** JSON-RPC 2.0 協定（並於遠端回傳 `-32601` 時自動相容 **v0.3 legacy** 方法），實現 **Antigravity 與 OpenClaw、Hermes 等多個代理的雙向通訊**。

外掛內建 **輔助側邊欄即時看板（MCP App）**、**Inbound HTTP Server（Port `9999`）**、**`agy acp` 常駐自動即時回覆** 與 **本機 Web 管理控制台（`/setup`）**。

> [!CAUTION]
> **嚴重警告：本外掛「一定只能在內網或加密 VPN 環境內使用」，嚴禁暴露於公網！**
>
> 本外掛的 Inbound A2A Server 預設採用明文 **HTTP** 監聽 `0.0.0.0:9999`，且預設啟用 `agy acp` 自動即時回覆。**絕對禁止**將 Port `9999` 透過路由器轉發、防火牆放行或雲端安全群組直接暴露於公開網際網路或公共 Wi-Fi，亦**不保證不會發生任何故障、安全漏洞或資料外洩問題**。
>
> 僅建議於下列受信任的隔離網路內使用：
> - **受信任的區域內網（LAN）**：家庭或辦公室私有網段，並搭配防火牆限制來源 IP / 網段
> - **加密 VPN 環境**：例如 Tailscale、WireGuard、ZeroTier 等點對點加密私人網路
>
> 若確實有跨網需求，請務必透過 VPN，或於前置反向代理自行啟用 HTTPS / TLS 與存取控管。詳見文末 [免責聲明（Disclaimer）](#免責聲明disclaimer)。

---

## 核心特色

- **標準雙向 A2A v1.0 協定**：
  - **Outbound（Antigravity → 其他代理）**：支援多 Peer 管理（如 `openclaw`、`hermes` 及自訂代理），支援探索 Agent Card、派發任務（`SendMessage`）、查詢（`GetTask`）與取消（`CancelTask`），並自動相容 v0.3 legacy（`message/send`、`tasks/get`、`tasks/cancel`）。
  - **Inbound（其他代理 → Antigravity）**：內建 HTTP Server（預設 `0.0.0.0:9999`），同時支援共用 Token 與各 Peer 獨立專屬 Token，並自動識別並記錄來源名稱（`fromPeer`）。
- **輔助側邊欄即時看板（MCP App）**：可掛載於右側輔助側邊欄與左側主側邊欄，即時檢視本機節點與 ACP 狀態、檢測各 Peer 延遲、瀏覽雙向溝通時間軸（📥 傳入 / 📤 送出）、內嵌快速回覆與主動發訊。
- **`agy acp` 常駐自動即時回覆（預設啟用）**：透過常駐複用 `agy acp` stdio 子程序處理傳入訊息（免每次冷啟動），支援依 `contextId` 自動延續多輪對話。
- **本機 Web 管理控制台（`/setup`）**：嚴格限制僅供本機 loopback（`127.0.0.1` / `::1`）存取，免編輯 JSON 即可可視化管理所有 Peer、產生 256-bit Token、一鍵測試連線、調整 Port 與 ACP 參數，並即時複製對端設定範本。
- **零殘留生命週期**：綁定 Antigravity MCP 生命週期，開啟時自動啟動 Port `9999`，關閉時自動終止 `agy acp` 子程序並釋放 Port。

---

## 專案目錄結構

```text
agy-a2a/
├── plugin.json               # Antigravity 外掛描述檔
├── mcp_config.json           # MCP Server 啟動設定
├── peers.example.json        # 設定檔範例（不含真實連線與 Token）
├── README.md                 # 專案說明文件（繁體中文）
├── README.en.md              # 專案說明文件（英文）
├── LICENSE                   # MIT 授權條款
├── docs/
│   ├── INSTALL.md            # 詳細安裝教學（繁體中文）
│   └── INSTALL.en.md         # 詳細安裝教學（英文）
├── rules/
│   └── AGENTS.md             # Antigravity 使用規範與 Token 安全原則
├── skills/
│   └── agy-a2a/
│       └── SKILL.md          # Agent 操作指南技能檔
├── server/
│   ├── a2a_mcp_server.mjs    # 零依賴雙向 MCP + Inbound HTTP Server 主程式
│   ├── acp_client.mjs        # 常駐 agy acp stdio Client
│   ├── setup_ui.mjs          # 本機 Web 管理控制台 HTML 產生器
│   ├── dashboard.html        # 打包後的自包含 MCP App 看板頁面
│   └── test_a2a_mcp.mjs      # 20 項端到端自動化測試套件
└── app/                      # MCP App 看板前端原始碼與打包工具
    ├── package.json
    ├── build.mjs
    └── src/
        ├── dashboard.css
        └── dashboard.js
```

> [!NOTE]
> `peers.json`（Peer 連線與 Token 設定）與 `inbox.json`（收件匣與 `contextId → sessionId` 映射）為本機執行期自動生成的檔案，已列入 `.gitignore`，**不會**納入版控。

---

## 快速開始

完整圖文與各平台步驟請見 **[詳細安裝說明（docs/INSTALL.md）](docs/INSTALL.md)**。

1. **複製外掛至 Antigravity 外掛目錄**：
   - Windows PowerShell：
     ```powershell
     git clone https://github.com/chs66chen/agy-a2a.git "$env:USERPROFILE\.gemini\config\plugins\agy-a2a"
     ```
   - macOS / Linux：
     ```bash
     git clone https://github.com/chs66chen/agy-a2a.git ~/.gemini/config/plugins/agy-a2a
     ```
2. **重新啟動 Antigravity**：外掛會自動載入、啟動本機 Port `9999`，並在尚未設定 Token 時自動產生 256-bit 安全 Token 寫入 `peers.json`。
3. **開啟本機 Web 管理控制台進行設定**：
   - 在瀏覽器開啟 `http://127.0.0.1:9999/setup`
   - 新增或編輯你的 VPN / 內網 Peer 連線（如 OpenClaw、Hermes），並設定防火牆放行規則（詳見 [docs/INSTALL.md](docs/INSTALL.md)）。

---

## 輔助側邊欄即時看板與管理控制台

- **輔助側邊欄「A2A 看板」**：
  - 點右側輔助側邊欄右上角 **`+`** 選擇 **「A2A 看板」**
  - 或點左側側邊欄 **「AGY A2A」**
  - 或在對話中直接說「打開 A2A 看板」（呼叫 `a2a_dashboard`）
- **本機 Web 管理控制台**：
  - 網址：`http://127.0.0.1:9999/setup`（開啟 `http://127.0.0.1:9999` 會自動導向）
  - 僅允許本機 loopback（`127.0.0.1` / `::1`）存取；外部 IP 存取會直接回傳 `403 Forbidden`。

---

## MCP 工具列表

### 對話可用工具（12 個）

| 工具名稱 | 類型 | 說明 |
| :--- | :--- | :--- |
| `a2a_list_peers` | 設定 | 列出所有已設定 Peers、Token 來源與本機設定頁網址（不含 Token 明文） |
| `a2a_discover` | Outbound | 探索指定 Peer 的 Agent Card |
| `a2a_send_message` | Outbound | 傳送任務給指定 Peer（`SendMessage`，`-32601` 自動 fallback `message/send`） |
| `a2a_get_task` | Outbound | 查詢遠端任務狀態（`GetTask`，fallback `tasks/get`） |
| `a2a_cancel_task` | Outbound | 取消遠端任務（`CancelTask`，fallback `tasks/cancel`） |
| `a2a_configure_peer` | 設定 | 新增/更新 Peer（支援獨立專屬 Token）與本機 Inbound/ACP 參數 |
| `a2a_generate_token` | 設定 | 重新產生全域共用 Token（不會清空擁有獨立 `tokenEnv` 的 Peer） |
| `a2a_server_status` | Inbound | 查詢本機 Port `9999`、`acpRunning`、`rpcUrl`、`setupUrl` 與待處理任務數 |
| `a2a_inbox_list` | Inbound | 列出收件匣任務與 `fromPeer` 來源 |
| `a2a_inbox_wait` | Inbound | 長輪詢等待新傳入任務 |
| `a2a_inbox_reply` | Inbound | 人工回覆指定 `task_id` |
| `a2a_dashboard` | 看板 | 開啟 AGY A2A 輔助側邊欄即時看板 |

> 另有 4 個僅供看板前端（MCP App）內部呼叫的工具：`a2a_app_state`、`a2a_app_ping_peer`、`a2a_app_send`、`a2a_app_reply`（`visibility: ["app"]`）。

---

## `agy acp` 自動即時回覆與安全防護

收到來自對端代理的 A2A 訊息後，外掛預設透過常駐 `agy acp` 子程序即時回覆：

| 項目 | 預設值 | 說明 |
| :--- | :--- | :--- |
| `engine` | `"acp"` | 常駐複用子程序，免每次冷啟動 |
| `effort` | `"low"` | 思考強度（可調為 `low` / `medium` / `high` / `xhigh`） |
| `mode` | `"auto"` | 執行模式 |
| `sandbox` | `true` | 啟用 `--sandbox` 安全沙盒 |
| `blockingWaitMs` | `60000` | 同步等待回覆上限（毫秒） |
| `timeoutSec` | `120` | 單輪 ACP 逾時（秒） |
| `continueContext` | `true` | 依 `contextId` 映射並延續多輪 ACP `sessionId` |

內建安全防護機制：
- **VPN / 內網使用原則**：僅於受信任內網或 VPN 環境使用，避免直接暴露 HTTP Port `9999` 於公網。
- **常數時間 Token 比對**：使用 `crypto.timingSafeEqual` 驗證 Bearer Token，降低時序攻擊風險。
- **管理控制台全面防護（DNS Rebinding / CSRF / Clickjacking）**：`/setup` 與 `/api/*` 嚴格限定 `127.0.0.1` / `::1` loopback 連線與本機 `Host` 標頭，所有 `/api/*` 強制驗證 `Origin` / `Sec-Fetch-Site`、隨機 `X-AGY-Setup-Token` 與 `application/json`，並加上 `X-Frame-Options: DENY` 與 `Content-Security-Policy`。
- **禁止透過 Web API 篡改執行檔路徑**：`autoReply.agyPath` 於 `/setup` 為唯讀且禁止透過 `/api/setup` 修改；預設亦拒絕將 `agyPath` 指向 Node 腳本（`.js`/`.mjs`/`.cjs`）。
- **多 Peer 任務與 Session 隔離**：`GetTask` / `CancelTask` 強制驗證 `fromPeer` 歸屬權；`SendMessage` 拒絕重複 `taskId`，並以 `${fromPeer}:${contextId}` 隔離各 Peer 的 ACP 對話 Session。
- **SSRF、速率限制與檔案權限硬化**：Outbound URL 封鎖非 `http/https` 與常見雲端 Metadata 位址且拒絕跟隨 `3xx` 重導向；Inbound `401` 認證失敗超過門檻自動回傳 `429`；敏感設定／紀錄檔於支援平台設為 `0o600` 並限制 `inbox.json` 的 `tasks` 上限（500 筆）。
- **防遞迴與權限隔離**：`agy acp` 子程序自動注入 `OPENCLAW_A2A_INBOUND_DISABLED=1`，並在無人值守自動回覆時預設拒絕/取消反向權限請求。
- **絕不洩漏 Token 明文**：MCP 工具輸出、看板快照與錯誤訊息皆不回傳 Token 明文。

---

## HTTP 端點一覽

預設監聽位址：`0.0.0.0:9999`（可由 `peers.json` 的 `inbound.host` / `inbound.port` 或環境變數調整）

| 端點 | 存取權限 | 說明 |
| :--- | :--- | :--- |
| `GET /setup`（`/` 自動導向） | 僅限本機 loopback | 本機 Web 管理控制台 |
| `POST /a2a/v1`（相容 `/a2a`） | 需 Bearer Token | A2A JSON-RPC 2.0 端點 |
| `GET /.well-known/agent-card.json`（相容 `/.well-known/agent.json`） | VPN / 內網可讀 | 標準 Agent Card 探索端點 |
| `GET /health` | VPN / 內網可讀 | 健康檢查端點 |

### 支援的環境變數

| 變數名稱 | 說明 |
| :--- | :--- |
| `A2A_ANTIGRAVITY_TOKEN` | 覆寫全域共用 Bearer Token（優先於 `peers.json`） |
| `OPENCLAW_A2A_PORT` | 覆寫本機 Inbound 監聽 Port |
| `OPENCLAW_A2A_CONFIG` | 覆寫 `peers.json` 檔案路徑 |
| `OPENCLAW_A2A_INBOX` | 覆寫 `inbox.json` 檔案路徑 |
| `OPENCLAW_A2A_AUTO_REPLY` | 設為 `0` 強制停用自動回覆；設為 `1` 強制啟用 |
| `OPENCLAW_A2A_INBOUND_DISABLED` | 設為 `1` 停用啟動 Inbound Server（防遞迴用） |

---

## 測試與重新打包看板

### 執行端到端測試（20 項）

```bash
node server/test_a2a_mcp.mjs
```

### 重新打包輔助側邊欄看板（僅在修改 `app/src/` 時需要）

外掛已內建打包完成的 `server/dashboard.html`，一般使用者無需執行 `npm install`。若你有修改前端原始碼：

```bash
cd app
npm install
npm run build
```

---

## 免責聲明（Disclaimer）

- **僅限內網／VPN 使用**：本專案為實驗性多代理整合工具，**一定只能**在受信任的私有區域網路（內網／LAN）或加密 VPN 環境內使用。**嚴禁**將本服務暴露於公開網際網路。
- **不保證不會出問題**：本軟體依 MIT 授權條款以**「現況（AS IS）」**提供，**不提供任何明示或暗示之保證**，包含但不限於穩定性、可用性、安全性、正確性、適售性或特定用途適用性。開發者與貢獻者**不保證本外掛不會發生程式錯誤、系統當機、對話或金鑰外洩、遠端代理誤執行、提示詞注入（Prompt Injection）或任何其他安全與運作問題**。
- **風險自負**：因使用、設定不當、暴露於公網、整合第三方代理或啟用自動回覆功能所造成之任何直接、間接、偶發或衍生損害，均由使用者自行承擔全部責任與風險。
- **自動回覆提醒**：啟用 `agy acp` 自動回覆前，請自行評估工作區內檔案的敏感度與對端代理之可信度；建議搭配獨立隔離的空工作區目錄，或在不需要時關閉自動回覆改採人工回覆。

---

## 授權條款

本專案採用 [MIT License](LICENSE) 授權。
