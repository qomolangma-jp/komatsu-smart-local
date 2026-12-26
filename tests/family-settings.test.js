const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function createRequest(result) {
  const context = vm.createContext({
    window: {},
    fetch: async () => ({ ok: true, json: async () => result })
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'common', 'family-settings.js'), 'utf8'), context);
  return context.window.FamilySettings.request;
}

test('reports outdated GAS deployments rather than only the action name', async () => {
  const request = createRequest({
    ok: false,
    action: 'member_self_get',
    error: { message: 'Unknown POST action', details: 'member_self_get' }
  });
  await assert.rejects(request('test', 'token', 'member_self_get'), /再デプロイ/);
});

test('preserves the message and details for other server errors', async () => {
  const request = createRequest({
    ok: false,
    error: { message: 'Request failed', details: 'missing column family_id' }
  });
  await assert.rejects(request('test', 'token', 'member_self_get'), /Request failed: missing column family_id/);
});
