// ===== イベント一覧（最新投稿順） =====
async function loadEvents() {
  const container = document.getElementById('events-list');
  if (!container) return;
  showLoading(container, 'イベントを読み込んでいます...');
  try {
    const res = await Auth.post({ action: 'getEvents', token: Auth.getToken() || '' });
    if (res.success) renderEvents(res.events, container);
    else container.innerHTML = `<p class="empty-msg">読み込みに失敗しました。<br><small style="opacity:0.7">${escHtml(res.error || '')}</small></p>`;
  } catch(e) { container.innerHTML = `<p class="empty-msg">接続エラー<br><small style="opacity:0.7">${escHtml(e.message || String(e))}</small></p>`; }
}

function renderEvents(events, container) {
  if (!events.length) {
    container.innerHTML = '<p class="empty-msg">現在開催中のイベントはありません。<br>最初のイベントを企画してみましょう！</p>';
    return;
  }
  container.innerHTML = events.map(ev => `
    <article class="event-card" onclick="openEventDetail('${ev.eventId}')">
      <div class="event-card-top"><span class="event-status-badge status-${ev.status}">${statusLabel(ev)}</span>${visBadge(ev.visibility)}</div>
      <h3 class="event-title">${escHtml(ev.title)}</h3>
      <div class="event-meta">
        <span>📅 ${formatDateTime(ev.eventDate)}</span>
        <span>📍 ${escHtml(ev.location || '場所未定')}</span>
        <span>👤 主催: ${escHtml(ev.organizerNickname)}</span>
        ${ev.deadline ? `<span>⏰ 〆切: ${formatDateTime(ev.deadline)}</span>` : ''}
      </div>
      ${renderPhotoGallery(ev.eventId, ev.photos)}
      <p class="event-desc">${escHtml((ev.description||'').substring(0,80))}${ev.description && ev.description.length > 80 ? '…' : ''}</p>
      ${ev.tags ? `<div class="card-tags">${ev.tags.split(',').map(t=>`<span class="tag">${escHtml(t.trim())}</span>`).join('')}</div>` : ''}
      <div class="event-footer">
        <span class="participant-count">
          👥 ${ev.participantCount}名参加${ev.maxParticipants ? ' / 定員'+ev.maxParticipants+'名' : ''}
        </span>
      </div>
    </article>
  `).join('');
}

function statusLabel(ev) {
  if (ev.status === 'cancelled') return 'キャンセル';
  if (ev.status === 'closed') {
    if (ev.deadline && new Date() > new Date(ev.deadline)) return '⏰ 募集期限終了';
    if (ev.maxParticipants && ev.participantCount >= parseInt(ev.maxParticipants)) return '👥 定員到達';
    return '募集終了';
  }
  return '受付中';
}

