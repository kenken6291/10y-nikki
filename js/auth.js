// GAS Webアプリは応答時に script.google.com → script.googleusercontent.com へ
// 302リダイレクトされるが、そのリダイレクト応答自体に
// 'Access-Control-Allow-Origin' ヘッダーが付与されないことがあり、
// fetch() だとCORSエラーで失敗する（Google側の既知の癖。サーバー側の処理自体は
// 毎回正常に完了している）。XMLHttpRequestはこの組み合わせで問題が起きにくいため、
// こちらを使い、念のため失敗時は少し待って自動的に再試行する。
function xhrRequest_(method, url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); }
        catch (e) { reject(new Error('レスポンスの解析に失敗しました')); }
      } else {
        reject(new Error('HTTP ' + xhr.status));
      }
    };
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.ontimeout = () => reject(new Error('Timeout'));
    xhr.timeout = timeoutMs || 60000;
    if (body !== undefined) xhr.send(body); else xhr.send();
  });
}

async function requestWithRetry_(doRequest, maxRetries = 3) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await doRequest();
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries) await new Promise(r => setTimeout(r, 700 * (attempt + 1)));
    }
  }
  throw lastErr;
}

const Auth = {
  getToken:    () => sessionStorage.getItem('token'),
  getNickname: () => sessionStorage.getItem('nickname'),
  getMemberId: () => sessionStorage.getItem('memberId'), // ＝メールアドレス（会員番号）。自分の分だけ
  getRole:     () => sessionStorage.getItem('role'),
  getBirthYear:() => parseInt(sessionStorage.getItem('birthYear') || '0'),
  isLoggedIn:  () => !!sessionStorage.getItem('token'),
  isAdmin:     () => sessionStorage.getItem('role') === 'admin',
  mustChangePassword: () => sessionStorage.getItem('mustChangePassword') === 'true',

  setSession(data) {
    // 別アカウントへの切り替えに備え、前のセッションで溜まったキャッシュを先に破棄
    if (typeof resetDiaryCaches === 'function') resetDiaryCaches();
    sessionStorage.setItem('token',     data.token);
    sessionStorage.setItem('nickname',  data.nickname);
    sessionStorage.setItem('memberId',  data.memberId);
    sessionStorage.setItem('role',      data.role);
    sessionStorage.setItem('birthYear', data.birthYear || '');
    sessionStorage.setItem('mustChangePassword', data.mustChangePassword ? 'true' : 'false');
  },
  clearSession() {
    sessionStorage.clear();
    if (typeof resetDiaryCaches === 'function') resetDiaryCaches();
  },

  // サーバーとの通信。1回の操作ごとに _rid を付けるので、
  // 通信エラーで送り直しても日記やコメントが二重に登録されることはない（サーバー側で判定）
  // opts: { timeout: ミリ秒, retries: 再送回数 }
  async post(params, opts = {}) {
    const p = Object.assign({}, params);
    if (!NO_RID_ACTIONS.has(p.action)) p._rid = newRequestId_();
    const body = JSON.stringify(p);
    const res = await requestWithRetry_(() => xhrRequest_('POST', GAS_URL, body, opts.timeout),
      opts.retries === undefined ? 3 : opts.retries);
    if (res && res.code === 401 && this.isLoggedIn()) this.sessionExpired_();
    if (res && res.code === 428) { sessionStorage.setItem('mustChangePassword', 'true'); enforcePasswordChangeIfNeeded(); }
    return res;
  },
  // AIなど時間のかかる処理用（待ち時間を長くし、やり直しはしない）
  postLong(params) { return this.post(params, { timeout: 200000, retries: 0 }); },
  sessionExpired_() {
    if (this.leaving_) return;
    this.leaving_ = true;
    this.clearSession();
    showToast('ログインの有効期限が切れました。もう一度ログインしてください', 'error');
    setTimeout(() => { location.href = location.pathname.endsWith('admin.html') ? 'admin.html' : loginUrl(currentPage()); }, 1500);
  }
};
// 読み取りだけ・ログイン関係は再送しても害がない（または記録を残したくない）ので _rid を付けない
const NO_RID_ACTIONS = new Set(['login', 'adminLogin', 'getDiaries', 'getDiaryDetail', 'getEvents', 'getEventDetail',
  'getMessages', 'getPhoto', 'getThumbs', 'getMyDiaries', 'getTimeline', 'getComments', 'getContacts', 'getMyShares',
  'getMyProfile', 'speakDiary', 'speakText']);
function newRequestId_() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 14) + '-' + Math.random().toString(36).slice(2, 14);
}

