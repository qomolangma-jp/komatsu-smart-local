const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const headers = [
  '班', '氏名', '区分', '配布希望', '状況判定', '最終安否確認', '最終回覧閲覧',
  '経過日数', '最新の操作内容', '履歴1（最新）', '履歴2', '履歴3', '履歴4', '履歴5'
];

function environment(options = {}) {
  const memberRows = options.members || [
    ['line_id', 'name', 'group'],
    ['user1', 'Alice', '1']
  ];
  const logRows = [
    ['timestamp', 'user_id', 'action_type', 'item_label'],
    ['2026-12-29 10:30:00', 'user1', 'safety_check_message', '[安否]確認']
  ];
  const boardHeader = headers.slice();
  if (options.lastCheck) boardHeader.splice(5, 0, '最終チェック日時');
  if (options.badHeader) boardHeader[2] = '別の列';
  const oldRows = options.oldRows || [['old1'], ['old2']];
  const boardRows = [boardHeader, ...oldRows.map(row => row.slice())];
  const audit = [];
  const diagnostics = [];
  let clearCount = 0;
  let written = false;
  let flushed = false;

  const board = {
    getLastRow: () => boardRows.length,
    getMaxColumns: () => boardHeader.length,
    getRange(row, column, height, width) {
      assert.ok(column + width - 1 <= boardHeader.length);
      return {
        getDisplayValues: () => [boardHeader.slice(column - 1, column - 1 + width)],
        setNumberFormat() {
          if (options.fail === 'format') throw new Error('format failed');
        },
        setValues(values) {
          if (options.fail === 'write') throw new Error('write failed');
          written = true;
          values.forEach((value, i) => { boardRows[row - 1 + i] = Array.from(value); });
        },
        clearContent() {
          assert.ok(written && flushed, 'must write and flush before clearing');
          clearCount++;
          for (let i = 0; i < height; i++) boardRows[row - 1 + i] = Array(width).fill('');
        }
      };
    }
  };
  const sourceSheet = rows => ({ getDataRange: () => ({ getValues: () => rows }) });
  const sheets = {
    member: { getSheetByName: () => sourceSheet(memberRows) },
    notice: { getSheetByName: () => sourceSheet(logRows) },
    view: { getSheetByName: () => board }
  };
  const context = vm.createContext({
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => ({ SS_MEMBER_ID: 'member', SS_NOTICE_ID: 'notice', SS_VIEW_ID: 'view' })[key]
    }) },
    SpreadsheetApp: {
      openById: id => sheets[id],
      flush() {
        if (options.fail === 'flush') throw new Error('flush failed');
        flushed = true;
      }
    },
    Utilities: { formatDate: (_date, _tz, format) => format === 'yyyy-MM-dd' ? '2026-12-29' : '2026/12/29 12:00:00' },
    writeAuditLog: record => audit.push(record),
    recordWebhookDiagnostic: (...args) => diagnostics.push(args),
    APP_CONFIG: { spreadsheets: { notice: 'notice' }, sheets: { auditLog: 'log' } },
    getOrCreateSheet: () => ({ appendRow() {} })
  });
  for (const file of ['view_board.gs', 'notice.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'GAS', 'standalone', 'services', file), 'utf8'), context);
  }
  context.writeAuditLog = record => audit.push(record);
  return { context, boardRows, audit, diagnostics, get clearCount() { return clearCount; } };
}

for (const lastCheck of [false, true]) {
  const env = environment({ lastCheck });
  assert.equal(env.context.syncPublicViewBoard().status, 'success');
  const row = env.boardRows[1];
  assert.equal(row.length, lastCheck ? 15 : 14);
  assert.equal(row[1], 'Alice');
  assert.equal(row[5], '12/29 10:30');
  if (lastCheck) assert.equal(row[6], '12/29 10:30');
  assert.equal(row[lastCheck ? 9 : 8], '[安否]確認');
  assert.equal(env.clearCount, 1);
  assert.ok(env.boardRows[2].every(value => value === ''));
}

for (const fail of ['format', 'write', 'flush']) {
  const env = environment({ fail });
  assert.equal(env.context.syncPublicViewBoard().status, 'error');
  assert.equal(env.clearCount, 0);
  if (fail !== 'flush') assert.equal(env.boardRows[1][0], 'old1');
  assert.equal(env.boardRows[2][0], 'old2');
  assert.match(env.audit[0].errorMessage, new RegExp(`${fail} failed`));
}

for (const options of [{ badHeader: true }, { members: [['line_id', 'name'], ['', '']] }]) {
  const env = environment(options);
  assert.equal(env.context.syncPublicViewBoard().status, 'error');
  assert.equal(env.boardRows[1][0], 'old1');
  assert.equal(env.clearCount, 0);
}

{
  const env = environment({ fail: 'write' });
  assert.equal(env.context.handleClientLog({ action_type: 'safety_check_message' }).status, 'success');
  assert.equal(env.diagnostics[0][1], 'safety_check.view_board.sync');
  assert.match(env.diagnostics[0][3].reason, /write failed/);
}