// ===== イベント詳細モーダル =====
let currentEventId = '';
let currentEvent = null;
async function openEventDetail(eventId) {
  currentEventId = eventId;
  const modal = document.getElementById('event-modal');
  const body  = document.getElementById('event-modal-body');
  if (!modal || !body) return;
  modal.style.display = 'flex';
  showLoading(body, 'イベントを読み込んでいます...');
  try {
    const res = await Auth.post({ action: 'getEventDetail', eventId, token: Auth.getToken() || '' });
    if (!res.success) { body.innerHTML = noAccessHtml(res, 'events.html?id=' + encodeURIComponent(eventId)); return; }
    const ev = res.event;
    currentEvent = ev;
    const isOrganizer = ev.isOwner;
    const isParticipant = res.joined;
    if (isOrganizer && ev.visibility === 'selected') await Contacts.load().catch(() => {});
    const isFull = ev.maxParticipants && res.participants.length >= parseInt(ev.maxParticipants);
    const deadlinePassed = ev.deadline && new Date() > new Date(ev.deadline);

    body.innerHTML = `
      <div class="event-detail">
        <div class="event-status-badge status-${ev.status}">${statusLabel({...ev, participantCount: res.participants.length})}</div> ${visBadge(ev.visibility)}
        ${isOrganizer && ev.visibility === 'selected' ? `<p class="vis-note">👪 公開相手：${escHtml(Contacts.names(ev.sharedWith))}</p>` : ''}
        <h2>${escHtml(ev.title)}</h2>
        <div class="event-meta">
          <span>📅 ${formatDateTime(ev.eventDate)}</span>
          <span>📍 ${escHtml(ev.location || '場所未定')}</span>
          <span>👤 主催: ${escHtml(ev.organizerNickname)}</span>
          <span>👥 ${res.participants.length}名参加${ev.maxParticipants ? ' / 定員'+ev.maxParticipants+'名' : ''}</span>
          ${ev.deadline ? `<span>⏰ 募集期限: ${formatDateTime(ev.deadline)}</span>` : ''}
        </div>
        ${renderPhotoGallery(ev.eventId, ev.photos)}
        <div class="event-desc-full">${veLinkify(ev.description, true)}</div>
        ${ev.tags ? `<div class="card-tags">${ev.tags.split(',').map(t=>`<span class="tag">${escHtml(t.trim())}</span>`).join('')}</div>` : ''}

        <div class="event-actions">
          ${Auth.isLoggedIn() && !isOrganizer ? `
            ${isParticipant
              ? `<button class="btn-leave" onclick="leaveEvent('${ev.eventId}')">❌ 不参加にする（参加取消）</button>`
              : ev.status === 'open' && !isFull && !deadlinePassed
                ? `<button class="btn-join" onclick="joinEvent('${ev.eventId}')">✅ 参加する</button>`
                : `<span class="closed-note">${deadlinePassed ? '⏰ 募集期限を過ぎました' : isFull ? '👥 定員に達しました' : '募集を終了しています'}</span>`
            }
          ` : ''}
          ${isOrganizer || ev.visibility === 'public' ? `<button class="btn-edit" onclick="shareCurrentEvent()">📤 共有</button>` : ''}
          ${isOrganizer ? `
            <button class="btn-edit" onclick="openEditEventModal('${ev.eventId}')">✏️ 編集</button>
            <button class="btn-delete-sm" onclick="deleteEvent('${ev.eventId}')">🗑️ 削除</button>
          ` : ''}
        </div>

        <div class="participants-section">
          <h4>参加者（${res.participants.length}名）</h4>
          <div class="participants-list">
            ${renderParticipants(res.participants)}
          </div>
        </div>

        <div class="event-messages-section">
          <h4>📢 掲示板</h4>
          <div id="event-messages-list">
            ${renderEventMessages(res.messages)}
          </div>
          ${Auth.isLoggedIn() && isParticipant ? `
            <div class="comment-form">
              <textarea id="event-msg-input" placeholder="メッセージを書く..." rows="3"></textarea>
              <label class="notify-check">
                <input type="checkbox" id="msg-notify-all"> 参加者全員にメール通知する
              </label>
              <button onclick="postEventMsg('${ev.eventId}')">送信</button>
            </div>
          ` : Auth.isLoggedIn() && isOrganizer ? `
            <div class="comment-form">
              <textarea id="event-msg-input" placeholder="参加者へのメッセージ..." rows="3"></textarea>
              <label class="notify-check">
                <input type="checkbox" id="msg-notify-all" checked> 参加者全員にメール通知する
              </label>
              <button onclick="postEventMsg('${ev.eventId}')">全員に送信</button>
            </div>
          ` : !Auth.isLoggedIn() ? `<p class="login-prompt"><a href="${loginUrl('events.html?id=' + encodeURIComponent(ev.eventId))}">ログイン</a>して参加・投稿する</p>` : ''}
        </div>
      </div>
    `;
  } catch(e) { body.innerHTML = '<p>読み込みエラー</p>'; }
}

function renderParticipants(participants) {
  if (!participants.length) return '<p class="empty-msg-sm">まだ参加者はいません。</p>';
  return participants.map(p => `
    <div class="participant-card">
      <span class="participant-name">${escHtml(p.nickname)}</span>
      ${p.snsContact ? `<span class="participant-sns">📱 ${escHtml(p.snsContact)}</span>` : ''}
    </div>
  `).join('');
}

function renderEventMessages(messages) {
  if (!messages.length) return '<p class="empty-msg-sm">まだメッセージはありません。</p>';
  return messages.map(m => `
    <div class="comment-item">
      <div class="comment-meta">
        <strong>${escHtml(m.nickname)}</strong>
        <span>${formatDate(m.createdAt)}</span>
      </div>
      <p>${escHtml(m.content).replace(/\n/g,'<br>')}</p>
    </div>
  `).join('');
}

function closeEventModal() {
  const modal = document.getElementById('event-modal');
  if (modal) modal.style.display = 'none';
}

function shareCurrentEvent() {
  const ev = currentEvent;
  ShareDialog.open({ kind: 'event', id: ev.eventId, title: ev.title, visibility: ev.visibility, sharedWith: ev.sharedWith, isOwner: ev.isOwner });
}
// 公開範囲が変わったとき（saveVisibility から呼ばれる）
function onVisibilityChanged() {
  loadEvents();
  if (document.getElementById('event-modal').style.display === 'flex') openEventDetail(currentEventId);
}

