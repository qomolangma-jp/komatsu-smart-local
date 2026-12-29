(function (global) {
  async function request(url, token, action, fields) {
    if (!token) throw new Error('LINEの認証情報がありません。再ログインしてください。');
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...(fields || {}), action, liff_token: token })
    });
    if (!response.ok) throw new Error(`通信エラー (${response.status})`);
    const result = await response.json();
    if (!result.ok) {
      const error = result.error || {};
      if (error.message === 'Unknown POST action') {
        throw new Error('GASに必要なAPIが反映されていません。管理者にWebアプリの再デプロイを依頼してください。');
      }
      const message = error.message || '処理に失敗しました。';
      throw new Error(error.details && error.details !== message ? `${message}: ${error.details}` : message);
    }
    return result.data;
  }

  function initDateSelects(yearSelect, monthSelect, daySelect) {
    function addOption(select, value, text) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      select.appendChild(option);
    }

    [[yearSelect, '年'], [monthSelect, '月'], [daySelect, '日']].forEach(([select, label]) => addOption(select, '', label));
    for (let year = new Date().getFullYear(); year >= 1900; year--) addOption(yearSelect, String(year), `${year}年`);
    for (let month = 1; month <= 12; month++) addOption(monthSelect, String(month).padStart(2, '0'), `${month}月`);
    for (let day = 1; day <= 31; day++) addOption(daySelect, String(day).padStart(2, '0'), `${day}日`);
  }

  async function init(url, getToken) {
    const el = id => document.getElementById(id);
    const panel = el('familySettings');
    const status = el('familyStatus');
    let editingId = '';
    const api = (action, fields) => request(url, getToken(), action, fields);

    function setStatus(message, error) {
      status.textContent = message;
      status.classList.toggle('family-error', !!error);
    }

    initDateSelects(el('birthYear'), el('birthMonth'), el('birthDay'));

    function clearEdit() {
      editingId = '';
      el('childName').value = '';
      el('childKana').value = '';
      ['birthYear', 'birthMonth', 'birthDay'].forEach(id => { el(id).value = ''; });
      el('childSave').textContent = '子供を追加';
      el('childCancel').hidden = true;
    }

    async function refreshFamily() {
      const family = await api('family_get');
      el('familyMembers').textContent = `登録済みの家族: ${family.members.map(member => member.name).join('、')}`;
      el('familyWarning').hidden = !family.preference_mismatch;
    }

    async function refreshChildren() {
      const data = await api('children_list');
      const list = el('childrenList');
      list.replaceChildren();
      if (!data.children.length) {
        list.textContent = '登録された子供はいません。';
        return;
      }
      data.children.forEach(child => {
        const row = document.createElement('div');
        row.className = 'family-child';
        const label = document.createElement('div');
        label.textContent = `${child.name}${child.kana ? `（${child.kana}）` : ''}｜${child.birth_date}・${child.grade}`;
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.textContent = '編集';
        edit.addEventListener('click', () => {
          editingId = child.child_id;
          el('childName').value = child.name;
          el('childKana').value = child.kana || '';
          const parts = child.birth_date.split('-');
          el('birthYear').value = parts[0];
          el('birthMonth').value = parts[1];
          el('birthDay').value = parts[2];
          el('childSave').textContent = '変更を保存';
          el('childCancel').hidden = false;
        });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '削除';
        remove.addEventListener('click', () => run(remove, async () => {
          if (!global.confirm(`${child.name}さんの情報を削除しますか？`)) return;
          await api('children_delete', { child_id: child.child_id });
          if (editingId === child.child_id) clearEdit();
          await refreshChildren();
          setStatus('削除しました。');
        }));
        row.append(label, edit, remove);
        list.appendChild(row);
      });
    }

    async function run(button, operation) {
      button.disabled = true;
      setStatus('', false);
      try {
        await operation();
      } catch (error) {
        setStatus(error.message || '処理に失敗しました。', true);
      } finally {
        button.disabled = false;
      }
    }

    el('inviteCreate').addEventListener('click', event => run(event.currentTarget, async () => {
      const result = await api('family_invite_create');
      el('inviteCodeOut').value = result.invite_code;
      setStatus('コードを発行しました。10分以内に共有してください。');
    }));
    el('inviteJoin').addEventListener('click', event => run(event.currentTarget, async () => {
      await api('family_link', { invite_code: el('inviteCodeIn').value.trim() });
      el('inviteCodeIn').value = '';
      await refreshFamily();
      await refreshChildren();
      setStatus('家族を連携しました。');
    }));
    el('childSave').addEventListener('click', event => run(event.currentTarget, async () => {
      const name = el('childName').value.trim();
      const kana = el('childKana').value.trim();
      const parts = ['birthYear', 'birthMonth', 'birthDay'].map(id => el(id).value);
      if (!name || parts.some(part => !part)) throw new Error('氏名と生年月日を入力してください。');
      await api('children_save', { child_id: editingId, name, kana, birth_date: parts.join('-') });
      clearEdit();
      await refreshChildren();
      setStatus('子供情報を保存しました。');
    }));
    el('childCancel').addEventListener('click', clearEdit);
    panel.hidden = false;
    await refreshFamily();
    await refreshChildren();
  }

  global.FamilySettings = { request, init, initDateSelects };
})(window);
