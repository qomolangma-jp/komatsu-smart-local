function handleMemberCheck(input) {
  var uid = String(input.userId || "").trim().toLowerCase();
  if (!uid) {
    return {
      isRegistered: false,
      status: "not_registered",
      registerFormUrl: APP_CONFIG.registration.formUrl
    };
  }

  var sheet = getSheetOrThrow(APP_CONFIG.spreadsheets.member, APP_CONFIG.sheets.memberMain);
  var values = sheet.getDataRange().getDisplayValues();
  if (values.length === 0) {
    return {
      isRegistered: false,
      status: "not_registered",
      registerFormUrl: APP_CONFIG.registration.formUrl
    };
  }

  var headers = buildHeaderIndexMap(values[0]);
  var idCol = headers["line_id"];
  var lnCol = headers["name_2nd"];
  var fnCol = headers["name_1st"];
  var statusCol = headers["status"];
  var groupCol = headers["group"];
  var noticeAccessCol = headers["can_view_notice"];

  if (idCol === undefined) {
    return {
      isRegistered: false,
      status: "not_registered",
      registerFormUrl: APP_CONFIG.registration.formUrl,
      error: "line_id column missing"
    };
  }

  var row = null;
  for (var i = 1; i < values.length; i++) {
    var rowId = String(values[i][idCol] || "").trim().toLowerCase();
    if (rowId && rowId === uid) {
      row = values[i];
      break;
    }
  }

  if (!row) {
    return {
      isRegistered: false,
      status: "not_registered",
      registerFormUrl: APP_CONFIG.registration.formUrl
    };
  }

  var fullName = ((lnCol !== undefined ? row[lnCol] : "") + " " + (fnCol !== undefined ? row[fnCol] : "")).trim();
  var status = (statusCol !== undefined ? String(row[statusCol] || "") : "OK").trim().toLowerCase();
  var groupValue = groupCol !== undefined ? String(row[groupCol] || "").trim() : "";
  var canViewNotice = noticeAccessCol !== undefined && isEnabledMemberFlag(row[noticeAccessCol]);

  return {
    isRegistered: true,
    fullName: fullName || (input.displayName || "町民"),
    group: groupValue,
    status: status === "ng" ? "suspended" : "ok",
    canViewNotice: canViewNotice,
    registerFormUrl: APP_CONFIG.registration.formUrl
  };
}

function isEnabledMemberFlag(value) {
  var normalized = String(value === null || value === undefined ? "" : value).trim().toLowerCase();
  return ["true", "1", "yes", "y", "on", "許可", "可", "閲覧可"].indexOf(normalized) >= 0;
}

function handleMemberCheckCached(input) {
  var uid = String((input && input.userId) || "").trim().toLowerCase();
  if (!uid) {
    return handleMemberCheck(input || {});
  }

  var key = "member_check_v1_" + uid;
  var cached = cacheGetJson(key);
  if (cached) return cached;

  var result = handleMemberCheck(input || {});
  cachePutJson(key, result, 60);
  return result;
}

function handleMemberProfileGet(input) {
  var lineId = String(input.lineId || "").trim();
  if (!lineId) {
    return {};
  }

  var sheet = getSheetOrThrow(APP_CONFIG.spreadsheets.member, APP_CONFIG.sheets.memberMain);
  var values = sheet.getDataRange().getDisplayValues();
  if (values.length === 0) return {};

  var header = values[0];
  var map = buildHeaderIndexMap(header);
  var idCol = map["line_id"];
  if (idCol === undefined) return {};

  for (var i = 1; i < values.length; i++) {
    if (String(values[i][idCol] || "").trim() === lineId) {
      var out = {};
      for (var c = 0; c < header.length; c++) {
        var key = String(header[c] || "").trim();
        if (!key) continue;
        out[key] = values[i][c];
      }
      return out;
    }
  }

  return {};
}

