function handleLineWebhook(events, options) {
  var opt = options || {};
  var requestId = String(opt.requestId || Utilities.getUuid());
  var safeEvents = Array.isArray(events) ? events : [];

  recordWebhookDiagnostic("info", "handler.start", "Webhook handler started", {
    request_id: requestId,
    event_count: safeEvents.length
  });

  if (safeEvents.length === 0) {
    recordWebhookDiagnostic("info", "handler.empty", "No events in payload", {
      request_id: requestId
    });
    return { result: "ok", request_id: requestId, event_count: 0 };
  }

  var chatRows = [];
  var imageNotifications = [];
  var imageQueueAvailable = true;
  var processed = 0;
  var failed = 0;

  try {
    registerChatImageNotifications_(safeEvents);
  } catch (queueErr) {
    imageQueueAvailable = false;
    recordWebhookDiagnostic("error", "chat.image.queue.error", "Failed to queue image notifications; sending separately", {
      request_id: requestId,
      error: String(queueErr)
    });
  }

  safeEvents.forEach(function (event, index) {
    var eventType = String(event && event.type || "");
    try {
      recordWebhookDiagnostic("info", "event.received", "Event received", {
        request_id: requestId,
        index: index,
        event_type: eventType,
        message_type: String(event && event.message && event.message.type || "")
      });

      if (eventType === "message" && event.message && event.message.type === "text") {
        var userId = String(event.source && event.source.userId || "");
        var text = String(event.message.text || "");
        var ts = new Date(event.timestamp || new Date().getTime());
        var memberName = getMemberNameByLineId(userId);
        var lineName = getLineProfileName(userId);

        // ★変更①：「[安否]確認」の場合のみ安否確認を動作させ、チャット履歴には残さない
        if (isSafetyCheckMessage(text)) {
          var safetyCheckResult = handleSafetyCheckLineMessage({
            eventId: event.webhookEventId || (event.message && event.message.id) || "",
            userId: userId,
            userName: memberName,
            lineName: lineName,
            message: text,
            timestamp: ts
          });

          if (safetyCheckResult && safetyCheckResult.status === "success") {
            sendSafetyCheckReply(event.replyToken, safetyCheckResult);
          }

          processed++;
          return; // ← ここで終了するため chat シートには保存されず、管理者通知も飛ばない
        }

        // ★変更②：一般問い合わせのみ chatRows に追加（E列に reply を追加）
        chatRows.push({
          created_at: Utilities.formatDate(ts, "JST", "yyyy/MM/dd HH:mm:ss"),
          line_id: userId,
          line_name: lineName,
          name: memberName,
          reply: "",
          message: text,
          memo: ""
        });

        recordWebhookDiagnostic("info", "event.message.text", "Text message prepared for sheet", {
          request_id: requestId,
          index: index,
          user_id: userId,
          text_length: text.length
        });

      } else if (eventType === "message" && event.message && event.message.type === "image") {
        var imgUserId = String(event.source && event.source.userId || "");
        var imgMessageId = String(event.message.id || "");
        var imgTs = new Date(event.timestamp || new Date().getTime());
        var imgMemberName = getMemberNameByLineId(imgUserId);
        var imgLineName = getLineProfileName(imgUserId);

        var fileUrl = saveLineImageToDrive_(imgMessageId, imgTs, imgMemberName || imgLineName);
        var imgText = fileUrl
          ? "[画像受信]\n" + fileUrl
          : "[画像受信]（※Drive保存に失敗しました）";

        chatRows.push({
          created_at: Utilities.formatDate(imgTs, "JST", "yyyy/MM/dd HH:mm:ss"),
          line_id: imgUserId,
          line_name: imgLineName,
          name: imgMemberName,
          reply: "",
          message: imgText,
          memo: "",
          image_message_id: imgMessageId
        });

        recordWebhookDiagnostic("info", "event.message.image", "Image message prepared for sheet", {
          request_id: requestId,
          index: index,
          user_id: imgUserId,
          has_url: !!fileUrl
        });
      }

      if (eventType === "postback") {
        handlePostbackEvent(event, requestId, index);
      }

      processed++;
    } catch (eventErr) {
      failed++;
      if (eventType === "message" && event.message && event.message.type === "image" && imageQueueAvailable) {
        imageNotifications.push({
          image_message_id: String(event.message.id || ""),
          message: "[画像受信]（※画像の処理に失敗しました）"
        });
      }
      recordWebhookDiagnostic("error", "event.error", "Event handling failed", {
        request_id: requestId,
        index: index,
        event_type: eventType,
        error: String(eventErr)
      });
    }
  });

  if (chatRows.length > 0) {
    try {
      // ★変更②：E列に reply を追加した7列構成に更新
      var expectedHeaders = ["created_at", "line_id", "line_name", "name", "reply", "message", "memo"];
      var sheet = getOrCreateSheet(
        APP_CONFIG.spreadsheets.chat,
        APP_CONFIG.sheets.chatLog,
        expectedHeaders
      );
      var headerValues = sheet.getRange(1, 1, 1, expectedHeaders.length).getDisplayValues()[0];
      var headerText = headerValues.join("|");
      var expectedText = expectedHeaders.join("|");

      if (headerText !== expectedText) {
        sheet.getRange(1, 1, 1, expectedHeaders.length).setValues([expectedHeaders]);
      }

      var rowsForSheet = chatRows.map(function (row) {
        return [
          row.created_at,
          row.line_id,
          row.line_name,
          row.name,
          row.reply,
          row.message,
          row.memo
        ];
      });

      sheet.getRange(sheet.getLastRow() + 1, 1, rowsForSheet.length, expectedHeaders.length).setValues(rowsForSheet);

      recordWebhookDiagnostic("info", "sheet.write.success", "Chat history saved", {
        request_id: requestId,
        rows_written: chatRows.length,
        spreadsheet_id: APP_CONFIG.spreadsheets.chat,
        sheet_name: APP_CONFIG.sheets.chatLog
      });

      // ★変更②：alert列に「chat」を持つ管理者へLINE通知を送信
      var immediateRows = imageQueueAvailable ? chatRows.filter(function (row) {
        return !row.image_message_id;
      }) : chatRows;
      notifyChatAdmins_(immediateRows, requestId);
      notifyChatSenderReceipt_(immediateRows, requestId);
    } catch (writeErr) {
      failed++;
      chatRows.forEach(function (row) {
        if (row.image_message_id) row.message += "\n（※チャット履歴の保存に失敗しました）";
      });
      recordWebhookDiagnostic("error", "sheet.write.error", "Failed to write chat history", {
        request_id: requestId,
        rows_to_write: chatRows.length,
        spreadsheet_id: APP_CONFIG.spreadsheets.chat,
        sheet_name: APP_CONFIG.sheets.chatLog,
        error: String(writeErr)
      });
    }
  } else {
    recordWebhookDiagnostic("info", "sheet.write.skip", "No text message rows to save", {
      request_id: requestId
    });
  }

  if (imageQueueAvailable) {
    imageNotifications = imageNotifications.concat(chatRows.filter(function (row) {
      return !!row.image_message_id;
    }));
    try {
      completeChatImageNotifications_(imageNotifications);
    } catch (completeErr) {
      recordWebhookDiagnostic("error", "chat.image.queue.complete.error", "Failed to complete image notifications", {
        request_id: requestId,
        error: String(completeErr)
      });
    }
  }

  return {
    result: "ok",
    request_id: requestId,
    event_count: safeEvents.length,
    processed: processed,
    failed: failed,
    rows_pending_write: chatRows.length
  };
}

