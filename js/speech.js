// ===== 読み上げ（Gemini TTS。使えないときはブラウザの声） =====
const Speaker = {
  playing: null, // { btn, stop }
  audio: null,

  // 日記の読み上げボタン。未ログインの人にはブラウザの声で読む
  diary(btn, diaryId, plainText) {
    if (this.toggleOff_(btn)) return;
    if (!Auth.isLoggedIn()) return this.run_(btn, null, plainText);
    return this.run_(btn, part => ({ action: 'speakDiary', token: Auth.getToken(), diaryId, part }), plainText);
  },
  // 文章の読み上げボタン
  text(btn, text) {
    if (this.toggleOff_(btn)) return;
    if (!String(text || '').trim()) { showToast('読み上げる文章がありません', 'error'); return; }
    return this.run_(btn, part => ({ action: 'speakText', token: Auth.getToken(), text, part }), text);
  },
  toggleOff_(btn) {
    const same = this.playing && this.playing.btn === btn;
    this.stop();
    return same;
  },
  stop() {
    const p = this.playing;
    if (!p) return;
    this.playing = null;
    p.cancelled = true;
    if (this.audio) { this.audio.pause(); this.audio.onended = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (p.wakeUp) p.wakeUp();
    this.label_(p.btn, false);
  },
  label_(btn, on, text) {
    if (!btn) return;
    btn.dataset.label = btn.dataset.label || btn.textContent.trim();
    btn.textContent = on ? (text || '⏹️ 止める') : btn.dataset.label;
    btn.classList.toggle('speaking', on);
  },

  async run_(btn, makeRequest, plainText) {
    const me = this.playing = { btn, cancelled: false };
    // iPhoneでは、ボタンを押した瞬間に一度再生しておかないと後から音を出せない
    this.audio = this.audio || new Audio();
    this.audio.src = SILENT_WAV;
    this.audio.play().catch(() => {});
    try {
      if (!makeRequest) { await this.browserVoice_(me, plainText); return; }
      this.label_(btn, true, '⏳ 声を準備中…（押すと中止）');
      const get = part => Auth.postLong(makeRequest(part)).catch(e => ({ success: false, error: e.message }));
      let next = get(0), parts = 1;
      for (let i = 0; i < parts; i++) {
        const res = await next;
        if (me.cancelled) return;
        parts = res.parts || parts;
        next = i + 1 < parts ? get(i + 1) : null; // 再生中に続きを用意しておく
        this.label_(btn, true);
        if (res.success) await this.playWav_(me, res);
        else if (res.text) await this.browserVoice_(me, res.text);
        else if (i === 0) await this.browserVoice_(me, plainText);
        if (me.cancelled) return;
      }
    } finally {
      if (this.playing === me) { this.playing = null; this.label_(btn, false); }
    }
  },
  playWav_(me, res) {
    return new Promise(resolve => {
      const url = URL.createObjectURL(b64ToBlob_(res.data, res.mimeType));
      const end = () => { URL.revokeObjectURL(url); me.wakeUp = null; resolve(); };
      me.wakeUp = end;
      this.audio.onended = end;
      this.audio.onerror = end;
      this.audio.src = url;
      this.audio.play().catch(() => { if (!me.cancelled) showToast('音を再生できませんでした。もう一度押してください', 'error'); end(); });
    });
  },
  browserVoice_(me, text) {
    return new Promise(resolve => {
      if (!window.speechSynthesis) { showToast('この端末では読み上げが使えません', 'error'); resolve(); return; }
      this.label_(me.btn, true);
      // 長い文章は途中で止まるブラウザがあるため、文ごとに分ける
      const units = cleanForSpeech_(text).match(/[^。！？!?\n]+[。！？!?\n]*/g) || [];
      me.wakeUp = resolve;
      const ja = speechSynthesis.getVoices().find(v => /^ja/i.test(v.lang));
      const say = i => {
        if (me.cancelled || i >= units.length) { me.wakeUp = null; resolve(); return; }
        const u = new SpeechSynthesisUtterance(units[i]);
        u.lang = 'ja-JP'; u.rate = 0.95;
        if (ja) u.voice = ja;
        u.onend = () => say(i + 1);
        u.onerror = () => say(i + 1);
        speechSynthesis.speak(u);
      };
      say(0);
    });
  }
};
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
function cleanForSpeech_(t) {
  return String(t || '').replace(/https?:\/\/[^\s<>"'（）「」、。]+/g, '')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]/gu, '').replace(/[<>*_`#|~]/g, ' ').trim();
}
function b64ToBlob_(b64, type) {
  const bin = atob(b64), a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new Blob([a], { type });
}
window.addEventListener('pagehide', () => Speaker.stop());
