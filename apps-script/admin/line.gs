/**
 * 報名後台 — 新報名 LINE 通知（個人＋群組，LINE Messaging API）
 * ------------------------------------------------------------------
 * 跟 Code.gs、notify.gs、coach.gs 放在同一個 Apps Script 專案。
 * 完整設定步驟（含取得 User ID / Group ID 的 Webhook 小工具）見 docs/admin-line.md。
 *
 * Code.gs 的 syncRegistrations() 每次新增報名者到「繳費狀態」之後，
 * 除了 coach.gs 寄 Email，也會呼叫這裡的 notifyLineOfNewRegistrations_()：
 *   ・同一個活動（梯次）這次新增的報名者合成「一則」LINE 訊息
 *   ・通知對象同時支援個人與群組（自動去重）：
 *       1. 個人：該活動「負責教練Email」在「管理員」工作表對應的「LINE User ID」（U 開頭）
 *       2. 全域預設群組：透過選單「設定 LINE 預設群組 ID…」儲存的協會幹部群組（C/R 開頭）
 *       3. 活動指定群組：「活動設定」該列的「LINE通知群組ID」（選填，可填多個，也接受 U 開頭個人）
 *   ・Channel Access Token 與預設群組 ID 存在指令碼屬性（ScriptProperties），不寫在公開程式碼裡
 *   ・每筆推播都記在「寄信紀錄」，類型為「新報名LINE通知（N 位）」
 *
 * 給主檔（Code.gs）呼叫：
 *   addLineMenuItems_(menu)                         → 在「協會後台」選單加上 LINE 設定與測試項目
 *   notifyLineOfNewRegistrations_(fresh, existing)  → 同步到新報名者時推播 LINE
 *
 * 提醒：LINE Notify 已於 2025/3 停用，本模組使用 LINE 官方帳號 Messaging API（Push Message）。
 * 免費方案每月有推播則數上限，推播到群組時會依群組成員人數計次。
 */

/* ══════════════════════════════════════════════════════════════════
   設定區
   ══════════════════════════════════════════════════════════════════ */

/** LINE 訊息標題範本。可用 {活動名稱} {活動日期} {新增人數} {目前人數} {名額} */
var LINE_TITLE_TEMPLATE = '【新報名通知】{活動名稱}';

/* ══════════════════════════════════════════════════════════════════
   以下不需修改
   ══════════════════════════════════════════════════════════════════ */

var LINE_PUSH_ENDPOINT = 'https://api.line.me/v2/bot/message/push';
var LINE_PROP_TOKEN = 'LINE_CHANNEL_TOKEN';
var LINE_PROP_DEFAULT_GROUPS = 'LINE_DEFAULT_GROUP_IDS';
var LINE_LOG_TYPE = '新報名LINE通知';

/** LINE 單則文字訊息上限為 5,000 字，保留緩衝避免超過上限被拒絕。 */
var LINE_MAX_TEXT_LEN = 4500;

var LINE_ADMIN_EMAIL_HEADERS = ['Email', 'E-mail', 'email', 'EMAIL', '電子郵件', '電子信箱', '信箱'];
var LINE_ADMIN_ID_HEADERS = ['LINE User ID', 'LINE_USER_ID', 'LINE UserID', 'LINE ID', 'LINE個人ID', 'LINEID'];
var LINE_ADMIN_NAME_HEADERS = ['姓名', '中文姓名', '教練姓名', '名字', '備註'];


/* ── 選單 ────────────────────────────────────────────────────── */

/** 由主檔的 onOpen 呼叫：menu 是 SpreadsheetApp.getUi().createMenu('協會後台') 的結果。 */
function addLineMenuItems_(menu) {
  return menu
    .addItem('設定 LINE 存取權杖…', 'menuSetLineToken')
    .addItem('設定 LINE 預設群組 ID…', 'menuSetLineDefaultGroup')
    .addItem('發送 LINE 測試通知…', 'menuSendTestLine');
}

