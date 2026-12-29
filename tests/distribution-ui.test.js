const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function createPage(request, location = { href: 'https://example.test/', hostname: 'example.test', protocol: 'https:' }, liff = { init: async () => {}, isLoggedIn: () => true, getAccessToken: () => 'token' }) {
  function element() {
    return {
      children: [], hidden: false, value: '', listeners: {},
      appendChild(child) { this.children.push(child); },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      addEventListener(event, callback) { this.listeners[event] = callback; }
    };
  }
  const ids = ['group', 'sort', 'reload', 'confirm', 'month', 'note', 'loading',
    'loadingMessage', 'status', 'content', 'groupControl', 'confirmPanel', 'summary',
    'households', 'reviewSection', 'reviewCount', 'reviewHouseholds', 'confirmStatus', 'localBadge', 'localNotice'];
  const elements = Object.fromEntries(ids.map(id => [id, element()]));
  elements.sort.value = 'kana_2nd';
  const context = vm.createContext({
    document: { getElementById: id => elements[id], createElement: element },
    window: { location, confirm: () => true },
    AppConfig: { getRequiredPageConfig: () => ({ gasUrl: 'https://example.test/', liffId: 'test' }) },
    FamilySettings: { request },
    liff
  });
  const html = fs.readFileSync(path.join(__dirname, '..', 'distribution', 'index.html'), 'utf8');
  const script = html.match(/<script>\s*const config = [\s\S]*?<\/script>/)[0]
    .replace(/^<script>/, '').replace(/<\/script>$/, '');
  vm.runInContext(script, context);
  return { context, elements };
}

test('distribution separates households to skip from those needing review', async () => {
  let resolveRequest;
  const { context, elements } = createPage(() => new Promise(resolve => { resolveRequest = resolve; }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.loading.hidden, false);
  assert.equal(elements.content.hidden, true);

  resolveRequest({
    role: 'master', total_reduction: 1,
    households: [
      { group: '1', name: '山田 太郎', address: '住所1', member_count: 2, reduction: true, needs_review: false },
      { group: '1', name: '田中 花子', address: '住所2', member_count: 1, reduction: false, needs_review: true }
    ]
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.loading.hidden, true);
  assert.equal(elements.content.hidden, false);
  assert.equal(elements.groupControl.hidden, false);
  assert.equal(elements.confirmPanel.hidden, false);
  assert.equal(elements.summary.children[0].textContent, '1');
  assert.equal(elements.households.children[0].children[0].children[1].textContent, '山田 太郎');
  assert.equal(elements.reviewHouseholds.children[0].children[0].children[1].textContent, '田中 花子');
  assert.doesNotMatch(JSON.stringify(elements.households.children), /登録者/);
  assert.doesNotMatch(JSON.stringify(elements.reviewHouseholds.children), /登録者/);
  assert.equal(elements.reviewSection.hidden, false);

  context.render({ role: 'leader', total_reduction: 0, households: [] });
  assert.equal(elements.groupControl.hidden, true);
  assert.equal(elements.confirmPanel.hidden, true);
  assert.equal(elements.reviewSection.hidden, true);
  assert.match(elements.households.children[0].textContent, /ありません/);
});

test('distribution loading errors replace the spinner with an error', async () => {
  const { elements } = createPage(async () => { throw new Error('取得エラー'); });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.loading.hidden, true);
  assert.equal(elements.content.hidden, true);
  assert.equal(elements.status.hidden, false);
  assert.equal(elements.status.textContent, '取得エラー');
});

test('local preview filters and sorts sample data without contacting GAS', async () => {
  const { elements } = createPage(() => { throw new Error('GAS must not be called'); }, {
    href: 'http://localhost/distribution/', hostname: 'localhost', protocol: 'http:'
  }, { init: () => { throw new Error('LIFF must not be called'); } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.localBadge.hidden, false);
  assert.equal(elements.localNotice.hidden, false);
  assert.equal(elements.content.hidden, false);
  assert.equal(elements.summary.children[0].textContent, '3');
  assert.equal(elements.reviewSection.hidden, false);
  assert.match(elements.households.children[0].children[0].children[1].textContent, /佐藤/);

  elements.group.value = '2';
  await elements.group.listeners.change();
  assert.equal(elements.summary.children[0].textContent, '1');
  assert.equal(elements.reviewSection.hidden, true);
  assert.match(elements.households.children[0].children[0].children[1].textContent, /鈴木/);

  elements.group.value = '';
  elements.sort.value = 'address';
  await elements.sort.listeners.change();
  assert.match(elements.households.children[0].children[0].children[1].textContent, /山田/);
  elements.month.value = '2026-12';
  await elements.confirm.listeners.click();
  assert.match(elements.confirmStatus.textContent, /3部.*実際には保存されません/);
  await elements.confirm.listeners.click();
  assert.match(elements.confirmStatus.textContent, /確定済み.*実際には保存されません/);
});
