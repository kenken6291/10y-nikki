// ===== 公開範囲・公開相手・LINE共有（日記とイベントで共通） =====
const VIS = {
  private:  { icon: '🔒', label: '非公開',         short: '非公開',   desc: '自分だけが見られます' },
  selected: { icon: '👪', label: '指定した会員だけ', short: '指定公開', desc: '選んだ家族・友人だけが、ログインして見られます' },
  members:  { icon: '👥', label: '登録会員に公開',   short: '会員公開', desc: '会員登録した人なら、ログインして見られます' },
  public:   { icon: '🌐', label: 'だれでも（非登録の方にも公開）', short: '全体公開', desc: '会員登録していない人も見られます' }
};
const CONTACT_GROUPS = ['家族', '友人', 'その他'];
function visBadge(v) {
  const x = VIS[v] || VIS.private;
  return `<span class="visibility-badge vis-${VIS[v] ? v : 'private'}">${x.icon} ${x.short}</span>`;
}

// ===== 公開相手リスト =====
const Contacts = {
  list: null, promise: null,
  load(force) {
    if (this.list && !force) return Promise.resolve(this.list);
    if (!this.promise) {
      this.promise = Auth.post({ action: 'getContacts', token: Auth.getToken() })
        .then(res => { if (!res.success) throw new Error(res.error); this.list = res.contacts; return this.list; })
        .finally(() => { this.promise = null; });
    }
    return this.promise;
  },
  nameOf(memberId) {
    const c = (this.list || []).find(x => x.memberId === memberId);
    return c ? c.name : '（リストにいない会員）';
  },
  names(ids) { return (ids || []).map(id => this.nameOf(id)).join('、'); },
  async add(email, name, group) {
    const res = await Auth.post({ action: 'addContact', token: Auth.getToken(), email, name, group });
    if (res.success && this.list) this.list.push(res.contact);
    return res;
  }
};

// ===== 公開範囲の選択欄 =====
// VisPicker.mount('要素のid', 公開範囲, 相手の配列) → VisPicker.get('要素のid') で {visibility, sharedWith}
const VisPicker = {
  state: {},
  mount(id, visibility, sharedWith) {
    if (!document.getElementById(id)) return;
    this.state[id] = { visibility: VIS[visibility] ? visibility : 'private', sharedWith: (sharedWith || []).slice(), adding: false };
    this.render(id);
  },
  get(id) {
    const s = this.state[id];
    if (!s) return { visibility: 'private', sharedWith: [] };
    return { visibility: s.visibility, sharedWith: s.visibility === 'selected' ? s.sharedWith.slice() : [] };
  },
  // 送信前の確認。問題があれば案内文を返す
  check(id) {
    const v = this.get(id);
    return v.visibility === 'selected' && !v.sharedWith.length ? '公開する相手を1人以上選んでください' : '';
  },
  set(id, v) { this.state[id].visibility = v; this.render(id); },
  toggle(id, memberId, on) {
    const s = this.state[id];
    s.sharedWith = s.sharedWith.filter(x => x !== memberId);
    if (on) s.sharedWith.push(memberId);
    this.render(id);
  },
  toggleGroup(id, group) {
    const s = this.state[id];
    const ids = Contacts.list.filter(c => c.active && (!group || c.group === group)).map(c => c.memberId);
    const all = ids.every(x => s.sharedWith.includes(x));
    s.sharedWith = s.sharedWith.filter(x => !ids.includes(x));
    if (!all) s.sharedWith.push(...ids);
    this.render(id);
  },
  render(id) {
    const el = document.getElementById(id);
    const s = this.state[id];
    if (!el || !s) return;
    el.innerHTML = `
      <div class="vis-options" role="radiogroup" aria-label="公開範囲">
        ${Object.keys(VIS).map(k => `
          <label class="vis-option${s.visibility === k ? ' on' : ''}">
            <input type="radio" name="${id}-vis" value="${k}" ${s.visibility === k ? 'checked' : ''} onchange="VisPicker.set('${id}','${k}')">
            <span class="vis-icon">${VIS[k].icon}</span>
            <span><strong>${VIS[k].label}</strong><small>${VIS[k].desc}</small></span>
          </label>`).join('')}
      </div>
      <div class="vis-people" id="${id}-people"></div>`;
    if (s.visibility === 'selected') this.renderPeople(id);
  },
  async renderPeople(id) {
    const s = this.state[id];
    const box = () => document.getElementById(id + '-people');
    if (!Contacts.list) {
      showLoading(box(), '公開相手を読み込んでいます...');
      try { await Contacts.load(); }
      catch (e) { if (box()) box().innerHTML = '<p class="vis-note">公開相手を読み込めませんでした。もう一度お試しください。</p>'; return; }
    }
    if (!box() || this.state[id] !== s || s.visibility !== 'selected') return;
    const list = Contacts.list;
    const groups = CONTACT_GROUPS.filter(g => list.some(c => c.group === g && c.active));
    box().innerHTML = `
      ${list.length ? `
        <div class="vis-group-btns">
          ${groups.map(g => `<button type="button" class="chip-btn" onclick="VisPicker.toggleGroup('${id}','${g}')">${g}をまとめて選ぶ</button>`).join('')}
        </div>
        <div class="vis-contact-list">
          ${list.map(c => `
            <label class="vis-contact${s.sharedWith.includes(c.memberId) ? ' on' : ''}${c.active ? '' : ' off'}">
              <input type="checkbox" ${s.sharedWith.includes(c.memberId) ? 'checked' : ''} ${c.active ? '' : 'disabled'}
                onchange="VisPicker.toggle('${id}','${escJsAttr(c.memberId)}',this.checked)">
              ${escHtml(c.name)}<small>${escHtml(c.group)}</small>
            </label>`).join('')}
        </div>
        <p class="vis-note">${s.sharedWith.length ? `${s.sharedWith.length}人を選んでいます` : '見せたい人にチェックを入れてください（何人でも選べます）'}</p>`
      : '<p class="vis-note">まだ公開相手が登録されていません。家族や友人を追加してください。</p>'}
      ${s.adding ? contactFormHtml_(id) : `<button type="button" class="chip-btn" onclick="VisPicker.openAdd('${id}')">＋ 相手を追加する</button>`}`;
  },
  openAdd(id) { this.state[id].adding = true; this.renderPeople(id); },
  async added(id, contact) {
    const s = this.state[id];
    s.adding = false;
    s.sharedWith.push(contact.memberId);
    this.render(id);
  }
};