function isSafetyCheckMessage(text) {
  return String(text || "").replace(/[\s\u3000]/g, "") === "[安否]確認";
}

function sendSafetyCheckReply(replyToken, safetyCheckResult) {
  var token = APP_CONFIG.line && APP_CONFIG.line.channelAccessToken
    ? String(APP_CONFIG.line.channelAccessToken).trim()
    : "";
  var reply = String(replyToken || "").trim();

  if (!reply || !token) {
    recordWebhookDiagnostic("warn", "safety_check.reply.skip", "Safety check reply skipped: reply token or channel token missing", {
      has_reply_token: !!reply,
      has_channel_token: !!token
    });
    return;
  }

  var result = safetyCheckResult || {};
  var name = String(result.userName || "ご利用者").trim();
  var message;

  if (result.isRegistered !== true) {
    var registerUrl = String(result.registerFormUrl || "").trim();
    message = "安否確認のご連絡を受け付けました。\n\nただし、現在LINEの住民登録が確認できません。\nお名前や班の情報がないため、誰の安否確認か正しく紐付けて保管できません。\n\n次の登録フォームから、お名前と班を登録してください。";
    if (registerUrl) {
      message += "\n\n登録フォーム:\n" + registerUrl;
    }
  } else {
    message = name + "さん\n\n安否確認のご連絡を受け付けました。\n送信時刻とLINEアカウントを記録しています。\n\nご無事の場合は、このままで大丈夫です。\nお困りの場合は、町内会役員へ直接ご連絡ください。";
  }

  try {
    var response = UrlFetchApp.fetch("https://api.line.me/v2/bot/message/reply", {
      method: "post",
      contentType: "application/json; charset=UTF-8",
      headers: {
        Authorization: "Bearer " + token
      },
      payload: JSON.stringify({
        replyToken: reply,
        messages: [{ type: "text", text: message }]
      }),
      muteHttpExceptions: true
    });
    var code = response.getResponseCode();

    if (code < 200 || code >= 300) {
      recordWebhookDiagnostic("error", "safety_check.reply.error", "Safety check reply failed", {
        code: code,
        body: response.getContentText() || ""
      });
      return;
    }

    recordWebhookDiagnostic("info", "safety_check.reply.success", "Safety check reply sent", {
      code: code
    });
  } catch (err) {
    recordWebhookDiagnostic("error", "safety_check.reply.exception", "Safety check reply exception", {
      error: String(err)
    });
  }
}