/** 選單「設定 LINE 存取權杖…」：儲存或清除 LINE Messaging API Channel Access Token。 */
function menuSetLineToken() {
  var ui = SpreadsheetApp.getUi();
  if (!lineCheckAdminUi_(ui)) return;

  var props = PropertiesService.getScriptProperties();
  var current = String(props.getProperty(LINE_PROP_TOKEN) || '').trim();
  var status = current ? '已設定（結尾 …' + current.slice(-6) + '）' : '（尚未設定）';

  var res = ui.prompt(
    '設定 LINE 存取權杖（Channel Access Token）',
    '目前狀態：' + status + '\n\n' +
    '請貼上 LINE Developers Console → Messaging API 頁籤裡的「Channel access token (long-lived)」。\n' +
    '（輸入「清除」並按確定可停用 LINE 通知。）',
    ui.ButtonSet.OK_CANCEL
  );
  if (res.getSelectedButton() !== ui.Button.OK) return;

  var raw = res.getResponseText().trim();
  if (!raw) {
    ui.alert('未變更', '沒有輸入內容，維持原本設定。若要停用請輸入「清除」。', ui.ButtonSet.OK);
    return;
  }
  if (raw === '清除' || raw.toUpperCase() === 'CLEAR') {
    props.deleteProperty(LINE_PROP_TOKEN);
    ui.alert('已清除', '已移除 LINE 存取權杖，之後同步不會發送 LINE 通知。', ui.ButtonSet.OK);
    return;
  }
  if (raw.length < 40 || /\s/.test(raw)) {
    ui.alert('格式看起來不對', 'LINE Channel Access Token 是一長串不含空白的英數字串（通常 170 字左右），請再確認是否完整複製。', ui.ButtonSet.OK);
    return;
  }
  props.setProperty(LINE_PROP_TOKEN, raw);
  ui.alert('已儲存', 'LINE 存取權杖已儲存（結尾 …' + raw.slice(-6) + '）。\n建議接著按「發送 LINE 測試通知…」確認可正常收到。', ui.ButtonSet.OK);
}

/** 選單「設定 LINE 預設群組 ID…」：所有活動新報名都會通知的協會幹部群組。 */
function menuSetLineDefaultGroup() {
  var ui = SpreadsheetApp.getUi();
  if (!lineCheckAdminUi_(ui)) return;

  var props = PropertiesService.getScriptProperties();
  var current = lineReadDefaultGroupIds_();
  var status = current.length ? current.join('、') : '（尚未設定）';

  var res = ui.prompt(
    '設定 LINE 預設群組 ID',
    '目前預設群組：' + status + '\n\n' +
    '請輸入 LINE 群組 ID（C 開頭共 33 碼，可填多個，用逗號或空白分隔）。\n' +
    '這組群組在任何活動有新報名時都會收到通知；各活動也可在「活動設定 → LINE通知群組ID」額外指定群組。\n' +
    '（輸入「清除」並按確定可取消預設群組。）',
    ui.ButtonSet.OK_CANCEL
  );
  if (res.getSelectedButton() !== ui.Button.OK) return;

  var raw = res.getResponseText().trim();
  if (!raw) {
    ui.alert('未變更', '沒有輸入內容，維持原本設定。若要取消預設群組請輸入「清除」。', ui.ButtonSet.OK);
    return;
  }
  if (raw === '清除' || raw.toUpperCase() === 'CLEAR') {
    props.deleteProperty(LINE_PROP_DEFAULT_GROUPS);
    ui.alert('已清除', '已清除預設群組，之後只會通知各活動的負責教練與「LINE通知群組ID」。', ui.ButtonSet.OK);
    return;
  }

  var tokens = lineSplitIds_(raw);
  var invalid = tokens.filter(function (id) { return !lineIsGroupOrRoomId_(id); });
  if (invalid.length) {
    ui.alert(
      '群組 ID 格式不對',
      '以下內容不是有效的 LINE 群組 ID（應為 C 或 R 開頭共 33 碼，不是 https://line.me/ti/g/… 邀請連結）：\n\n' +
      invalid.join('\n') + '\n\n取得方式請參考 docs/admin-line.md。',
      ui.ButtonSet.OK
    );
    return;
  }

  var unique = lineUnique_(tokens);
  props.setProperty(LINE_PROP_DEFAULT_GROUPS, unique.join(','));
  ui.alert('已儲存', '預設群組已設為（共 ' + unique.length + ' 個）：\n' + unique.join('\n'), ui.ButtonSet.OK);
}

