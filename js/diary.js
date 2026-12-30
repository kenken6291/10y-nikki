// ===== 日記フィード =====
let currentGenFilter = '';
let currentTagFilter = '';
let currentScope     = '';   // 'shared' = わたしに公開された日記だけ
let currentDiaries   = [];

// ログイン／ログアウト時に呼び出し、このタブ内に残る日記関連キャッシュを
// すべて破棄する（同一タブでアカウントを切り替えた場合に、前のユーザーの
// 日記・写真が一瞬でも表示され続けることを防ぐための対策）
function resetDiaryCaches() {
  currentDiaries = [];
  allMyDiaries = [];
  photoCache = {};
  postPhotos = [];
  editPhotos = [];
  editExistingPhotos = [];
  myDiariesPromise = null;
  try { sessionStorage.removeItem(MY_DIARIES_CACHE_KEY); } catch (e) {}
  try { thumbDbClear_(); } catch (e) {} // 別の人がログインしたときに前の人の写真が残らないように
}

// ===== 写真アップロード（Googleドライブ保存） =====
const MAX_PHOTOS = 5;
const MAX_PHOTO_EDGE = 1600;   // リサイズ後の最大辺(px)
const PHOTO_JPEG_QUALITY = 0.8;

// 選択中の新規写真（{name, mimeType, data(base64 dataURLなし)}）
let postPhotos = [];
let editPhotos = [];
// 編集時：既存写真のうち残すものを保持（{fileId,mimeType}一覧）
let editExistingPhotos = [];

// 画像ファイルをCanvasでリサイズ・圧縮してbase64に変換
function resizeImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > MAX_PHOTO_EDGE || height > MAX_PHOTO_EDGE) {
          const scale = MAX_PHOTO_EDGE / Math.max(width, height);
          width  = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', PHOTO_JPEG_QUALITY);
        resolve({
          name: (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg',
          mimeType: 'image/jpeg',
          data: dataUrl.split(',')[1] // base64本体のみ（先頭のdata:...;base64,を除く）
        });
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// ファイル選択時：リサイズしてプレビューに追加
async function handlePhotoSelect(e, mode) {
  const files = Array.from(e.target.files || []);
  const targetArr = mode === 'edit' ? editPhotos : postPhotos;
  const existingCount = mode === 'edit' ? editExistingPhotos.length : 0;
  if (targetArr.length + existingCount + files.length > MAX_PHOTOS) {
    showToast(`写真は合計${MAX_PHOTOS}枚までです`, 'error');
    e.target.value = '';
    return;
  }
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    try {
      const resized = await resizeImageFile(file);
      targetArr.push(resized);
    } catch (err) { /* 変換失敗はスキップ */ }
  }
  e.target.value = '';
  renderPhotoPreview(mode);
}

function renderPhotoPreview(mode) {
  const arr = mode === 'edit' ? editPhotos : postPhotos;
  const previewId = mode === 'edit' ? 'edit-photo-preview' : 'post-photo-preview';
  const el = document.getElementById(previewId);
  if (!el) return;
  el.innerHTML = arr.map((p, i) => `
    <div class="photo-thumb-wrap">
      <img src="data:${p.mimeType};base64,${p.data}" class="photo-thumb">
      <button type="button" class="photo-thumb-remove" onclick="removeNewPhoto('${mode}', ${i})">✕</button>
    </div>
  `).join('');
}

function removeNewPhoto(mode, index) {
  const arr = mode === 'edit' ? editPhotos : postPhotos;
  arr.splice(index, 1);
  renderPhotoPreview(mode);
}

// 編集モーダル：既存写真（{fileId,mimeType}）のプレビュー（権限チェック付き取得）
async function renderExistingPhotoPreview(diaryId) {
  const el = document.getElementById('edit-photo-existing');
  if (!el) return;
  if (!editExistingPhotos.length) { el.innerHTML = ''; return; }
  el.innerHTML = editExistingPhotos.map((p, i) =>
    `<div class="photo-thumb-wrap" id="ephoto-${i}"><div class="photo-thumb loading"></div>
      <button type="button" class="photo-thumb-remove" onclick="removeExistingPhoto(${i})">✕</button>
    </div>`
  ).join('');
  for (let i = 0; i < editExistingPhotos.length; i++) {
    const dataUri = await fetchPhoto(diaryId, editExistingPhotos[i].fileId);
    const wrap = document.getElementById(`ephoto-${i}`);
    if (wrap && dataUri) wrap.querySelector('.photo-thumb').outerHTML = `<img src="${dataUri}" class="photo-thumb">`;
  }
}

function removeExistingPhoto(index) {
  editExistingPhotos.splice(index, 1);
  renderExistingPhotoPreview(document.getElementById('edit-modal').dataset.diaryId);
}

// 日記カード・詳細モーダル用：写真ギャラリーHTML生成（プレースホルダーを出し、非同期で権限チェック付き取得）
function renderPhotoGallery(diaryId, photos) {
  const list = parsePhotos(photos);
  if (!list.length) return '';
  // 画面に見えてきたものから順に読み込む（下の lazyPhotoHtml_ 参照）
  return `<div class="photo-gallery">${list.map(p =>
    lazyPhotoHtml_('gallery-thumb', diaryId, p.fileId, 'replace')
  ).join('')}</div>`;
}

// ===== 写真の遅延読み込み（全タブ共通） =====
// ・一覧（写真タブ・日記カード・同じ日など）では、元の大きな写真ではなく小さなサムネイルを使う
// ・サムネイルは最大12枚を1回の通信でまとめて取得（GASの呼び出し回数を大幅に減らす）
// ・一度取得したサムネイルはブラウザ（IndexedDB）に保存し、次回からは通信なしで即表示
// ・画面に見えてきたものから順に読み込む
// ・写真を押して拡大するときだけ、元の大きな写真を取得する
const PHOTO_PARALLEL = 3;   // 元画像の同時取得数
const THUMB_BATCH = 12;     // サムネイル1回の通信でまとめる枚数
const THUMB_PARALLEL = 2;   // サムネイル通信の同時実行数
let photoQueue = [];
let photoLoading = 0;
let photoObserver = null;
let lazyPhotoScheduled = false;
let thumbQueue = [];
let thumbBatches = 0;
let thumbTimer = null;
const thumbMem = {}; // fileId → dataURI（このページを開いている間）

function lazyPhotoHtml_(cls, diaryId, fileId, mode, inner = '', attrs = '') {
  scheduleLazyPhotoScan_();
  return `<div class="${cls} loading lazy-photo" data-diary="${escHtml(diaryId)}" data-file="${escHtml(fileId)}" data-mode="${mode}" ${attrs}>${inner}</div>`;
}

// HTMLが画面に挿入された直後に、未登録の写真枠を監視対象に加える
function scheduleLazyPhotoScan_() {
  if (lazyPhotoScheduled) return;
  lazyPhotoScheduled = true;
  setTimeout(() => {
    lazyPhotoScheduled = false;
    document.querySelectorAll('.lazy-photo:not([data-watched])').forEach(el => {
      el.dataset.watched = '1';
      const obs = getPhotoObserver_();
      if (obs) obs.observe(el); else enqueuePhoto_(el);
    });
  }, 0);
}

function getPhotoObserver_() {
  if (!('IntersectionObserver' in window)) return null;
  if (!photoObserver) {
    photoObserver = new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (!en.isIntersecting) return;
        photoObserver.unobserve(en.target);
        enqueuePhoto_(en.target);
      });
    }, { rootMargin: '400px 0px' });
  }
  return photoObserver;
}

// 写真枠に画像を入れる
function applyPhoto_(el, dataUri, isThumb) {
  if (!el.isConnected) return;
  el.classList.remove('loading', 'lazy-photo');
  if (!dataUri) {
    if (el.dataset.mode === 'replace') el.remove(); else el.classList.add('broken');
    return;
  }
  const img = document.createElement('img');
  img.src = dataUri; img.alt = ''; img.decoding = 'async';
  if (el.dataset.mode === 'replace') {
    const diaryId = el.dataset.diary, fileId = el.dataset.file;
    img.onclick = ev => { ev.stopPropagation(); openPhotoFull_(diaryId, fileId, img.src, isThumb); };
    el.innerHTML = '';
    el.appendChild(img);
  } else {
    el.insertBefore(img, el.firstChild);
  }
}

// 拡大表示：まずサムネイルで開き、元の写真が届いたら差し替える
async function openPhotoFull_(diaryId, fileId, currentSrc, isThumb) {
  openPhotoLightbox(currentSrc);
  if (!isThumb) return;
  const full = await fetchPhoto(diaryId, fileId);
  const lb = document.getElementById('lightbox-img');
  const overlay = document.getElementById('photo-lightbox');
  if (full && lb && overlay && overlay.style.display !== 'none' && lb.src === currentSrc) lb.src = full;
}