function handleMemberProfileUpsert(payload, lineId) {
  if (!lineId) throw new Error("Authentication required");
  var editable = ["line_name", "name_1st", "name_2nd", "kana_1st", "kana_2nd", "group", "address", "is_digital", "other"];
  var categories = ["公民館", "自主防災会", "青壮年部", "婦人部", "民生委員", "老人会", "神社奉賛会"];
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var table = readMemberTable_();
    requireMemberProfileColumns_(table);
    var member = findMember_(table, lineId, false);
    if (member && member.status && member.status.toLowerCase() === "ng") throw new Error("Account suspended");
    if (member && member.family_id && payload.group !== undefined && String(payload.group).trim() !== member.group) {
      throw new Error("世帯設定後の班変更は管理者にお問い合わせください。");
    }
    if (payload.group !== undefined && !/^(?:[1-9]|1[0-5])$/.test(String(payload.group).trim())) throw new Error("Invalid group");
    if (payload.is_digital !== undefined && ["1", "2", "3"].indexOf(String(payload.is_digital)) < 0) throw new Error("Invalid delivery preference");
    var birthday = payload.birthday === undefined ? undefined : String(payload.birthday || "").trim();
    if (birthday) birthday = normalizeBirthDate_(birthday);
    var gender = payload.gender === undefined ? undefined : String(payload.gender || "").trim();
    if (gender !== undefined && ["", "男", "女"].indexOf(gender) < 0) throw new Error("性別が正しくありません。");
    var row = member ? table.sheet.getRange(member._row, 1, 1, table.headers.length).getValues()[0] : new Array(table.headers.length).fill("");
    editable.forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(payload, key)) {
        var value = String(payload[key] || "").trim();
        if (/^[=+\-@]/.test(value)) throw new Error("Invalid input: " + key);
        row[table.map[key]] = value;
      }
    });
    if (birthday !== undefined) row[table.map.birthday] = birthday;
    if (gender !== undefined) row[table.map.gender] = gender;
    if (payload.role !== undefined) {
      var selected = splitRoles_(payload.role);
      if (selected.some(function (role) { return categories.indexOf(role) < 0; })) throw new Error("Invalid category");
      var preserved = member ? splitRoles_(member.role).filter(function (role) { return categories.indexOf(role) < 0; }) : [];
      row[table.map.role] = preserved.concat(selected).join(", ");
    }
    if (!String(row[table.map.name_2nd] || "").trim() || !String(row[table.map.name_1st] || "").trim() ||
        !/^(?:[1-9]|1[0-5])$/.test(String(row[table.map.group] || "").trim()) ||
        ["1", "2", "3"].indexOf(String(row[table.map.is_digital] || "")) < 0) {
      throw new Error("氏名・班・配布希望を入力してください。");
    }
    var childrenForRename = null;
    var renamedFamily = "";
    if (member && member.family_id &&
        (String(row[table.map.name_2nd]).trim() !== member.name_2nd || String(row[table.map.name_1st]).trim() !== member.name_1st)) {
      var renamedMembers = familyMembers_(table, member).map(function (item) {
        return item._row === member._row
          ? { name_2nd: String(row[table.map.name_2nd]).trim(), name_1st: String(row[table.map.name_1st]).trim() }
          : item;
      });
      renamedFamily = familyName_(renamedMembers);
      childrenForRename = readChildrenTable_();
    }
    row[table.map.line_id] = lineId;
    if (!member || !row[table.map.created_at]) row[table.map.created_at] = new Date();
    row[table.map.updated_at] = new Date();
    var targetRow = member ? member._row : table.sheet.getLastRow() + 1;
    if (member) table.sheet.getRange(targetRow, 1, 1, row.length).setValues([row]);
    else table.sheet.appendRow(row);
    if (childrenForRename) {
      updateChildrenFamilyName_(childrenForRename, [member.family_id], renamedFamily);
    }
    SpreadsheetApp.flush();
    var savedFields = [];
    if (birthday !== undefined || gender !== undefined) {
      var savedRow = table.sheet.getRange(targetRow, 1, 1, table.headers.length).getValues()[0];
      if (birthday !== undefined) {
        var savedBirthday = normalizeMemberBirthday_(savedRow[table.map.birthday], table.sheet);
        if (savedBirthday !== birthday) throw new Error("生年月日の保存を確認できませんでした。");
        savedFields.push("birthday");
      }
      if (gender !== undefined) {
        if (String(savedRow[table.map.gender] || "").trim() !== gender) throw new Error("性別の保存を確認できませんでした。");
        savedFields.push("gender");
      }
    }
    return { status: "success", verified_fields: savedFields };
  } finally {
    lock.releaseLock();
  }
}

function getBookroomAdminIds() {
  var sheet = getSheetOrThrow(APP_CONFIG.spreadsheets.member, APP_CONFIG.sheets.memberMain);
  var values = sheet.getDataRange().getDisplayValues();
  if (values.length === 0) return [];

  var map = buildHeaderIndexMap(values[0]);
  var idCol = map["line_id"];
  var alertCol = map["alert"];
  if (idCol === undefined || alertCol === undefined) return [];

  var admins = [];
  for (var i = 1; i < values.length; i++) {
    var id = String(values[i][idCol] || "").trim();
    var alert = String(values[i][alertCol] || "").trim();
    if (!id || !alert) continue;
    var scopes = alert.split(",").map(function (s) { return String(s).trim(); });
    if (scopes.indexOf("bookroom") >= 0) {
      admins.push(id);
    }
  }
  return admins;
}