function getMemberNameByLineId(userId) {
  var uid = String(userId || "").trim();
  if (!uid) return "Nodata";

  try {
    var member = handleMemberCheck({ userId: uid, displayName: "" });
    var fullName = member && member.fullName ? String(member.fullName).trim() : "";
    return fullName || "Nodata";
  } catch (_) {
    return "Nodata";
  }
}

function getLineProfileName(userId) {
  var uid = String(userId || "").trim();
  if (!uid) return "";

  var token = APP_CONFIG.line && APP_CONFIG.line.channelAccessToken
    ? String(APP_CONFIG.line.channelAccessToken).trim()
    : "";
  if (!token) return "";

  try {
    var res = UrlFetchApp.fetch("https://api.line.me/v2/bot/profile/" + encodeURIComponent(uid), {
      method: "get",
      headers: {
        Authorization: "Bearer " + token
      },
      muteHttpExceptions: true
    });

    if (res.getResponseCode() !== 200) return "";
    var data = JSON.parse(res.getContentText() || "{}");
    return String(data.displayName || "").trim();
  } catch (_) {
    return "";
  }
}

function handlePostbackEvent(event, requestId, index) {
  var data = String(event.postback && event.postback.data || "");
  if (!data) {
    recordWebhookDiagnostic("warn", "event.postback.empty", "Postback has no data", {
      request_id: requestId || "",
      index: index
    });
    return;
  }

  var params = {};
  data.split("&").forEach(function (pair) {
    var sp = pair.split("=");
    var k = sp[0];
    var v = sp.length > 1 ? decodeURIComponent(sp[1]) : "";
    params[k] = v;
  });

  if (!params.action || !params.batchId) {
    recordWebhookDiagnostic("warn", "event.postback.invalid", "Postback parameters missing", {
      request_id: requestId || "",
      index: index,
      data: data
    });
    return;
  }
  if (params.action !== "approve" && params.action !== "reject") {
    recordWebhookDiagnostic("warn", "event.postback.ignored", "Postback action ignored", {
      request_id: requestId || "",
      index: index,
      action: params.action
    });
    return;
  }

  var result = processBookroomApprovalByBatch(params.batchId, params.action);
  if (result && result.updated > 0) {
    notifyBookroomDecisionToApplicant(result, params.action);
  }
  recordWebhookDiagnostic("info", "event.postback.processed", "Postback action processed", {
    request_id: requestId || "",
    index: index,
    action: params.action,
    batch_id: params.batchId,
    updated: result && result.updated ? result.updated : 0
  });
}

function recordWebhookDiagnostic(level, phase, message, meta) {
  var record = {
    created_at: Utilities.formatDate(new Date(), "JST", "yyyy/MM/dd HH:mm:ss"),
    level: String(level || "info"),
    phase: String(phase || ""),
    message: String(message || ""),
    meta: JSON.stringify(meta || {})
  };

  try {
    if (!APP_CONFIG.spreadsheets.chat) {
      Logger.log("[WEBHOOK_LOG][%s][%s] %s %s", record.level, record.phase, record.message, record.meta);
      return;
    }

    var sheet = getOrCreateSheet(
      APP_CONFIG.spreadsheets.chat,
      APP_CONFIG.sheets.webhookLog,
      ["created_at", "level", "phase", "message", "meta"]
    );

    sheet.appendRow([record.created_at, record.level, record.phase, record.message, record.meta]);
  } catch (err) {
    Logger.log("[WEBHOOK_LOG_FALLBACK][%s][%s] %s %s / %s", record.level, record.phase, record.message, record.meta, String(err));
  }
}

/* ============================================================================
 * ★変更③：ここから下を末尾に追記（管理者通知 & 管理者専用返答ツール用API）
 * ============================================================================ */

/**
 * ユーザー名簿シートから会員マップと alert列に「chat」を持つ管理者一覧を取得
 */
