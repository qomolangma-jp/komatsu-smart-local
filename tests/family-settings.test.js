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

test('initializes independent year, month and day selects for profile and children', () => {
  const context = vm.createContext({
    window: {},
    document: { createElement: () => ({}) }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'common', 'family-settings.js'), 'utf8'), context);
  const selects = Array.from({ length: 6 }, () => ({
    options: [],
    appendChild(option) { this.options.push(option); }
  }));
  context.window.FamilySettings.initDateSelects(...selects.slice(0, 3));
  context.window.FamilySettings.initDateSelects(...selects.slice(3));
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(selects[i].options, selects[i + 3].options);
    assert.equal(selects[i].options[0].value, '');
  }
  assert.equal(selects[0].options.at(-1).value, '1900');
  assert.equal(selects[1].options[2].value, '02');
  assert.equal(selects[2].options[29].value, '29');
});

test('child editing restores furigana and sends it when saving', async () => {
  function node() {
    return {
      value: '', children: [], listeners: {}, classList: { toggle() {} },
      appendChild(child) { this.children.push(child); },
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      addEventListener(event, callback) { this.listeners[event] = callback; }
    };
  }
  const ids = ['familySettings', 'familyStatus', 'birthYear', 'birthMonth', 'birthDay',
    'childName', 'childKana', 'childSave', 'childCancel', 'familyMembers', 'familyWarning',
    'childrenList', 'inviteCreate', 'inviteCodeOut', 'inviteCodeIn', 'inviteJoin'];
  const elements = Object.fromEntries(ids.map(id => [id, node()]));
  let saved;
  const context = vm.createContext({
    window: {},
    document: { getElementById: id => elements[id], createElement: node },
    fetch: async (_url, options) => {
      const request = JSON.parse(options.body);
      let data = {};
      if (request.action === 'family_get') data = { members: [], preference_mismatch: false };
      if (request.action === 'children_list') {
        data = { children: [{ child_id: 'c1', name: '花子', kana: 'ハナコ', birth_date: '2020-04-02', grade: '小1' }] };
      }
      if (request.action === 'children_save') saved = request;
      return { ok: true, json: async () => ({ ok: true, data }) };
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'common', 'family-settings.js'), 'utf8'), context);
  await context.window.FamilySettings.init('test', () => 'token');
  const child = elements.childrenList.children[0];
  assert.match(child.children[0].textContent, /ハナコ/);
  child.children[1].listeners.click();
  assert.equal(elements.childKana.value, 'ハナコ');
  elements.childKana.value = 'ハナコ２';
  await elements.childSave.listeners.click({ currentTarget: elements.childSave });
  assert.equal(saved.kana, 'ハナコ２');
  assert.equal(saved.child_id, 'c1');
  assert.equal(elements.childKana.value, '');
});