function splitRoles_(value) {
  return String(value || "").split(",").map(function (v) { return v.trim(); }).filter(Boolean);
}

function memberStaffRoles_(member) {
  var roles = [];
  if (String(member["役員"] || "").trim().toLowerCase() === "true") roles.push("役員");
  if (String(member["班長"] || "").trim().toLowerCase() === "true") roles.push("班長");
  if (String(member.master || "").trim().toLowerCase() === "true") roles.push("マスター");
  return roles;
}

function readTable_(sheetName, required) {
  var sheet = getSheetOrThrow(APP_CONFIG.spreadsheets.member, sheetName);
  var values = sheet.getDataRange().getDisplayValues();
  var headers = values[0] || [];
  var map = buildHeaderIndexMap(headers);
  required.forEach(function (name) {
    if (map[name] === undefined) throw new Error(sheetName + ": missing column " + name);
  });
  var rows = values.slice(1).map(function (row, index) {
    var obj = { _row: index + 2 };
    headers.forEach(function (name, col) { obj[String(name).trim().toLowerCase()] = String(row[col] || "").trim(); });
    return obj;
  });
  return { sheet: sheet, headers: headers, map: map, rows: rows };
}

function readMemberTable_() {
  return readTable_(APP_CONFIG.sheets.memberMain, [
    "created_at", "line_id", "line_name", "name_1st", "name_2nd", "kana_1st", "kana_2nd",
    "group", "address", "is_digital", "role", "other", "family_id", "updated_at",
    "役員", "班長", "master"
  ]);
}

function requireMemberProfileColumns_(table) {
  ["birthday", "gender"].forEach(function (name) {
    if (table.map[name] === undefined) throw new Error(APP_CONFIG.sheets.memberMain + ": missing column " + name);
  });
}

function findMember_(table, userId, required) {
  var found = table.rows.filter(function (row) { return row.line_id === userId; });
  if (found.length > 1) throw new Error("Duplicate LINE ID in users");
  if (!found.length) {
    if (required) throw new Error("Member not registered");
    return null;
  }
  if (["ng", "suspended", "blocked", "inactive"].indexOf(String(found[0].status || "").toLowerCase()) >= 0) {
    throw new Error("Account suspended");
  }
  return found[0];
}

function getMemberSelf_(userId) {
  var table = readMemberTable_();
  requireMemberProfileColumns_(table);
  var member = findMember_(table, userId, false);
  if (!member) return { registered: false };
  var profile = {};
  ["line_name", "name_1st", "name_2nd", "kana_1st", "kana_2nd", "group", "address", "is_digital", "role", "other", "gender"].forEach(function (key) {
    profile[key] = member[key];
  });
  var birthdayValue = table.sheet.getRange(member._row, table.map.birthday + 1).getValues()[0][0];
  profile.birthday = normalizeMemberBirthday_(birthdayValue, table.sheet);
  var roles = memberStaffRoles_(member);
  return {
    registered: true,
    profile: profile,
    officer_roles: roles,
    can_view_distribution: roles.indexOf("班長") >= 0 || roles.indexOf("マスター") >= 0
  };
}

function familyMembers_(table, member) {
  return member.family_id ? table.rows.filter(function (row) { return row.family_id === member.family_id; }) : [member];
}

function familyName_(members) {
  if (!members.length || members.some(function (member) { return !member.name_2nd || !member.name_1st; })) {
    throw new Error("世帯名の作成に必要な家族の氏名がありません。");
  }
  var sameSurname = members.every(function (member) { return member.name_2nd === members[0].name_2nd; });
  var name = sameSurname
    ? members[0].name_2nd + "（" + members.map(function (member) { return member.name_1st; }).join("・") + "）"
    : members.map(function (member) { return member.name_2nd + " " + member.name_1st; }).join("・");
  if (/^[=+\-@]/.test(name)) throw new Error("世帯名が正しくありません。");
  return name;
}

function updateChildrenFamilyName_(table, familyIds, familyName) {
  table.rows.forEach(function (row) {
    if (familyIds.indexOf(row.family_id) >= 0 && row.family_name !== familyName) {
      table.sheet.getRange(row._row, table.map.family_name + 1).setValue(familyName);
    }
  });
}

