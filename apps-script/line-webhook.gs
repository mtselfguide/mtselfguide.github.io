/**
 * LINE User ID / Group ID 查詢用 Webhook（獨立 Google Apps Script 專案）
 * ------------------------------------------------------------------
 * 用途：讓協會取得負責教練的 LINE User ID（U 開頭）與群組 ID（C 開頭），
 *       填進「報名後台」的「管理員」工作表與 LINE 群組設定。
 *
 * ⚠ 為什麼要獨立開一個 Apps Script 專案，不放在報名後台裡？
 *   「報名後台」網頁應用程式必須設為「僅限網域內使用者」以保護報名者個資，
 *   但 LINE 官方伺服器呼叫 Webhook 時不會登入 Google，端點必須設為「所有人」。
 *   獨立部署這支不含任何試算表權限的輕量腳本，既可接 LINE Webhook，又不影響後台安全。
 *
 * 完整部署步驟見 docs/admin-line.md。
 *
 * 行為（全部使用 Reply API，完全免費、不扣每月推播額度）：
 *   ・有人加官方帳號好友（follow）→ 回覆他的 LINE User ID（U…）
 *   ・官方帳號被拉進群組（join）  → 回覆這個群組的 Group ID（C…）
 *   ・在私訊或群組輸入 /id 或 查ID → 回覆對應的 User ID / Group ID
 *   ・其他一般聊天訊息            → 完全靜默，不打擾群組
 *
 * 設定方式：
 *   在 Apps Script 編輯器左側「專案設定（齒輪）→ 指令碼屬性 → 新增指令碼屬性」：
 *     屬性：LINE_CHANNEL_TOKEN
 *     值：  LINE Developers Console 的 Channel access token (long-lived)
 */

var WEBHOOK_REPLY_ENDPOINT = 'https://api.line.me/v2/bot/message/reply';
var WEBHOOK_PROP_TOKEN = 'LINE_CHANNEL_TOKEN';

/** 測試網址是否存活。 */
function doGet() {
  var hasToken = !!webhookReadToken_();
  return ContentService.createTextOutput(
    'LINE ID 查詢 Webhook 運作中（LINE_CHANNEL_TOKEN：' + (hasToken ? '已設定' : '尚未設定') + '）'
  ).setMimeType(ContentService.MimeType.TEXT);
}

/** LINE Webhook 入口（部署時「誰可以存取」需選「所有人」）。 */
function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents;
    if (!raw) return webhookOk_();

    var body = JSON.parse(raw);
    var events = (body && body.events) || [];
    if (!events.length) return webhookOk_();

    var token = webhookReadToken_();
    if (!token) return webhookOk_();

    events.forEach(function (ev) {
      var replyToken = ev && ev.replyToken;
      if (!replyToken || /^0+$/.test(replyToken)) return;
      var text = buildWebhookReply_(ev);
      if (text) webhookReplyText_(token, replyToken, text);
    });
  } catch (err) {
    // 一律回 200，避免 LINE 伺服器重複重送
    console.error('LINE webhook error:', err);
  }
  return webhookOk_();
}

/**
 * 依 LINE Webhook event 決定回覆文字；不需要回覆時回傳 null。
 * 純函式，不碰網路與指令碼屬性，方便測試。
 */
function buildWebhookReply_(ev) {
  if (!ev || !ev.source) return null;
  var src = ev.source;

  if (ev.type === 'follow' && src.userId) {
    return [
      '感謝加入！你的 LINE User ID 是：',
      '',
      src.userId,
      '',
      '請把上面 U 開頭的字串複製給協會管理員，填進「報名後台 → 管理員」的「LINE User ID」欄，之後就能收到新報名通知。'
    ].join('\n');
  }

  if (ev.type === 'join') {
    var groupId = src.groupId || src.roomId || '';
    if (!groupId) return null;
    return [
      '大家好！這個群組的 LINE 群組 ID 是：',
      '',
      groupId,
      '',
      '管理員可以把上面這串 ID 設為「協會後台 → 設定 LINE 預設群組 ID…」，或填進特定活動的「LINE通知群組ID」欄。',
      '（日後隨時輸入 /id 或 查ID 都能再查一次，一般聊天不會回覆。）'
    ].join('\n');
  }

  if (ev.type === 'message' && ev.message && ev.message.type === 'text') {
    var txt = String(ev.message.text || '').trim().toLowerCase();
    if (!/^([!\/！／]?id|查\s*id|查詢\s*id)$/.test(txt)) return null;

    var lines = [];
    if (src.type === 'group' && src.groupId) {
      lines.push('【群組 ID】\n' + src.groupId);
      if (src.userId) lines.push('【你的 User ID】\n' + src.userId);
    } else if (src.type === 'room' && src.roomId) {
      lines.push('【多人聊天室 ID】\n' + src.roomId);
      if (src.userId) lines.push('【你的 User ID】\n' + src.userId);
    } else if (src.userId) {
      lines.push('【你的 LINE User ID】\n' + src.userId);
    }
    return lines.length ? lines.join('\n\n') : null;
  }

  return null;
}

function webhookReplyText_(token, replyToken, text) {
  UrlFetchApp.fetch(WEBHOOK_REPLY_ENDPOINT, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({
      replyToken: replyToken,
      messages: [{ type: 'text', text: text }]
    }),
    muteHttpExceptions: true
  });
}

function webhookReadToken_() {
  try {
    return String(PropertiesService.getScriptProperties().getProperty(WEBHOOK_PROP_TOKEN) || '').trim();
  } catch (e) {
    return '';
  }
}

function webhookOk_() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true }))
    .setMimeType(ContentService.MimeType.JSON);
}