function loadUsersMapAndChatAdmins_() {
  var props = PropertiesService.getScriptProperties();
  var usersSsId =
    (APP_CONFIG.spreadsheets && (APP_CONFIG.spreadsheets.member || APP_CONFIG.spreadsheets.users)) ||
    props.getProperty("USERS_SPREADSHEET_ID") ||
    "";
  var usersSheetName =
    (APP_CONFIG.sheets && (APP_CONFIG.sheets.users || APP_CONFIG.sheets.member)) ||
    "users";

  var ss = SpreadsheetApp.openById(usersSsId);
  var sheet = ss.getSheetByName(usersSheetName);
  var values = sheet ? sheet.getDataRange().getValues() : [];

  var userMap = {};
  var chatAdminIds = [];
  if (values.length < 2) return { userMap: userMap, chatAdminIds: chatAdminIds };

  var headers = values[0].map(function (h) { return String(h).trim(); });
  var idxLineId = headers.indexOf("line_id");
  var idxLineName = headers.indexOf("line_name");
  var idxName2 = headers.indexOf("name_2nd");
  var idxName1 = headers.indexOf("name_1st");
  var idxAlert = headers.indexOf("alert");

  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var lineId = idxLineId >= 0 ? String(row[idxLineId] || "").trim() : "";
    if (!lineId) continue;

    var fullName = [
      idxName2 >= 0 ? String(row[idxName2] || "").trim() : "",
      idxName1 >= 0 ? String(row[idxName1] || "").trim() : ""
    ].filter(Boolean).join(" ");
    var lineName = idxLineName >= 0 ? String(row[idxLineName] || "").trim() : "";
    var alertRaw = idxAlert >= 0 ? String(row[idxAlert] || "") : "";
    var alerts = alertRaw.split(",").map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
    var isChatAdmin = alerts.indexOf("chat") !== -1;

    userMap[lineId] = {
      lineId: lineId,
      lineName: lineName,
      name: fullName || "Nodata",
      displayName: fullName || lineName || "未登録ユーザー",
      isChatAdmin: isChatAdmin
    };

    if (isChatAdmin) {
      chatAdminIds.push(lineId);
    }
  }

  return { userMap: userMap, chatAdminIds: chatAdminIds };
}

/**
 * 新規問い合わせを alert列に「chat」を持つ管理者へLINE通知
 */
function notifyChatAdmins_(chatRows, requestId) {
  try {
    if (!chatRows || chatRows.length === 0) return true;
    var info = loadUsersMapAndChatAdmins_();
    if (!info.chatAdminIds || info.chatAdminIds.length === 0) return true;

    var adminToolUrl = "https://liff.line.me/2011489610-RLTQpxne";

    chatRows.forEach(function (row) {
      var senderDisplay = (row.name && row.name !== "Nodata")
        ? row.name
        : (row.line_name || "未登録ユーザー");
      var notifyText =
        "【新規問い合わせ】\n" +
        "送信者: " + senderDisplay + "\n" +
        "内容:\n" + String(row.message || "").trim() +
        (adminToolUrl ? "\n\n▼返答ツールを開く\n" + adminToolUrl : "");

      sendChatLineMulticast_(info.chatAdminIds, notifyText);
    });

    recordWebhookDiagnostic("info", "chat.admin.notify.success", "Chat admins notified", {
      request_id: requestId || "",
      admin_count: info.chatAdminIds.length,
      message_count: chatRows.length
    });
    return true;
  } catch (err) {
    recordWebhookDiagnostic("error", "chat.admin.notify.error", "Failed to notify chat admins", {
      request_id: requestId || "",
      error: String(err)
    });
    return false;
  }
}

/**
 * 一般問い合わせを受け付けたユーザーへLINEで受付メッセージを送信
 */
function notifyChatSenderReceipt_(chatRows, requestId) {
  var notifiedUserIds = {};
  var success = true;

  (chatRows || []).forEach(function (row) {
    var lineId = String(row.line_id || "").trim();
    if (!lineId || notifiedUserIds[lineId]) return;
    notifiedUserIds[lineId] = true;

    try {
      sendChatLinePush_(
        lineId,
        "お問い合わせを受け付けました。\n内容を確認し、担当者より順次ご回答いたします。"
      );
    } catch (err) {
      success = false;
      recordWebhookDiagnostic("error", "chat.sender.receipt.error", "Failed to send chat receipt", {
        request_id: requestId || "",
        line_id: lineId,
        error: String(err)
      });
    }
  });

  if (success && Object.keys(notifiedUserIds).length > 0) {
    recordWebhookDiagnostic("info", "chat.sender.receipt.success", "Chat receipts processed", {
      request_id: requestId || "",
      user_count: Object.keys(notifiedUserIds).length
    });
  }
  return success;
}

var CHAT_IMAGE_QUEUE_SHEET = "chat_image_notification_queue";
var CHAT_IMAGE_QUEUE_HEADERS = [
  "line_id", "line_name", "name", "last_received_ms", "items",
  "closed", "admin_sent", "receipt_sent"
];
var CHAT_IMAGE_GROUP_WINDOW_MS = 10000;
var CHAT_IMAGE_PENDING_TIMEOUT_MS = 300000;

function getChatImageQueueSheet_() {
  var sheet = getOrCreateSheet(APP_CONFIG.spreadsheets.chat, CHAT_IMAGE_QUEUE_SHEET, CHAT_IMAGE_QUEUE_HEADERS);
  var headers = sheet.getRange(1, 1, 1, CHAT_IMAGE_QUEUE_HEADERS.length).getDisplayValues()[0];
  if (headers.join("|") !== CHAT_IMAGE_QUEUE_HEADERS.join("|")) {
    throw new Error("Invalid chat image notification queue headers");
  }
  return sheet;
}

