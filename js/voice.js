// ===== 音声入力（全画面共通） =====
// ・言葉の間が空いてブラウザが聞き取りを止めても、本人が「停止」を押すまで自動で聞き続ける
// ・止まる直前の未確定の言葉も捨てずに残す
// ・Androidでは、同じ言葉が二重に入る癖を避けるため、短く区切って自動でつなぐ
class VoiceInput {
  // onText(全文) … 聞き取った文章が変わるたび / onState('listening'|'waiting'|'stopped', 理由)
  constructor({ onText, onState }) {
    this.onText = onText || (() => {});
    this.onState = onState || (() => {});
    this.active = false;
    this.done = '';     // 確定して積み上げた文章
    this.current = '';  // いまの区切りの文章（未確定を含む）
  }
  static supported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }
  get text() { return joinSpeech_(this.done, this.current); }

  start() {
    if (this.active) return;
    if (!VoiceInput.supported()) { this.onState('stopped', 'unsupported'); return; }
    if (VoiceInput.running) VoiceInput.running.stop(); // 同時に2つは使えない
    VoiceInput.running = this;
    this.active = true;
    this.done = ''; this.current = '';
    this.fails = 0;
    this.lockScreen_();
    this.listen_();
  }
  listen_() {
    if (!this.active) return;
    const rec = new (window.SpeechRecognition || window.webkitSpeechRecognition)();
    this.rec = rec;
    rec.lang = 'ja-JP';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.continuous = !/Android/i.test(navigator.userAgent);
    const startedAt = Date.now();
    rec.onstart = () => this.onState('listening');
    rec.onresult = e => {
      if (this.rec !== rec) return;
      let t = '';
      for (let i = 0; i < e.results.length; i++) t = joinSpeech_(t, e.results[i][0].transcript);
      this.current = t;
      this.fails = 0;
      this.onText(this.text);
    };
    rec.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') this.finish_(e.error);
      else if (e.error === 'network') this.fails++;
      // no-speech（無音）・aborted は止めずに onend で聞き直す
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.commit_();
      if (!this.active) return;
      if (Date.now() - startedAt < 400) this.fails++;
      if (this.fails > 12) { this.finish_('network'); return; }
      this.onState('waiting');
      this.timer = setTimeout(() => this.listen_(), this.fails ? Math.min(3000, 300 * this.fails) : 120);
    };
    try { rec.start(); }
    catch (e) { this.fails++; this.timer = setTimeout(() => this.listen_(), 500); }
  }
  commit_() { this.done = this.text; this.current = ''; }
  finish_(reason) {
    if (!this.active) return;
    this.active = false;
    clearTimeout(this.timer);
    this.commit_();
    if (VoiceInput.running === this) VoiceInput.running = null;
    if (this.wake) { this.wake.release().catch(() => {}); this.wake = null; }
    this.onState('stopped', reason);
  }
  // 停止。最後の言葉の確定を少し待ってから全文を返す
  stop() {
    if (!this.active) return Promise.resolve(this.text);
    const rec = this.rec;
    return new Promise(resolve => {
      let ended = false;
      const end = () => { if (ended) return; ended = true; if (this.rec === rec) this.rec = null; this.finish_('user'); resolve(this.text); };
      clearTimeout(this.timer);
      if (!rec) { end(); return; }
      rec.onend = end;
      setTimeout(end, 1500);
      try { rec.stop(); } catch (e) { end(); }
    });
  }
  // 長く話しても画面が消えて止まらないようにする（対応している端末のみ）
  async lockScreen_() {
    try { if (navigator.wakeLock) { this.wake = await navigator.wakeLock.request('screen'); if (!this.active) this.finishWake_(); } } catch (e) { /* 無視 */ }
  }
  finishWake_() { if (this.wake) { this.wake.release().catch(() => {}); this.wake = null; } }

  static message(reason) {
    return {
      unsupported: 'このブラウザは音声入力に対応していません。ChromeかSafariでお試しください（LINEの中で開いている場合は「ブラウザで開く」を選んでください）',
      'not-allowed': 'マイクの使用が許可されていません。ブラウザの設定でこのサイトのマイクを許可してください',
      'service-not-allowed': 'この端末では音声認識が使えません。端末の設定で音声入力を有効にしてください',
      'audio-capture': 'マイクが見つかりません',
      network: '音声認識に接続できないため停止しました。ここまでの内容は残っています'
    }[reason] || '';
  }
}
function joinSpeech_(a, b) {
  const x = String(a || ''), y = String(b || '').trim();
  if (!x || !y) return x || y;
  return /[A-Za-z0-9]$/.test(x) && /^[A-Za-z0-9]/.test(y) ? x + ' ' + y : x + y;
}

// 入力欄の横の🎤ボタン：話した内容をその欄の続きに書き込む
//   <button type="button" class="mic-btn" onclick="toggleDictation(this,'入力欄のid')">🎤 話して入力</button>
function toggleDictation(btn, fieldId) {
  const field = document.getElementById(fieldId);
  if (btn._voice && btn._voice.active) { btn._voice.stop(); return; }
  btn.dataset.label = btn.dataset.label || btn.textContent;
  const base = field.value;
  const v = btn._voice = new VoiceInput({
    onText: t => { field.value = base + (base && !base.endsWith('\n') ? '\n' : '') + t; field.scrollTop = field.scrollHeight; },
    onState: (s, reason) => {
      const on = s !== 'stopped';
      btn.classList.toggle('recording', on);
      btn.textContent = on ? '⏹️ 聞いています（押すと終了）' : btn.dataset.label;
      if (!on) { field.dispatchEvent(new Event('change')); if (VoiceInput.message(reason)) showToast(VoiceInput.message(reason), 'error'); }
    }
  });
  v.start();
}