// ===== ログイン後に元のページへ戻る =====
// このサイトの中のページだけを許可する（外部サイトへ飛ばされないように）
function safeNext(v) {
  return /^(index|diary|events|profile|share|earth|guide)\.html(\?[A-Za-z0-9_=&%\-]*)?$/.test(v || '') ? v : '';
}
function currentPage() { return (location.pathname.split('/').pop() || 'index.html') + location.search; }
function loginUrl(next) {
  const n = safeNext(next);
  return 'index.html?login=1' + (n ? '&next=' + encodeURIComponent(n) : '');
}

// ===== 日付フォーマット =====
function formatDate(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  const days = ['日','月','火','水','木','金','土'];
  return `${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日（${days[d.getDay()]}）`;
}

function formatDateTime(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  const days = ['日','月','火','水','木','金','土'];
  const hh = String(d.getHours()).padStart(2,'0');
  const mm = String(d.getMinutes()).padStart(2,'0');
  return `${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日（${days[d.getDay()]}）${hh}:${mm}`;
}

// 世代ラベル生成
function birthYearToGeneration(birthYear) {
  if (!birthYear || birthYear < 1900) return '';
  const age = new Date().getFullYear() - birthYear;
  const ageGroup = Math.floor(age / 10) * 10;
  return `${ageGroup}代`;
}

// 世代オプション
const GENERATION_OPTIONS = [
  { label: '全世代', value: '' },
  { label: '10代',  value: '2010' },
  { label: '20代',  value: '2000' },
  { label: '30代',  value: '1990' },
  { label: '40代',  value: '1980' },
  { label: '50代',  value: '1970' },
  { label: '60代',  value: '1960' },
  { label: '70代',  value: '1950' },
  { label: '80代以上', value: '1940' },
];

// ===== ローディング・トースト =====
function showLoading(el, msg = '読み込んでいます...') {
  if (el) el.innerHTML = `<div class="loading-msg"><span class="loading-spinner"></span>${msg}</div>`;
}

function showToast(msg, type = 'success') {
  document.querySelectorAll('.toast').forEach(x => x.remove()); // 前のお知らせと重ならないように
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3200);
}

// ===== ナビゲーション更新 =====
function updateNav() {
  const navLogin  = document.getElementById('nav-login');
  const navUser   = document.getElementById('nav-user');
  const navNick   = document.getElementById('nav-nickname');
  const navAdmin  = document.getElementById('nav-admin');
  if (!navLogin) return;
  if (Auth.isLoggedIn()) {
    navLogin.style.display  = 'none';
    navUser.style.display   = 'flex';
    if (navNick) navNick.textContent = Auth.getNickname() + ' さん';
    if (navAdmin) navAdmin.style.display = Auth.isAdmin() ? 'inline-block' : 'none';
    // スマホ下のメニュー：ログイン中は「ログイン」を「公開管理」に替える
    const last = document.getElementById('bottom-last');
    if (last) { last.href = 'share.html'; last.removeAttribute('onclick'); last.innerHTML = '<span class="icon">🔐</span>公開管理'; }
  } else {
    navLogin.style.display  = 'flex';
    navUser.style.display   = 'none';
  }
}

async function handleLogout() {
  if (Auth.getToken()) {
    await Auth.post({ action: 'logout', token: Auth.getToken() }).catch(() => {});
  }
  Auth.clearSession();
  window.location.href = 'index.html';
}

// ===== パスワード表示／非表示切替（v3新規） =====
function togglePasswordVisibility(inputId, btnEl) {
  const input = document.getElementById(inputId);
  if (!input) return;
  if (input.type === 'password') {
    input.type = 'text';
    btnEl.textContent = '🙈';
    btnEl.setAttribute('aria-label', 'パスワードを隠す');
  } else {
    input.type = 'password';
    btnEl.textContent = '👁️';
    btnEl.setAttribute('aria-label', 'パスワードを表示する');
  }
}

// ===== 強制パスワード変更チェック（v3新規） =====
// ログイン直後、仮パスワードのままなら profile.html へ誘導する
function enforcePasswordChangeIfNeeded() {
  if (Auth.isLoggedIn() && Auth.mustChangePassword() && !location.pathname.endsWith('profile.html')) {
    const next = safeNext(new URLSearchParams(location.search).get('next')) || safeNext(currentPage());
    location.href = 'profile.html?forceChange=1' + (next && !next.startsWith('index') ? '&next=' + encodeURIComponent(next) : '');
  }
}

// HTMLエスケープ（共通）
function escHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// onclick="fn('...')" のようにJS文字列リテラル＋HTML属性の両方の文脈に
// 値を埋め込む際に使う安全なエスケープ（diaryId等、サーバー由来の値に必ず使用する）
function escJsAttr(str) {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