// 公開相手の追加フォーム（公開範囲の選択欄・公開管理ページで共通）
function contactFormHtml_(id) {
  return `
    <div class="contact-form" id="${id}-cform">
      <input type="email" id="${id}-cemail" placeholder="相手の会員番号（登録メールアドレス）" aria-label="相手の会員番号" autocomplete="off">
      <input type="text" id="${id}-cname" maxlength="20" placeholder="表示名（例：長女）" aria-label="表示名">
      <select id="${id}-cgroup" aria-label="グループ">${CONTACT_GROUPS.map(g => `<option>${g}</option>`).join('')}</select>
      <button type="button" class="btn-primary" onclick="submitContact('${id}', this)">追加</button>
      <p class="vis-note" id="${id}-cmsg">相手の方の会員登録が必要です。まだの方には <button type="button" class="text-btn" onclick="inviteByLine()">LINEで登録案内を送る</button></p>
    </div>`;
}
async function submitContact(id, btn) {
  const email = document.getElementById(id + '-cemail').value.trim();
  if (!email) { showToast('相手の会員番号（メールアドレス）を入れてください', 'error'); return; }
  btn.disabled = true;
  try {
    const res = await Contacts.add(email, document.getElementById(id + '-cname').value.trim(), document.getElementById(id + '-cgroup').value);
    if (res.success) {
      showToast(`${res.contact.name} さんを追加しました`);
      if (VisPicker.state[id]) VisPicker.added(id, res.contact);
      if (typeof onContactsChanged === 'function') onContactsChanged();
      return;
    }
    showToast(res.error || '追加できませんでした', 'error');
  } catch (e) { showToast('通信エラーが発生しました', 'error'); }
  btn.disabled = false;
}

// ===== 共有（LINEなど） =====
function siteBase_() { return location.origin + location.pathname.replace(/[^\/]*$/, ''); }
function lineUrl_(text, url) {
  return 'https://social-plugins.line.me/lineit/share?url=' + encodeURIComponent(url) + '&text=' + encodeURIComponent(text);
}
function inviteByLine() {
  window.open(lineUrl_('「10年日記」で日記や写真を見られるようにしたいので、会員登録をお願いします。登録に使ったメールアドレスを教えてください。', siteBase_() + 'index.html'), '_blank', 'noopener');
}

