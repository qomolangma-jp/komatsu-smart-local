const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const adminId = 'U' + 'a'.repeat(32);
const otherId = 'U' + 'b'.repeat(32);

function createServer() {
  let tokenInfo = { client_id: '2011489610', expires_in: 100 };
  let profileId = adminId;
  let parents = ['image-folder'];
  let mime = 'image/png';
  let message = '[画像受信]\nhttps://drive.google.com/file/d/image-id/view?usp=drivesdk';
  let driveReads = 0;
  const headers = ['created_at', 'line_id', 'line_name', 'name', 'reply', 'message', 'memo'];
  const context = vm.createContext({
    APP_CONFIG: {
      getRequired: () => '2011489610',
      spreadsheets: { chat: 'chat' },
      sheets: { chatLog: 'chat' }
    },
    UrlFetchApp: {
      fetch(url) {
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify(url.includes('/verify?') ? tokenInfo : { userId: profileId })
        };
      }
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'image-folder' }) },
    DriveApp: {
      getFileById() {
        driveReads++;
        let index = 0;
        return {
          getParents: () => ({
            hasNext: () => index < parents.length,
            next: () => ({ getId: () => parents[index++] })
          }),
          getBlob: () => ({ getContentType: () => mime, getBytes: () => [1, 2, 3] })
        };
      }
    },
    Utilities: { base64Encode: () => 'AQID' },
    jsonResponse: data => data,
    errorResponse: (_action, error) => ({ ok: false, error }),
    normalizeCallbackName: () => '',
    getOrCreateSheet: () => ({
      getLastRow: () => 2,
      getLastColumn: () => headers.length,
      getRange(row) {
        return row === 1
          ? { getDisplayValues: () => [headers] }
          : { getValue: () => message };
      }
    })
  });
  for (const file of ['auth.gs', 'services\\chat.gs', 'router.gs']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'GAS', 'standalone', ...file.split('\\')), 'utf8'), context);
  }
  context.loadUsersMapAndChatAdmins_ = () => ({
    userMap: { [adminId]: { isChatAdmin: true }, [otherId]: { isChatAdmin: false } }
  });
  return {
    context,
    setTokenInfo(value) { tokenInfo = value; },
    setProfile(value) { profileId = value; },
    setParents(value) { parents = value; },
    setMime(value) { mime = value; },
    setMessage(value) { message = value; },
    getDriveReads() { return driveReads; }
  };
}

{
  const env = createServer();
  const result = env.context.routePost('chat.image', {}, {
    liff_token: 'valid-token', adminUserId: otherId, rowNumber: 2, imageId: 'image-id', callback: 'callback'
  });
  assert.equal(result.ok, true);
  assert.equal(result.dataUrl, 'data:image/png;base64,AQID');
  assert.equal(env.getDriveReads(), 1);
}

{
  const env = createServer();
  env.setProfile(otherId);
  const result = env.context.routePost('chat.image', {}, {
    liff_token: 'valid-token', adminUserId: adminId, rowNumber: 2, imageId: 'image-id'
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'FORBIDDEN');
  assert.equal(env.getDriveReads(), 0);
}

{
  const env = createServer();
  let threadsUser = '';
  env.context.apiGetChatThreads = userId => { threadsUser = userId; return { ok: true }; };
  env.context.routePost('chat.threads', {}, { liff_token: 'valid-token', adminUserId: otherId });
  assert.equal(threadsUser, adminId);
  env.setTokenInfo({ client_id: 'wrong-channel', expires_in: 100 });
  assert.equal(env.context.routePost('chat.image', {}, { liff_token: 'valid-token', rowNumber: 2 }).ok, false);
  env.setTokenInfo({ client_id: '2011489610', expires_in: 0 });
  assert.equal(env.context.routePost('chat.image', {}, { liff_token: 'expired', rowNumber: 2 }).ok, false);
  assert.equal(env.context.routePost('chat.image', {}, { rowNumber: 2 }).ok, false);
  assert.equal(env.getDriveReads(), 0);
}

{
  const env = createServer();
  env.setParents(['different-folder']);
  assert.equal(env.context.apiGetChatImage(adminId, 2, 'image-id').error, 'FORBIDDEN');
  env.setParents(['image-folder']);
  env.setMime('image/svg+xml');
  assert.equal(env.context.apiGetChatImage(adminId, 2, 'image-id').error, 'UNSUPPORTED_IMAGE');
  assert.equal(env.context.apiGetChatImage(adminId, 2, 'other-id').error, 'ROW_MISMATCH');
  env.setMessage('https://drive.google.com/file/d/image-id/view');
  const reads = env.getDriveReads();
  assert.equal(env.context.apiGetChatImage(adminId, 2).error, 'NOT_FOUND');
  assert.equal(env.context.apiGetChatImage(adminId, 1).error, 'INVALID_PARAMS');
  assert.equal(env.context.apiGetChatImage(adminId, 3).error, 'NOT_FOUND');
  assert.equal(env.getDriveReads(), reads);
}

async function testBrowser() {
  const html = fs.readFileSync(path.join(root, 'chat-admin', 'index.html'), 'utf8');
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
  let response = { ok: true, dataUrl: 'data:image/png;base64,AQID' };
  let request;
  const elements = {};
  const context = vm.createContext({
    window: { AppConfig: { getRequiredPageConfig: () => ({ liffId: 'liff', gasUrl: 'gas' }) } },
    liff: { init: () => new Promise(() => {}), getAccessToken: () => 'token' },
    fetch: async (_url, options) => {
      request = JSON.parse(options.body);
      return { ok: true, json: async () => response };
    },
    document: {
      getElementById: id => elements[id] || (elements[id] = { style: {}, addEventListener() {} }),
      createElement: () => ({
        set src(value) { this.value = value; this.onload(); }
      })
    }
  });
  vm.runInContext(script, context);
  const preview = { isConnected: true, replaceChildren(image) { this.image = image; } };
  await context.loadChatImage(2, 'image-id', preview);
  assert.equal(request.action, 'chat.image');
  assert.equal(request.rowNumber, 2);
  assert.equal(request.imageId, 'image-id');
  assert.equal(preview.image.value, 'data:image/png;base64,AQID');
  response = { ok: false, message: '画像を取得できませんでした。' };
  await context.loadChatImage(2, 'image-id', preview);
  assert.match(preview.textContent, /画像を取得できませんでした/);
  response = { ok: false, error: { message: 'Request failed' } };
  await context.loadThreads();
  assert.match(elements.loadingView.textContent, /Request failed/);
  assert.equal(elements.adminInfo.textContent, '取得エラー');
}

testBrowser().then(() => console.log('chat image display tests passed')).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
