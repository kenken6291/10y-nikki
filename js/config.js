// ============================================================
// 10年日記 v4 設定ファイル
// ============================================================
// ★ GASをデプロイしたURL（/exec で終わるもの）をここに設定します
//   「デプロイを管理」→ 編集 → 新しいバージョン で更新した場合、URLは変わりません
const GAS_URL = 'https://script.google.com/macros/s/AKfycbyYqcZEW76V7JyHqoF8NdZh_7prmEMu0mZjwgYpa4SeCAIbOQd7sP38W639VXKM0oEJmg/exec';

// ★ 画面側のバージョン（GAS側の GAS_VERSION と揃える）
const APP_VERSION = '4.0.0';
const APP_VERSION_DATE = '2026-12-31';
const APP_VERSION_NOTE = '指定会員への公開・公開管理・LINE共有・写真からの登録・読み上げ・Gemini Helium対応';

// ============================================================
// AI（Gemini）の設定：モードと思考レベル
//   class="ai-picker" の要素に選択欄を表示する。選んだ内容はこの端末に保存し、全画面で共通
// ============================================================
const AI_MODES = [
  { value: 'auto',   label: '自動モード', desc: 'ユーザーのニーズに適応' },
  { value: 'helium', label: 'ヘリウム', desc: '日々の暮らしをサポート（New）' }
];
const AI_LEVELS = [
  { value: 'low',    label: '低',   desc: '高速かつ効率的' },
  { value: 'medium', label: '標準', desc: 'バランスを取って詳しく' },
  { value: 'high',   label: '高',   desc: '徹底的に詳しく' }
];
const AiModel = {
  KEY: 'tenyNikki_ai_v4',
  get() {
    let v = {};
    try { v = JSON.parse(localStorage.getItem(this.KEY) || '{}') || {}; } catch (e) { /* 無視 */ }
    return {
      mode:  AI_MODES.some(o => o.value === v.mode)   ? v.mode  : 'helium',
      level: AI_LEVELS.some(o => o.value === v.level) ? v.level : 'low'
    };
  },
  set(change) {
    const v = Object.assign(this.get(), change);
    try { localStorage.setItem(this.KEY, JSON.stringify(v)); } catch (e) { /* 無視 */ }
    this.render();
  },
  render() {
    const v = this.get();
    document.querySelectorAll('.ai-picker').forEach(el => {
      const auto = v.mode === 'auto';
      const opts = (list, cur) => list.map(o =>
        `<option value="${o.value}"${o.value === cur ? ' selected' : ''}>${o.label} — ${o.desc}</option>`).join('');
      el.innerHTML = `
        <label class="ai-field"><span>✨ AIモード</span>
          <select onchange="AiModel.set({mode:this.value})">${opts(AI_MODES, v.mode)}</select></label>
        <label class="ai-field"><span>🧠 思考レベル</span>
          <select onchange="AiModel.set({level:this.value})"${auto ? ' disabled' : ''}>
            ${auto ? '<option>内容に合わせて自動</option>' : opts(AI_LEVELS, v.level)}</select></label>`;
    });
  },
  // 予備のモデルで処理されたときの案内文
  fallbackNote(res) {
    return res && res.info && res.info.fallback ? '混み合っていたため、予備のAI（' + res.info.model + '）で処理しました' : '';
  }
};
document.addEventListener('DOMContentLoaded', () => AiModel.render());

// ============================================================
// バージョン表示
//   ・全ページの右下に小さく表示（押すと詳細）
//   ・ログイン画面では class="version-line" の場所に表示
//   ・画面とGASのバージョンが違うときは赤で知らせる
// ============================================================
const VersionInfo = {
  gas: null,
  async init() {
    const el = document.createElement('button');
    el.type = 'button';
    el.id = 'version-badge';
    el.addEventListener('click', () => this.showDetail());
    document.body.appendChild(el);
    this.paint();
    try {
      const url = new URL(GAS_URL);
      url.searchParams.append('action', 'getVersion');
      url.searchParams.append('_ts', Date.now());
      const res = await fetch(url.toString()).then(r => r.json());
      this.gas = (res && res.version) ? res : { version: '', error: '旧バージョン' };
    } catch (e) {
      this.gas = { version: '', error: '接続できません' };
    }
    this.paint();
  },
  text() {
    return '画面 v' + APP_VERSION + ' ／ GAS ' + (!this.gas ? '確認中…' : this.gas.version ? 'v' + this.gas.version : this.gas.error);
  },
  paint() {
    const bad = !!this.gas && this.gas.version !== APP_VERSION;
    document.querySelectorAll('#version-badge, .version-line').forEach(el => {
      el.textContent = this.text();
      el.classList.toggle('mismatch', bad);
    });
  },
  showDetail() {
    const g = this.gas || {};
    alert([
      '【画面】 v' + APP_VERSION + '（' + APP_VERSION_DATE + '）', '　' + APP_VERSION_NOTE,
      '【GAS】 ' + (g.version ? 'v' + g.version + '（' + (g.date || '') + '）' : (g.error || '確認中')),
      g.note ? '　' + g.note : '', '',
      g.version === APP_VERSION ? '✅ 画面とGASのバージョンは一致しています'
        : '⚠️ 一致していません。\n・GAS：デプロイを管理 → 編集 → 新しいバージョン → デプロイ\n・画面：GitHubへ反映後、強制再読み込み（Ctrl+Shift+R）'
    ].join('\n'));
  }
};
document.addEventListener('DOMContentLoaded', () => VersionInfo.init());