function registerChatImageNotifications_(events) {
  var images = events.filter(function (event) {
    return event && event.type === "message" && event.message && event.message.type === "image";
  });
  if (images.length === 0) return;

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheet = getChatImageQueueSheet_();
    var rows = sheet.getLastRow() > 1
      ? sheet.getRange(2, 1, sheet.getLastRow() - 1, CHAT_IMAGE_QUEUE_HEADERS.length).getValues()
      : [];
    var now = Date.now();

    images.forEach(function (event) {
      var id = String(event.message.id || "");
      var userId = String(event.source && event.source.userId || "");
      if (!id) throw new Error("Image message ID is missing");
      var target = null;
      var emptyIndex = -1;
      var duplicate = false;

      rows.forEach(function (row, index) {
        if (!row[4]) {
          if (emptyIndex < 0) emptyIndex = index;
          return;
        }
        var items = JSON.parse(String(row[4]));
        if (items.some(function (item) { return item.id === id; })) duplicate = true;
        if (userId && !row[5] && String(row[0]) === userId &&
            now - Number(row[3]) <= CHAT_IMAGE_GROUP_WINDOW_MS) {
          target = row;
        }
      });
      if (duplicate) return;
      if (!target) {
        target = [userId, "", "", now, "[]", false, false, false];
        if (emptyIndex >= 0) rows[emptyIndex] = target;
        else rows.push(target);
      }
      var items = JSON.parse(String(target[4]));
      items.push({ id: id, message: null });
      target[3] = now;
      target[4] = JSON.stringify(items);
    });

    if (rows.length) {
      sheet.getRange(2, 1, rows.length, CHAT_IMAGE_QUEUE_HEADERS.length).setValues(rows);
      SpreadsheetApp.flush();
    }
  } finally {
    lock.releaseLock();
  }
}

