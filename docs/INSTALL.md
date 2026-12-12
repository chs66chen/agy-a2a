# AGY A2A 詳細安裝與設定說明

**語言 / Language**: 繁體中文 | [English](INSTALL.en.md) | [返回 README](../README.md)

本文件說明如何在 **Windows**、**macOS** 與 **Linux** 上安裝、升級、設定、驗證並串接 **AGY A2A**（Antigravity 雙向多代理外掛 v1.10.1）。

> [!CAUTION]
> **嚴重警告：本外掛「一定只能在受信任內網或加密 VPN 環境內使用」！**
>
> AGY A2A 的本機 Inbound Server 預設使用明文 **HTTP** 協定監聽 Port `9999`，且預設啟用 `agy acp` 自動即時回覆。**絕對禁止**將 Port `9999` 開放或轉發至公開網際網路。僅允許於下列環境內使用：
> - **受信任的區域內網（LAN）**：家庭或公司內部私有網段（並建議搭配防火牆限制來源）
> - **加密 VPN 環境**：如 Tailscale、WireGuard、ZeroTier 等加密虛擬私人網路
>
> **免責聲明**：本軟體依「現況（AS IS）」提供，**不保證不會發生故障、安全漏洞、資料外洩或誤執行等任何問題**，使用風險由使用者自行承擔。完整條文請參閱 [README.md 免責聲明](../README.md#免責聲明disclaimer)。

---

## 1. 系統需求

- **Node.js**：**18.0 或以上**（執行期零外部依賴，僅使用 Node.js 內建模組）
- **Antigravity Desktop / CLI (`agy`)**：已安裝且可正常執行
- **Git**：用於下載與更新外掛（或改以 ZIP 下載後解壓縮）

```bash
node --version
```

---

## 2. 下載與安裝外掛

將本倉庫複製到 Antigravity 的全域外掛目錄（`~/.gemini/config/plugins/agy-a2a`）：

### Windows（PowerShell）

```powershell
$pluginDir = "$env:USERPROFILE\.gemini\config\plugins\agy-a2a"
git clone https://github.com/chs66chen/agy-a2a.git $pluginDir
```

### macOS / Linux

```bash
git clone https://github.com/chs66chen/agy-a2a.git ~/.gemini/config/plugins/agy-a2a
```

安裝完成後請**重新啟動 Antigravity**。外掛透過 `mcp_config.json` 與 Antigravity 同步啟動與關閉：
- 開啟 Antigravity：自動啟動本機 Inbound Server（預設 Port `9999`）
- 關閉 Antigravity：自動停止 `agy acp` 子程序並釋放 Port，不殘留背景行程

> [!TIP]
> 若先前安裝過舊版 `openclaw-a2a`，請先停用或移除舊目錄，避免兩者同時搶佔 Port `9999`。舊設定檔可直接複製到新目錄，啟動時會自動遷移（見第 3 節）。

---

## 3. 從舊版升級（自動遷移）

v1.5.0 起設定檔改為 **schema v2**：取消全域共用 Token，改由每個 Peer 各自擁有 **Inbound Token**（對方呼叫本機時使用）與 **Outbound Token**（本機呼叫對方時使用），並新增來源 IP 白名單與流量限制。

### 自動遷移（預設）

外掛啟動時會自動偵測舊版 `peers.json` / `inbox.json` 並升級：

- **自動備份**：先建立 `peers.json.v1.bak-<時間>`、`inbox.json.v1.bak-<時間>`，再以原子寫入產生新檔
- **連線不中斷**：原本使用共用 Token 的 Peer，收發 Token 都沿用原值，對端無需立即修改
- **預設來源白名單**：自動套用 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`100.64.0.0/10`（Tailscale）、`fc00::/7`，只允許內網／VPN 連入
- **收件匣隔離**：沒有來源的舊任務會標記為 `legacy:unknown`（任何 Peer 都無法讀取），ACP Session 對應改為依 Peer 隔離

### 手動遷移（CLI）

先預覽再執行（輸出內容不含任何 Token 明文）：

```bash
cd ~/.gemini/config/plugins/agy-a2a

# 預覽，不寫入任何檔案
node server/migrate.mjs --dry-run

# 實際遷移（自動建立備份）
node server/migrate.mjs

# 指定路徑或以 JSON 格式輸出報告
node server/migrate.mjs --config ./peers.json --inbox ./inbox.json --json
```

> [!IMPORTANT]
> 遷移後，管理控制台會對「多個 Peer 共用同一組 Inbound Token」與「收發同一組 Token」顯示警示。請盡快在 `/setup` 為每個 Peer **輪替獨立的 Inbound Token**，並向對方索取**不同的 Outbound Token**。備份檔含有 Token 明文，確認升級無誤後請妥善保存或刪除。

---

## 4. 初始化設定與 Token 管理

### 新安裝

全新安裝時不會預先建立任何 Token。透過 `/setup` 或 `a2a_configure_peer` 新增 Peer 時，系統會**自動為該 Peer 產生 256-bit Inbound Token**。

### 從範例檔建立

也可以複製 `peers.example.json` 為 `peers.json` 後再調整：

- Windows（PowerShell）：
  ```powershell
  Copy-Item "$env:USERPROFILE\.gemini\config\plugins\agy-a2a\peers.example.json" `
            "$env:USERPROFILE\.gemini\config\plugins\agy-a2a\peers.json"
  ```
- macOS / Linux：
  ```bash
  cp ~/.gemini/config/plugins/agy-a2a/peers.example.json ~/.gemini/config/plugins/agy-a2a/peers.json
  ```

### Token 欄位說明

| 欄位 | 方向 | 說明 |
| :--- | :--- | :--- |
| `inboundToken` / `inboundTokenEnv` | 對方 → Antigravity | 對方呼叫本機時必須帶上的 Bearer Token，由本機產生後交給對方 |
| `outboundToken` / `outboundTokenEnv` | Antigravity → 對方 | 本機呼叫對方時送出的 Bearer Token，由對方提供 |

- `*TokenEnv` 有設定且該環境變數存在時，優先使用環境變數的值。
- 每個 Peer 的 Inbound Token 必須不同，否則系統無法分辨來源身分。
- Inbound 與 Outbound 應使用不同的值，避免任一端外洩就雙向失守。

> [!IMPORTANT]
> `peers.json`、`inbox.json` 與遷移備份檔只存在你的本機，已透過 `.gitignore` 排除。切勿提交到任何倉庫，也不要把 Token 明文貼到公開論壇或群組。

---

## 5. 使用本機 Web 管理控制台（`/setup`）

在本機瀏覽器開啟：

```text
http://127.0.0.1:9999/setup
```

基於安全考量（v1.9.0+），此頁面只接受本機 loopback（`127.0.0.1` / `::1`）直連，並強制驗證 `Host`、`Origin` 與每次啟動隨機產生的 CSRF Token；無論直接連線或從側邊欄看板點「設定頁」，首次進入皆需貼上本機金鑰檔 `peers.json.setup-key` 中的存取金鑰（或設定 32 字元以上的 `AGY_A2A_SETUP_KEY` 環境變數）解鎖。

控制台功能（修改後立即寫入 `peers.json`，多數項目免重啟）：

1. **本機連線位址**：列出偵測到的 IPv4 介面（VPN / 區網），方便複製給對端。
2. **安全狀態與來源白名單**：
   - 顯示網路曝露與 Token 衛生警示，例如監聽所有介面、偵測到公網 IP、Token 重複、收發同一組 Token。
   - 可編輯全域 `allowedCidrs`、待處理任務上限、訊息長度上限，以及每個 Peer 的每分鐘請求上限。
3. **Peer 管理**：
   - 新增、編輯、測試、刪除 Peer。
   - 分別設定 Inbound / Outbound Token（或環境變數名稱）、Peer 專屬白名單與頻率上限。
   - 一鍵「輪替 Inbound」。
4. **Inbound 與 `agy acp` 參數**：
   - 可設定監聽 Host（建議填 VPN／內網介面 IP）、Port、Advertised URL、工作區、模型、思考強度、模式、逾時與最大並行數。
   - `agyPath` 為唯讀，只能手動編輯 `peers.json`。

> [!NOTE]
> 為防範提示詞注入，沙盒、工作區、執行模式、監聽 Host、來源白名單與 Token 環境變數**無法透過 AI 對話工具（`a2a_configure_peer`）修改**，只能在 `/setup` 操作或手動編輯 `peers.json`。對話工具也只能「停用」自動回覆，不能「啟用」。

---

## 6. 網路與防火牆設定（僅限內網 / VPN）

需要同時設定兩層防護：

1. **外掛內建來源白名單**（`inbound.allowedCidrs`）：不在白名單內的來源，所有請求（含 `/health`）都會收到 `403`。
2. **作業系統防火牆**：只放行 VPN／內網網段。

### Windows 防火牆（系統管理員 PowerShell）

只允許 **私人網路（Private）**：

```powershell
New-NetFirewallRule `
  -DisplayName "AGY A2A Inbound (LAN/VPN)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 9999 `
  -Profile Private `
  -Action Allow
```

只允許特定 VPN／內網網段（將 `<YOUR_SUBNET>` 換成實際網段）：

```powershell
New-NetFirewallRule `
  -DisplayName "AGY A2A Inbound (Restricted Subnet)" `
  -Direction Inbound `
  -Protocol TCP `
  -LocalPort 9999 `
  -RemoteAddress <YOUR_SUBNET> `
  -Action Allow
```

### Linux（UFW 範例）

```bash
sudo ufw allow from <YOUR_SUBNET> to any port 9999 proto tcp
```

> [!TIP]
> 建議把 `/setup` 中的「本機監聽 Host」改成 VPN 介面 IP（例如 Tailscale 的 `100.x.y.z`），只監聽單一介面，進一步縮小攻擊面。

---

## 7. 對端代理串接範例

以下範例使用 RFC 5737 文件保留位址（`192.0.2.10`、`192.0.2.20`）與佔位符。實際設定時，請替換為 `/setup` 中顯示的 **VPN／內網 IP** 與 Token。

### OpenClaw 範例

1. 在 `/setup` 新增 Peer `openclaw`：
   - **URL**：OpenClaw 的位址
   - **Outbound Token**：OpenClaw 提供的 Token
   - **Inbound Token**：留空會自動產生
2. 在 OpenClaw 主機的 `~/.openclaw/.env` 加入：
   ```env
   # OpenClaw → Antigravity（本機此 Peer 的 Inbound Token）
   AGY_A2A_INBOUND_TOKEN=<YOUR_INBOUND_TOKEN>
   # Antigravity → OpenClaw（本機此 Peer 的 Outbound Token）
   AGY_A2A_OUTBOUND_TOKEN=<YOUR_OUTBOUND_TOKEN>
   ```
3. 在 `~/.openclaw/openclaw.json` 的 `channels.a2a` 區塊加入下列設定（欄位語意依 OpenClaw 版本可能不同，請依實際文件對應）：
   ```json
   {
     "channels": {
       "a2a": {
         "enabled": true,
         "peers": {
           "antigravity": {
             "url": "http://192.0.2.10:9999/a2a/v1",
             "token": "${AGY_A2A_OUTBOUND_TOKEN}",
             "outboundToken": "${AGY_A2A_INBOUND_TOKEN}"
           }
         }
       }
     }
   }
   ```

### Hermes 或其他 A2A v1.0 相容代理

在 `/setup` 新增 Peer（例如 `hermes`）：

- **目標 URL**：對端的 VPN／內網位址（例如 `http://192.0.2.20:9900`）
- **JSON-RPC 路徑**：`/`（或對方實際提供的路徑）
- **Inbound Token**：自動產生後交給對方
- **Outbound Token**：填入對方提供的 Token
- **專屬來源白名單**（選填）：例如只允許 `100.64.0.0/10`

對端回連 Antigravity 時使用：

- **RPC URL**：`http://192.0.2.10:9999/a2a/v1`
- **Agent Card URL**：`http://192.0.2.10:9999/.well-known/agent-card.json`
- **Authorization Header**：`Bearer <HERMES_INBOUND_TOKEN>`

---

## 8. 安裝驗證

```bash
# 健康檢查（本機可看到詳細狀態；遠端僅回傳最小資訊）
curl http://127.0.0.1:9999/health

# Agent Card 探索
curl http://127.0.0.1:9999/.well-known/agent-card.json
```

> 若你使用反向代理（例如 Caddy / Nginx）提供 HTTPS，**僅允許轉發 `/a2a/v1` 與 `/.well-known/agent-card.json`**，嚴禁轉發 `/`、`/setup` 與 `/api/*`（程式亦會自動拒絕帶有任何代理轉發標頭的管理介面請求）。

執行完整端到端、安全防護與遷移測試（73 項）：

```bash
cd ~/.gemini/config/plugins/agy-a2a
node server/test_a2a_mcp.mjs
```

（Windows PowerShell 請改用 `$env:USERPROFILE\.gemini\config\plugins\agy-a2a`。）全部通過時會顯示 `全部 73 項 ... 測試通過！`，exit code 為 `0`。

---

## 9. 常見問題排解

| 問題 | 處理方式 |
| :--- | :--- |
| **Port `9999` 已被佔用（`EADDRINUSE`）** | 檢查是否有舊版 `openclaw-a2a` 或其他服務佔用；也可修改 `inbound.port` 或設定 `OPENCLAW_A2A_PORT`。 |
| **對端收到 `403`（白名單）** | 對端 IP 不在 `inbound.allowedCidrs` 或該 Peer 的 `allowedCidrs` 內。請確認雙方位於同一個 VPN／內網，並在 `/setup` 調整白名單。 |
| **對端收到 `401 Unauthorized`** | 對端送出的 Token 必須等於本機「該 Peer 的 Inbound Token」，而不是 Outbound Token。請確認沒有多餘的空白或換行。 |
| **對端收到 `429 Too Many Requests`** | 可能原因：認證失敗太多次、超過 Peer 每分鐘請求上限，或待處理任務已達上限。請稍候再試，或在 `/setup` 調整上限。 |
| **升級後連線中斷** | 先執行 `node server/migrate.mjs --dry-run` 檢查遷移結果；需要時可用 `peers.json.v1.bak-*` 備份還原後再次遷移。 |
| **`agy acp` 無法啟動或找不到執行檔** | 確認已安裝 `agy` CLI 並加入 `PATH`，或手動在 `peers.json` 的 `autoReply.agyPath` 填入完整路徑。 |
| **`/setup` 顯示 `403 Forbidden`** | `/setup` 只允許本機 loopback 存取，而且 `Host` 必須是 `127.0.0.1` / `localhost`。請在安裝外掛的同一台電腦開啟。 |
| **修改 `app/src/` 後看板沒有更新** | 進入 `app/` 執行 `npm install && npm run build` 重新產生 `server/dashboard.html`，再重啟 Antigravity。 |