/**
 * 選單「發送 LINE 測試通知…」：用假資料測試 LINE 推播（不寫入繳費狀態）。
 * 先顯示這個活動會通知哪些個人與群組，讓管理員選擇只發給自己、發給所有對象，或貼上單一 ID 測試。
 */
function menuSendTestLine() {
  var ui = SpreadsheetApp.getUi();
  if (!lineCheckAdminUi_(ui)) return;

  var token = lineReadToken_();
  if (!token) {
    ui.alert('尚未設定 LINE 存取權杖', '請先按「協會後台 → 設定 LINE 存取權杖…」填入 Channel Access Token。', ui.ButtonSet.OK);
    return;
  }

  var ev = lineAskEvent_(ui, '發送 LINE 測試通知');
  if (!ev) return;

  var adminMap = lineReadAdminLineMap_();
  var defaultGroups = lineReadDefaultGroupIds_();
  var resolved = lineResolveTargets_(ev, adminMap, defaultGroups);

  var meEmail = lineOperator_().toLowerCase();
  var meInfo = meEmail ? adminMap[meEmail] : null;
  var myLineId = meInfo && lineIsValidId_(meInfo.userId) ? meInfo.userId : '';

  var lines = [];
  lines.push('活動：' + (ev.name || ev.id) + '（' + ev.id + '）');
  lines.push('');
  lines.push('正式新報名會推播給以下對象（共 ' + resolved.targets.length + ' 個）：');
  if (resolved.targets.length) {
    resolved.targets.forEach(function (t) {
      lines.push('・[' + t.kind + '] ' + t.label + '（' + lineMaskId_(t.id) + '）');
    });
  } else {
    lines.push('・（目前沒有任何對象）');
  }
  if (resolved.missingCoaches.length) {
    lines.push('');
    lines.push('⚠ 以下負責教練在「管理員」工作表還沒填 LINE User ID：');
    lines.push('  ' + resolved.missingCoaches.join('、'));
  }
  if (resolved.invalidIds.length) {
    lines.push('');
    lines.push('⚠ 以下 ID 格式不正確，正式通知會略過：');
    resolved.invalidIds.forEach(function (x) { lines.push('  ' + x); });
  }
  lines.push('');
  lines.push('要測試發送到哪裡？請輸入：');
  lines.push('・1 = 只發給自己' + (myLineId ? '（' + lineMaskId_(myLineId) + '）' : '（管理員表尚未填你的 LINE User ID）'));
  lines.push('・2 = 發給上面列出的所有正式對象（會實際傳進群組！）');
  lines.push('・或直接貼上任一個 U… / C… / R… ID 單獨測試');

  var res = ui.prompt('發送 LINE 測試通知', lines.join('\n'), ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;

  var choice = res.getResponseText().trim();
  var targets = [];
  if (choice === '1') {
    if (!myLineId) {
      ui.alert('找不到你的 LINE User ID', '請先在「管理員」工作表你的信箱（' + (meEmail || '未知') + '）那一列填入「LINE User ID」，或直接貼上 U 開頭 ID 測試。', ui.ButtonSet.OK);
      return;
    }
    targets = [{ id: myLineId, kind: '個人', label: (meInfo && meInfo.name) || meEmail }];
  } else if (choice === '2') {
    if (!resolved.targets.length) {
      ui.alert('沒有可發送的對象', '這個活動目前沒有設定任何負責教練 LINE User ID 或群組 ID。', ui.ButtonSet.OK);
      return;
    }
    targets = resolved.targets;
  } else if (lineIsValidId_(choice)) {
    targets = [{ id: choice, kind: lineIdKind_(choice), label: '手動測試' }];
  } else {
    ui.alert('輸入無法辨識', '請輸入 1、2，或完整的 LINE User ID（U 開頭 33 碼）／群組 ID（C 開頭 33 碼）。', ui.ButtonSet.OK);
    return;
  }

  var url = typeof overviewUrl_ === 'function' ? overviewUrl_() : '';
  var sampleText = '［測試通知］\n' + buildCoachLineText_(ev, [{
    submittedAt: new Date(),
    name: '王小明',
    phone: '0912-345-678',
    email: 'sample@example.com',
    plan: ev.planCol ? '範例方案' : '',
    last5: '12345',
    due: ev.fee
  }], { count: 1, firstSync: false, overviewUrl: url });

  var okList = [], failList = [];
  targets.forEach(function (t) {
    var r = linePushText_(token, t.id, sampleText);
    var desc = '[' + t.kind + '] ' + t.label + '（' + lineMaskId_(t.id) + '）';
    if (r.ok) okList.push(desc);
    else failList.push(desc + '：' + r.error);
  });

  var msg = [];
  if (okList.length) {
    msg.push('已成功發送 ' + okList.length + ' 則測試通知：');
    okList.forEach(function (x) { msg.push('✓ ' + x); });
  }
  if (failList.length) {
    if (msg.length) msg.push('');
    msg.push('失敗 ' + failList.length + ' 則：');
    failList.forEach(function (x) { msg.push('✗ ' + x); });
  }
  if (!url) {
    msg.push('');
    msg.push('⚠ 還沒設定總覽網址，訊息裡不會有總覽連結（請按「協會後台 → 設定總覽網址…」）。');
  }
  ui.alert('LINE 測試通知結果', msg.join('\n'), ui.ButtonSet.OK);
}


/* ── 新報名自動推播（由 Code.gs syncRegistrations 呼叫）──────── */

/**
 * fresh：[{ event, regs:[{key, submittedAt, name, email, phone, plan, last5, due}] }]
 * existingRows：同步前「繳費狀態」的列（readPayments_().rows），用來算目前人數
 * 回傳 { sent, errors:[訊息] }
 */
function notifyLineOfNewRegistrations_(fresh, existingRows) {
  var result = { sent: 0, errors: [] };
  var token = lineReadToken_();
  if (!token) return result; // 還沒設定 Token 就靜默跳過

  var adminMap = lineReadAdminLineMap_();
  var defaultGroups = lineReadDefaultGroupIds_();
  var operator = lineOperator_();
  var overviewUrl = typeof overviewUrl_ === 'function' ? overviewUrl_() : '';
  var abortError = ''; // 遇到 401（權杖無效）或 429（額度用完）就不再對後續對象重複呼叫

  fresh.forEach(function (item) {
    var ev = item.event;
    var resolved = lineResolveTargets_(ev, adminMap, defaultGroups);
    resolved.invalidIds.forEach(function (warn) {
      result.errors.push(ev.id + '：LINE 通知對象格式有誤（' + warn + '）');
    });
    if (!resolved.targets.length) return;

    var before = existingRows.filter(function (p) { return p.activityId === ev.id; });
    var activeBefore = before.filter(function (p) { return p.status === REG_STATUS_OK; }).length;
    var text = buildCoachLineText_(ev, item.regs, {
      count: activeBefore + item.regs.length,
      firstSync: before.length === 0,
      overviewUrl: overviewUrl
    });

    resolved.targets.forEach(function (t) {
      var toLabel = lineRecipientLabel_(t);
      if (abortError) {
        lineLog_(ev.id, item.regs, toLabel, '失敗：' + abortError, operator);
        return;
      }
      var res = linePushText_(token, t.id, text);
      if (res.ok) {
        result.sent++;
        lineLog_(ev.id, item.regs, toLabel, '成功', operator);
      } else {
        result.errors.push(ev.id + '：LINE 通知失敗（' + toLabel + '：' + res.error + '）');
        lineLog_(ev.id, item.regs, toLabel, '失敗：' + res.error, operator);
        if (res.code === 401 || res.code === 429) abortError = res.error;
      }
    });
  });

  return result;
}


/* ── 純函式（不碰試算表與網路，方便測試）────────────────────── */

/**
 * 整理某活動要發送 LINE 通知的所有對象（個人＋預設群組＋活動群組），自動去重。
 * 回傳 { targets:[{id, kind, label}], missingCoaches:[email], invalidIds:[說明] }
 */
function lineResolveTargets_(ev, adminMap, defaultGroupIds) {
  var targets = [];
  var seen = {};
  var missingCoaches = [];
  var invalidIds = [];

  var add = function (id, kind, label) {
    if (seen[id]) return;
    seen[id] = true;
    targets.push({ id: id, kind: kind, label: label });
  };

  // 1. 個人：負責教練 Email → 查「管理員」工作表的 LINE User ID
  (ev.coachEmails || []).forEach(function (email) {
    var key = String(email || '').trim().toLowerCase();
    if (!key) return;
    var info = adminMap && adminMap[key];
    var uid = info ? String(info.userId || '').trim() : '';
    if (!uid) {
      missingCoaches.push(email);
      return;
    }
    if (!lineIsValidId_(uid)) {
      invalidIds.push('管理員 ' + email + ' 的 LINE User ID「' + uid + '」');
      return;
    }
    add(uid, lineIdKind_(uid), (info && info.name) ? info.name : email);
  });

  // 2. 全域預設群組（協會幹部群）
  (defaultGroupIds || []).forEach(function (raw) {
    var id = String(raw || '').trim();
    if (!id) return;
    if (!lineIsValidId_(id)) {
      invalidIds.push('預設群組「' + id + '」');
      return;
    }
    add(id, '預設群組', '協會幹部群');
  });

  // 3. 活動設定「LINE通知群組ID」（可填群組或額外個人）
  (ev.lineGroupIds || []).forEach(function (raw) {
    var id = String(raw || '').trim();
    if (!id) return;
    if (!lineIsValidId_(id)) {
      invalidIds.push('活動設定 LINE通知群組ID「' + id + '」');
      return;
    }
    var kind = lineIsGroupOrRoomId_(id) ? '活動群組' : '活動指定個人';
    add(id, kind, kind);
  });

  return { targets: targets, missingCoaches: missingCoaches, invalidIds: invalidIds };
}

/**
 * 組合 LINE 新報名摘要訊息（與 coach.gs 的 Email 摘要相同資訊，適合手機閱讀）。
 * 若名單過長超過 LINE_MAX_TEXT_LEN，會截斷並註明剩餘人數，確保不超過 LINE 5,000 字上限。
 */
function buildCoachLineText_(ev, regs, info) {
  var date = typeof displayDate_ === 'function' ? displayDate_(ev.date) : lineFallbackDate_(ev.date);
  var capacity = ev.capacity ? String(ev.capacity) : '不限';
  var title = LINE_TITLE_TEMPLATE
    .replace(/\{活動名稱\}/g, ev.name || ev.id)
    .replace(/\{活動日期\}/g, date)
    .replace(/\{新增人數\}/g, String(regs.length))
    .replace(/\{目前人數\}/g, String(info.count))
    .replace(/\{名額\}/g, capacity);

  var header = [title];
  if (date) header.push('日期：' + date);
  header.push('目前報名：' + info.count + ' 人（名額 ' + capacity + (ev.minimum ? '，成團 ' + ev.minimum + ' 人' : '') + '）｜新增 ' + regs.length + ' 位');
  if (ev.capacity && info.count > ev.capacity) header.push('⚠ 已超過名額，請確認是否改為備取');
  if (ev.minimum && info.count >= ev.minimum && info.count - regs.length < ev.minimum) header.push('🎉 已達成團人數');
  if (info.firstSync && regs.length > 1) header.push('（這是此活動第一次同步，以下為目前所有報名者）');

  var showPlan = regs.some(function (r) { return r.plan; });
  var blocks = regs.map(function (r, i) {
    var parts = [(i + 1) + '. ' + (r.name || '（未填姓名）')];
    var t = lineFmtTime_(r.submittedAt);
    if (t) parts.push('   時間：' + t);
    parts.push('   電話：' + (r.phone || '—'));
    parts.push('   Email：' + (r.email || '—'));
    if (showPlan) parts.push('   方案：' + (r.plan || '—'));
    var dueText = (r.due === null || r.due === undefined || r.due === '') ? '—' : 'NT$ ' + lineMoney_(r.due);
    parts.push('   後五碼：' + (r.last5 || '未填') + '｜應繳：' + dueText);
    return parts.join('\n');
  });

  var footer = info.overviewUrl
    ? '\n\n完整名單與繳費狀況（請用協會帳號開啟）：\n' + info.overviewUrl
    : '';

  var headText = header.join('\n');
  var reserve = footer.length + 40; // 預留截斷提示文字空間
  var bodyParts = [];
  var omitted = 0;
  var curLen = headText.length;

  for (var i = 0; i < blocks.length; i++) {
    var sep = i === 0 ? '\n\n' : '\n\n';
    var nextLen = curLen + sep.length + blocks[i].length;
    if (nextLen + reserve > LINE_MAX_TEXT_LEN && i > 0) {
      omitted = blocks.length - i;
      break;
    }
    bodyParts.push(blocks[i]);
    curLen = nextLen;
  }

  var text = headText + (bodyParts.length ? '\n\n' + bodyParts.join('\n\n') : '');
  if (omitted > 0) {
    text += '\n\n…（名單較長，另有 ' + omitted + ' 位請至總覽網頁查看）';
  }
  text += footer;
  return text.length > 5000 ? text.slice(0, 4990) + '…' : text;
}

/** 呼叫 LINE Messaging API Push Message。回傳 { ok:true } 或 { ok:false, code, error }。 */
function linePushText_(token, to, text) {
  try {
    var resp = UrlFetchApp.fetch(LINE_PUSH_ENDPOINT, {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({
        to: to,
        messages: [{ type: 'text', text: text }]
      }),
      muteHttpExceptions: true
    });
    var code = resp.getResponseCode();
    if (code >= 200 && code < 300) return { ok: true, code: code };

    var detail = '';
    try {
      var parsed = JSON.parse(resp.getContentText() || '{}');
      detail = parsed.message || '';
      if (parsed.details && parsed.details.length && parsed.details[0].message) {
        detail += (detail ? '：' : '') + parsed.details[0].message;
      }
    } catch (e) { /* 忽略非 JSON 回應 */ }

    if (code === 401) {
      return { ok: false, code: code, error: 'LINE 存取權杖無效或已過期，請重新設定' };
    }
    if (code === 429) {
      return { ok: false, code: code, error: '本月 LINE 推播額度已用完（HTTP 429）' };
    }
    if (code === 400) {
      return {
        ok: false, code: code,
        error: 'LINE 推播被拒' + (detail ? '（' + detail + '）' : '') + '，請確認 ID 正確且官方帳號已加好友或加入群組'
      };
    }
    return { ok: false, code: code, error: 'HTTP ' + code + (detail ? '：' + detail : '') };
  } catch (e) {
    return { ok: false, code: 0, error: String(e && e.message || e) };
  }
}

/** LINE Messaging API ID 驗證：U（個人）、C（群組）、R（多人聊天室）開頭共 33 碼。 */
function lineIsValidId_(s) {
  return /^[UCR][0-9a-f]{32}$/i.test(String(s || '').trim());
}

function lineIsGroupOrRoomId_(s) {
  return /^[CR][0-9a-f]{32}$/i.test(String(s || '').trim());
}

function lineIdKind_(s) {
  var c = String(s || '').trim().charAt(0).toUpperCase();
  if (c === 'C' || c === 'R') return '群組';
  return '個人';
}

function lineSplitIds_(raw) {
  return String(raw || '').split(/[\s,，;；、]+/)
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s; });
}

