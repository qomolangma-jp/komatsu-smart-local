/**
 * 公開用「閲覧状況一覧」シートを最新状態に同期する
 * - 配布希望(is_digital)列を追加
 * - 状況判定に「当日」「3日以内」を追加
 * - 1行目のヘッダーは初回のみ作成し、2回目以降は2行目以降のデータのみを更新する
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

    if (!viewSsId) {
      throw new Error("スクリプトプロパティ SS_VIEW_ID が未設定です");
    }
    if (!memberSsId) {
      throw new Error("スクリプトプロパティ SS_MEMBER_ID が未設定です");
    }
    if (!noticeSsId) {
      throw new Error("スクリプトプロパティ SS_NOTICE_ID が未設定です");
    }

    var memberSheetName = String(props.getProperty("SHEET_MEMBER_MAIN") || "users").trim();
    var logSheetName = String(props.getProperty("SHEET_AUDIT_LOG") || "access_log_raw").trim();
    var viewSheetName = String(props.getProperty("SHEET_PUBLIC_VIEW_BOARD") || "閲覧状況一覧").trim();

    var now = new Date();
    var tz = "Asia/Tokyo";

    // 1. 住民名簿マスタの読み込み (SS_MEMBER_ID)
    var memberSs = SpreadsheetApp.openById(memberSsId);
    var memberSheet = memberSs.getSheetByName(memberSheetName) || memberSs.getSheetByName("名簿");
    if (!memberSheet) {
      throw new Error("名簿シートが見つかりません: " + memberSheetName);
    }

    var memberValues = memberSheet.getDataRange().getDisplayValues();
    if (memberValues.length <= 1) {
      return { status: "empty_members" };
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

    // 2. アクセスログの読み込み (SS_NOTICE_ID)
    var noticeSs = SpreadsheetApp.openById(noticeSsId);
    var logSheet = noticeSs.getSheetByName(logSheetName);
    if (!logSheet) {
      throw new Error("ログシートが見つかりません: " + logSheetName);
    }

    var logValues = logSheet.getDataRange().getDisplayValues();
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
        var tsParts = vbParseTimestamp_(lr[tsIdx]);
        if (!tsParts) continue;

        var actType = String(lr[actIdx] || "").trim();
        var itemLabel = lblIdx !== undefined ? String(lr[lblIdx] || "").trim() : "";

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
          var alreadyHasSameDay = targetMember.history.some(function (h) { return h.dayKey === dayKey; });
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

    // 4. データ行の組み立て（D列に「配布希望」を追加し全14列構成）
    var outputHeader = [
      "班",
      "氏名",
      "区分",
      "配布希望",
      "状況判定",
      "最終安否確認",
      "最終回覧閲覧",
      "経過日数",
      "最新の操作内容",
      "履歴1（最新）",
      "履歴2",
      "履歴3",
      "履歴4",
      "履歴5"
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
        m.group,
        m.name,
        m.roleLabel,
        m.digitalLabel,
        badge,
        safetyStr,
        noticeStr,
        elapsedDays,
        m.lastActionDesc,
        h1,
        h2,
        h3,
        h4,
        h5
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

    var existingLastRow = viewSheet.getLastRow();
    if (existingLastRow >= 2) {
      viewSheet.getRange(2, 1, existingLastRow - 1, outputHeader.length).clearContent();
    }

    if (dataRows.length > 0) {
      // 1列ずつテキスト書式(@)を指定（F:最終安否, G:最終回覧, J〜N:履歴1〜5）
      var textCols = [6, 7, 10, 11, 12, 13, 14];
      for (var c = 0; c < textCols.length; c++) {
        viewSheet.getRange(2, textCols[c], dataRows.length, 1).setNumberFormat("@");
      }
      viewSheet.getRange(2, 1, dataRows.length, outputHeader.length).setValues(dataRows);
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