// ===== 公開管理ページ（share.html） =====
const ShareManage = {
  items: [], filter: '', checked: new Set(), shown: 50, editing: [],

  async init() {
    updateNav();
    enforcePasswordChangeIfNeeded();
    const on = Auth.isLoggedIn();
    document.getElementById('need-login').style.display = on ? 'none' : 'block';
    document.getElementById('share-main').style.display = on ? 'block' : 'none';
    if (!on) return;
    document.getElementById('contact-add').innerHTML = contactFormHtml_('sm');
    try {
      const [res] = await Promise.all([Auth.post({ action: 'getMyShares', token: Auth.getToken() }), Contacts.load()]);
      if (!res.success) throw new Error(res.error);
      this.items = res.items;
      this.render();
      this.renderContacts();
    } catch (e) {
      document.getElementById('sm-list').innerHTML = '<p class="empty-msg">読み込めませんでした。画面を開き直してください。</p>';
    }
  },
  key(it) { return it.kind + ':' + it.id; },
  visible() {
    const kind = document.getElementById('sm-kind').value;
    const word = document.getElementById('sm-word').value.trim().toLowerCase();
    return this.items.filter(it => (!this.filter || it.visibility === this.filter) && (!kind || it.kind === kind)
      && (!word || it.title.toLowerCase().includes(word)));
  },
  setFilter(v) { this.filter = this.filter === v ? '' : v; this.checked.clear(); this.shown = 50; this.render(); },

  render() {
    document.getElementById('sm-summary').innerHTML = Object.keys(VIS).map(v => `
      <button type="button" class="sm-count${this.filter === v ? ' on' : ''}" aria-pressed="${this.filter === v}" onclick="ShareManage.setFilter('${v}')">
        <strong>${this.items.filter(x => x.visibility === v).length}</strong><span>${VIS[v].icon} ${VIS[v].short}</span></button>`).join('');
    const list = this.visible();
    const box = document.getElementById('sm-list');
    // 見えなくなったものは選択からも外す（知らないうちに変更しないように）
    const keys = new Set(list.map(x => this.key(x)));
    this.checked.forEach(k => { if (!keys.has(k)) this.checked.delete(k); });
    this.renderBulk(list);
    if (!list.length) {
      box.innerHTML = `<p class="empty-msg">${this.items.length ? '当てはまるものはありません。' : 'まだ日記やイベントがありません。'}</p>`;
      return;
    }
    box.innerHTML = list.slice(0, this.shown).map(it => {
      const k = escJsAttr(this.key(it));
      return `
      <div class="sm-row">
        <input type="checkbox" aria-label="選ぶ" ${this.checked.has(this.key(it)) ? 'checked' : ''} onchange="ShareManage.check('${k}', this.checked)">
        <a class="sm-title" href="${it.kind === 'event' ? 'events.html' : 'diary.html'}?id=${encodeURIComponent(it.id)}">
          <span>${it.kind === 'event' ? '🎪' : '📖'} ${escHtml(it.title)}</span>
          <small>${formatDate(it.date)}${it.visibility === 'selected' ? '　👪 ' + escHtml(Contacts.names(it.sharedWith)) : ''}</small>
        </a>
        <button type="button" class="sm-vis vis-${it.visibility}" onclick="ShareManage.edit(['${k}'])">${VIS[it.visibility].icon} ${VIS[it.visibility].short} ▾</button>
        ${it.visibility === 'private' ? '' : `<button type="button" class="sm-off" onclick="ShareManage.hide('${k}', this)">非公開に戻す</button>
        <button type="button" class="sm-share" onclick="ShareManage.share('${k}')">📤 LINEなどで共有</button>`}
      </div>`;
    }).join('') + (list.length > this.shown
      ? `<div class="text-center mt-2"><button type="button" class="btn-secondary" onclick="ShareManage.more()">もっと見る（残り${list.length - this.shown}件）</button></div>` : '');
  },
  more() { this.shown += 50; this.render(); },
  renderBulk(list) {
    const n = this.checked.size;
    document.getElementById('sm-bulk').innerHTML = !list.length ? '' : `
      <button type="button" class="chip-btn" onclick="ShareManage.checkAll()">${n && n === list.length ? '選択をやめる' : `表示中の${list.length}件をすべて選ぶ`}</button>
      ${n ? `<strong>${n}件を選択中</strong>
        <button type="button" class="btn-primary" onclick="ShareManage.edit()">まとめて変える</button>` : ''}`;
  },
  check(k, on) { on ? this.checked.add(k) : this.checked.delete(k); this.renderBulk(this.visible()); },
  checkAll() {
    const list = this.visible();
    if (this.checked.size === list.length) this.checked.clear();
    else list.forEach(x => this.checked.add(this.key(x)));
    this.render();
  },
  find(k) { return this.items.find(x => this.key(x) === k); },

  edit(keys) {
    this.editing = (keys || Array.from(this.checked)).map(k => this.find(k)).filter(Boolean);
    if (!this.editing.length) return;
    const one = this.editing.length === 1 ? this.editing[0] : null;
    document.getElementById('vis-modal-target').textContent = one ? one.title : `選んだ${this.editing.length}件をまとめて変更します`;
    VisPicker.mount('sm-vis', one ? one.visibility : 'private', one ? one.sharedWith : []);
    document.getElementById('sm-save').disabled = false;
    document.getElementById('vis-modal').style.display = 'flex';
  },
  closeEdit() { document.getElementById('vis-modal').style.display = 'none'; },
  async saveEdit() {
    const err = VisPicker.check('sm-vis');
    if (err) { showToast(err, 'error'); return; }
    const share = VisPicker.get('sm-vis');
    if (share.visibility === 'public' && this.editing.length > 1 &&
        !confirm(`${this.editing.length}件を、会員登録していない人にも公開します。よろしいですか？`)) return;
    const btn = document.getElementById('sm-save');
    btn.disabled = true;
    let ok = true;
    for (let i = 0; ok && i < this.editing.length; i += 500) ok = await saveVisibility(this.editing.slice(i, i + 500).map(x => ({ kind: x.kind, id: x.id })), share);
    btn.disabled = false;
    if (ok) { this.checked.clear(); this.closeEdit(); this.render(); }
  },
  async hide(k, btn) {
    btn.disabled = true;
    const it = this.find(k);
    if (!await saveVisibility([{ kind: it.kind, id: it.id }], { visibility: 'private', sharedWith: [] })) btn.disabled = false;
  },
  share(k) { ShareDialog.open(Object.assign({ isOwner: true }, this.find(k))); },

  renderContacts() {
    const list = Contacts.list || [];
    document.getElementById('contact-list').innerHTML = !list.length ? '<p class="empty-msg-sm">まだだれも登録されていません。</p>' : CONTACT_GROUPS.map(g => {
      const m = list.filter(c => c.group === g);
      return !m.length ? '' : `<h3 class="sm-h3">${g}（${m.length}人）</h3>` + m.map(c => {
        const n = this.items.filter(x => x.visibility === 'selected' && x.sharedWith.includes(c.memberId)).length;
        return `
        <div class="ct-row">
          <span><strong>${escHtml(c.name)}</strong><small>${escHtml(c.memberId)}${c.active ? '' : '（退会・停止中）'}</small></span>
          <small>${n}件を公開中</small>
          <button type="button" class="chip-btn" onclick="ShareManage.rename('${escJsAttr(c.contactId)}')">名前</button>
          <select aria-label="グループ" onchange="ShareManage.regroup('${escJsAttr(c.contactId)}', this.value)">${CONTACT_GROUPS.map(x => `<option${x === c.group ? ' selected' : ''}>${x}</option>`).join('')}</select>
          <button type="button" class="btn-delete-xs" onclick="ShareManage.removeContact('${escJsAttr(c.contactId)}')">外す</button>
        </div>`;
      }).join('');
    }).join('');
  },
  contact(id) { return Contacts.list.find(c => c.contactId === id); },
  async rename(id) {
    const c = this.contact(id);
    const name = prompt('表示名（自分だけに見える名前です）', c.name);
    if (name === null || !name.trim()) return;
    await this.updateContact(c, { name: name.trim().slice(0, 20) });
  },
  regroup(id, group) { return this.updateContact(this.contact(id), { group }); },
  async updateContact(c, change) {
    try {
      const res = await Auth.post(Object.assign({ action: 'updateContact', token: Auth.getToken(), contactId: c.contactId }, change));
      if (!res.success) throw new Error(res.error);
      Object.assign(c, change);
      showToast('変更しました');
    } catch (e) { showToast(e.message || '変更できませんでした', 'error'); }
    this.render(); this.renderContacts();
  },
  async removeContact(id) {
    const c = this.contact(id);
    const n = this.items.filter(x => x.visibility === 'selected' && x.sharedWith.includes(c.memberId)).length;
    if (!confirm(`${c.name} さんを外しますか？${n ? `\n公開中の${n}件も、この人には見えなくなります。` : ''}`)) return;
    try {
      const res = await Auth.post({ action: 'deleteContact', token: Auth.getToken(), contactId: id });
      if (!res.success) throw new Error(res.error);
      Contacts.list = Contacts.list.filter(x => x !== c);
      this.items.forEach(it => {
        if (it.visibility !== 'selected') return;
        it.sharedWith = it.sharedWith.filter(x => x !== c.memberId);
        if (!it.sharedWith.length) it.visibility = 'private';
      });
      showToast('外しました');
    } catch (e) { showToast(e.message || '外せませんでした', 'error'); }
    this.render(); this.renderContacts();
  }
};
function onVisibilityChanged(items, res) {
  items.forEach(x => {
    const it = ShareManage.items.find(y => y.kind === x.kind && y.id === x.id);
    if (it) { it.visibility = res.visibility; it.sharedWith = res.sharedWith.slice(); }
  });
  ShareManage.render(); ShareManage.renderContacts();
}
function onContactsChanged() {
  document.getElementById('contact-add').innerHTML = contactFormHtml_('sm');
  ShareManage.renderContacts();
}
document.addEventListener('DOMContentLoaded', () => ShareManage.init());