function lineUnique_(arr) {
  var seen = {}, out = [];
  arr.forEach(function (x) {
    if (seen[x]) return;
    seen[x] = true;
    out.push(x);
  });
  return out;
}

function lineMaskId_(id) {
  var s = String(id || '');
  return s.length > 10 ? s.slice(0, 5) + '…' + s.slice(-4) : s;
}

function lineRecipientLabel_(t) {
  return 'LINE(' + t.kind + ') ' + t.label + ' (' + lineMaskId_(t.id) + ')';
}


/* ── 試算表、指令碼屬性與小工具 ──────────────────────────────── */

function lineReadToken_() {
  try {
    return String(PropertiesService.getScriptProperties().getProperty(LINE_PROP_TOKEN) || '').trim();
  } catch (e) {
    return '';
  }
}

function lineReadDefaultGroupIds_() {
  try {
    return lineSplitIds_(PropertiesService.getScriptProperties().getProperty(LINE_PROP_DEFAULT_GROUPS));
  } catch (e) {
    return [];
  }
}

/**
 * 讀取「管理員」工作表的 Email → { userId, name } 對照表。
 * 找不到「LINE User ID」欄時回傳空物件，不報錯（方便還沒開始用個人通知時照常運作）。
 */
function lineReadAdminLineMap_() {
  var sheetName = typeof SHEET_ADMINS === 'string' ? SHEET_ADMINS : '管理員';
  var sh = SpreadsheetApp.getActive().getSheetByName(sheetName);
  if (!sh || sh.getLastRow() < 2) return {};

  var values = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
  var head = values[0].map(function (h) { return String(h).trim(); });

  var emailCol = lineFindHeader_(head, LINE_ADMIN_EMAIL_HEADERS);
  if (emailCol === -1) emailCol = 0; // 「管理員」A 欄固定為 Email

  var idCol = lineFindHeader_(head, LINE_ADMIN_ID_HEADERS);
  if (idCol === -1) {
    for (var i = 0; i < head.length; i++) {
      var low = head[i].toLowerCase();
      if (low.indexOf('line') !== -1 && (low.indexOf('id') !== -1 || low.indexOf('user') !== -1)) {
        idCol = i;
        break;
      }
    }
  }
  if (idCol === -1) return {};

  var nameCol = lineFindHeader_(head, LINE_ADMIN_NAME_HEADERS);
  var map = {};
  values.slice(1).forEach(function (r) {
    var email = String(r[emailCol] || '').trim().toLowerCase();
    if (!email || email.indexOf('@') === -1) return;
    var userId = String(r[idCol] || '').trim();
    var name = nameCol === -1 ? '' : String(r[nameCol] || '').trim();
    if (!map[email] || (!map[email].userId && userId)) {
      map[email] = { userId: userId, name: name };
    }
  });
  return map;
}