function getFamily_(userId) {
  var table = readMemberTable_();
  var member = findMember_(table, userId, true);
  var members = familyMembers_(table, member);
  var preferences = {};
  members.forEach(function (row) { preferences[row.is_digital || "(空欄)"] = true; });
  return {
    members: members.map(function (row) {
      return { name: (row.name_2nd + " " + row.name_1st).trim(), is_digital: row.is_digital };
    }),
    preference_mismatch: Object.keys(preferences).length > 1
  };
}

function createFamilyInvite_(userId) {
  findMember_(readMemberTable_(), userId, true);
  var code = Utilities.getUuid() + Utilities.getUuid();
  CacheService.getScriptCache().put("family_invite_" + code, userId, 600);
  return { invite_code: code, expires_in_seconds: 600 };
}

function linkFamily_(userId, inviteCode) {
  var code = String(inviteCode || "").trim();
  if (!/^[0-9a-f-]{72}$/i.test(code)) throw new Error("Invalid invitation");
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var cache = CacheService.getScriptCache();
    var inviterId = cache.get("family_invite_" + code);
    if (!inviterId || inviterId === userId) throw new Error("Invitation expired or invalid");
    var table = readMemberTable_();
    var self = findMember_(table, userId, true);
    var other = findMember_(table, inviterId, true);
    if (!self.name_2nd || !self.group || self.name_2nd !== other.name_2nd || self.group !== other.group) {
      throw new Error("氏と班が一致しません。");
    }
    var ids = [self.family_id, other.family_id].filter(Boolean);
    var affected = table.rows.filter(function (row) {
      return row.line_id === userId || row.line_id === inviterId || (row.family_id && ids.indexOf(row.family_id) >= 0);
    });
    if (affected.some(function (row) { return row.group !== self.group; })) throw new Error("世帯内の班が一致しません。");
    var familyId = other.family_id || self.family_id || Utilities.getUuid();
    var oldIds = ids.filter(function (id) { return id !== familyId; });
    var familyName = familyName_(affected);
    var children = readChildrenTable_();
    children.rows.forEach(function (row) {
      if (oldIds.indexOf(row.family_id) >= 0) children.sheet.getRange(row._row, children.map.family_id + 1).setValue(familyId);
    });
    updateChildrenFamilyName_(children, ids, familyName);
    affected.forEach(function (row) {
      if (row.family_id !== familyId) table.sheet.getRange(row._row, table.map.family_id + 1).setValue(familyId);
    });
    SpreadsheetApp.flush();
    cache.remove("family_invite_" + code);
  } finally {
    lock.releaseLock();
  }
  return getFamily_(userId);
}

function readChildrenTable_() {
  return readTable_(APP_CONFIG.sheets.children, ["child_id", "family_id", "group", "name", "kana", "birth_date", "updated_by", "updated_at", "family_name"]);
}

function syncChildrenFamilyNames() {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var members = readMemberTable_();
    var children = readChildrenTable_();
    var names = Object.create(null);
    children.rows.forEach(function (child) {
      if (!child.child_id && !child.family_id) return;
      if (!child.family_id) throw new Error("children " + child._row + "行目のfamily_idがありません。");
      if (!Object.prototype.hasOwnProperty.call(names, child.family_id)) {
        var family = members.rows.filter(function (member) { return member.family_id === child.family_id; });
        if (!family.length) throw new Error("children " + child._row + "行目のfamily_idに一致する家族がいません。");
        names[child.family_id] = familyName_(family);
      }
    });
    var updated = 0;
    children.rows.forEach(function (child) {
      if (child.family_id && child.family_name !== names[child.family_id]) {
        children.sheet.getRange(child._row, children.map.family_name + 1).setValue(names[child.family_id]);
        updated++;
      }
    });
    SpreadsheetApp.flush();
    return { updated: updated };
  } finally {
    lock.releaseLock();
  }
}

function normalizeMemberBirthday_(value, sheet) {
  if (!value) return "";
  if (Object.prototype.toString.call(value) === "[object Date]") {
    if (isNaN(value.getTime())) throw new Error("生年月日が正しくありません。");
    value = Utilities.formatDate(value, sheet.getParent().getSpreadsheetTimeZone(), "yyyy-MM-dd");
  }
  return normalizeBirthDate_(value);
}

