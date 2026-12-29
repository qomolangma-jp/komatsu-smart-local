/**
 * 【トリガー設定用】サーバーエラー発生時に自動リトライを行うラッパー関数
 * ※時間主導型トリガーにはこの関数を設定してください
 */
function syncPublicViewBoardWithRetry() {
  var maxRetries = 3;
  for (var attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      var result = syncPublicViewBoard();
      if (result && result.status === "error") {
        throw new Error(result.message);
      }
      return result;
    } catch (e) {
      Logger.log("syncPublicViewBoard 実行エラー (" + attempt + "/" + maxRetries + "回目): " + e);
      if (attempt === maxRetries) {
        throw e; // 最終試行でも失敗した場合はエラー通知を出す
      }
      Utilities.sleep(5000 * attempt); // 5秒、10秒と待機時間を延ばして再試行
    }
  }
}

/**
 * 公開用「閲覧状況一覧」シートを最新状態に同期する（高速化・エラー対策版）
 */
function syncPublicViewBoard() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { status: "skipped", reason: "lock_busy" };
  }

  try {
    var props = PropertiesService.getScriptProperties();
    var viewSsId = String(props.getProperty("SS_VIEW_ID") || "").trim();
    var memberSsId = String(props.getProperty("SS_MEMBER_ID") || "").trim();
    var noticeSsId = String(props.getProperty("SS_NOTICE_ID") || "").trim();

    if (!viewSsId) throw new Error("スクリプトプロパティ SS_VIEW_ID が未設定です");
    if (!memberSsId) throw new Error("スクリプトプロパティ SS_MEMBER_ID が未設定です");
    if (!noticeSsId) throw new Error("スクリプトプロパティ SS_NOTICE_ID が未設定です");

    var memberSheetName = String(props.getProperty("SHEET_MEMBER_MAIN") || "users").trim();
    var logSheetName = String(props.getProperty("SHEET_AUDIT_LOG") || "access_log_raw").trim();
    var viewSheetName = String(props.getProperty("SHEET_PUBLIC_VIEW_BOARD") || "閲覧状況一覧").trim();

    var now = new Date();
    var tz = "Asia/Tokyo";

    // 1. 住民名簿マスタの読み込み (高速な getValues を使用)
    var memberSs = SpreadsheetApp.openById(memberSsId);
    var memberSheet = memberSs.getSheetByName(memberSheetName) || memberSs.getSheetByName("名簿");
    if (!memberSheet) {
      throw new Error("名簿シートが見つかりません: " + memberSheetName);
    }

    var memberValues = memberSheet.getDataRange().getValues();
    if (memberValues.length <= 1) {
      throw new Error("名簿に住民データがありません。既存の閲覧状況一覧は変更しません");
    }

    var mHeaders = vbBuildHeaderMap_(memberValues[0]);
    var idCol = mHeaders["line_id"] !== undefined ? mHeaders["line_id"] : mHeaders["user_id"];
    var lnCol = mHeaders["name_2nd"];
    var fnCol = mHeaders["name_1st"];
    var nameCol = mHeaders["name"];
    var groupCol = mHeaders["group"];
    var statusCol = mHeaders["status"];
    var noticeCol = mHeaders["can_view_notice"];
    var digitalCol = mHeaders["is_digital"];

    var members = [];
    var memberMap = {};

    for (var i = 1; i < memberValues.length; i++) {
      var r = memberValues[i];
      var lineId = idCol !== undefined ? String(r[idCol] || "").trim() : "";
      var status = statusCol !== undefined ? String(r[statusCol] || "").trim().toLowerCase() : "ok";
      if (status === "ng" || status === "deleted" || status === "退会" || status === "suspended") continue;

      var fullName = "";
      if (lnCol !== undefined || fnCol !== undefined) {
        fullName = ((lnCol !== undefined ? r[lnCol] : "") + " " + (fnCol !== undefined ? r[fnCol] : "")).trim();
      }
      if (!fullName && nameCol !== undefined) {
        fullName = String(r[nameCol] || "").trim();
      }
      if (!fullName && !lineId) continue;

      var groupStr = groupCol !== undefined ? String(r[groupCol] || "").trim() : "";
      var canView = noticeCol !== undefined && vbIsTrueFlag_(r[noticeCol]);
      var digitalRaw = digitalCol !== undefined ? String(r[digitalCol] || "").trim() : "";

      var mObj = {
        lineId: lineId,
        lineIdLower: lineId.toLowerCase(),
        group: groupStr || "未設定",
        groupNum: vbParseGroupNum_(groupStr),
        name: fullName || "(名称未設定)",
        roleLabel: canView ? "回覧・配布" : "配布のみ",
        digitalLabel: vbFormatDigitalPref_(digitalRaw),
        lastSafetyParts: null,
        lastNoticeParts: null,
        lastAnyParts: null,
        lastActionDesc: "-",
        history: []
      };

      members.push(mObj);
      if (mObj.lineIdLower) {
        memberMap[mObj.lineIdLower] = mObj;
      }
    }

    if (members.length === 0) {
      throw new Error("有効な住民データがありません。既存の閲覧状況一覧は変更しません");
    }

    // 2. アクセスログの読み込み (getValues により大幅高速化)
    var noticeSs = SpreadsheetApp.openById(noticeSsId);
    var logSheet = noticeSs.getSheetByName(logSheetName);
    if (!logSheet) {
      throw new Error("ログシートが見つかりません: " + logSheetName);
    }

    var logValues = logSheet.getDataRange().getValues();
    var lHeaders = logValues.length > 0 ? vbBuildHeaderMap_(logValues[0]) : {};

    var tsIdx = lHeaders["timestamp"];
    var uidIdx = lHeaders["user_id"];
    var actIdx = lHeaders["action_type"];
    var lblIdx = lHeaders["item_label"];

    if (tsIdx !== undefined && uidIdx !== undefined && actIdx !== undefined) {
      for (var j = logValues.length - 1; j >= 1; j--) {
        var lr = logValues[j];
        var uid = String(lr[uidIdx] || "").trim().toLowerCase();
        if (!uid || !memberMap[uid]) continue;

        var targetMember = memberMap[uid];
        var tsParts = vbParseTimestampFast_(lr[tsIdx], tz);
        if (!tsParts) continue;

        var actType = String(lr[actIdx] || "").trim();
        var itemLabel = lblIdx !== undefined ? String(lblIdx !== undefined ? lr[lblIdx] : "").trim() : "";

        if (actType === "item_redirect") continue;

        var isSafety = (actType === "safety_check_message");
        var categoryTag = isSafety ? "[安否]" : "[閲覧]";
        var actionDesc = isSafety
          ? "[安否]確認"
          : (itemLabel ? itemLabel : "回覧板トップ閲覧");

        if (!targetMember.lastAnyParts || tsParts.sortKey > targetMember.lastAnyParts.sortKey) {
          targetMember.lastAnyParts = tsParts;
          targetMember.lastActionDesc = actionDesc;
        }
        if (isSafety && (!targetMember.lastSafetyParts || tsParts.sortKey > targetMember.lastSafetyParts.sortKey)) {
          targetMember.lastSafetyParts = tsParts;
        }
        if (!isSafety && (!targetMember.lastNoticeParts || tsParts.sortKey > targetMember.lastNoticeParts.sortKey)) {
          targetMember.lastNoticeParts = tsParts;
        }

        if (targetMember.history.length < 5) {
          var dayKey = tsParts.ymd + "_" + categoryTag;
          var alreadyHasSameDay = false;
          for (var hIdx = 0; hIdx < targetMember.history.length; hIdx++) {
            if (targetMember.history[hIdx].dayKey === dayKey) {
              alreadyHasSameDay = true;
              break;
            }
          }
          if (!alreadyHasSameDay) {
            targetMember.history.push({
              dayKey: dayKey,
              sortKey: tsParts.sortKey,
              text: tsParts.display + " " + categoryTag
            });
          }
        }
      }
    }

    members.forEach(function (m) {
      m.history.sort(function (a, b) {
        return a.sortKey < b.sortKey ? 1 : (a.sortKey > b.sortKey ? -1 : 0);
      });
    });

    // 3. 班番号順 → 氏名順にソート
    members.sort(function (a, b) {
      if (a.groupNum !== b.groupNum) return a.groupNum - b.groupNum;
      if (a.group !== b.group) return a.group.localeCompare(b.group, "ja");
      return a.name.localeCompare(b.name, "ja");
    });

    // 4. データ行の組み立て
    var outputHeader = [
      "班", "氏名", "区分", "配布希望", "状況判定",
      "最終安否確認", "最終回覧閲覧", "経過日数", "最新の操作内容",
      "履歴1（最新）", "履歴2", "履歴3", "履歴4", "履歴5"
    ];

    var dataRows = [];
    var todayYmdStr = Utilities.formatDate(now, tz, "yyyy-MM-dd");
    var todayParts = todayYmdStr.split("-");
    var todayUtcMs = Date.UTC(Number(todayParts[0]), Number(todayParts[1]) - 1, Number(todayParts[2]));

    members.forEach(function (m) {
      var elapsedDays = "";
      var badge = "⚪ 未利用";

      if (m.lastAnyParts) {
        var targetUtcMs = Date.UTC(m.lastAnyParts.y, m.lastAnyParts.m - 1, m.lastAnyParts.d);
        elapsedDays = Math.max(0, Math.floor((todayUtcMs - targetUtcMs) / (1000 * 60 * 60 * 24)));

        if (elapsedDays === 0) {
          badge = "🔵 当日";
        } else if (elapsedDays <= 3) {
          badge = "🟢 3日以内";
        } else if (elapsedDays <= 7) {
          badge = "🟢 7日以内";
        } else if (elapsedDays <= 14) {
          badge = "🟡 14日以内";
        } else if (elapsedDays <= 30) {
          badge = "🟠 30日以内";
        } else {
          badge = "🔴 30日超";
        }
      }

      var safetyStr = m.lastSafetyParts ? m.lastSafetyParts.display : "-";
      var noticeStr = m.lastNoticeParts ? m.lastNoticeParts.display : "-";

      var h1 = m.history[0] ? m.history[0].text : "-";
      var h2 = m.history[1] ? m.history[1].text : "-";
      var h3 = m.history[2] ? m.history[2].text : "-";
      var h4 = m.history[3] ? m.history[3].text : "-";
      var h5 = m.history[4] ? m.history[4].text : "-";

      dataRows.push([
        m.group, m.name, m.roleLabel, m.digitalLabel, badge,
        safetyStr, noticeStr, elapsedDays, m.lastActionDesc,
        h1, h2, h3, h4, h5
      ]);
    });

    // 5. 公開用シートへ書き込み (SS_VIEW_ID)
    var viewSs = SpreadsheetApp.openById(viewSsId);
    var viewSheet = viewSs.getSheetByName(viewSheetName);
    if (!viewSheet) {
      viewSheet = viewSs.insertSheet(viewSheetName);
    }

    if (viewSheet.getLastRow() === 0) {
      viewSheet.getRange(1, 1, 1, outputHeader.length).setValues([outputHeader]);
      viewSheet.setFrozenRows(1);
      viewSheet.setFrozenColumns(2);
    }

    var headerWidth = Math.min(viewSheet.getMaxColumns(), outputHeader.length + 1);
    var existingHeader = viewSheet.getRange(1, 1, 1, headerWidth).getDisplayValues()[0];
    var hasLastCheckColumn = existingHeader[5] === "最終チェック日時";
    var expectedHeader = outputHeader.slice();
    if (hasLastCheckColumn) {
      expectedHeader.splice(5, 0, "最終チェック日時");
      dataRows.forEach(function (row, index) {
        row.splice(5, 0, members[index].lastAnyParts ? members[index].lastAnyParts.display : "-");
      });
    }
    for (var col = 0; col < expectedHeader.length; col++) {
      if (String(existingHeader[col] || "").trim() !== expectedHeader[col]) {
        throw new Error("閲覧状況一覧の見出しが一致しません: " + (col + 1) + "列目");
      }
    }

    var existingLastRow = viewSheet.getLastRow();
    viewSheet.getRange(2, 6, dataRows.length, hasLastCheckColumn ? 3 : 2).setNumberFormat("@");
    viewSheet.getRange(2, hasLastCheckColumn ? 11 : 10, dataRows.length, 5).setNumberFormat("@");
    viewSheet.getRange(2, 1, dataRows.length, expectedHeader.length).setValues(dataRows);
    SpreadsheetApp.flush();
    if (existingLastRow > dataRows.length + 1) {
      viewSheet.getRange(dataRows.length + 2, 1, existingLastRow - dataRows.length - 1, expectedHeader.length).clearContent();
    }

    return {
      status: "success",
      member_count: members.length,
      updated_at: Utilities.formatDate(now, tz, "yyyy/MM/dd HH:mm:ss")
    };
  } catch (err) {
    try {
      writeAuditLog({
        action: "syncPublicViewBoard",
        method: "INTERNAL",
        status: "error",
        latencyMs: 0,
        userId: "",
        errorMessage: err && err.stack ? String(err.stack) : String(err)
      });
    } catch (_) {}
    return { status: "error", message: String(err) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Dateオブジェクトと文字列の両方に対応した高速タイムスタンプ解析関数
 */
function vbParseTimestampFast_(raw, tz) {
  if (!raw) return null;

  // getValues() でDateオブジェクトとして取得された場合（最速パス）
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    var formatted = Utilities.formatDate(raw, tz, "yyyy-MM-dd-HH-mm-ss");
    var p = formatted.split("-");
    return {
      y: Number(p[0]),
      m: Number(p[1]),
      d: Number(p[2]),
      ymd: p[0] + "-" + p[1] + "-" + p[2],
      sortKey: p[0] + p[1] + p[2] + p[3] + p[4] + p[5],
      display: p[1] + "/" + p[2] + " " + p[3] + ":" + p[4]
    };
  }

  // 文字列として格納されている場合は従来の正規表現パースにフォールバック
  return vbParseTimestamp_(raw);
}

function vbFormatDigitalPref_(val) {
  var s = String(val || "").trim().toLowerCase();
  if (s === "1" || s === "true" || s === "スマホ" || s === "デジタル") return "スマホ";
  if (s === "2" || s === "false" || s === "紙") return "紙";
  if (s === "3" || s === "両方") return "両方";
  return s ? s : "-";
}

function vbBuildHeaderMap_(headers) {
  var map = {};
  for (var i = 0; i < headers.length; i++) {
    map[String(headers[i] || "").trim().toLowerCase()] = i;
  }
  return map;
}

function vbIsTrueFlag_(val) {
  var s = String(val === null || val === undefined ? "" : val).trim().toLowerCase();
  return ["true", "1", "yes", "y", "on", "許可", "可", "閲覧可"].indexOf(s) >= 0;
}

function vbParseGroupNum_(groupStr) {
  var m = String(groupStr || "").match(/\d+/);
  return m ? Number(m[0]) : 9999;
}

function vbParseTimestamp_(raw) {
  var s = String(raw || "").trim();
  var m = s.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;

  var y = Number(m[1]);
  var mo = Number(m[2]);
  var d = Number(m[3]);
  var hh = Number(m[4]);
  var mm = Number(m[5]);
  var ss = Number(m[6] || 0);

  var moPad = ("0" + mo).slice(-2);
  var dPad = ("0" + d).slice(-2);
  var hhPad = ("0" + hh).slice(-2);
  var mmPad = ("0" + mm).slice(-2);
  var ssPad = ("0" + ss).slice(-2);

  return {
    y: y,
    m: mo,
    d: d,
    ymd: y + "-" + moPad + "-" + dPad,
    sortKey: "" + y + moPad + dPad + hhPad + mmPad + ssPad,
    display: moPad + "/" + dPad + " " + hhPad + ":" + mmPad
  };
}