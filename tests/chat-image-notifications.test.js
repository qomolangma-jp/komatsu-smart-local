const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createEnvironment() {
  let now = 1000000;
  const sheets = new Map();
  const adminMessages = [];
  const receipts = [];
  const diagnostics = [];
  let failReceipt = false;

  class Sheet {
    constructor(headers) {
      this.rows = [headers.slice()];
    }
    getLastRow() {
      for (let i = this.rows.length - 1; i >= 0; i--) {
        if (this.rows[i]?.some(value => value !== '' && value !== undefined)) return i + 1;
      }
      return 0;
    }
    getRange(row, column, height = 1, width = 1) {
      const sheet = this;
      return {
        getValues() {
          return Array.from({ length: height }, (_, r) =>
            Array.from({ length: width }, (_, c) => sheet.rows[row - 1 + r]?.[column - 1 + c] ?? '')
          );
        },
        getDisplayValues() {
          return this.getValues().map(values => values.map(String));
        },
        setValues(values) {
          for (let r = 0; r < height; r++) {
            if (!sheet.rows[row - 1 + r]) sheet.rows[row - 1 + r] = [];
            for (let c = 0; c < width; c++) sheet.rows[row - 1 + r][column - 1 + c] = values[r][c];
          }
        },
        setValue(value) {
          this.setValues([[value]]);
        },
        clearContent() {
          this.setValues(Array.from({ length: height }, () => Array(width).fill('')));
        }
      };
    }
  }

  class FakeDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }

  const context = vm.createContext({
    Date: FakeDate,
    APP_CONFIG: { spreadsheets: { chat: 'chat' }, sheets: { chatLog: 'chat' } },
    Utilities: { getUuid: () => 'request', formatDate: () => '2026/01/01 00:00:00' },
    SpreadsheetApp: { flush() {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    getOrCreateSheet(_id, name, headers) {
      if (!sheets.has(name)) sheets.set(name, new Sheet(headers));
      return sheets.get(name);
    }
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'GAS', 'standalone', 'services', 'chat.gs'), 'utf8');
  vm.runInContext(source, context);
  context.recordWebhookDiagnostic = (level, phase, message, meta) => diagnostics.push({ level, phase, message, meta });
  context.getMemberNameByLineId = id => `name-${id}`;
  context.getLineProfileName = id => `line-${id}`;
  context.saveLineImageToDrive_ = id => `https://drive.example/${id}`;
  context.loadUsersMapAndChatAdmins_ = () => ({ chatAdminIds: ['admin'] });
  context.sendChatLineMulticast_ = (_ids, text) => adminMessages.push(text);
  context.sendChatLinePush_ = (id, text) => {
    if (failReceipt) throw new Error('receipt failed');
    receipts.push({ id, text });
  };
  return {
    context, sheets, adminMessages, receipts, diagnostics,
    advance(ms) { now += ms; },
    setFailReceipt(value) { failReceipt = value; }
  };
}

function image(id, user = 'user1') {
  return { type: 'message', timestamp: 1000000, source: { userId: user }, message: { type: 'image', id } };
}

function text(value, user = 'user1') {
  return { type: 'message', timestamp: 1000000, source: { userId: user }, message: { type: 'text', text: value } };
}

{
  const env = createEnvironment();
  env.context.handleLineWebhook([image('1')]);
  env.advance(5000);
  env.context.handleLineWebhook([image('2')]);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 0);
  assert.equal(env.receipts.length, 0);
  env.advance(10001);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 1);
  assert.match(env.adminMessages[0], /drive\.example\/1/);
  assert.match(env.adminMessages[0], /drive\.example\/2/);
  assert.equal(env.receipts.length, 1);
  assert.equal(env.sheets.get('chat').rows.length, 3);
  assert.equal(env.sheets.get('chat_image_notification_queue').getLastRow(), 1);
}

{
  const env = createEnvironment();
  env.context.handleLineWebhook([image('1')]);
  env.advance(10000);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 0);
  env.context.handleLineWebhook([image('2')]);
  env.advance(10001);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 1);
  assert.match(env.adminMessages[0], /drive\.example\/1[\s\S]*drive\.example\/2/);
}

{
  const env = createEnvironment();
  env.context.handleLineWebhook([image('1'), image('2'), image('3', 'user2'), text('hello')]);
  assert.equal(env.adminMessages.length, 1);
  assert.match(env.adminMessages[0], /hello/);
  assert.equal(env.receipts.length, 1);
  env.advance(10001);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 3);
  assert.equal(env.receipts.length, 3);
  assert.equal(env.adminMessages.filter(message => message.includes('drive.example/1') && message.includes('drive.example/2')).length, 1);
  assert.equal(env.adminMessages.filter(message => message.includes('drive.example/3')).length, 1);
}

{
  const env = createEnvironment();
  env.context.handleLineWebhook([image('1')]);
  env.advance(11000);
  env.context.handleLineWebhook([image('2')]);
  env.advance(10001);
  env.setFailReceipt(true);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 2);
  assert.equal(env.receipts.length, 0);
  assert.equal(env.sheets.get('chat_image_notification_queue').getLastRow(), 3);
  env.setFailReceipt(false);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 2);
  assert.equal(env.receipts.length, 2);
  assert.equal(env.sheets.get('chat_image_notification_queue').getLastRow(), 1);
}

{
  const env = createEnvironment();
  env.context.registerChatImageNotifications_([image('1'), image('2')]);
  env.context.completeChatImageNotifications_([{ image_message_id: '1', message: 'image 1' }]);
  env.advance(10001);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 0);
  env.context.completeChatImageNotifications_([{ image_message_id: '2', message: 'image 2' }]);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 1);
  assert.match(env.adminMessages[0], /image 1[\s\S]*image 2/);
}

{
  const env = createEnvironment();
  env.context.registerChatImageNotifications_([image('1')]);
  env.advance(300000);
  env.context.processPendingChatImageNotifications();
  assert.match(env.adminMessages[0], /画像の処理が完了しませんでした/);
  assert.ok(env.diagnostics.some(entry => entry.phase === 'chat.image.queue.timeout'));
}

{
  const env = createEnvironment();
  env.context.saveLineImageToDrive_ = id => id === '1' ? '' : `https://drive.example/${id}`;
  env.context.handleLineWebhook([image('1'), image('2')]);
  env.advance(10001);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 1);
  assert.match(env.adminMessages[0], /Drive保存に失敗/);
  assert.match(env.adminMessages[0], /drive\.example\/2/);
  assert.equal(env.receipts.length, 1);
}

{
  const env = createEnvironment();
  env.context.registerChatImageNotifications_([image('1'), image('2', 'user2')]);
  env.context.completeChatImageNotifications_([{ image_message_id: '1', message: 'image 1' }]);
  env.advance(10001);
  env.context.processPendingChatImageNotifications();
  env.context.handleLineWebhook([image('3', 'user3')]);
  env.context.completeChatImageNotifications_([{ image_message_id: '2', message: 'image 2' }]);
  env.advance(10001);
  env.context.processPendingChatImageNotifications();
  assert.equal(env.adminMessages.length, 3);
  assert.ok(env.adminMessages.some(message => message.includes('image 2')));
  assert.ok(env.adminMessages.some(message => message.includes('drive.example/3')));
}

console.log('chat image notification tests passed');