// ===== 参加・不参加 =====
async function joinEvent(eventId) {
  try {
    const res = await Auth.post({ action: 'joinEvent', token: Auth.getToken(), eventId });
    if (res.success) { showToast('参加登録しました 🎉'); openEventDetail(eventId); loadEvents(); }
    else showToast(res.error || 'エラー', 'error');
  } catch(e) { showToast('エラー', 'error'); }
}

async function leaveEvent(eventId) {
  if (!confirm('参加をキャンセルしますか？')) return;
  try {
    const res = await Auth.post({ action: 'leaveEvent', token: Auth.getToken(), eventId });
    if (res.success) { showToast('参加をキャンセルしました'); openEventDetail(eventId); loadEvents(); }
    else showToast(res.error || 'エラー', 'error');
  } catch(e) { showToast('エラー', 'error'); }
}

// ===== メッセージ投稿 =====
async function postEventMsg(eventId) {
  const input = document.getElementById('event-msg-input');
  const notifyAll = document.getElementById('msg-notify-all')?.checked;
  const content = input ? input.value.trim() : '';
  if (!content) { showToast('メッセージを入力してください', 'error'); return; }
  try {
    const res = await Auth.post({ action: 'postEventMessage', token: Auth.getToken(), eventId, content, notifyAll });
    if (res.success) {
      showToast('メッセージを送信しました');
      input.value = '';
      openEventDetail(eventId);
    } else showToast(res.error || 'エラー', 'error');
  } catch(e) { showToast('エラー', 'error'); }
}

// ===== イベント作成 =====
async function submitEvent(e) {
  e.preventDefault();
  const title     = document.getElementById('ev-title').value.trim();
  const eventDate = document.getElementById('ev-date').value;
  const location  = document.getElementById('ev-location').value.trim();
  const desc      = document.getElementById('ev-desc').value.trim();
  const maxP      = document.getElementById('ev-max').value;
  const tags      = document.getElementById('ev-tags').value.trim();
  const deadline  = document.getElementById('ev-deadline').value;
  if (!title || !eventDate) { showToast('タイトルと開催日時は必須です', 'error'); return; }
  const visErr = VisPicker.check('ev-vis');
  if (visErr) { showToast(visErr, 'error'); return; }
  if (VoiceInput.running) await VoiceInput.running.stop();
  const btn = document.getElementById('create-event-btn');
  btn.disabled = true; btn.textContent = '作成中...';
  try {
    const res = await Auth.post({
      action: 'createEvent', token: Auth.getToken(),
      title, eventDate, location, description: desc, maxParticipants: maxP, tags, deadline,
      ...VisPicker.get('ev-vis'), photos: postPhotos
    }, { timeout: 120000 });
    if (res.success) {
      showToast('イベントを作成しました 🎊');
      resetEventForm();
      loadEvents();
      const formSection = document.getElementById('event-form-section');
      if (formSection) formSection.classList.remove('open');
    } else showToast((res.error || 'エラー') + (res.error ? '' : ' (詳細: ' + JSON.stringify(res) + ')'), 'error');
  } catch(e) { showToast('エラー: ' + (e.message || String(e)), 'error'); }
  btn.disabled = false; btn.textContent = '🎊 イベントを作成';
}

function resetEventForm() {
  document.getElementById('event-form').reset();
  VisPicker.mount('ev-vis', 'private', []);
  postPhotos = [];
  renderPhotoPreview('post');
  document.getElementById('ev-ai-result').innerHTML = '';
}