function completeChatImageNotifications_(notifications) {
  if (!notifications.length) return;
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheet = getChatImageQueueSheet_();
    var rows = sheet.getLastRow() > 1
      ? sheet.getRange(2, 1, sheet.getLastRow() - 1, CHAT_IMAGE_QUEUE_HEADERS.length).getValues()
      : [];
    notifications.forEach(function (notification) {
      var found = false;
      rows.forEach(function (row) {
        if (!row[4]) return;
        var items = JSON.parse(String(row[4]));
        items.forEach(function (item) {
          if (item.id === notification.image_message_id && !row[5]) {
            item.message = notification.message;
            if (notification.line_name) row[1] = notification.line_name;
            if (notification.name) row[2] = notification.name;
            found = true;
          }
        });
        row[4] = JSON.stringify(items);
      });
      if (!found) throw new Error("Pending image notification not found: " + notification.image_message_id);
    });
    if (rows.length) {
      sheet.getRange(2, 1, rows.length, CHAT_IMAGE_QUEUE_HEADERS.length).setValues(rows);
      SpreadsheetApp.flush();
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * Run using an installable time-driven trigger, once per minute.
 */
function processPendingChatImageNotifications() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheet = getChatImageQueueSheet_();
    if (sheet.getLastRow() < 2) return;
    var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, CHAT_IMAGE_QUEUE_HEADERS.length).getValues();
    var now = Date.now();

    for (var i = rows.length - 1; i >= 0; i--) {
      var row = rows[i];
      var rowNumber = i + 2;
      if (!row[4]) continue;
      if (!row[5] && now - Number(row[3]) <= CHAT_IMAGE_GROUP_WINDOW_MS) continue;

      var items = JSON.parse(String(row[4]));
      var pending = items.some(function (item) { return item.message === null; });
      if (pending && now - Number(row[3]) < CHAT_IMAGE_PENDING_TIMEOUT_MS) continue;
      if (pending) {
        items.forEach(function (item) {
          if (item.message === null) item.message = "[画像受信]（※画像の処理が完了しませんでした）";
        });
        sheet.getRange(rowNumber, 5).setValue(JSON.stringify(items));
        recordWebhookDiagnostic("error", "chat.image.queue.timeout", "Image processing did not complete", {
          line_id: String(row[0] || "")
        });
      }
      if (!row[5]) {
        sheet.getRange(rowNumber, 6).setValue(true);
        SpreadsheetApp.flush();
      }

      var notification = {
        line_id: String(row[0] || ""),
        line_name: String(row[1] || ""),
        name: String(row[2] || ""),
        message: items.map(function (item) { return item.message; }).join("\n\n")
      };
      if (!row[6] && notifyChatAdmins_([notification], "")) {
        sheet.getRange(rowNumber, 7).setValue(true);
        SpreadsheetApp.flush();
        row[6] = true;
      }
      if (!row[7] && notifyChatSenderReceipt_([notification], "")) {
        sheet.getRange(rowNumber, 8).setValue(true);
        SpreadsheetApp.flush();
        row[7] = true;
      }
      if (row[6] && row[7]) {
        sheet.getRange(rowNumber, 1, 1, CHAT_IMAGE_QUEUE_HEADERS.length).clearContent();
        SpreadsheetApp.flush();
      }
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * [API] 管理者返答ツール：権限チェック＆スレッド一覧取得
 */
function apiGetChatThreads(adminUserId) {
  var info = loadUsersMapAndChatAdmins_();
  var admin = info.userMap[String(adminUserId || "").trim()];

  if (!admin || !admin.isChatAdmin) {
    return { ok: false, error: "FORBIDDEN", message: "alert列に chat 権限がありません。" };
  }

  var sheet = getOrCreateSheet(
    APP_CONFIG.spreadsheets.chat,
    APP_CONFIG.sheets.chatLog,
    ["created_at", "line_id", "line_name", "name", "reply", "message", "memo"]
  );
  if (sheet.getLastRow() < 2) {
    return { ok: true, adminName: admin.displayName, threads: [] };
  }

  var rows = sheet.getDataRange().getValues();
  var headers = rows[0].map(function (h) { return String(h).trim(); });
  var idxCreated = headers.indexOf("created_at");
  var idxLineId = headers.indexOf("line_id");
  var idxLineName = headers.indexOf("line_name");
  var idxName = headers.indexOf("name");
  var idxReply = headers.indexOf("reply");
  var idxMessage = headers.indexOf("message");
  var idxMemo = headers.indexOf("memo");

  var threadMap = {};
  var validLineIdRegex = /^U[0-9a-fA-F]{32}$/;

  for (var i = 1; i < rows.length; i++) {
    var r = rows[i];
    var rowNumber = i + 1;
    var lineId = idxLineId >= 0 ? String(r[idxLineId] || "").trim() : "";
    var msg = idxMessage >= 0 ? String(r[idxMessage] || "") : "";
    var replyVal = idxReply >= 0 ? String(r[idxReply] || "").trim() : "";
    var memoVal = idxMemo >= 0 ? String(r[idxMemo] || "").trim() : "";

    if (!validLineIdRegex.test(lineId) || !msg.trim()) continue;
    if (isSafetyCheckMessage(msg)) continue; // 過去ログの [安否]確認 を除外

    var rawDate = (idxCreated >= 0 && r[idxCreated]) ? new Date(r[idxCreated]) : new Date(0);
    var formattedDate = !isNaN(rawDate.getTime())
      ? Utilities.formatDate(rawDate, "JST", "yyyy/MM/dd HH:mm")
      : String(r[idxCreated] || "");

    var sheetNameVal = idxName >= 0 ? String(r[idxName] || "").trim() : "";
    var sheetLineNameVal = idxLineName >= 0 ? String(r[idxLineName] || "").trim() : "";
    var knownUser = info.userMap[lineId];
    var displayName =
      (knownUser && knownUser.displayName) ||
      (sheetNameVal && sheetNameVal !== "Nodata" ? sheetNameVal : "") ||
      sheetLineNameVal ||
      "未登録ユーザー";

    if (!threadMap[lineId]) {
      threadMap[lineId] = {
        userId: lineId,
        userName: displayName,
        lastTimestampMs: 0,
        lastMessage: "",
        unrepliedCount: 0,
        inquiries: []
      };
    }

    var isReplied = replyVal.length > 0;
    if (!isReplied) {
      threadMap[lineId].unrepliedCount += 1;
    }

    threadMap[lineId].userName = displayName;
    threadMap[lineId].inquiries.push({
      rowNumber: rowNumber,
      timestamp: formattedDate,
      timestampMs: isNaN(rawDate.getTime()) ? 0 : rawDate.getTime(),
      message: msg,
      reply: replyVal,
      memo: memoVal,
      isReplied: isReplied
    });
    var timestampMs = isNaN(rawDate.getTime()) ? 0 : rawDate.getTime();
    if (timestampMs > threadMap[lineId].lastTimestampMs) {
      threadMap[lineId].lastTimestampMs = timestampMs;
      threadMap[lineId].lastMessage = msg;
    }
  }

  var threads = Object.keys(threadMap).map(function (k) {
    var thread = threadMap[k];
    thread.inquiries.sort(function (a, b) {
      return b.timestampMs - a.timestampMs;
    });
    return thread;
  }).sort(function (a, b) {
    return b.lastTimestampMs - a.lastTimestampMs;
  });

  return { ok: true, adminName: admin.displayName, threads: threads };
}

function apiGetChatImage(adminUserId, rowNumber, imageId) {
  var info = loadUsersMapAndChatAdmins_();
  var admin = info.userMap[String(adminUserId || "").trim()];
  if (!admin || !admin.isChatAdmin) {
    return { ok: false, error: "FORBIDDEN", message: "画像を表示する権限がありません。" };
  }

  var targetRow = Number(rowNumber);
  if (!Number.isInteger(targetRow) || targetRow < 2) {
    return { ok: false, error: "INVALID_PARAMS", message: "対象行が不正です。" };
  }
  var sheet = getOrCreateSheet(
    APP_CONFIG.spreadsheets.chat,
    APP_CONFIG.sheets.chatLog,
    ["created_at", "line_id", "line_name", "name", "reply", "message", "memo"]
  );
  if (targetRow > sheet.getLastRow()) {
    return { ok: false, error: "NOT_FOUND", message: "画像が見つかりません。" };
  }
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var messageColumn = headers.indexOf("message") + 1;
  if (!messageColumn) throw new Error("Chat sheet message column is missing");
  var message = String(sheet.getRange(targetRow, messageColumn).getValue() || "");
  var match = message.match(/^\[画像受信\]\r?\nhttps:\/\/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)\/view(?:\?[^\s]*)?(?:\s|$)/);
  if (!match) return { ok: false, error: "NOT_FOUND", message: "画像が見つかりません。" };
  if (match[1] !== String(imageId || "")) {
    return { ok: false, error: "ROW_MISMATCH", message: "対象の画像が変更されました。画面を更新してください。" };
  }

  var folderId = String(PropertiesService.getScriptProperties().getProperty("CHAT_IMAGE_FOLDER_ID") || "").trim();
  if (!folderId) throw new Error("CHAT_IMAGE_FOLDER_ID is missing");
  var file = DriveApp.getFileById(match[1]);
  var parents = file.getParents();
  var inImageFolder = false;
  while (parents.hasNext()) {
    if (parents.next().getId() === folderId) {
      inImageFolder = true;
      break;
    }
  }
  if (!inImageFolder) return { ok: false, error: "FORBIDDEN", message: "画像の保存先が正しくありません。" };

  var blob = file.getBlob();
  var mimeType = String(blob.getContentType() || "").toLowerCase();
  if (["image/jpeg", "image/png", "image/gif", "image/webp"].indexOf(mimeType) < 0) {
    return { ok: false, error: "UNSUPPORTED_IMAGE", message: "この画像形式は表示できません。" };
  }
  return {
    ok: true,
    dataUrl: "data:" + mimeType + ";base64," + Utilities.base64Encode(blob.getBytes())
  };
}

/**
 * [API] 管理者返答ツール：LINE返信送信 ＋ reply列（回答内容+回答日時）と memo列（回答理由）を更新
 */
function apiReplyChatMessage(adminUserId, rowNumber, targetUserId, replyText, memoText) {
  var info = loadUsersMapAndChatAdmins_();
  var admin = info.userMap[String(adminUserId || "").trim()];

  if (!admin || !admin.isChatAdmin) {
    return { ok: false, error: "FORBIDDEN", message: "権限がありません。" };
  }

  var targetRow = Number(rowNumber);
  var targetId = String(targetUserId || "").trim();
  var cleanReply = String(replyText || "").trim();
  var cleanMemo = String(memoText || "").trim();

  if (!targetRow || targetRow < 2 || !/^U[0-9a-fA-F]{32}$/.test(targetId) || !cleanReply) {
    return { ok: false, error: "INVALID_PARAMS", message: "対象行・送信先・回答内容のいずれかが不正です。" };
  }

  var cache = CacheService.getScriptCache();
  var replyLockKey = "chat.reply.lock." + targetRow + "." + targetId;
  if (cache.get(replyLockKey)) {
    return { ok: true, duplicate: true };
  }
  cache.put(replyLockKey, "1", 10);

  var sheet = getOrCreateSheet(
    APP_CONFIG.spreadsheets.chat,
    APP_CONFIG.sheets.chatLog,
    ["created_at", "line_id", "line_name", "name", "reply", "message", "memo"]
  );
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0].map(function (h) {
    return String(h).trim();
  });
  var idxLineId = headers.indexOf("line_id");
  var idxReply = headers.indexOf("reply");
  var idxMemo = headers.indexOf("memo");

  if (idxLineId < 0 || idxReply < 0 || idxMemo < 0) {
    return { ok: false, error: "SCHEMA_ERROR", message: "chatシートに reply 列または memo 列が見つかりません。" };
  }

  var rowLineId = String(sheet.getRange(targetRow, idxLineId + 1).getValue() || "").trim();
  if (rowLineId !== targetId) {
    return { ok: false, error: "ROW_MISMATCH", message: "対象行のユーザーIDが一致しません。画面を更新してください。" };
  }

  // 1. LINE Push API で住民に回答送信
  sendChatLinePush_(targetId, cleanReply);

  // 2. reply列へ「回答内容 + 回答日時（+ 担当）」を書き込み
  var nowStr = Utilities.formatDate(new Date(), "JST", "yyyy/MM/dd HH:mm:ss");
  var replyEntry = cleanReply + "\n（回答日時: " + nowStr + " / 担当: " + admin.displayName + "）";
  var replyCell = sheet.getRange(targetRow, idxReply + 1);
  var existingReply = String(replyCell.getValue() || "").trim();
  replyCell.setValue(existingReply ? (existingReply + "\n---\n" + replyEntry) : replyEntry);

  // 3. memo列へ「どうしてこのような回答をしたか」を書き込み
  if (cleanMemo) {
    var memoCell = sheet.getRange(targetRow, idxMemo + 1);
    var existingMemo = String(memoCell.getValue() || "").trim();
    memoCell.setValue(existingMemo ? (existingMemo + "\n" + cleanMemo) : cleanMemo);
  }

  return { ok: true };
}