function enqueuePhoto_(el) {
  if (el.dataset.full) { photoQueue.push(el); pumpPhotoQueue_(); return; }
  enqueueThumb_(el);
}

async function enqueueThumb_(el) {
  const fileId = el.dataset.file;
  if (thumbMem[fileId]) { applyPhoto_(el, thumbMem[fileId], true); return; }
  const saved = await thumbDbGet_(fileId);
  if (saved) { thumbMem[fileId] = saved; applyPhoto_(el, saved, true); return; }
  thumbQueue.push(el);
  if (!thumbTimer) thumbTimer = setTimeout(() => { thumbTimer = null; pumpThumbs_(); }, 30); // 少し待ってまとめて送る
}

function pumpThumbs_() {
  while (thumbBatches < THUMB_PARALLEL && thumbQueue.length) {
    const els = [];
    const seen = {};
    while (thumbQueue.length && Object.keys(seen).length < THUMB_BATCH) {
      const el = thumbQueue.shift();
      if (!el.isConnected) continue;
      if (thumbMem[el.dataset.file]) { applyPhoto_(el, thumbMem[el.dataset.file], true); continue; }
      seen[el.dataset.file] = { diaryId: el.dataset.diary, fileId: el.dataset.file };
      els.push(el);
    }
    if (!els.length) continue;
    thumbBatches++;
    Auth.post({ action: 'getThumbs', token: Auth.getToken() || '', items: Object.values(seen) })
      .then(res => {
        const thumbs = (res && res.success && res.thumbs) || {};
        els.forEach(el => {
          const t = thumbs[el.dataset.file];
          if (t) {
            const uri = `data:${t.mimeType};base64,${t.data}`;
            thumbMem[el.dataset.file] = uri;
            thumbDbPut_(el.dataset.file, uri);
            applyPhoto_(el, uri, true);
          } else {
            el.dataset.full = '1'; photoQueue.push(el); // サムネイルが無ければ元の写真で表示
          }
        });
      })
      .catch(() => { els.forEach(el => { el.dataset.full = '1'; photoQueue.push(el); }); })
      .finally(() => { thumbBatches--; pumpPhotoQueue_(); pumpThumbs_(); });
  }
}

function pumpPhotoQueue_() {
  while (photoLoading < PHOTO_PARALLEL && photoQueue.length) {
    const el = photoQueue.shift();
    if (!el.isConnected) continue; // 描き直しで消えたもの
    photoLoading++;
    fetchPhoto(el.dataset.diary, el.dataset.file)
      .then(dataUri => applyPhoto_(el, dataUri, false))
      .finally(() => { photoLoading--; pumpPhotoQueue_(); });
  }
}

