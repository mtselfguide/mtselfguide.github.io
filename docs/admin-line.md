# 報名後台：新報名 LINE 通知（個人＋群組）

每次報名同步（每小時自動同步、打開總覽頁、或按「協會後台 → 同步報名資料」）抓到新報名者時，除了原本的 Email 通知（`coach.gs`），同時透過 **LINE 官方帳號 Messaging API** 推播報名摘要到：

1. **個人（負責教練）**：依「活動設定」的「負責教練Email」，從「管理員」工作表找到對應的 `LINE User ID`（`U` 開頭）。
2. **全域預設群組（協會幹部群）**：設定一次後，所有未結束活動的新報名都會推播到這裡（`C` 開頭）。
3. **各活動額外群組**：填在「活動設定」該列的 `LINE通知群組ID`（選填，可填多個，也支援填額外個人 `U` 開頭 ID）。

同一場活動同一次同步的新報名者會合併成**一則**訊息，對象會自動去重（同一個群組或個人不會重複收到）。

- **推播程式**：`apps-script/admin/line.gs`（跟 `Code.gs`、`coach.gs` 放在同一個「報名後台」Apps Script 專案）
- **查 ID 用 Webhook**：`apps-script/line-webhook.gs`（獨立開一個輕量 Apps Script 專案，不碰試算表）

> **為什麼不用 LINE Notify？** LINE Notify 已於 2025 年 3 月底終止服務，目前需使用 LINE 官方帳號的 Messaging API（Push Message）。

---

## 一、準備 LINE 官方帳號（約 10 分鐘，只做一次）

