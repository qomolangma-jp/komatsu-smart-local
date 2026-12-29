const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const memberHeaders = ['created_at', 'line_id', 'line_name', 'name_2nd', 'name_1st', 'kana_2nd', 'kana_1st', 'group', 'address', 'is_digital', 'can_view_notice', 'updated_at', 'role', 'alert', 'other', 'family_id', '役員', '班長', 'master', 'birthday', 'gender'];
const childHeaders = ['child_id', 'family_id', 'group', 'name', 'kana', 'birth_date', 'updated_by', 'updated_at', 'family_name'];
const historyHeaders = ['target_month', 'confirmed_at', 'total_reduction', ...Array.from({ length: 15 }, (_, i) => `group_${i + 1}`), 'note'];

function row(headers, data) {
  return headers.map(header => data[header] ?? '');
}

function createEnvironment(users = []) {
  class Sheet {
    constructor(headers, rows = []) {
      this.rows = [headers, ...rows.map(value => row(headers, value))];
    }
    getParent() { return { getSpreadsheetTimeZone: () => 'MockSpreadsheetZone' }; }
    getLastRow() { return this.rows.length; }
    getDataRange() { return this.getRange(1, 1, this.rows.length, this.rows[0].length); }
    getRange(firstRow, firstCol, height = 1, width = 1) {
      const sheet = this;
      return {
        getValues() {
          return Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => sheet.rows[firstRow - 1 + r]?.[firstCol - 1 + c] ?? ''));
        },
        getDisplayValues() { return this.getValues().map(values => values.map(value => value instanceof Date ? value.toISOString() : String(value))); },
        setValues(values) {
          values.forEach((cols, r) => {
            if (!sheet.rows[firstRow - 1 + r]) sheet.rows[firstRow - 1 + r] = [];
            cols.forEach((value, c) => { sheet.rows[firstRow - 1 + r][firstCol - 1 + c] = value; });
          });
        },
        setValue(value) { this.setValues([[value]]); },
        setNumberFormat() { return this; }
      };
    }
    appendRow(values) { this.rows.push(values); }
    deleteRow(index) { this.rows.splice(index - 1, 1); }
  }
  const sheets = {
    users: new Sheet(memberHeaders, users),
    children: new Sheet(childHeaders),
    distribution_history: new Sheet(historyHeaders)
  };
  const cache = new Map();
  let uuid = 0;
  const context = vm.createContext({
    APP_CONFIG: { spreadsheets: { member: 'member' }, sheets: { memberMain: 'users', children: 'children', distributionHistory: 'distribution_history' } },
    getSheetOrThrow(_id, name) { if (!sheets[name]) throw new Error('Sheet not found'); return sheets[name]; },
    buildHeaderIndexMap(headers) { return Object.fromEntries(headers.map((header, i) => [header.trim().toLowerCase(), i])); },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ put: (key, value) => cache.set(key, value), get: key => cache.get(key), remove: key => cache.delete(key) }) },
    SpreadsheetApp: { flush() {} },
    Utilities: {
      getUuid: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`,
      formatDate(_date, _zone, format) {
        if (format === 'yyyy-MM-dd' && _zone === 'MockSpreadsheetZone') return _date.toISOString().slice(0, 10);
        if (format === 'yyyy-MM-dd') return '2026-12-26';
        if (format === 'yyyy-MM') return '2026-12';
        return '2026-12-26 12:00:00';
      }
    }
  });
  for (const file of ['member.gs', 'distribution.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'GAS', 'standalone', 'services', file), 'utf8'), context);
  }
  return { context, sheets };
}

function user(id, group, last, digital, extra = {}) {
  return { line_id: id, group, name_2nd: last, name_1st: id, kana_2nd: last, is_digital: digital, ...extra };
}

{
  const env = createEnvironment([user('a', '1', '山田', '1', { birthday: '1990/1/2', gender: '女' })]);
  assert.equal(env.context.getMemberSelf_('a').profile.birthday, '1990-01-02');
  assert.equal(env.context.getMemberSelf_('a').profile.gender, '女');
  const saved = env.context.handleMemberProfileUpsert({ birthday: '2000-02-29', gender: '男' }, 'a');
  assert.deepEqual(Array.from(saved.verified_fields), ['birthday', 'gender']);
  assert.equal(env.context.getMemberSelf_('a').profile.birthday, '2000-02-29');
  assert.equal(env.context.getMemberSelf_('a').profile.gender, '男');
  assert.throws(() => env.context.handleMemberProfileUpsert({ birthday: '2025-02-29' }, 'a'), /正しく/);
  assert.throws(() => env.context.handleMemberProfileUpsert({ birthday: '2027-01-01' }, 'a'), /未来/);
  assert.throws(() => env.context.handleMemberProfileUpsert({ gender: 'invalid' }, 'a'), /性別/);
  assert.equal(env.context.getMemberSelf_('a').profile.gender, '男');
  env.context.handleMemberProfileUpsert({ birthday: '', gender: '' }, 'a');
  assert.equal(env.context.getMemberSelf_('a').profile.birthday, '');
  assert.equal(env.context.getMemberSelf_('a').profile.gender, '');
  env.sheets.users.rows[0] = env.sheets.users.rows[0].slice();
  env.sheets.users.rows[0][memberHeaders.indexOf('birthday')] = 'missing';
  assert.throws(() => env.context.getMemberSelf_('a'), /missing column birthday/);
  assert.throws(() => env.context.handleMemberProfileUpsert({ birthday: '2000-01-01' }, 'a'), /missing column birthday/);
}

{
  const env = createEnvironment();
  const result = env.context.handleMemberProfileUpsert({
    name_2nd: '山田', name_1st: '太郎', group: '1', is_digital: '1',
    birthday: '2000-02-29', gender: '女'
  }, 'new-user');
  assert.deepEqual(Array.from(result.verified_fields), ['birthday', 'gender']);
  assert.equal(env.context.getMemberSelf_('new-user').profile.birthday, '2000-02-29');
  assert.equal(env.context.getMemberSelf_('new-user').profile.gender, '女');
}

{
  const env = createEnvironment([user('a', '1', '山田', '1')]);
  const getRange = env.sheets.users.getRange.bind(env.sheets.users);
  let written = false;
  env.sheets.users.getRange = (...args) => {
    const range = getRange(...args);
    const setValues = range.setValues.bind(range);
    const getValues = range.getValues.bind(range);
    range.setValues = values => { setValues(values); written = true; };
    range.getValues = () => {
      const values = getValues();
      if (written) values[0][memberHeaders.indexOf('birthday')] = '';
      return values;
    };
    return range;
  };
  assert.throws(() => env.context.handleMemberProfileUpsert({ birthday: '2000-02-29', gender: '女' }, 'a'), /保存を確認/);
}

{
  const env = createEnvironment([user('a', '1', '山田', '1')]);
  const sheet = env.sheets.users;
  const birthdayIndex = memberHeaders.indexOf('birthday');
  const getRange = sheet.getRange.bind(sheet);
  const storeAsDate = row => {
    if (typeof row[birthdayIndex] === 'string' && row[birthdayIndex]) {
      row[birthdayIndex] = new Date(`${row[birthdayIndex]}T00:00:00Z`);
    }
  };
  sheet.getRange = (...args) => {
    const range = getRange(...args);
    const setValues = range.setValues.bind(range);
    range.setNumberFormat = () => { throw new Error('型付きの列でセルの数値形式を設定することはできません'); };
    range.setValues = values => {
      setValues(values);
      storeAsDate(sheet.rows[args[0] - 1]);
    };
    return range;
  };
  const appendRow = sheet.appendRow.bind(sheet);
  sheet.appendRow = values => { appendRow(values); storeAsDate(sheet.rows.at(-1)); };

  const result = env.context.handleMemberProfileUpsert({ birthday: '2000-02-29', gender: '女' }, 'a');
  assert.deepEqual(Array.from(result.verified_fields), ['birthday', 'gender']);
  assert.equal(env.context.getMemberSelf_('a').profile.birthday, '2000-02-29');
  env.context.handleMemberProfileUpsert({ birthday: '', gender: '' }, 'a');
  assert.equal(env.context.getMemberSelf_('a').profile.birthday, '');
  env.context.handleMemberProfileUpsert({
    name_2nd: '田中', name_1st: '太郎', group: '1', is_digital: '1',
    birthday: '1990-01-02', gender: '男'
  }, 'new-user');
  assert.equal(env.context.getMemberSelf_('new-user').profile.birthday, '1990-01-02');
}

{
  const env = createEnvironment([
    user('leader', '1', '青木', '1', { family_id: 'a', 班長: true }),
    user('partner', '1', '青木', '3', { family_id: 'a' }),
    user('one', '1', '伊藤', '1'),
    user('two', '1', '伊藤', '1'),
    user('blank', '1', '上田', ''),
    user('other', '2', '遠藤', '1', { master: true })
  ]);
  const list = env.context.listDistribution_('leader', {});
  assert.equal(list.total_reduction, 1);
  assert.equal(list.households.length, 2);
  assert.equal(list.households.find(item => item.name.includes('青木')).needs_review, true);
  assert.equal(list.households.find(item => item.name.includes('伊藤')).member_count, 2);
  assert.ok(list.households.every(item => item.group === '1'));
  assert.throws(() => env.context.listDistribution_('leader', { group: '2' }), /他班/);
  assert.throws(() => env.context.listDistribution_('one', {}), /権限/);
  assert.equal(env.context.listDistribution_('other', {}).total_reduction, 2);
  const result = env.context.confirmDistributionForUser_('other', { target_month: '2026-12', note: '確認' });
  assert.equal(result.total_reduction, 2);
  assert.equal(result.group_1, 1);
  assert.equal(result.group_2, 1);
  assert.equal(env.context.confirmDistributionForUser_('other', { target_month: '2026-12' }).already_confirmed, true);
  assert.equal(env.sheets.distribution_history.rows.length, 2);
  assert.throws(() => env.context.confirmDistributionForUser_('leader', { target_month: '2026-12' }), /マスター/);
}

{
  const env = createEnvironment([
    user('a', '1', '山田', '1', { family_id: 'fa' }),
    user('b', '1', '山田', '2', { family_id: 'fb' }),
    user('outsider', '2', '山田', '1')
  ]);
  env.sheets.children.appendRow(row(childHeaders, { child_id: 'child', family_id: 'fa', group: '1', name: '子', birth_date: '2020-04-02' }));
  const code = env.context.createFamilyInvite_('b').invite_code;
  assert.throws(() => env.context.linkFamily_('outsider', code), /一致/);
  assert.equal(env.context.linkFamily_('a', code).preference_mismatch, true);
  assert.equal(env.context.listChildren_('b').children[0].name, '子');
  assert.throws(() => env.context.linkFamily_('a', code), /expired or invalid/);
  env.context.saveChild_('b', { child_id: 'child', name: '子供', kana: 'コドモ', birth_date: '2020-04-01' });
  assert.equal(env.context.listChildren_('a').children[0].name, '子供');
  assert.equal(env.context.listChildren_('a').children[0].kana, 'コドモ');
  assert.equal(env.sheets.children.rows[1][childHeaders.indexOf('family_name')], '山田（a・b）');
  env.context.saveChild_('a', { child_id: 'child', name: '子供', birth_date: '2020-04-01' });
  assert.equal(env.context.listChildren_('b').children[0].kana, 'コドモ');
  env.context.handleMemberProfileUpsert({ name_1st: '変更' }, 'a');
  assert.equal(env.sheets.children.rows[1][childHeaders.indexOf('family_name')], '山田（変更・b）');
  assert.throws(() => env.context.deleteChild_('outsider', 'child'), /見つかりません/);
  env.context.deleteChild_('a', 'child');
  assert.equal(env.context.listChildren_('b').children.length, 0);
}

{
  const env = createEnvironment([
    user('a', '1', '山田', '1', { family_id: 'fa' }),
    user('b', '1', '山田', '1', { family_id: 'fa' }),
    user('c', '2', '田中', '1', { family_id: 'fc' })
  ]);
  env.sheets.children.appendRow(row(childHeaders, { child_id: '1', family_id: 'fa', name: '子', birth_date: '2020-04-02' }));
  env.sheets.children.appendRow(row(childHeaders, { child_id: '2', family_id: 'fc', name: '子', birth_date: '2020-04-02', family_name: '旧' }));
  env.sheets.children.appendRow(row(childHeaders, { child_id: '3', family_id: 'missing', name: '子', birth_date: '2020-04-02' }));
  assert.throws(() => env.context.syncChildrenFamilyNames(), /一致する家族がいません/);
  assert.equal(env.sheets.children.rows[1][childHeaders.indexOf('family_name')], '');
  env.sheets.children.deleteRow(4);
  assert.equal(env.context.syncChildrenFamilyNames().updated, 2);
  assert.equal(env.sheets.children.rows[1][childHeaders.indexOf('family_name')], '山田（a・b）');
  assert.equal(env.sheets.children.rows[2][childHeaders.indexOf('family_name')], '田中（c）');
  assert.equal(env.context.syncChildrenFamilyNames().updated, 0);
  assert.throws(() => env.context.saveChild_('a', { name: '子', kana: '=式', birth_date: '2020-04-02' }), /フリガナ/);
}

{
  const env = createEnvironment([user('a', '1', '山田', '1', { family_id: 'fa' })]);
  const sheet = env.sheets.children;
  const birthIndex = childHeaders.indexOf('birth_date');
  const getRange = sheet.getRange.bind(sheet);
  sheet.getRange = (...args) => {
    const range = getRange(...args);
    const setValues = range.setValues.bind(range);
    range.setNumberFormat = () => { throw new Error('typed column'); };
    range.setValues = values => {
      setValues(values);
      if (args[1] === 1 && values[0][birthIndex]) {
        sheet.rows[args[0] - 1][birthIndex] = new Date(`${values[0][birthIndex]}T00:00:00Z`);
      }
    };
    return range;
  };
  env.context.saveChild_('a', { name: '子', kana: 'コ', birth_date: '2020-04-02' });
  const child = env.context.listChildren_('a').children[0];
  assert.equal(child.birth_date, '2020-04-02');
  assert.equal(child.kana, 'コ');
}

{
  const env = createEnvironment([user('a', '1', '山田', '1', { role: '班長, マスター, 公民館', 役員: true, 班長: true, master: false })]);
  env.context.handleMemberProfileUpsert({ name_1st: '変更', role: '婦人部', family_id: 'forged', can_view_notice: '1', 役員: false, 班長: false, master: true }, 'a');
  const record = env.context.findMember_(env.context.readMemberTable_(), 'a', true);
  assert.equal(record.role, '班長, マスター, 婦人部');
  assert.equal(record.family_id, '');
  assert.equal(record.can_view_notice, '');
  assert.equal(record['役員'], 'true');
  assert.equal(record['班長'], 'true');
  assert.equal(record.master, 'false');
  assert.throws(() => env.context.handleMemberProfileUpsert({ role: 'マスター' }, 'a'), /Invalid category/);
  assert.throws(() => env.context.saveChild_('a', { name: '子', birth_date: '2025-02-29' }), /正しく/);
  assert.throws(() => env.context.saveChild_('a', { name: '子', birth_date: '2027-01-01' }), /未来/);
  env.context.saveChild_('a', { name: '子', birth_date: '2020-04-02' });
  assert.equal(env.context.listChildren_('a').children.length, 1);
  assert.throws(() => env.context.handleMemberProfileUpsert({ group: '2' }, 'a'), /班変更/);
}

{
  const env = createEnvironment();
  assert.equal(env.context.childGrade_('2019-04-01', '2025-04-01'), '小1');
  assert.equal(env.context.childGrade_('2019-04-02', '2025-04-01'), '未就学');
  assert.equal(env.context.childGrade_('2012-04-02', '2025-04-01'), '中1');
  assert.equal(env.context.childGrade_('2019-04-01', '2025-03-31'), '未就学');
}

{
  const env = createEnvironment([user('master', '1', '山田', '1', { master: true }), user('bad', '', '田中', '1')]);
  assert.throws(() => env.context.confirmDistributionForUser_('master', { target_month: '2026-12' }), /不正な班/);
  assert.equal(env.sheets.distribution_history.rows.length, 1);
}

{
  const env = createEnvironment([
    user('master', '1', '管理', '2', { master: true }),
    user('one', '1', '田中', '1', { family_id: 'shared' }),
    user('blank', '1', '田中', '', { family_id: 'shared' }),
    user('missing', '1', '', '1')
  ]);
  const list = env.context.listDistribution_('master', {});
  assert.equal(list.total_reduction, 0);
  assert.equal(list.households.length, 2);
  assert.ok(list.households.every(item => item.needs_review));
  env.sheets.users.rows[3][memberHeaders.indexOf('group')] = '2';
  assert.throws(() => env.context.listDistribution_('master', {}), /異なる班/);
}

{
  const env = createEnvironment([user('leader', '1', '山田', '1', { 班長: true }), user('other', '2', '田中', '1')]);
  Object.assign(env.context, {
    normalizeCallbackName: () => '',
    verifyLineAccessToken_: token => token === 'valid' ? 'leader' : '',
    okResponse: (action, data) => ({ ok: true, action, data }),
    errorResponse: (action, message) => ({ ok: false, action, message })
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'GAS', 'standalone', 'router.gs'), 'utf8'), env.context);
  assert.equal(env.context.routePost('distribution_list', {}, { liff_token: 'invalid' }).ok, false);
  const result = env.context.routePost('distribution_list', {}, { liff_token: 'valid', line_id: 'other' });
  assert.equal(result.data.role, 'leader');
  assert.ok(result.data.households.every(item => item.group === '1'));
  assert.equal(env.context.routeGet('member_profile_get', { parameter: { line_id: 'leader' } }).ok, false);
}

{
  const env = createEnvironment([user('leader', '1', '山田', '1', { 班長: true })]);
  env.context.getOrCreateSheet = () => env.sheets.users;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'GAS', 'standalone', 'services', 'safety_check.gs'), 'utf8'), env.context);
  const result = env.context.handleSafetyCheckRegister({ line_id: 'leader', name: '偽名', group: '2' });
  assert.equal(result.status, 'error');
  assert.equal(env.context.findMember_(env.context.readMemberTable_(), 'leader', true).group, '1');
}

{
  const env = createEnvironment([
    user('all', '1', '山田', '1', { 役員: true, 班長: true, master: true, role: '公民館' }),
    user('legacy', '1', '田中', '1', { 役員: false, 班長: false, master: false, role: '役員, 班長, マスター' }),
    user('leader', '1', '佐藤', '1', { 班長: true }),
    user('officer', '1', '高橋', '1', { 役員: true }),
    user('category', '1', '加藤', '1', { role: '自治会役員' })
  ]);
  const self = env.context.getMemberSelf_('all');
  assert.deepEqual(Array.from(self.officer_roles), ['役員', '班長', 'マスター']);
  assert.equal(self.profile.role, '公民館');
  assert.equal(self.can_view_distribution, true);
  assert.equal(env.context.distributionRole_(env.context.findMember_(env.context.readMemberTable_(), 'all', true)), 'master');
  assert.equal(env.context.getMemberSelf_('legacy').can_view_distribution, false);
  assert.deepEqual(Array.from(env.context.getMemberSelf_('legacy').officer_roles), []);
  assert.throws(() => env.context.listDistribution_('legacy', {}), /権限/);
  assert.throws(() => env.context.listDistribution_('officer', {}), /権限/);

  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'GAS', 'standalone', 'services', 'line-push.gs'), 'utf8'), env.context);
  const filtered = includeRoles => Array.from(env.context.collectPushTargets({ requireDigital: false, includeRoles, excludeStatuses: [] }).userIds);
  assert.deepEqual(filtered(['班長']), ['all', 'leader']);
  assert.deepEqual(filtered(['役員']), ['all', 'officer']);
  assert.deepEqual(filtered(['master']), ['all']);
  assert.deepEqual(filtered(['マスター']), ['all']);
  assert.deepEqual(filtered(['公民館']), ['all']);
  env.sheets.users.rows[0] = env.sheets.users.rows[0].slice();
  env.sheets.users.rows[0][memberHeaders.indexOf('master')] = 'missing';
  assert.throws(() => env.context.getMemberSelf_('all'), /missing column master/);
  assert.throws(() => filtered(['班長']), /missing column master/);
}

{
  const context = vm.createContext({
    APP_CONFIG: { getRequired: () => '12345' },
    UrlFetchApp: {
      fetch(url) {
        const data = url.includes('/verify?') ? { client_id: '12345', expires_in: 60 } : { userId: 'U' + 'a'.repeat(32) };
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(data) };
      }
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'GAS', 'standalone', 'auth.gs'), 'utf8'), context);
  assert.equal(context.verifyLineAccessToken_('token', 'MEMBER_LINE_LOGIN_CHANNEL_ID'), 'U' + 'a'.repeat(32));
  context.APP_CONFIG.getRequired = () => '99999';
  assert.equal(context.verifyLineAccessToken_('token', 'MEMBER_LINE_LOGIN_CHANNEL_ID'), '');
  assert.equal(context.verifyLineAccessToken_('', 'MEMBER_LINE_LOGIN_CHANNEL_ID'), '');
}

{
  const env = createEnvironment([user('phone', '1', '山田', '1'), user('paper', '1', '田中', '2'), user('both', '1', '佐藤', '3')]);
  let dryRun = true;
  const sent = [];
  env.context.APP_CONFIG.get = (key, fallback) => key === 'DISTRIBUTION_LAUNCH_MESSAGE' ? '開始' : key === 'PUSH_DRY_RUN' ? String(dryRun) : fallback;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'GAS', 'standalone', 'services', 'line-push.gs'), 'utf8'), env.context);
  env.context.writePushLog = () => {};
  env.context.executeMulticast = ids => sent.push(...ids);
  assert.equal(env.context.collectPushTargets({ requireDigital: true, includeRoles: [], excludeStatuses: [] }).userIds.length, 2);
  assert.equal(env.context.sendDistributionLaunchNotice().target_count, 3);
  assert.equal(sent.length, 0);
  dryRun = false;
  assert.equal(env.context.sendDistributionLaunchNotice().sent_chunks, 1);
  assert.deepEqual(sent, ['phone', 'paper', 'both']);
  env.context.executeMulticast = () => { throw new Error('LINE unavailable'); };
  assert.throws(() => env.context.sendDistributionLaunchNotice(), /LINE unavailable/);
}

console.log('distribution-family tests passed');