/**
 * [API] memo列（回答理由・内部メモ）のみの更新
 */
function apiUpdateChatMemo(adminUserId, rowNumber, memoText) {
  var info = loadUsersMapAndChatAdmins_();
  var admin = info.userMap[String(adminUserId || "").trim()];
  if (!admin || !admin.isChatAdmin) {
    return { ok: false, error: "FORBIDDEN", message: "権限がありません。" };
  }

  var targetRow = Number(rowNumber);
  if (!targetRow || targetRow < 2) {
    return { ok: false, error: "INVALID_PARAMS", message: "行番号が不正です。" };
  }

  var sheet = getOrCreateSheet(
    APP_CONFIG.spreadsheets.chat,
    APP_CONFIG.sheets.chatLog,
    ["created_at", "line_id", "line_name", "name", "reply", "message", "memo"]
  );
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0].map(function (h) {
    return String(h).trim();
  });
  var idxMemo = headers.indexOf("memo");
  if (idxMemo < 0) {
    return { ok: false, error: "SCHEMA_ERROR", message: "memo列が見つかりません。" };
  }

  sheet.getRange(targetRow, idxMemo + 1).setValue(String(memoText || "").trim());
  return { ok: true };
}

function sendChatLinePush_(toUserId, text) {
  var token = APP_CONFIG.line && APP_CONFIG.line.channelAccessToken
    ? String(APP_CONFIG.line.channelAccessToken).trim()
    : "";
  if (!token) throw new Error("LINE channelAccessToken is missing");

  UrlFetchApp.fetch("https://api.line.me/v2/bot/message/push", {
    method: "post",
    contentType: "application/json; charset=UTF-8",
    headers: { Authorization: "Bearer " + token },
    payload: JSON.stringify({
      to: toUserId,
      messages: [{ type: "text", text: text }]
    })
  });
}