// ----- サムネイルのブラウザ保存（IndexedDB） -----
// ログインし直したときに消去する（resetDiaryCaches から呼ぶ）
const THUMB_DB = '10y-nikki-thumbs';
let thumbDbPromise = null;
function thumbDb_() {
  if (thumbDbPromise) return thumbDbPromise;
  thumbDbPromise = new Promise(resolve => {
    try {
      if (!window.indexedDB) return resolve(null);
      const req = indexedDB.open(THUMB_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('thumbs');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
  return thumbDbPromise;
}
async function thumbDbGet_(fileId) {
  const db = await thumbDb_();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const req = db.transaction('thumbs', 'readonly').objectStore('thumbs').get(fileId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}
async function thumbDbPut_(fileId, uri) {
  const db = await thumbDb_();
  if (!db) return;
  try { db.transaction('thumbs', 'readwrite').objectStore('thumbs').put(uri, fileId); } catch (e) {}
}
async function thumbDbClear_() {
  const db = await thumbDb_();
  if (!db) return;
  try { db.transaction('thumbs', 'readwrite').objectStore('thumbs').clear(); } catch (e) {}
}

// 権限チェック付きで1枚取得（本人・管理者・公開日記のみ許可されサーバー側で判定）
let photoCache = {};
let photoInflight = {}; // 同じ写真を同時に何度も取りに行かないように
async function fetchPhoto(diaryId, fileId) {
  const cacheKey = diaryId + ':' + fileId;
  if (photoCache[cacheKey]) return photoCache[cacheKey];
  if (photoInflight[cacheKey]) return photoInflight[cacheKey];
  photoInflight[cacheKey] = (async () => {
    try {
      const res = await Auth.post({ action: 'getPhoto', token: Auth.getToken(), diaryId, fileId });
      if (!res.success) return null;
      const dataUri = `data:${res.mimeType};base64,${res.data}`;
      photoCache[cacheKey] = dataUri;
      return dataUri;
    } catch (e) { return null; }
    finally { delete photoInflight[cacheKey]; }
  })();
  return photoInflight[cacheKey];
}

// sheetに保存されている形式（[{fileId,mimeType}] のJSON文字列）をパース
function parsePhotos(photos) {
  if (!photos) return [];
  if (Array.isArray(photos)) return photos.filter(p => p && p.fileId);
  if (typeof photos === 'string') {
    const s = photos.trim();
    if (!s) return [];
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.filter(p => p && p.fileId);
    } catch (e) { /* 不正な形式は無視 */ }
  }
  return [];
}

function openPhotoLightbox(dataUri) {
  let overlay = document.getElementById('photo-lightbox');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'photo-lightbox';
    overlay.className = 'lightbox-overlay';
    overlay.onclick = () => overlay.style.display = 'none';
    overlay.innerHTML = '<img id="lightbox-img">';
    document.body.appendChild(overlay);
  }
  document.getElementById('lightbox-img').src = dataUri;
  overlay.style.display = 'flex';
}

async function loadDiaries() {
  const container = document.getElementById('diary-feed');
  if (!container) return;
  showLoading(container, '日記を開いています...');
  try {
    const params = { action: 'getDiaries', token: Auth.getToken() || '' };
    if (currentScope) params.scope = currentScope;
    if (currentGenFilter) params.generation = currentGenFilter;
    if (currentTagFilter) params.tag = currentTagFilter;
    const res = await Auth.post(params);
    if (res.success) {
      currentDiaries = res.diaries;
      renderDiaries(res.diaries, container);
    } else {
      container.innerHTML = '<p class="empty-msg">日記の読み込みに失敗しました。</p>';
    }
  } catch(e) {
    container.innerHTML = '<p class="empty-msg">接続エラーが発生しました。</p>';
  }
}

function renderDiaries(diaries, container) {
  if (!diaries.length) {
    container.innerHTML = currentScope === 'shared'
      ? '<p class="empty-msg">あなたを指定して公開された日記は、まだありません。</p>'
      : '<p class="empty-msg">まだ日記がありません。最初の一筆を綴りましょう。</p>';
    return;
  }
  container.innerHTML = diaries.map(d => `
    <article class="diary-card" onclick="openDiaryDetail('${escJsAttr(d.diaryId)}')">
      <div class="card-header">
        <span class="card-mood">${d.mood || '😊'}</span>
        <span class="card-nickname">${escHtml(d.nickname)}</span>
        ${d.birthYear ? `<span class="gen-badge">${birthYearToGeneration(d.birthYear)}</span>` : ''}
        <span class="card-date">${formatDate(d.createdAt)}</span>
        ${d.visibility !== 'public' ? visBadge(d.visibility) : ''}
      </div>
      <h3 class="card-title">${escHtml(d.title)}</h3>
      ${renderPhotoGallery(d.diaryId, d.photos)}
      <p class="card-preview">${escHtml(veShortenUrls(d.content).substring(0, 100))}${veShortenUrls(d.content).length > 100 ? '…' : ''}</p>
      ${veChipsHtml(d.content)}
      ${d.tags ? `<div class="card-tags">${d.tags.split(',').map(t=>`<span class="tag">${escHtml(t.trim())}</span>`).join('')}</div>` : ''}
      <div class="card-footer">
        <span class="stat-btn">❤️ ${d.likeCount || 0}</span>
        <span class="stat-btn">💬 ${d.commentCount || 0}</span>
      </div>
    </article>
  `).join('');
}

// ===== 世代フィルター =====
function renderGenFilter(containerId) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = GENERATION_OPTIONS.map(o =>
    `<button class="gen-tab${!currentScope && currentGenFilter === o.value ? ' active' : ''}" onclick="setGenFilter('${o.value}')">${o.label}</button>`
  ).join('') + (Auth.isLoggedIn()
    ? `<button class="gen-tab gen-shared${currentScope === 'shared' ? ' active' : ''}" onclick="showSharedWithMe()">👪 わたしに公開された日記</button>` : '');
}

function showSharedWithMe() {
  currentScope = 'shared';
  currentGenFilter = '';
  renderGenFilter('gen-filter');
  loadDiaries();
}

function setGenFilter(val) {
  currentGenFilter = val;
  currentScope = '';
  renderGenFilter('gen-filter');
  loadDiaries();
}

// ===== 日記詳細モーダル =====
let currentDiaryId = '';
let currentDetail = null; // 詳細画面で開いている日記
// 見られないときの案内（ログインすれば見られるかもしれない場合はログインへ）
function noAccessHtml(res, page) {
  if (res.code !== 'NO_ACCESS') return `<p class="empty-msg">${escHtml(res.error || '読み込みエラー')}</p>`;
  return `<div class="no-access"><p>🔒 ${escHtml(res.error)}</p>
    ${res.loggedIn ? '<p>公開相手に指定してもらうには、あなたの会員番号（メールアドレス）を相手に伝えてください。</p>'
      : `<p>公開相手に指定されている方は、ログインすると見られます。</p>
         <a class="btn-primary" href="${loginUrl(page)}">ログイン / 新規登録</a>`}</div>`;
}
function shareCurrentDiary() {
  const d = currentDetail;
  ShareDialog.open({ kind: 'diary', id: d.diaryId, title: d.title, visibility: d.visibility, sharedWith: d.sharedWith, isOwner: d.isOwner });
}
// 公開範囲が変わったら、手元の一覧にも反映（saveVisibility から呼ばれる）
function onVisibilityChanged(items, res) {
  const ids = items.filter(x => x.kind === 'diary').map(x => x.id);
  [allMyDiaries, currentDiaries].forEach(list => list.forEach(d => {
    if (ids.includes(d.diaryId)) { d.visibility = res.visibility; d.sharedWith = res.sharedWith; d.isPublic = res.visibility === 'public'; }
  }));
  saveMyDiariesCache_(allMyDiaries);
  const mine = document.getElementById('my-diaries');
  if (mine && allMyDiaries.length) renderMyDiaries(myFilteredDiaries_(), mine);
  if (document.getElementById('diary-feed')) loadDiaries();
  const modal = document.getElementById('diary-modal');
  if (modal && modal.style.display === 'flex' && ids.includes(currentDiaryId)) openDiaryDetail(currentDiaryId);
}
async function openDiaryDetail(diaryId) {
  currentDiaryId = diaryId;
  const modal = document.getElementById('diary-modal');
  const body  = document.getElementById('modal-body');
  if (!modal || !body) return;
  modal.style.display = 'flex';
  showLoading(body, '日記を読み込んでいます...');
  try {
    const res = await Auth.post({ action: 'getDiaryDetail', diaryId, token: Auth.getToken() || '' });
    if (!res.success) { body.innerHTML = noAccessHtml(res, 'diary.html?id=' + encodeURIComponent(diaryId)); return; }
    const d = res.diary;
    currentDetail = d;
    const isOwner = d.isOwner;
    const alreadyLiked = res.likedByMe;
    if (isOwner && d.visibility === 'selected') await Contacts.load().catch(() => {});

    body.innerHTML = `
      <div class="modal-diary">
        <div class="modal-meta">
          <span class="card-mood">${d.mood || '😊'}</span>
          <strong>${escHtml(d.nickname)}</strong>
          <span class="card-date">${formatDate(d.createdAt)}</span>
          ${d.updatedAt && d.updatedAt !== d.createdAt ? `<span class="updated-badge">編集済</span>` : ''}
          ${visBadge(d.visibility)}
        </div>
        ${isOwner && d.visibility === 'selected' ? `<p class="vis-note">👪 公開相手：${escHtml(Contacts.names(d.sharedWith))}</p>` : ''}
        <h2 class="modal-title">${escHtml(d.title)}</h2>
        ${renderPhotoGallery(d.diaryId, d.photos)}
        <div class="modal-content">${veLinkify(d.content, true)}</div>
        ${veEmbedsHtml(d.content)}
        ${d.tags ? `<div class="card-tags">${d.tags.split(',').map(t=>`<span class="tag">${escHtml(t.trim())}</span>`).join('')}</div>` : ''}

        <div class="like-section">
          ${Auth.isLoggedIn() ? `
            <button class="like-btn${alreadyLiked ? ' liked' : ''}" onclick="toggleLike('${escJsAttr(d.diaryId)}', this)">
              ${alreadyLiked ? '❤️' : '🤍'} いいね ${res.likeCount}
            </button>
          ` : `<span class="like-count">❤️ ${res.likeCount}</span>`}
          <button class="btn-edit" onclick="Speaker.diary(this, '${escJsAttr(d.diaryId)}', currentDetail.title + '。' + currentDetail.content)">🔊 読み上げ</button>
          ${isOwner || d.visibility === 'public' ? `<button class="btn-edit" onclick="shareCurrentDiary()">📤 共有</button>` : ''}
          ${isOwner ? `
            <button class="btn-edit" onclick="openEditModal('${escJsAttr(d.diaryId)}')">✏️ 編集</button>
            <button class="btn-delete-sm" onclick="deleteDiary('${escJsAttr(d.diaryId)}')">🗑️ 削除</button>
          ` : ''}
        </div>

        <div class="comments-section">
          <h4>💬 コメント（<span id="comment-count">${res.comments.length}</span>件）</h4>
          <div id="comments-list">
            ${renderComments(res.comments)}
          </div>
          ${Auth.isLoggedIn() ? `
            <div class="comment-form">
              <textarea id="comment-input" placeholder="コメントを書く..." rows="3"></textarea>
              <button onclick="postComment('${escJsAttr(d.diaryId)}')">送信</button>
            </div>
          ` : `<p class="login-prompt"><a href="${loginUrl('diary.html?id=' + encodeURIComponent(d.diaryId))}">ログイン</a>してコメントする</p>`}
        </div>
      </div>
    `;
  } catch(e) {
    body.innerHTML = '<p>読み込みエラーが発生しました。</p>';
  }
}

function renderComments(comments) {
  if (!comments.length) return '<p class="empty-msg-sm">まだコメントはありません。</p>';
  return comments.map(c => `
    <div class="comment-item">
      <div class="comment-meta">
        <strong>${escHtml(c.nickname)}</strong>
        <span>${formatDate(c.createdAt)}</span>
        ${c.isMine ? `<button class="btn-delete-xs" onclick="deleteComment('${escJsAttr(c.commentId)}')">削除</button>` : ''}
      </div>
      <p>${veLinkify(c.content, true)}</p>
    </div>
  `).join('');
}

function closeModal() {
  const modal = document.getElementById('diary-modal');
  if (modal) modal.style.display = 'none';
  Speaker.stop();
}

// ===== いいね =====
async function toggleLike(diaryId, btn) {
  if (!Auth.isLoggedIn()) { showToast('ログインが必要です', 'error'); return; }
  btn.disabled = true;
  btn.classList.add('like-anim');
  setTimeout(() => btn.classList.remove('like-anim'), 400);
  try {
    const res = await Auth.post({ action: 'toggleLike', token: Auth.getToken(), diaryId });
    if (res.success) {
      const liked = res.action === 'liked';
      const countMatch = btn.textContent.match(/\d+/);
      const count = countMatch ? parseInt(countMatch[0]) + (liked ? 1 : -1) : 0;
      btn.innerHTML = `${liked ? '❤️' : '🤍'} いいね ${count}`;
      btn.classList.toggle('liked', liked);
    }
  } catch(e) { showToast('エラーが発生しました', 'error'); }
  btn.disabled = false;
}

// ===== コメント =====
async function postComment(diaryId) {
  const input = document.getElementById('comment-input');
  const content = input ? input.value.trim() : '';
  if (!content) { showToast('コメントを入力してください', 'error'); return; }
  try {
    const res = await Auth.post({ action: 'postComment', token: Auth.getToken(), diaryId, content });
    if (res.success) {
      showToast('コメントを投稿しました');
      input.value = '';
      const r2 = await Auth.post({ action: 'getComments', token: Auth.getToken(), diaryId });
      if (r2.success) {
        document.getElementById('comments-list').innerHTML = renderComments(r2.comments);
        document.getElementById('comment-count').textContent = r2.comments.length;
      }
    } else {
      showToast(res.error || 'エラーが発生しました', 'error');
    }
  } catch(e) { showToast('エラーが発生しました', 'error'); }
}

async function deleteComment(commentId) {
  if (!confirm('このコメントを削除しますか？')) return;
  try {
    const res = await Auth.post({ action: 'deleteComment', token: Auth.getToken(), commentId });
    if (res.success) { showToast('コメントを削除しました'); openDiaryDetail(currentDiaryId); }
    else showToast(res.error || 'エラー', 'error');
  } catch(e) { showToast('エラーが発生しました', 'error'); }
}

// ===== マイ日記 =====
let allMyDiaries = []; // 「同じ日」「ランダム」「写真」タブで再利用するためのキャッシュ

// ===== マイ日記の取得（高速化） =====
// ・前回の一覧をこのタブ内（sessionStorage）に覚えておき、開いた瞬間にまず表示 → 裏で最新に更新
// ・ページを開いた時点で先読みしておく（タブを押したときには届いていることが多い）
// ・同時に何度も呼ばれても通信は1回にまとめる
// ・一覧は20件ずつ表示（残りは「もっと見る」）
const MY_DIARIES_CACHE_KEY = 'myDiariesCache_v4';
const MY_DIARIES_PAGE = 20;
let myDiariesPromise = null;
let myDiariesShown = MY_DIARIES_PAGE;

function loadMyDiariesCache_() {
  try {
    const o = JSON.parse(sessionStorage.getItem(MY_DIARIES_CACHE_KEY) || 'null');
    if (o && o.memberId === Auth.getMemberId() && Array.isArray(o.diaries)) return o.diaries;
  } catch (e) {}
  return null;
}
function saveMyDiariesCache_(diaries) {
  try {
    sessionStorage.setItem(MY_DIARIES_CACHE_KEY, JSON.stringify({ memberId: Auth.getMemberId(), diaries }));
  } catch (e) { /* 容量オーバー時は保存しない */ }
}

function fetchMyDiaries_() {
  if (myDiariesPromise) return myDiariesPromise;
  myDiariesPromise = Auth.post({ action: 'getMyDiaries', token: Auth.getToken() })
    .then(res => {
      if (res && res.success) {
        allMyDiaries = res.diaries || [];
        saveMyDiariesCache_(allMyDiaries);
      }
      return res;
    })
    .finally(() => { myDiariesPromise = null; });
  return myDiariesPromise;
}

// ページ表示時の先読み（diary.html から呼ぶ）
function prefetchMyDiaries() {
  if (!Auth.isLoggedIn()) return;
  const cached = loadMyDiariesCache_();
  if (cached && !allMyDiaries.length) allMyDiaries = cached;
  fetchMyDiaries_().catch(() => {});
}

async function loadMyDiaries() {
  const container = document.getElementById('my-diaries');
  if (!container) return;
  myDiariesShown = MY_DIARIES_PAGE;

  // 手元にある一覧（前回分）を先に表示
  const cached = allMyDiaries.length ? allMyDiaries : loadMyDiariesCache_();
  let shownJson = '';
  initSameDayState_();
  if (cached) {
    allMyDiaries = cached;
    renderMyFilterBar_();
    renderMyDiaries(myFilteredDiaries_(), container);
    renderRecallSidebar_('mine');
    shownJson = JSON.stringify(cached);
    setMyDiariesRefreshing_(true);
  } else {
    showLoading(container, 'マイ日記を開いています...');
  }

  try {
    const res = await fetchMyDiaries_();
    if (res.success) {
      // 内容が変わっていなければ描き直さない（写真の再読み込みやちらつきを防ぐ）
      if (JSON.stringify(res.diaries) !== shownJson) {
        renderMyFilterBar_();
        renderMyDiaries(myFilteredDiaries_(), container);
        renderRecallSidebar_('mine');
      }
    } else if (!cached) container.innerHTML = '<p class="empty-msg">読み込みに失敗しました。</p>';
    else showToast(res.error || '最新の日記を取得できませんでした', 'error');
  } catch(e) {
    if (!cached) container.innerHTML = '<p class="empty-msg">接続エラー</p>';
    else showToast('接続エラーのため、前回の一覧を表示しています', 'error');
  }
  setMyDiariesRefreshing_(false);
}

function setMyDiariesRefreshing_(on) {
  const el = document.getElementById('my-diaries-refreshing');
  if (el) el.style.display = on ? 'inline-flex' : 'none';
}

function showMoreMyDiaries() {
  myDiariesShown += MY_DIARIES_PAGE;
  renderMyDiaries(myFilteredDiaries_(), document.getElementById('my-diaries'), true);
}

// ===== マイ日記の絞り込み（右のカレンダー・月別件数から） =====
let myFilter = null; // null=すべて / {type:'month', key:'YYYY-MM'} / {type:'day', key:'YYYY-MM-DD'}

function myFilteredDiaries_() {
  if (!myFilter) return allMyDiaries;
  return allMyDiaries.filter(d => {
    const k = localDateKey_(d.createdAt);
    return myFilter.type === 'day' ? k === myFilter.key : k.slice(0, 7) === myFilter.key;
  });
}

function filterMyDiaries(type, key) {
  // 同じものをもう一度押したら解除
  myFilter = (myFilter && myFilter.type === type && myFilter.key === key) ? null : { type, key };
  if (myFilter) {
    const [y, m] = key.split('-').map(Number);
    calYear = y; calMonth = m; // カレンダーもその月へ
  }
  refreshMyDiariesView_();
  document.getElementById('tab-mine')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function clearMyFilter() {
  myFilter = null;
  refreshMyDiariesView_();
}

function refreshMyDiariesView_() {
  myDiariesShown = MY_DIARIES_PAGE;
  renderMyFilterBar_();
  renderMyDiaries(myFilteredDiaries_(), document.getElementById('my-diaries'));
  renderRecallSidebar_('mine');
}

function renderMyFilterBar_() {
  const bar = document.getElementById('my-filter-bar');
  if (!bar) return;
  if (!myFilter) { bar.innerHTML = ''; bar.style.display = 'none'; return; }
  const [y, m, d] = myFilter.key.split('-').map(Number);
  const label = myFilter.type === 'day' ? `${y}年${m}月${d}日` : `${y}年${m}月`;
  const n = myFilteredDiaries_().length;
  bar.style.display = 'flex';
  bar.innerHTML = `
    <span>📌 <strong>${label}</strong> の日記（${n}件）</span>
    ${myFilter.type === 'day' ? `<button type="button" class="rc-link-btn" onclick="jumpToSameDay(${m}, ${d})">📆 毎年の${m}月${d}日を見る</button>` : ''}
    <button type="button" class="rc-btn" onclick="clearMyFilter()">✕ すべて表示</button>`;
}

function renderMyDiaries(diaries, container, append = false) {
  if (!container) return;
  if (!diaries.length) {
    container.innerHTML = myFilter
      ? '<p class="empty-msg">この日の日記はありません。</p>'
      : '<p class="empty-msg">まだ日記がありません。最初の一筆を綴りましょう。</p>';
    return;
  }
  const start = append ? container.querySelectorAll('.my-diary-card').length : 0;
  const slice = diaries.slice(start, myDiariesShown);
  const cardsHtml = slice.map(d => `
    <article class="diary-card my-diary-card" onclick="openDiaryDetail('${escJsAttr(d.diaryId)}')">
      <div class="card-header">
        <span class="card-mood">${d.mood || '😊'}</span>
        <span class="card-date">${formatDate(d.createdAt)}</span>
        ${visBadge(d.visibility)}
      </div>
      <h3 class="card-title">${escHtml(d.title)}</h3>
      ${renderPhotoGallery(d.diaryId, d.photos)}
      <p class="card-preview">${escHtml(veShortenUrls(d.content).substring(0,80))}…</p>
      ${veChipsHtml(d.content)}
      ${d.tags ? `<div class="card-tags">${d.tags.split(',').map(t=>`<span class="tag">${escHtml(t.trim())}</span>`).join('')}</div>` : ''}
      <div class="card-footer">
        <span class="stat-btn">❤️ ${d.likeCount||0}</span>
        <span class="stat-btn">💬 ${d.commentCount||0}</span>
        <button class="btn-edit-sm" title="共有・公開範囲" aria-label="共有・公開範囲" onclick="event.stopPropagation(); shareMyDiary('${escJsAttr(d.diaryId)}')">📤</button>
        <button class="btn-edit-sm" title="編集" aria-label="編集" onclick="event.stopPropagation(); openEditModal('${escJsAttr(d.diaryId)}')">✏️</button>
        <button class="btn-delete-xs" onclick="event.stopPropagation(); deleteDiary('${escJsAttr(d.diaryId)}')">🗑️</button>
      </div>
    </article>
  `).join('');
  const rest = diaries.length - Math.min(myDiariesShown, diaries.length);
  const moreHtml = rest > 0
    ? `<div class="my-more-wrap"><button type="button" class="btn-primary my-more-btn" onclick="showMoreMyDiaries()">もっと見る（残り${rest}件）</button></div>`
    : '';
  if (append) {
    container.querySelector('.my-more-wrap')?.remove();
    container.insertAdjacentHTML('beforeend', cardsHtml + moreHtml);
  } else {
    container.innerHTML = cardsHtml + moreHtml;
  }
}

function shareMyDiary(diaryId) {
  const d = allMyDiaries.find(x => x.diaryId === diaryId);
  if (d) ShareDialog.open({ kind: 'diary', id: d.diaryId, title: d.title, visibility: d.visibility, sharedWith: d.sharedWith, isOwner: true });
}

// ===== 日記投稿 =====
async function submitDiary(e) {
  e.preventDefault();
  const title   = document.getElementById('diary-title').value.trim();
  const content = document.getElementById('diary-content').value.trim();
  const mood    = document.getElementById('diary-mood').value;
  const tags    = document.getElementById('diary-tags').value.trim();
  const share   = VisPicker.get('diary-vis');
  const date    = document.getElementById('diary-date').value;
  if (!title || !content) { showToast('タイトルと本文は必須です', 'error'); return; }
  const visErr = VisPicker.check('diary-vis');
  if (visErr) { showToast(visErr, 'error'); return; }
  if (VoiceInput.running) await VoiceInput.running.stop();
  const btn = document.getElementById('submit-diary-btn');
  btn.disabled = true; btn.textContent = postPhotos.length ? '写真をアップロード中...' : '投稿中...';
  try {
    const res = await Auth.post({ action: 'postDiary', token: Auth.getToken(), title, content, mood, tags, date, ...share, photos: postPhotos }, { timeout: 120000 });
    if (res.success) {
      showToast('日記を投稿しました ✨');
      document.getElementById('diary-form').reset();
      resetPostForm();
      document.getElementById('diary-content').dispatchEvent(new Event('change')); // 動画プレビューを消す
      postPhotos = [];
      renderPhotoPreview('post');
      loadMyDiaries();
    } else showToast(res.error || 'エラー', 'error');
  } catch(e) { showToast('エラーが発生しました', 'error'); }
  btn.disabled = false; btn.textContent = '📝 投稿する';
}

// 投稿フォームを初期状態へ（公開範囲は毎回「非公開」に戻す）
function resetPostForm() {
  VisPicker.mount('diary-vis', 'private', []);
  const el = document.getElementById('diary-date');
  el.value = el.max = localDateKey_(new Date().toISOString());
  setMood('post-mood-selector', 'diary-mood', '😊');
}
function setMood(selectorId, hiddenId, mood) {
  document.getElementById(hiddenId).value = mood;
  document.querySelectorAll('#' + selectorId + ' .mood-btn').forEach(b => b.classList.toggle('selected', b.dataset.mood === mood));
}

// ===== 出来事の写真から日記の下書きを作る（Gemini） =====
async function photosToDiary(e) {
  const files = Array.from(e.target.files || []).filter(f => f.type.startsWith('image/')).slice(0, MAX_PHOTOS);
  e.target.value = '';
  if (!files.length) return;
  const status = document.getElementById('photo-ai-status');
  status.innerHTML = '<span class="loading-spinner"></span> 写真を読み取っています…（30秒ほどかかることがあります）';
  try {
    const images = [];
    for (const f of files) images.push(await resizeImageFile(f));
    const res = await Auth.postLong({ action: 'photoToDiary', token: Auth.getToken(), images, ai: AiModel.get(),
      note: document.getElementById('diary-content').value.trim() });
    if (!res.success) throw new Error(res.error);
    document.getElementById('diary-title').value = res.title;
    document.getElementById('diary-content').value = res.content;
    document.getElementById('diary-tags').value = res.tags;
    if (res.date && res.date <= document.getElementById('diary-date').max) document.getElementById('diary-date').value = res.date;
    setMood('post-mood-selector', 'diary-mood', res.mood);
    // 読み取った写真は、そのまま日記の写真にもする
    postPhotos = postPhotos.concat(images).slice(0, MAX_PHOTOS);
    renderPhotoPreview('post');
    status.textContent = '✅ 下書きを作りました。内容を確かめ、直してから投稿してください。';
    const note = AiModel.fallbackNote(res);
    if (note) showToast(note);
  } catch (err) {
    status.textContent = '';
    showToast(err.message || '写真を読み取れませんでした', 'error');
  }
}

// ===== 編集モーダル =====
function openEditModal(diaryId) {
  // 詳細画面・マイ日記・みんなの日記のどこから開かれても見つかるように探す
  const diary = (currentDetail && currentDetail.diaryId === diaryId ? currentDetail : null)
             || allMyDiaries.find(d => d.diaryId === diaryId)
             || currentDiaries.find(d => d.diaryId === diaryId);
  if (!diary) { showToast('日記の内容を読み込めませんでした。画面を開き直してください', 'error'); return; }
  const modal = document.getElementById('edit-modal');
  if (!modal) return;
  modal.dataset.diaryId = diaryId;
  document.getElementById('edit-title').value   = diary.title || '';
  // 日付（端末ローカルの YYYY-MM-DD）。変更されたときだけ送信するため元の値も保持
  const origDate = diary.createdAt ? localDateKey_(diary.createdAt) : '';
  const dateEl = document.getElementById('edit-date');
  if (dateEl) {
    dateEl.value = origDate;
    dateEl.max = localDateKey_(new Date().toISOString()); // 未来の日付は不可
  }
  modal.dataset.origDate = origDate;
  document.getElementById('edit-content').value = diary.content || '';
  veBindFormPreview('edit-content', 'edit-video-preview');
  document.getElementById('edit-content').dispatchEvent(new Event('change'));
  document.getElementById('edit-mood').value    = diary.mood || '😊';
  document.getElementById('edit-tags').value    = diary.tags || '';
  VisPicker.mount('edit-vis', diary.visibility || 'private', diary.sharedWith);
  editPhotos = [];
  editExistingPhotos = parsePhotos(diary.photos);
  renderExistingPhotoPreview(diaryId);
  renderPhotoPreview('edit');
  modal.style.display = 'flex';
}

async function submitEdit() {
  const modal = document.getElementById('edit-modal');
  const diaryId = modal.dataset.diaryId;
  const title   = document.getElementById('edit-title').value.trim();
  const content = document.getElementById('edit-content').value.trim();
  const mood    = document.getElementById('edit-mood').value;
  const tags    = document.getElementById('edit-tags').value.trim();
  const visErr = VisPicker.check('edit-vis');
  if (visErr) { showToast(visErr, 'error'); return; }
  const dateEl  = document.getElementById('edit-date');
  const date    = dateEl ? dateEl.value : '';
  if (!title || !content) { showToast('タイトルと本文は必須です', 'error'); return; }
  if (dateEl && !date) { showToast('日付を入力してください', 'error'); return; }
  if (date && date > localDateKey_(new Date().toISOString())) { showToast('未来の日付にはできません', 'error'); return; }
  const payload = {
    action: 'updateDiary', token: Auth.getToken(), diaryId, title, content, mood, tags, ...VisPicker.get('edit-vis'),
    existingPhotos: editExistingPhotos.map(p => p.fileId), // 残す既存写真のfileId一覧
    photos: editPhotos                                     // 新規追加する写真（base64）
  };
  // 日付が変更されたときだけ送る（時刻は元のまま、日付だけ差し替え）
  if (date && date !== modal.dataset.origDate) payload.date = date;
  try {
    const res = await Auth.post(payload, { timeout: 120000 });
    if (res.success) {
      showToast('日記を更新しました');
      modal.style.display = 'none';
      currentDetail = null;
      closeModal();
      loadMyDiaries();
      loadDiaries();
    } else showToast(res.error || 'エラー', 'error');
  } catch(e) { showToast('エラー', 'error'); }
}

async function deleteDiary(diaryId) {
  if (!confirm('この日記を削除しますか？元に戻せません。')) return;
  try {
    const res = await Auth.post({ action: 'deleteDiary', token: Auth.getToken(), diaryId });
    if (res.success) {
      showToast('日記を削除しました');
      closeModal();
      loadMyDiaries();
      loadDiaries();
    } else showToast(res.error || 'エラー', 'error');
  } catch(e) { showToast('エラー', 'error'); }
}

// ===== 自分の日記キャッシュを確実に用意する（「同じ日」「ランダム」タブ共通） =====
async function ensureMyDiaries(force = false) {
  if (!force && !allMyDiaries.length) {
    const cached = loadMyDiariesCache_();
    if (cached && cached.length) {
      allMyDiaries = cached;
      fetchMyDiaries_().catch(() => {}); // 裏で最新に更新
      return allMyDiaries;
    }
  }
  if (force || !allMyDiaries.length) {
    try { await fetchMyDiaries_(); } catch (e) { /* 呼び出し側で0件表示になる */ }
  }
  return allMyDiaries;
}

// ===== 振り返り表示の共通ヘルパー =====
const WDAYS = ['日','月','火','水','木','金','土'];
const WDAYS_LONG = ['日曜日','月曜日','火曜日','水曜日','木曜日','金曜日','土曜日'];

function pad2_(n) { return String(n).padStart(2, '0'); }

// createdAt → 端末ローカル時刻での 'YYYY-MM-DD'
function localDateKey_(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${d.getFullYear()}-${pad2_(d.getMonth() + 1)}-${pad2_(d.getDate())}`;
}

// 日記を 'YYYY-MM-DD' ごとにまとめる（同じ日に複数書いた場合は時刻の古い順）
function groupDiariesByDate_(diaries) {
  const map = {};
  diaries.forEach(d => {
    const k = localDateKey_(d.createdAt);
    if (!k) return;
    (map[k] = map[k] || []).push(d);
  });
  Object.values(map).forEach(arr => arr.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)));
  return map;
}

// 何年前・何か月前・何日前のラベル
function agoLabel_(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const then = new Date(y, m - 1, d);
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const days = Math.round((now - then) / 86400000);
  if (days <= 0) return '今日';
  if (days < 31) return `${days}日前`;
  let years = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) years--;
  if (years >= 1) return `${years}年前`;
  const months = (now.getFullYear() - y) * 12 + (now.getMonth() + 1 - m) - (now.getDate() < d ? 1 : 0);
  return `${Math.max(1, months)}か月前`;
}

// 振り返り表示専用の写真ギャラリー
// （マイ日記タブ等と同じ日記を同時に描画してもIDが重複しないよう、表示ごとに接頭辞を分ける）
let rcGallerySeq = 0;
function rcGalleryHtml_(d) {
  const list = parsePhotos(d.photos);
  if (!list.length) return '';
  return `<div class="rc-photos">${list.map(p => lazyPhotoHtml_('rc-photo', d.diaryId, p.fileId, 'replace')).join('')}</div>`;
}

// 日記1件の中身（タイトル・本文・写真）
function rcDiaryContentHtml_(d) {
  return `
    <div class="rc-diary" onclick="event.stopPropagation();openDiaryDetail('${escJsAttr(d.diaryId)}')">
      <div class="rc-diary-title">${escHtml(d.title)}${d.visibility === 'public' ? '' : ` <span class="rc-lock" title="${VIS[d.visibility].short}">${VIS[d.visibility].icon}</span>`}</div>
      <div class="rc-diary-body">${veLinkify(d.content)}</div>
      ${veEmbedsHtml(d.content)}
      ${rcGalleryHtml_(d)}
      ${d.tags ? `<div class="card-tags">${d.tags.split(',').filter(t => t.trim()).map(t => `<span class="tag">${escHtml(t.trim())}</span>`).join('')}</div>` : ''}
    </div>`;
}

// タイムライン形式（大きな日付見出し＋本文＋写真＋曜日）で1日分を描画
function rcTimelineDayHtml_(dateKey, list, opts = {}) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const moods = list.map(x => x.mood || '😊').join(' ');
  return `
    <article class="rc-tl-item">
      <h3 class="rc-tl-date">${y}年${m}月${d}日${opts.showAgo ? `<span class="rc-tl-ago">${agoLabel_(dateKey)}</span>` : ''}</h3>
      ${list.map(rcDiaryContentHtml_).join('<hr class="rc-sep">')}
      <div class="rc-foot">
        <span>${WDAYS_LONG[dt.getDay()]}</span><span class="rc-foot-mood">${moods}</span>
        ${opts.showJump ? `<button type="button" class="rc-link-btn" onclick="jumpToSameDay(${m}, ${d})">📆 毎年の${m}月${d}日を見る</button>` : ''}
      </div>
    </article>`;
}

// ===== 同じ日タブ（10年日記形式＋カレンダー＋月別アーカイブ） =====
let sameDayMonth = null;   // 1-12
let sameDayDay   = null;   // 1-31
let recallMode   = 'sameday'; // 'sameday'=毎年の同じ日 / 'month'=月別タイムライン
let recallYM     = null;   // month表示中の {y, m}
let calYear = null, calMonth = null; // サイドバーのカレンダー表示中の年月
let archiveOpen = true;

function initSameDayState_() {
  const t = new Date();
  if (sameDayMonth === null) { sameDayMonth = t.getMonth() + 1; sameDayDay = t.getDate(); }
  if (calYear === null) { calYear = t.getFullYear(); calMonth = t.getMonth() + 1; }
}

// 見出しの < > ボタン
function recallPrev() { recallMode === 'month' ? shiftRecallMonth(-1) : shiftSameDay(-1); }
function recallNext() { recallMode === 'month' ? shiftRecallMonth(1)  : shiftSameDay(1); }

function shiftSameDay(delta) {
  const dt = new Date(2024, sameDayMonth - 1, sameDayDay + delta); // 2024年＝うるう年なので2/29も通る
  sameDayMonth = dt.getMonth() + 1;
  sameDayDay   = dt.getDate();
  calMonth = sameDayMonth; // カレンダーも追従
  renderOnThisDay();
}

function selectSameDay(y, m, d) {
  sameDayMonth = m; sameDayDay = d;
  calYear = y; calMonth = m;
  recallMode = 'sameday';
  renderOnThisDay();
}

// 別タブ（ランダム等）から特定の月日を開く
function jumpToSameDay(m, d) {
  sameDayMonth = m; sameDayDay = d;
  calMonth = m;
  recallMode = 'sameday';
  switchTab('onthisday');
}

function openRecallMonth(y, m) {
  recallMode = 'month';
  recallYM = { y, m };
  calYear = y; calMonth = m;
  renderOnThisDay();
  const main = document.getElementById('onthisday-container');
  if (main) main.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function shiftRecallMonth(delta) {
  const dt = new Date(recallYM.y, recallYM.m - 1 + delta, 1);
  openRecallMonth(dt.getFullYear(), dt.getMonth() + 1);
}

function backToSameDay() { recallMode = 'sameday'; renderOnThisDay(); }

// カレンダー操作（<< >> は1年、< > は1か月）
function calShift(months) {
  const dt = new Date(calYear, calMonth - 1 + months, 1);
  calYear = dt.getFullYear(); calMonth = dt.getMonth() + 1;
  renderAllSidebars_();
}
function calToday() {
  const t = new Date();
  if (activeTab === 'photos' || activeTab === 'mine') { calYear = t.getFullYear(); calMonth = t.getMonth() + 1; renderAllSidebars_(); return; }
  selectSameDay(t.getFullYear(), t.getMonth() + 1, t.getDate());
}

function toggleArchive() {
  archiveOpen = !archiveOpen;
  renderAllSidebars_();
}

function renderAllSidebars_() {
  renderRecallSidebar_();
  renderRecallSidebar_('photos');
  renderRecallSidebar_('mine');
}

async function renderOnThisDay() {
  const container = document.getElementById('onthisday-container');
  const titleEl = document.getElementById('recall-head-label');
  if (!container) return;
  initSameDayState_();
  showLoading(container, '探しています...');

  await ensureMyDiaries();
  renderRecallSidebar_();

  const byDate = groupDiariesByDate_(allMyDiaries);

  // ---- 月別タイムライン表示 ----
  if (recallMode === 'month' && recallYM) {
    if (titleEl) titleEl.textContent = `${recallYM.y}年${recallYM.m}月`;
    const prefix = `${recallYM.y}-${pad2_(recallYM.m)}-`;
    const keys = Object.keys(byDate).filter(k => k.startsWith(prefix)).sort().reverse();
    const back = `<button type="button" class="rc-link-btn rc-back" onclick="backToSameDay()">📆 ${sameDayMonth}月${sameDayDay}日の表示に戻る</button>`;
    container.innerHTML = back + (keys.length
      ? keys.map(k => rcTimelineDayHtml_(k, byDate[k], { showJump: true })).join('')
      : '<p class="empty-msg">この月の日記はありません。</p>');
    return;
  }

  // ---- 毎年の同じ日（10年日記形式） ----
  if (titleEl) titleEl.textContent = `${sameDayMonth}月${sameDayDay}日`;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const thisYear = today.getFullYear();
  const allYears = allMyDiaries.map(d => new Date(d.createdAt).getFullYear()).filter(y => !isNaN(y));
  const startYear = allYears.length ? Math.min(...allYears, thisYear) : thisYear;
  const endYear = Math.max(startYear + 9, thisYear); // 最初の年から10年分（今年がそれより先ならそこまで）
  const md = `${pad2_(sameDayMonth)}-${pad2_(sameDayDay)}`;

  let html = '';
  for (let y = startYear; y <= endYear; y++) {
    const dt = new Date(y, sameDayMonth - 1, sameDayDay);
    const validDate = dt.getMonth() === sameDayMonth - 1; // 平年の2/29は存在しない
    const list = byDate[`${y}-${md}`] || [];
    const isToday = validDate && dt.getTime() === today.getTime();
    const future = validDate && dt > today;

    let boxHtml;
    if (list.length) {
      boxHtml = `<div class="rc-box has-diary">${list.map(rcDiaryContentHtml_).join('<hr class="rc-sep">')}</div>`;
    } else if (!validDate) {
      boxHtml = `<div class="rc-box is-empty">この年に2月29日はありません</div>`;
    } else if (isToday) {
      boxHtml = `<div class="rc-box is-empty is-today" onclick="switchTab('post')">タップして今日の日記を書く ✏️</div>`;
    } else if (future) {
      boxHtml = `<div class="rc-box is-empty is-future">まだ先の日です</div>`;
    } else {
      boxHtml = `<div class="rc-box is-empty">記録はありません</div>`;
    }

    html += `
      <section class="rc-year-block${isToday ? ' is-today' : ''}">
        <h3 class="rc-year-title">${y}年${y === thisYear ? '<span class="rc-this-year">今年</span>' : ''}</h3>
        ${boxHtml}
        <div class="rc-foot">
          ${validDate ? `<span>${WDAYS_LONG[dt.getDay()]}</span>` : ''}
          ${list.length ? `<span class="rc-foot-mood">${list.map(x => x.mood || '😊').join(' ')}</span>` : ''}
        </div>
      </section>`;
  }
  const ids = Object.keys(byDate).filter(k => k.slice(5) === md).flatMap(k => byDate[k].map(d => d.diaryId));
  container.innerHTML = (ids.length ? `
    <div class="narration-box">
      <button type="button" class="btn-primary" onclick="makeSameDayNarration(this)" data-ids="${escHtml(ids.join(','))}">🎙️ この日の年月をナレーションにする</button>
      <div id="narration-result"></div>
    </div>` : '') + html;
}

// 同じ日の日記をまとめて、振り返りのナレーションを作る
async function makeSameDayNarration(btn) {
  btn.disabled = true;
  const box = document.getElementById('narration-result');
  showLoading(box, 'ナレーションを書いています...');
  try {
    const res = await Auth.postLong({ action: 'makeNarration', token: Auth.getToken(), diaryIds: btn.dataset.ids.split(','), ai: AiModel.get() });
    if (!res.success) throw new Error(res.error);
    box.innerHTML = `
      <label class="narration-label" for="narration-text">ナレーション原稿（直してから読み上げできます）</label>
      <textarea id="narration-text" rows="7"></textarea>
      <button type="button" class="btn-secondary" onclick="Speaker.text(this, document.getElementById('narration-text').value)">🔊 読み上げる</button>
      <button type="button" class="btn-secondary" onclick="copyText(document.getElementById('narration-text').value)">コピー</button>`;
    document.getElementById('narration-text').value = res.script;
  } catch (e) {
    box.innerHTML = `<p class="vis-note">${escHtml(e.message || 'ナレーションを作れませんでした')}</p>`;
  }
  btn.disabled = false;
}

// サイドバー（カレンダー＋月別アーカイブ）
// mode='diary'  … 同じ日タブ用（日記のある日を太字、日付クリックでその日の毎年を表示、月クリックで月別タイムライン）
// mode='photos' … 写真タブ用（写真のある日を太字、日付クリックで同じ日タブへ、月クリックでその月の写真へ移動）
function renderRecallSidebar_(mode = 'diary') {
  const side = document.getElementById(mode === 'photos' ? 'photos-sidebar' : mode === 'mine' ? 'mine-sidebar' : 'recall-sidebar');
  if (!side) return;
  initSameDayState_();
  const isPhotos = mode === 'photos';
  const isMine = mode === 'mine'; // マイ日記タブ：日付・月を押すとその日／月の日記に絞り込む
  const source = isPhotos ? allMyDiaries.filter(d => parsePhotos(d.photos).length) : allMyDiaries;
  const byDate = groupDiariesByDate_(source);
  const t = new Date();
  const todayKey = localDateKey_(t.toISOString());

  // --- カレンダー ---
  const first = new Date(calYear, calMonth - 1, 1);
  const start = new Date(first); start.setDate(1 - first.getDay()); // 日曜はじまり
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const dt = new Date(start); dt.setDate(start.getDate() + i);
    if (i >= 35 && dt.getMonth() !== calMonth - 1) break; // 6週目が丸ごと翌月なら省略
    const y = dt.getFullYear(), m = dt.getMonth() + 1, d = dt.getDate();
    const key = `${y}-${pad2_(m)}-${pad2_(d)}`;
    const cls = ['rc-cal-cell'];
    if (m !== calMonth) cls.push('other');
    if (dt.getDay() === 0) cls.push('sun');
    if (dt.getDay() === 6) cls.push('sat');
    if (byDate[key]) cls.push('has');
    if (key === todayKey) cls.push('today');
    if (isMine) { if (myFilter && myFilter.type === 'day' && myFilter.key === key) cls.push('selected'); }
    else if (!isPhotos && recallMode === 'sameday' && m === sameDayMonth && d === sameDayDay) cls.push('selected');
    const onclick = isMine
      ? `filterMyDiaries('day', '${key}')`
      : isPhotos
        ? (byDate[key] ? `photoScrollToDate('${key}')` : `jumpToSameDay(${m}, ${d})`)
        : `selectSameDay(${y}, ${m}, ${d})`;
    cells += `<button type="button" class="${cls.join(' ')}" onclick="${onclick}">${d}</button>`;
  }

  // --- 月別アーカイブ（件数つき・新しい月から）。写真タブでは写真の枚数 ---
  const monthCount = {};
  source.forEach(d => {
    const k = localDateKey_(d.createdAt).slice(0, 7);
    if (k) monthCount[k] = (monthCount[k] || 0) + (isPhotos ? parsePhotos(d.photos).length : 1);
  });
  const months = Object.keys(monthCount).sort().reverse();
  const archive = months.map(k => {
    const [y, m] = k.split('-').map(Number);
    const active = isMine
      ? (myFilter && myFilter.type === 'month' && myFilter.key === k)
      : (!isPhotos && recallMode === 'month' && recallYM && recallYM.y === y && recallYM.m === m);
    const onclick = isMine ? `filterMyDiaries('month', '${k}')`
      : isPhotos ? `photoScrollToMonth(${y}, ${m})` : `openRecallMonth(${y}, ${m})`;
    return `<button type="button" class="rc-arc-row${active ? ' active' : ''}" onclick="${onclick}">
      <span>${y}年${m}月</span><span class="rc-arc-count">${monthCount[k]}</span></button>`;
  }).join('');

  side.innerHTML = `
    <div class="rc-cal">
      <div class="rc-cal-head">
        <span class="rc-cal-title">${calYear}年${calMonth}月</span>
        <div class="rc-cal-nav">
          <button type="button" onclick="calShift(-12)" title="前の年">&lt;&lt;</button>
          <button type="button" onclick="calShift(-1)" title="前の月">&lt;</button>
          <button type="button" onclick="calToday()">今日</button>
          <button type="button" onclick="calShift(1)" title="次の月">&gt;</button>
          <button type="button" onclick="calShift(12)" title="次の年">&gt;&gt;</button>
        </div>
      </div>
      <div class="rc-cal-grid">
        ${WDAYS.map((w, i) => `<div class="rc-cal-wd${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}">${w}</div>`).join('')}
        ${cells}
      </div>
    </div>
    <div class="rc-panel">
      <button type="button" class="rc-panel-head" onclick="toggleArchive()">
        <span>${isPhotos ? '写真' : '日記'}</span><span>${archiveOpen ? '▾' : '▸'}</span>
      </button>
      ${archiveOpen ? (archive || `<div class="rc-arc-empty">まだ${isPhotos ? '写真' : '日記'}がありません</div>`) : ''}
    </div>`;
}

// ===== 写真（年月ごとに写真を並べる） =====
async function renderPhotosTab() {
  const container = document.getElementById('photos-container');
  if (!container) return;
  initSameDayState_();
  showLoading(container, '写真を集めています...');
  await ensureMyDiaries();
  renderRecallSidebar_('photos');

  // 写真1枚ごとの一覧（新しい日→古い日、同じ日記の中は並び順どおり）
  const items = [];
  allMyDiaries.forEach(d => {
    const key = localDateKey_(d.createdAt);
    if (!key) return;
    parsePhotos(d.photos).forEach((p, i) => items.push({ key, diaryId: d.diaryId, fileId: p.fileId, idx: i, t: new Date(d.createdAt).getTime() }));
  });
  if (!items.length) {
    container.innerHTML = '<p class="empty-msg">まだ写真がありません。日記に写真を添えると、ここに年月ごとに並びます。</p>';
    return;
  }
  items.sort((a, b) => b.t - a.t || a.idx - b.idx);

  const byMonth = {};
  items.forEach(it => { (byMonth[it.key.slice(0, 7)] = byMonth[it.key.slice(0, 7)] || []).push(it); });

  let seq = 0;
  container.innerHTML = Object.keys(byMonth).sort().reverse().map(ym => {
    const [y, m] = ym.split('-').map(Number);
    return `
      <section class="ph-month" id="ph-month-${ym}">
        <h3 class="ph-month-title">${y}年${m}月</h3>
        <div class="ph-grid">
          ${byMonth[ym].map(it => {
            const day = Number(it.key.slice(8, 10));
            return lazyPhotoHtml_('ph-cell', it.diaryId, it.fileId, 'prepend',
              `<span class="ph-day">${day}</span>`,
              `data-key="${it.key}" title="${it.key}" role="button" tabindex="0" onclick="openDiaryDetail(this.dataset.diary)"`);
          }).join('')}
        </div>
      </section>`;
  }).join('');

}

function photoScrollToMonth(y, m) {
  const el = document.getElementById(`ph-month-${y}-${pad2_(m)}`);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  calYear = y; calMonth = m;
  renderRecallSidebar_('photos');
}

function photoScrollToDate(key) {
  const cell = document.querySelector(`#photos-container .ph-cell[data-key="${key}"]`);
  if (!cell) return;
  cell.scrollIntoView({ behavior: 'smooth', block: 'center' });
  document.querySelectorAll('#photos-container .ph-cell.flash').forEach(c => c.classList.remove('flash'));
  document.querySelectorAll(`#photos-container .ph-cell[data-key="${key}"]`).forEach(c => c.classList.add('flash'));
}

// ===== ランダム（過去の日をランダムに選んでタイムライン形式で並べる） =====
let randomCount = 3;
let lastRandomKeys = [];

function setRandomCount(n) {
  randomCount = Number(n) || 3;
  renderRandomDays();
}

async function renderRandomDays() {
  const container = document.getElementById('random-container');
  if (!container) return;
  showLoading(container, 'ページをめくっています...');

  await ensureMyDiaries();

  const todayKey = localDateKey_(new Date().toISOString());
  const byDate = groupDiariesByDate_(allMyDiaries);
  const keys = Object.keys(byDate).filter(k => k < todayKey); // 今日より前＝過去の日だけ

  if (!keys.length) {
    container.innerHTML = '<p class="empty-msg">過去の日記がまだありません。書き続けると、ここで昔の日がランダムに届きます。</p>';
    return;
  }

  // 前回と同じ日ばかり出ないよう、候補が十分あれば前回分を除外
  let pool = keys;
  const fresh = keys.filter(k => !lastRandomKeys.includes(k));
  if (fresh.length >= Math.min(randomCount, keys.length)) pool = fresh;

  // Fisher–Yates シャッフル
  const shuffled = pool.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const picked = shuffled.slice(0, randomCount).sort().reverse(); // 新しい日→古い日
  lastRandomKeys = picked;

  const note = `<p class="rc-summary">🎲 記録のある ${keys.length}日の中から ${picked.length}日を選びました</p>`;
  container.innerHTML = note + picked.map(k => rcTimelineDayHtml_(k, byDate[k], { showAgo: true, showJump: true })).join('');
}

// ===== 年表 =====
async function renderTimeline() {
  const container = document.getElementById('timeline-container');
  if (!container) return;
  showLoading(container, '年表を開いています...');
  try {
    const res = await Auth.post({ action: 'getTimeline', token: Auth.getToken() });
    if (!res.success || !res.years.length) {
      container.innerHTML = '<p class="empty-msg">年表を作るにはまず日記を書いてみましょう。</p>';
      return;
    }
    container.innerHTML = res.years.map(year => `
      <div class="timeline-year">
        <div class="timeline-year-header">
          <span class="year-label">${year}年</span>
          <span class="year-count">${res.timeline[year].length}件</span>
        </div>
        <div class="timeline-entries">
          ${res.timeline[year].map(d => `
            <div class="timeline-entry" onclick="openDiaryDetail('${escJsAttr(d.diaryId)}')">
              <div class="timeline-date">${formatDate(d.createdAt)}</div>
              <div class="timeline-mood">${d.mood || '😊'}</div>
              <div class="timeline-title">${escHtml(d.title)}</div>
              <div class="timeline-preview">${escHtml(veShortenUrls(d.content).substring(0,80))}…</div>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');
  } catch(e) {
    container.innerHTML = '<p class="empty-msg">読み込みエラーが発生しました。</p>';
  }
}

function selectMoodDiary(btn) {
  btn.closest('.mood-selector').querySelectorAll('.mood-btn').forEach(b => b.classList.remove('selected'));
  btn.classList.add('selected');
  document.getElementById('diary-mood').value = btn.dataset.mood;
}

function selectMood(btn, hiddenId) {
  btn.closest('.mood-selector').querySelectorAll('.mood-btn').forEach(b => b.classList.remove('selected'));
  btn.classList.add('selected');
  document.getElementById(hiddenId).value = btn.dataset.mood;
}

// ===== 音声で日記を入力（聞き取りは js/voice.js → GAS経由でGeminiが整形） =====
let voice = null;
let voiceRawTranscript = '';

function openVoiceModal() {
  const modal = document.getElementById('voice-modal');
  if (!modal) return;
  voice = new VoiceInput({
    onText: t => {
      const box = document.getElementById('voice-transcript');
      box.value = t;
      box.scrollTop = box.scrollHeight;
    },
    onState: (state, reason) => {
      const on = state !== 'stopped';
      document.getElementById('voice-mic-btn').classList.toggle('recording', on);
      document.getElementById('voice-transcript').readOnly = on;
      document.getElementById('voice-status').textContent = on
        ? '聞いています。間が空いても大丈夫です（終わったらもう一度押す）' : 'マイクを押して開始';
      if (VoiceInput.message(reason)) showToast(VoiceInput.message(reason), 'error');
    }
  });
  voiceRawTranscript = '';
  document.getElementById('voice-transcript').value = '';
  document.getElementById('voice-status').textContent = 'マイクを押して開始';
  document.getElementById('voice-mic-btn').classList.remove('recording');
  showVoiceStep_('record');
  modal.style.display = 'flex';
}
function showVoiceStep_(step) {
  ['record', 'loading', 'confirm'].forEach(x => { document.getElementById('voice-step-' + x).style.display = x === step ? 'block' : 'none'; });
}
function closeVoiceModal() {
  if (voice && voice.active) {
    if (!confirm('聞き取り中です。話した内容を消して閉じますか？')) return;
    voice.stop();
  }
  document.getElementById('voice-modal').style.display = 'none';
}
async function toggleVoiceRecording() {
  if (voice.active) { await voice.stop(); return; }
  // 続きから話せるよう、聞き取り済みの文章に足していく
  const box = document.getElementById('voice-transcript');
  const base = box.value.trim();
  voice.onText = t => { box.value = base + (base ? '\n' : '') + t; box.scrollTop = box.scrollHeight; };
  voice.start();
}
async function finishVoice() {
  if (voice.active) await voice.stop();
  const text = document.getElementById('voice-transcript').value.trim();
  if (!text) { showToast('まだ何も聞き取れていません', 'error'); return; }
  runVoiceFormatting_(text);
}

async function runVoiceFormatting_(rawText) {
  voiceRawTranscript = rawText;
  showVoiceStep_('loading');
  try {
    const res = await Auth.postLong({ action: 'formatVoiceDiary', token: Auth.getToken(), rawText, ai: AiModel.get() });
    if (res.success) {
      document.getElementById('voice-result-title').value   = res.title || '';
      document.getElementById('voice-result-content').value = res.content || '';
      document.getElementById('voice-result-tags').value    = res.tags || '';
      const mood = res.mood || '😊';
      document.getElementById('voice-result-mood').value = mood;
      document.querySelectorAll('#voice-mood-selector .mood-btn').forEach(b => {
        b.classList.toggle('selected', b.dataset.mood === mood);
      });
      document.getElementById('voice-raw-transcript').textContent = voiceRawTranscript;
      showVoiceStep_('confirm');
      const fbNote = AiModel.fallbackNote(res);
      if (fbNote) showToast(fbNote);
    } else {
      showToast(res.error || 'AIによる整形に失敗しました', 'error');
      showVoiceStep_('record');
    }
  } catch (e) {
    showVoiceStep_('record');
    showToast('接続エラーが発生しました', 'error');
  }
}

// 「削除してやり直す」：AIの整形結果を破棄して録音ステップに戻る
function discardVoiceResult() {
  if (!confirm('AIが整形した内容を削除してやり直しますか？')) return;
  voiceRawTranscript = '';
  document.getElementById('voice-transcript').value = '';
  showVoiceStep_('record');
}

// 「この内容を投稿フォームに反映」：確認・修正済みの内容を通常の投稿フォームへコピー
function applyVoiceResult() {
  document.getElementById('diary-title').value   = document.getElementById('voice-result-title').value.trim();
  document.getElementById('diary-content').value = document.getElementById('voice-result-content').value.trim();
  document.getElementById('diary-tags').value    = document.getElementById('voice-result-tags').value.trim();
  const mood = document.getElementById('voice-result-mood').value || '😊';
  document.getElementById('diary-mood').value = mood;
  document.querySelectorAll('#post-mood-selector .mood-btn').forEach(b => {
    b.classList.toggle('selected', b.dataset.mood === mood);
  });
  closeVoiceModal();
  showToast('音声の内容を投稿フォームに反映しました。内容を確認して投稿してください');
}