function normalizeBirthDate_(value) {
  var match = String(value || "").trim().match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/);
  if (!match) throw new Error("生年月日はYYYY-MM-DD形式で入力してください。");
  var year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  var date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error("生年月日が正しくありません。");
  }
  var iso = match[1] + "-" + ("0" + month).slice(-2) + "-" + ("0" + day).slice(-2);
  if (iso > Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy-MM-dd")) throw new Error("未来の生年月日は登録できません。");
  return iso;
}

function childGrade_(birthDate, today) {
  var birth = normalizeBirthDate_(birthDate);
  var current = String(today || Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy-MM-dd"));
  var schoolYear = Number(current.slice(0, 4)) - (current.slice(5) < "04-01" ? 1 : 0);
  var firstYear = Number(birth.slice(0, 4)) + (birth.slice(5) <= "04-01" ? 6 : 7);
  var grade = schoolYear - firstYear + 1;
  if (grade < 1) return "未就学";
  if (grade <= 6) return "小" + grade;
  if (grade <= 9) return "中" + (grade - 6);
  return "対象年齢外";
}

function childOutput_(row, sheet) {
  var date = normalizeMemberBirthday_(row.birth_date, sheet);
  return { child_id: row.child_id, name: row.name, kana: row.kana, birth_date: date, grade: childGrade_(date) };
}

function listChildren_(userId) {
  var member = findMember_(readMemberTable_(), userId, true);
  var table = readChildrenTable_();
  if (!member.family_id) return { children: [] };
  var birthValues = table.rows.length ? table.sheet.getRange(2, table.map.birth_date + 1, table.rows.length, 1).getValues() : [];
  return { children: table.rows.filter(function (row) { return row.family_id === member.family_id; }).map(function (row) {
    row.birth_date = birthValues[row._row - 2][0];
    return childOutput_(row, table.sheet);
  }) };
}

function saveChild_(userId, input) {
  var name = String(input.name || "").trim();
  if (!name || /^[=+\-@]/.test(name)) throw new Error("氏名が正しくありません。");
  var kana = input.kana === undefined ? undefined : String(input.kana || "").trim();
  if (kana !== undefined && (kana.length > 100 || /^[=+\-@]/.test(kana))) throw new Error("フリガナが正しくありません。");
  var birth = normalizeBirthDate_(input.birth_date);
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var members = readMemberTable_();
    var member = findMember_(members, userId, true);
    if (!/^(?:[1-9]|1[0-5])$/.test(member.group)) throw new Error("班が正しくありません。");
    var table = readChildrenTable_();
    var id = String(input.child_id || "").trim();
    var matches = id ? table.rows.filter(function (row) { return row.child_id === id; }) : [];
    if (id && (matches.length !== 1 || !member.family_id || matches[0].family_id !== member.family_id)) throw new Error("子供情報が見つかりません。");
    var familyName = familyName_(familyMembers_(members, member));
    var familyId = member.family_id || Utilities.getUuid();
    if (!member.family_id) members.sheet.getRange(member._row, members.map.family_id + 1).setValue(familyId);
    var row = matches.length ? table.sheet.getRange(matches[0]._row, 1, 1, table.headers.length).getValues()[0] : new Array(table.headers.length).fill("");
    id = id || Utilities.getUuid();
    var fields = { child_id: id, family_id: familyId, group: member.group, name: name, birth_date: birth, updated_by: userId, updated_at: new Date(), family_name: familyName };
    if (kana !== undefined) fields.kana = kana;
    Object.keys(fields).forEach(function (key) { row[table.map[key]] = fields[key]; });
    var targetRow = matches.length ? matches[0]._row : table.sheet.getLastRow() + 1;
    table.sheet.getRange(targetRow, 1, 1, row.length).setValues([row]);
    SpreadsheetApp.flush();
    return { child: { child_id: id, name: name, kana: String(row[table.map.kana] || ""), birth_date: birth, grade: childGrade_(birth) } };
  } finally {
    lock.releaseLock();
  }
}

function deleteChild_(userId, childId) {
  var id = String(childId || "").trim();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var member = findMember_(readMemberTable_(), userId, true);
    var table = readChildrenTable_();
    var matches = table.rows.filter(function (row) { return row.child_id === id; });
    if (!id || matches.length !== 1 || !member.family_id || matches[0].family_id !== member.family_id) throw new Error("子供情報が見つかりません。");
    table.sheet.deleteRow(matches[0]._row);
    SpreadsheetApp.flush();
    return { child_id: id };
  } finally {
    lock.releaseLock();
  }
}