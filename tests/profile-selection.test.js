const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('local profile keeps selected labels in sync with radio and checkbox changes', () => {
  function input(name, checked) {
    return {
      name, checked, listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; }
    };
  }
  function label(control) {
    const classes = new Set();
    return {
      classes,
      classList: { toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); } },
      querySelector() { return control; }
    };
  }
  const male = input('gender', false);
  const unspecified = input('gender', true);
  const digital = input('is_digital', false);
  const category = input('role', false);
  const inputs = [male, unspecified, digital, category];
  const labels = inputs.map(label);
  const invalidClasses = new Set(['is-invalid']);
  const elements = {
    status: {},
    profileBirthYear: {}, profileBirthMonth: {}, profileBirthDay: {},
    digitalGroup: { classList: { remove: name => invalidClasses.delete(name) } }
  };
  const document = {
    getElementById: id => elements[id],
    querySelectorAll: selector => selector.includes('label') ? labels : inputs,
    querySelector: selector => selector === 'input[name="is_digital"]:checked' && digital.checked ? digital : null
  };
  const context = vm.createContext({
    window: { location: { hostname: 'localhost' } },
    document,
    FamilySettings: { initDateSelects() {} }
  });
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const script = html.match(/<script>\s*\/\/ ※ ご自身の公開URL[\s\S]*?<\/script>/)[0]
    .replace(/^<script>/, '').replace(/<\/script>$/, '');
  vm.runInContext(script, context);

  assert.equal(labels[1].classes.has('is-selected'), true);
  male.checked = true;
  unspecified.checked = false;
  male.listeners.change();
  assert.equal(labels[0].classes.has('is-selected'), true);
  assert.equal(labels[1].classes.has('is-selected'), false);

  digital.checked = true;
  digital.listeners.change();
  assert.equal(labels[2].classes.has('is-selected'), true);
  assert.equal(invalidClasses.has('is-invalid'), false);
  category.checked = true;
  category.listeners.change();
  assert.equal(labels[3].classes.has('is-selected'), true);
  category.checked = false;
  category.listeners.change();
  assert.equal(labels[3].classes.has('is-selected'), false);
});

test('profile sends birthday and gender and rejects unverified saves', async () => {
  let response = { status: 'success' };
  let sent;
  let modal;
  const form = {
    reportValidity: () => true,
    querySelectorAll: () => [
      { name: 'gender', type: 'radio', value: '女', checked: true },
      { name: 'is_digital', type: 'radio', value: '1', checked: true }
    ]
  };
  const elements = {
    status: {}, submitBtn: {}, profileForm: form,
    profileBirthYear: { value: '2000' },
    profileBirthMonth: { value: '02' },
    profileBirthDay: { value: '29' },
    digitalGroup: { classList: { remove() {} } }
  };
  const context = vm.createContext({
    window: { location: { hostname: 'localhost' } },
    document: {
      getElementById: id => elements[id],
      querySelectorAll: () => [],
      querySelector: () => ({ checked: true })
    },
    FamilySettings: { initDateSelects() {} },
    liff: { getProfile: async () => ({ userId: 'user', displayName: 'name' }), getAccessToken: () => 'token' },
    fetch: async (_url, options) => {
      sent = JSON.parse(options.body);
      return { json: async () => response };
    }
  });
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const script = html.match(/<script>\s*\/\/ ※ ご自身の公開URL[\s\S]*?<\/script>/)[0]
    .replace(/^<script>/, '').replace(/<\/script>$/, '');
  vm.runInContext(script, context);
  context.window.location.hostname = 'example.test';
  context.showModal = value => { modal = value; };

  await context.submitData();
  assert.equal(sent.birthday, '2000-02-29');
  assert.equal(sent.gender, '女');
  assert.equal(modal.title, '保存確認エラー');
  assert.match(modal.message, /他の項目は保存されている可能性/);

  response = { status: 'success', verified_fields: ['birthday', 'gender'] };
  await context.submitData();
  assert.equal(modal.title, '登録完了');
});