1. 到 [LINE Official Account Manager](https://manager.line.biz/) 建立（或選取）協會的官方帳號。
2. 左側「設定 → 回應設定」：
   - **允許加入群組或多人聊天室**：設為 **開啟**（沒開的話無法把官方帳號拉進群組）。
   - **Webhook**：設為 **開啟**。
   - **自動回應訊息**：建議設為 **停用**（避免在群組或私訊自動回罐頭訊息）。
3. 左側「設定 → Messaging API」→ 啟用 Messaging API，接著到 [LINE Developers Console](https://developers.line.biz/console/) 打開這個 Channel：
   - 切到 **Messaging API** 分頁。
   - 拉到最下方 **Channel access token (long-lived)** → 按 **Issue** 產生權杖，先複製留著。

> ⚠️ **權杖不要寫進程式碼或放進公開 GitHub repo**。下面會透過試算表選單存進 Apps Script 的指令碼屬性（ScriptProperties）。

---

## 二、安裝到「報名後台」試算表

1. 打開「報名後台」試算表 → **擴充功能 → Apps Script**：
   - 更新 `Code.gs`（換成最新版 `apps-script/admin/Code.gs`）。
   - 左側「檔案」旁的 **＋ → 指令碼**，命名 `line`，貼上 `apps-script/admin/line.gs`。
   - 按 💾 儲存。
2. 函式下拉選單選 **`setup`** → **執行**：
   - 這次會多要求一項「連線到外部服務」的權限（呼叫 LINE API 用），請按「檢閱權限 → 允許」。
   - 執行後，「活動設定」最右邊會自動補上 **`LINE通知群組ID`** 欄、「管理員」最右邊會自動補上 **`LINE User ID`** 欄（既有欄位與資料都不會動）。
3. 右上角 **部署 → 管理部署作業 → ✏️ → 版本選「新版本」→ 部署**（讓總覽網頁觸發的同步也用到新版）。
4. 重新整理試算表，上方 **協會後台** 選單會多出三個項目：
   - `設定 LINE 存取權杖…`
   - `設定 LINE 預設群組 ID…`
   - `發送 LINE 測試通知…`
5. 按 **協會後台 → 設定 LINE 存取權杖…**，貼上剛才產生的 Channel Access Token。

---

## 三、取得個人 User ID 與群組 Group ID（獨立 Webhook 小工具）

Messaging API 需要的是系統內部的 ID（個人是 `U` 開頭共 33 碼、群組是 `C` 開頭共 33 碼），**不是** LINE 帳號 ID，也**不是** `https://line.me/ti/g/…` 邀請連結。

> **為什麼要獨立開一個 Apps Script 專案？**
> 「報名後台」網頁應用程式為了保護報名者個資，必須設為「僅限網域內使用者」；但 LINE 伺服器呼叫 Webhook 時不會登入 Google，必須設為「所有人」。把查 ID 用的 Webhook 獨立成另一個不含任何試算表權限的專案，最單純也最安全。

### 部署 Webhook 小工具（約 5 分鐘）

1. 用協會帳號開 <https://script.new> 建立新的獨立專案，命名「協會 LINE ID 查詢」。
2. 把預設程式碼換成 `apps-script/line-webhook.gs` 的全部內容並儲存。
3. 左側 **專案設定（齒輪）→ 指令碼屬性 → 新增指令碼屬性**：
   - 屬性：`LINE_CHANNEL_TOKEN`
   - 值：貼上同一個 Channel Access Token → 按「儲存指令碼屬性」。
4. 右上角 **部署 → 新增部署作業**：
   - 類型：**網頁應用程式**
   - 執行身分：**我**
   - 誰可以存取：**所有人**
   - 按「部署」並授權，複製 `/exec` 結尾的網址。
5. 回到 [LINE Developers Console](https://developers.line.biz/console/) → **Messaging API** 分頁 → **Webhook settings**：
   - 把剛剛的 `/exec` 網址貼進 **Webhook URL** → 按 **Update** → 按 **Verify**（應顯示 Success）。
   - 開啟 **Use webhook**。

### 收集 ID 並填入後台

- **個人（負責教練）**：
  1. 教練掃描官方帳號 QR Code 加好友 → 機器人會立刻私訊回覆 `U…` 開頭的 User ID（已經加過好友的話，私訊傳 `/id` 或 `查ID` 即可）。
  2. 管理員把這串 `U…` 填進「報名後台」試算表的 **「管理員」工作表 → `LINE User ID` 欄**（對應那位教練的 Email 那一列）。
- **全域預設群組（協會幹部群）**：
  1. 把官方帳號邀請進幹部群組 → 機器人進群後會立刻回覆 `C…` 開頭的 Group ID（已經在群組裡的話，在群組輸入 `/id` 或 `查ID`；其他一般聊天不會回覆）。
  2. 到「報名後台」試算表按 **協會後台 → 設定 LINE 預設群組 ID…**，貼上這串 `C…`（多個群組用逗號或空白分隔）。
- **特定活動的額外群組（選填）**：
  - 把官方帳號拉進該活動的工作群組取得 `C…`，填進「活動設定」該列的 **`LINE通知群組ID`** 欄。

> 💡 **小技巧**：所有教練與群組的 ID 都收齊後，如果你平常不需要用 `/id` 查詢，可以直接到 LINE Developers Console 把 **Use webhook** 關掉；不影響後台主動推播通知。

---

## 四、測試與驗收

1. 到「報名後台」試算表按 **協會後台 → 發送 LINE 測試通知…**，選一個活動。
2. 視窗會先列出這個活動正式推播會通知哪些教練與群組（以及哪些教練還沒填 LINE User ID、哪些 ID 格式有誤）。
3. 建議分兩步測試：
   - 先輸入 **`1`** → 只發一則 `［測試通知］` 給你自己（會讀你在「管理員」表的 `LINE User ID`），確認訊息格式與總覽連結正常。
   - 再輸入 **`2`**（或直接貼群組的 `C…` ID）→ 確認群組也能順利收到。

### 訊息內容長什麼樣子

與 Email 摘要相同，包含活動名稱、日期、目前報名人數／名額／成團人數（超額或達成團會加註提醒）、每位新報名者的報名時間／姓名／電話／Email／方案／後五碼／應繳金額，以及「報名與收費總覽」網址：

```text
【新報名通知】野營不慌張 1/9
日期：2027/1/9
目前報名：5 人（名額 8，成團 6 人）｜新增 1 位

1. 王小明
   時間：12/15 14:20
   電話：0912-345-678
   Email：sample@example.com
   後五碼：12345｜應繳：NT$ 1,600

完整名單與繳費狀況（請用協會帳號開啟）：
https://script.google.com/a/macros/mtselfguide.com/s/……/exec
```

---

## 五、運作規則與免費額度提醒

- **與 Email 互不影響**：就算某活動沒填「負責教練Email」，只要有設預設群組或 `LINE通知群組ID`，LINE 通知一樣會發；反之還沒設定 LINE Token 時，原本的 Email 通知完全不受影響。
- **紀錄查詢**：每筆 LINE 推播（成功或失敗）都會記在「寄信紀錄」工作表，類型為 `新報名LINE通知（N 位）`。
- **免費方案推播額度（重要）**：
  - LINE 官方帳號免費方案每月提供 **200 則**主動推播額度（Push Message）。
  - **推播到群組時，LINE 是依「群組內成員人數」計次**（例如把 1 則通知推到 10 人的群組，會扣 10 則額度；推給 1 位教練個人扣 1 則）。
  - Webhook 查 ID 使用的是 Reply API，完全免費、不扣額度。
  - 若協會幹部群人數較多、報名季容易超過 200 則，建議：
    1. 專門開一個精簡的「報名通知群」（只拉需要看即時報名的幾位幹部），當作預設群組；或
    2. 到 LINE Official Account Manager 升級輕用量方案。
- **暫停 LINE 通知**：按 **協會後台 → 設定 LINE 存取權杖…**，輸入 `清除` 即可停用。

---

## 六、疑難排解

| 症狀 | 原因與處理 |
| --- | --- |
| 無法把官方帳號邀請進群組 | 到 LINE Official Account Manager「設定 → 回應設定」，把「允許加入群組或多人聊天室」打開 |
| 進群組或打 `/id` 沒反應 | 確認 LINE Developers Console 的「Use webhook」已開啟、Webhook URL 按 Verify 顯示 Success，且獨立專案的指令碼屬性 `LINE_CHANNEL_TOKEN` 已設定 |
| 設定預設群組顯示「格式不對」 | 貼的可能是群組邀請連結（`https://line.me/ti/g/…`）。請用 Webhook 取得 `C` 開頭 33 碼的 Group ID |
| 推播失敗 `HTTP 401` | Channel Access Token 貼錯或已被撤銷，請重新按 **協會後台 → 設定 LINE 存取權杖…** |
| 推播失敗 `HTTP 400` | User ID / Group ID 有誤、教練尚未加官方帳號好友（或封鎖了）、或官方帳號已被踢出群組 |
| 推播失敗 `HTTP 429` | 本月 LINE 免費推播額度已用完，需等下月重置或升級方案（Email 通知不受影響） |
| 同步時出現權限錯誤（`UrlFetchApp`） | 貼完 `line.gs` 後還沒重新授權。請到 Apps Script 編輯器手動執行一次 `setup()` 並同意存取外部服務 |