function lineFindHeader_(head, candidates) {
  for (var i = 0; i < candidates.length; i++) {
    var idx = head.indexOf(candidates[i]);
    if (idx !== -1) return idx;
  }
  var lowerHead = head.map(function (h) { return h.toLowerCase(); });
  for (var j = 0; j < candidates.length; j++) {
    var idx2 = lowerHead.indexOf(candidates[j].toLowerCase());
    if (idx2 !== -1) return idx2;
  }
  return -1;
}

function lineAskEvent_(ui, label) {
  var events = readEvents_();
  if (!events.length) {
    ui.alert('「活動設定」還沒有任何活動。');
    return null;
  }
  var byId = {};
  var list = events.map(function (ev) {
    byId[ev.id] = ev;
    var d = typeof displayDate_ === 'function' ? displayDate_(ev.date) : lineFallbackDate_(ev.date);
    return ev.id + '　' + ev.name + (d ? '（' + d + '）' : '');
  }).join('\n');
  var res = ui.prompt(label + '：要測試哪個活動？', '請輸入活動ID：\n\n' + list, ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return null;
  var id = res.getResponseText().trim();
  if (!byId[id]) {
    ui.alert('找不到活動ID「' + id + '」。');
    return null;
  }
  return byId[id];
}

function lineCheckAdminUi_(ui) {
  if (typeof assertAdmin_ === 'function') {
    try {
      assertAdmin_();
    } catch (e) {
      ui.alert('沒有權限', '只有「管理員」工作表內的幹部可以變更 LINE 設定或發送測試通知。', ui.ButtonSet.OK);
      return false;
    }
  }
  return true;
}

function lineLog_(activityId, regs, to, result, operator) {
  var ss = SpreadsheetApp.getActive();
  var name = typeof NOTIFY_SHEET_LOG === 'string' ? NOTIFY_SHEET_LOG : '寄信紀錄';
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, 7).setValues([['時間', '活動ID', '報名鍵', '收件人', '類型', '結果', '操作者']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  var keys = regs.map(function (r) { return r.key; }).join('\n');
  sh.appendRow([new Date(), activityId, keys, to, LINE_LOG_TYPE + '（' + regs.length + ' 位）', result, operator]);
}

function lineOperator_() {
  try {
    return Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail() || '自動同步';
  } catch (e) {
    return '自動同步';
  }
}

function lineFmtTime_(d) {
  if (!(d instanceof Date) || isNaN(d)) return '';
  return Utilities.formatDate(d, Session.getScriptTimeZone() || 'Asia/Taipei', 'MM/dd HH:mm');
}

function lineFallbackDate_(v) {
  if (v instanceof Date && !isNaN(v)) {
    return v.getFullYear() + '/' + (v.getMonth() + 1) + '/' + v.getDate();
  }
  return String(v || '');
}

function lineMoney_(v) {
  return String(Math.round(Number(v) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
