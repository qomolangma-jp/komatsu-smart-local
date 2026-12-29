function distributionRole_(member) {
  var roles = memberStaffRoles_(member);
  if (roles.indexOf("マスター") >= 0) return "master";
  if (roles.indexOf("班長") >= 0) return "leader";
  throw new Error("配布物一覧の閲覧権限がありません。");
}

function distributionHouseholds_(table) {
  var groups = {};
  table.rows.forEach(function (row) {
    if (!row.line_id && !row.name_2nd && !row.name_1st && !row.group && !row.family_id && !row.is_digital && !row.address) return;
    if (!/^(?:[1-9]|1[0-5])$/.test(row.group)) throw new Error("usersに未設定または不正な班があります。");
    var missingKey = !row.family_id && !row.name_2nd;
    var key = row.family_id ? "id:" + row.family_id : missingKey ? "row:" + row._row : "fallback:" + JSON.stringify([row.group, row.name_2nd]);
    if (!groups[key]) groups[key] = { group: row.group, rows: [], missingKey: missingKey };
    if (groups[key].group !== row.group) throw new Error("同一世帯に異なる班が設定されています。");
    groups[key].rows.push(row);
  });
  return Object.keys(groups).map(function (key) {
    var group = groups[key];
    var rows = group.rows.slice().sort(function (a, b) {
      return (a.kana_2nd + a.kana_1st + a.name_2nd + a.name_1st).localeCompare(b.kana_2nd + b.kana_1st + b.name_2nd + b.name_1st, "ja");
    });
    var hasDigitalOnly = rows.some(function (r) { return r.is_digital === "1"; });
    var allDigitalOnly = rows.every(function (r) { return r.is_digital === "1"; });
    var representative = rows[0];
    return {
      group: group.group,
      name: (representative.name_2nd + " " + representative.name_1st).trim(),
      kana_2nd: representative.kana_2nd,
      address: representative.address,
      member_count: rows.length,
      reduction: allDigitalOnly && !group.missingKey,
      needs_review: (hasDigitalOnly && !allDigitalOnly) || group.missingKey
    };
  });
}

function listDistribution_(userId, input) {
  var table = readMemberTable_();
  var member = findMember_(table, userId, true);
  var role = distributionRole_(member);
  if (role === "leader" && !/^(?:[1-9]|1[0-5])$/.test(member.group)) throw new Error("班長の班が正しくありません。");
  var requestedGroup = String(input.group || "").trim();
  if (requestedGroup && !/^(?:[1-9]|1[0-5])$/.test(requestedGroup)) throw new Error("班が正しくありません。");
  if (role === "leader" && requestedGroup && requestedGroup !== member.group) throw new Error("他班は閲覧できません。");
  var sort = String(input.sort || "kana_2nd");
  if (["kana_2nd", "address"].indexOf(sort) < 0) throw new Error("並べ替え指定が正しくありません。");
  var selectedGroup = role === "leader" ? member.group : requestedGroup;
  var households = distributionHouseholds_(table).filter(function (row) {
    return (!selectedGroup || row.group === selectedGroup) && (row.reduction || row.needs_review);
  });
  households.sort(function (a, b) {
    return a[sort].localeCompare(b[sort], "ja") || a.name.localeCompare(b.name, "ja");
  });
  return {
    role: role,
    group: selectedGroup,
    total_reduction: households.filter(function (h) { return h.reduction; }).length,
    households: households
  };
}

function confirmDistributionForUser_(userId, input) {
  var member = findMember_(readMemberTable_(), userId, true);
  if (distributionRole_(member) !== "master") throw new Error("月次確定にはマスター権限が必要です。");
  return confirmDistribution_(input.target_month, input.note);
}

function confirmDistribution_(targetMonth, note) {
  var month = String(targetMonth || "").trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("対象月はYYYY-MM形式で指定してください。");
  var text = String(note || "").trim();
  if (/^[=+\-@]/.test(text)) throw new Error("備考が正しくありません。");
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var columns = ["target_month", "confirmed_at", "total_reduction"];
    for (var n = 1; n <= 15; n++) columns.push("group_" + n);
    columns.push("note");
    var history = readTable_(APP_CONFIG.sheets.distributionHistory, columns);
    var existing = history.rows.filter(function (row) { return row.target_month === month; });
    if (existing.length > 1) throw new Error("対象月の履歴が重複しています。");
    if (existing.length) {
      var previous = { already_confirmed: true };
      columns.forEach(function (key) { previous[key] = existing[0][key]; });
      return previous;
    }
    var households = distributionHouseholds_(readMemberTable_());
    var result = { target_month: month, confirmed_at: Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy-MM-dd HH:mm:ss"), total_reduction: 0, note: text, already_confirmed: false };
    for (var i = 1; i <= 15; i++) result["group_" + i] = 0;
    households.forEach(function (household) {
      if (household.reduction) {
        result.total_reduction++;
        result["group_" + household.group]++;
      }
    });
    var row = new Array(history.headers.length).fill("");
    columns.forEach(function (key) { row[history.map[key]] = result[key]; });
    var targetRow = history.sheet.getLastRow() + 1;
    history.sheet.getRange(targetRow, history.map.target_month + 1).setNumberFormat("@");
    history.sheet.getRange(targetRow, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

function runMonthlyDistributionConfirmation() {
  return confirmDistribution_(Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy-MM"), "定期確定");
}

function installDistributionMonthlyTrigger() {
  var exists = ScriptApp.getProjectTriggers().some(function (trigger) {
    return trigger.getHandlerFunction() === "runMonthlyDistributionConfirmation";
  });
  if (exists) throw new Error("月次確定トリガーは既に存在します。");
  ScriptApp.newTrigger("runMonthlyDistributionConfirmation").timeBased().onMonthDay(15).atHour(9).inTimezone("Asia/Tokyo").create();
}