const ShareDialog = {
  item: null,
  // item: { kind:'diary'|'event', id, title, visibility, sharedWith, isOwner }
  open(item) {
    this.item = Object.assign({ visibility: 'public', sharedWith: [] }, item);
    let ov = document.getElementById('share-modal');
    if (!ov) {
      ov = document.createElement('div');
      ov.className = 'modal-overlay';
      ov.id = 'share-modal';
      ov.onclick = e => { if (e.target === ov) ShareDialog.close(); };
      document.body.appendChild(ov);
    }
    ov.style.display = 'flex';
    this.render();
  },
  close() { const ov = document.getElementById('share-modal'); if (ov) ov.style.display = 'none'; },
  url() { return siteBase_() + (this.item.kind === 'event' ? 'events.html' : 'diary.html') + '?id=' + encodeURIComponent(this.item.id); },
  render() {
    const it = this.item;
    const v = it.visibility;
    const word = it.kind === 'event' ? 'イベント' : '日記';
    const note = {
      private: `この${word}はいま<strong>非公開</strong>です。リンクを送っても、相手は見られません。先に公開範囲を変えてください。`,
      selected: '指定した会員だけが、<strong>ログインすると</strong>見られます。',
      members: '会員登録している人が、<strong>ログインすると</strong>見られます。',
      public: 'リンクを開いた人は<strong>だれでも</strong>見られます。'
    }[v];
    document.getElementById('share-modal').innerHTML = `
      <div class="modal-box">
        <button class="modal-close" onclick="ShareDialog.close()" aria-label="閉じる">✕</button>
        <h2 class="modal-title">📤 共有する</h2>
        <p class="share-target">${escHtml(it.title)} ${visBadge(v)}</p>
        ${it.isOwner ? `
          <details class="share-vis" ${v === 'private' ? 'open' : ''}>
            <summary>公開範囲を変える</summary>
            <div id="share-dialog-vis"></div>
            <button type="button" class="btn-primary" id="share-vis-save" onclick="ShareDialog.saveVis()">この公開範囲にする</button>
          </details>` : ''}
        <p class="share-note${v === 'private' ? ' warn' : ''}">${note}</p>
        <div class="form-group">
          <label for="share-text">送るメッセージ</label>
          <textarea id="share-text" rows="3" class="share-text">${escHtml(`${word}「${it.title}」を共有します（10年日記）`)}</textarea>
        </div>
        <div class="share-btns">
          <button type="button" class="btn-line" onclick="ShareDialog.send('line')" ${v === 'private' ? 'disabled' : ''}>LINEで送る</button>
          <button type="button" class="btn-secondary" onclick="ShareDialog.send('mail')" ${v === 'private' ? 'disabled' : ''}>✉️ メール</button>
          ${navigator.share ? `<button type="button" class="btn-secondary" onclick="ShareDialog.send('native')" ${v === 'private' ? 'disabled' : ''}>📱 ほかのアプリ</button>` : ''}
          <button type="button" class="btn-secondary" onclick="ShareDialog.send('copy')" ${v === 'private' ? 'disabled' : ''}>🔗 リンクをコピー</button>
        </div>
      </div>`;
    if (it.isOwner) VisPicker.mount('share-dialog-vis', v === 'private' ? 'selected' : v, it.sharedWith);
  },
  async saveVis() {
    const err = VisPicker.check('share-dialog-vis');
    if (err) { showToast(err, 'error'); return; }
    const btn = document.getElementById('share-vis-save');
    btn.disabled = true;
    const res = await saveVisibility([{ kind: this.item.kind, id: this.item.id }], VisPicker.get('share-dialog-vis'));
    if (res) { this.item.visibility = res.visibility; this.item.sharedWith = res.sharedWith; this.render(); }
    else btn.disabled = false;
  },
  async send(how) {
    const text = document.getElementById('share-text').value.trim();
    const url = this.url();
    if (how === 'line') window.open(lineUrl_(text, url), '_blank', 'noopener');
    if (how === 'mail') location.href = 'mailto:?subject=' + encodeURIComponent('10年日記の共有') + '&body=' + encodeURIComponent(text + '\n' + url);
    if (how === 'native') navigator.share({ title: '10年日記', text, url }).catch(() => {});
    if (how === 'copy') copyText(text + '\n' + url);
  }
};
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); showToast('コピーしました'); }
  catch (e) { prompt('コピーしてお使いください', t); }
}

// 公開範囲を保存し、開いているページの一覧にも反映する
async function saveVisibility(items, share) {
  try {
    const res = await Auth.post({ action: 'setVisibility', token: Auth.getToken(), items, visibility: share.visibility, sharedWith: share.sharedWith });
    if (!res.success) { showToast(res.error || '変更できませんでした', 'error'); return null; }
    showToast(`${VIS[res.visibility].icon} ${VIS[res.visibility].short}にしました`);
    if (typeof onVisibilityChanged === 'function') onVisibilityChanged(items, res);
    return res;
  } catch (e) { showToast('通信エラーが発生しました', 'error'); return null; }
}