function sendChatLineMulticast_(toUserIds, text) {
  var token = APP_CONFIG.line && APP_CONFIG.line.channelAccessToken
    ? String(APP_CONFIG.line.channelAccessToken).trim()
    : "";
  if (!token) throw new Error("LINE channelAccessToken is missing");

  UrlFetchApp.fetch("https://api.line.me/v2/bot/message/multicast", {
    method: "post",
    contentType: "application/json; charset=UTF-8",
    headers: { Authorization: "Bearer " + token },
    payload: JSON.stringify({
      to: toUserIds,
      messages: [{ type: "text", text: text }]
    })
  });
}

/**
 * LINE Messaging API から画像バイナリを取得し、Google Drive へ保存してURLを返す
 */
function saveLineImageToDrive_(messageId, timestamp, senderName) {
  try {
    var token = APP_CONFIG.line && APP_CONFIG.line.channelAccessToken
      ? String(APP_CONFIG.line.channelAccessToken).trim()
      : "";
    var folderId = PropertiesService.getScriptProperties().getProperty("CHAT_IMAGE_FOLDER_ID") || "";
    if (!token || !messageId || !folderId) return "";

    var url = "https://api-data.line.me/v2/bot/message/" + encodeURIComponent(messageId) + "/content";
    var res = UrlFetchApp.fetch(url, {
      method: "get",
      headers: { Authorization: "Bearer " + token },
      muteHttpExceptions: true
    });

    if (res.getResponseCode() !== 200) {
      recordWebhookDiagnostic("error", "chat.image.fetch.error", "Failed to fetch LINE image", {
        code: res.getResponseCode(),
        message_id: messageId
      });
      return "";
    }

    var blob = res.getBlob();
    var dateStr = Utilities.formatDate(timestamp || new Date(), "JST", "yyyyMMdd_HHmmss");
    var safeName = String(senderName || "user").replace(/[\\/:*?"<>|\s]/g, "_");
    var ext = (blob.getContentType() === "image/png") ? ".png" : ".jpg";
    blob.setName(dateStr + "_" + safeName + "_" + messageId + ext);

    var folder = DriveApp.getFolderById(folderId);
    var file = folder.createFile(blob);
    return file.getUrl();
  } catch (err) {
    recordWebhookDiagnostic("error", "chat.image.save.error", "Failed to save LINE image to Drive", {
      message_id: messageId,
      error: String(err)
    });
    return "";
  }
}

function authorizeChatImageDrive() {
  var folderId = PropertiesService.getScriptProperties().getProperty("CHAT_IMAGE_FOLDER_ID");
  if (!folderId) throw new Error("CHAT_IMAGE_FOLDER_ID が未設定です");

  var file = DriveApp.getFolderById(folderId)
    .createFile("chat-drive-permission-test.txt", "Drive permission test");
  Logger.log(file.getUrl());
}