// ===== チラシ・ポスター・案内の写真からイベント情報を読み取る（Gemini） =====
let readEvents = [];
let readImages = [];
async function readEventPhotos(e) {
  const files = Array.from(e.target.files || []).filter(f => f.type.startsWith('image/')).slice(0, 3);
  e.target.value = '';
  if (!files.length) return;
  const box = document.getElementById('ev-ai-result');
  showLoading(box, '写真を読み取っています…（30秒ほどかかることがあります）');
  try {
    readImages = [];
    for (const f of files) readImages.push(await resizeImageFile(f));
    const res = await Auth.postLong({ action: 'parseEventImage', token: Auth.getToken(), images: readImages, ai: AiModel.get() });
    if (!res.success) throw new Error(res.error);
    readEvents = res.events;
    const note = AiModel.fallbackNote(res);
    if (note) showToast(note);
    if (readEvents.length === 1) { useReadEvent(0); return; }
    box.innerHTML = `<p class="vis-note">${readEvents.length}件のイベントが見つかりました。登録するものを選んでください。</p>` +
      readEvents.map((ev, i) => `<button type="button" class="chip-btn" onclick="useReadEvent(${i})">${escHtml(ev.title || '（無題）')} ${escHtml(ev.date)}</button>`).join('');
  } catch (err) {
    box.innerHTML = '';
    showToast(err.message || '写真を読み取れませんでした', 'error');
  }
}
// 読み取った内容を入力欄へ（登録は、内容を確かめてから本人が押す）
function useReadEvent(i) {
  const ev = readEvents[i];
  const set = (id, v) => { document.getElementById(id).value = v || ''; };
  set('ev-title', ev.title);
  set('ev-date', ev.date ? `${ev.date}T${ev.time || '00:00'}` : '');
  set('ev-location', ev.location);
  set('ev-desc', ev.description);
  set('ev-max', ev.maxParticipants);
  set('ev-deadline', ev.deadline);
  set('ev-tags', ev.tags);
  if (document.getElementById('ev-attach').checked) { postPhotos = readImages.slice(); renderPhotoPreview('post'); }
  document.getElementById('ev-ai-result').innerHTML = `
    <p class="ai-done">✅ 読み取った内容を下の欄に入れました。まちがいがないか確かめてから作成してください。
    ${ev.missing.length ? `<br><strong>⚠️ 写真から読み取れなかった項目：${escHtml(ev.missing.join('・'))}</strong>（ご自身で入力してください）` : ''}</p>` +
    (readEvents.length > 1 ? readEvents.map((x, n) => `<button type="button" class="chip-btn${n === i ? ' on' : ''}" onclick="useReadEvent(${n})">${escHtml(x.title || '（無題）')}</button>`).join('') : '');
}

// ===== イベント削除 =====
async function deleteEvent(eventId) {
  if (!confirm('このイベントを削除しますか？')) return;
  try {
    const res = await Auth.post({ action: 'deleteEvent', token: Auth.getToken(), eventId });
    if (res.success) { showToast('イベントを削除しました'); closeEventModal(); loadEvents(); }
    else showToast(res.error || 'エラー', 'error');
  } catch(e) { showToast('エラー', 'error'); }
}

// ===== イベント編集モーダル =====
let editEventData = null;
async function openEditEventModal(eventId) {
  try {
    const res = await Auth.post({ action: 'getEventDetail', eventId, token: Auth.getToken() || '' });
    if (!res.success) { showToast('読み込みエラー', 'error'); return; }
    editEventData = res.event;
    const modal = document.getElementById('event-edit-modal');
    modal.dataset.eventId = eventId;
    document.getElementById('eev-title').value    = res.event.title || '';
    document.getElementById('eev-date').value     = toLocalDatetimeValue(res.event.eventDate);
    document.getElementById('eev-location').value = res.event.location || '';
    document.getElementById('eev-desc').value     = res.event.description || '';
    document.getElementById('eev-max').value      = res.event.maxParticipants || '';
    document.getElementById('eev-tags').value     = res.event.tags || '';
    document.getElementById('eev-deadline').value = res.event.deadline ? toLocalDatetimeValue(res.event.deadline) : '';
    document.getElementById('eev-status').value   = res.event.rawStatus || res.event.status || 'open';
    VisPicker.mount('eev-vis', res.event.visibility, res.event.sharedWith);
    document.getElementById('eev-notify').checked = false;
    closeEventModal();
    modal.style.display = 'flex';
  } catch(e) { showToast('エラー', 'error'); }
}

function toLocalDatetimeValue(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  const pad = n => String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function submitEventEdit() {
  const modal = document.getElementById('event-edit-modal');
  const eventId = modal.dataset.eventId;
  const title     = document.getElementById('eev-title').value.trim();
  const eventDate = document.getElementById('eev-date').value;
  const location  = document.getElementById('eev-location').value.trim();
  const description = document.getElementById('eev-desc').value.trim();
  const maxParticipants = document.getElementById('eev-max').value;
  const tags      = document.getElementById('eev-tags').value.trim();
  const deadline  = document.getElementById('eev-deadline').value;
  const status    = document.getElementById('eev-status').value;
  const notifyParticipants = document.getElementById('eev-notify').checked;
  if (!title || !eventDate) { showToast('タイトルと開催日時は必須です', 'error'); return; }
  const visErr = VisPicker.check('eev-vis');
  if (visErr) { showToast(visErr, 'error'); return; }
  try {
    const res = await Auth.post({
      action: 'updateEvent', token: Auth.getToken(), eventId,
      title, eventDate, location, description, maxParticipants, tags, deadline, status, notifyParticipants, ...VisPicker.get('eev-vis')
    });
    if (res.success) {
      showToast('イベントを更新しました');
      modal.style.display = 'none';
      loadEvents();
    } else showToast(res.error || 'エラー', 'error');
  } catch(e) { showToast('エラー', 'error'); }
}

function closeEventEditModal() {
  document.getElementById('event-edit-modal').style.display = 'none';
}
