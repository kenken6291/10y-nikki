// ===== 思い出の空の旅（earth.html）：Google Earth Studio 用の準備 =====
const Earth = {
  picked: new Set(), title: '', stops: [], wavUrl: '',

  async init() {
    updateNav();
    enforcePasswordChangeIfNeeded();
    const on = Auth.isLoggedIn();
    document.getElementById('need-login').style.display = on ? 'none' : 'block';
    document.getElementById('earth-main').style.display = on ? 'block' : 'none';
    if (!on) return;
    showLoading(document.getElementById('ea-diaries'), '日記を読み込んでいます...');
    await ensureMyDiaries();
    this.renderDiaries();
  },
  renderDiaries() {
    const w = document.getElementById('ea-search').value.trim().toLowerCase();
    const hit = allMyDiaries.filter(d => this.picked.has(d.diaryId) || !w || (d.title + d.content + d.tags).toLowerCase().includes(w));
    hit.sort((a, b) => this.picked.has(b.diaryId) - this.picked.has(a.diaryId));
    document.getElementById('ea-diaries').innerHTML = hit.slice(0, 40).map(d => `
      <label><input type="checkbox" ${this.picked.has(d.diaryId) ? 'checked' : ''} onchange="Earth.pick('${escJsAttr(d.diaryId)}', this)">
        <span>${escHtml(d.title)}<small>${formatDate(d.createdAt)}</small></span></label>`).join('')
      || '<p class="empty-msg-sm">日記がありません。</p>';
  },
  pick(id, box) {
    if (box.checked && this.picked.size >= 20) { box.checked = false; showToast('日記は20件まで選べます', 'error'); return; }
    box.checked ? this.picked.add(id) : this.picked.delete(id);
  },

  async plan() {
    if (VoiceInput.running) await VoiceInput.running.stop();
    const places = document.getElementById('ea-places').value.split('\n').map(x => x.trim()).filter(Boolean);
    if (places.length > 10) { showToast('場所は10か所までです', 'error'); return; }
    if (!places.length && !this.picked.size) { showToast('場所の名前を入れるか、日記を選んでください', 'error'); return; }
    if (this.stops.length && !confirm('いまの構成を作り直しますか？')) return;
    const btn = document.getElementById('ea-plan');
    const box = document.getElementById('ea-result');
    btn.disabled = true;
    showLoading(box, '構成とナレーションを考えています...');
    try {
      const res = await Auth.postLong({ action: 'planFlight', token: Auth.getToken(), places, diaryIds: Array.from(this.picked),
        theme: document.getElementById('ea-theme').value.trim(), ai: AiModel.get() });
      if (!res.success) throw new Error(res.error);
      this.title = res.title;
      this.stops = res.stops;
      const note = AiModel.fallbackNote(res);
      if (note) showToast(note);
      this.render();
      box.scrollIntoView({ behavior: 'smooth' });
    } catch (e) {
      box.innerHTML = '';
      this.stops = [];
      showToast(e.message === 'Timeout' ? '時間切れになりました。もう一度お試しください' : e.message, 'error');
    }
    btn.disabled = false;
  },

  render() {
    const noPos = this.stops.filter(s => !validPos_(s)).length;
    document.getElementById('ea-result').innerHTML = `
      <section class="form-card mt-2">
        <h2>2. 確かめて直す</h2>
        <div class="form-group"><label for="ea-title">題名</label>
          <input type="text" id="ea-title" maxlength="50" value="${escHtml(this.title)}" oninput="Earth.title=this.value"></div>
        ${noPos ? `<p class="share-note warn">場所が見つからなかったものが${noPos}か所あります。緯度と経度を入れてください（Googleマップで場所を右クリックすると数字が出ます）。</p>` : ''}
        ${this.stops.map((s, i) => `
          <div class="ea-stop">
            <div class="ea-stop-head"><b>${i + 1}</b>
              <input type="text" value="${escHtml(s.place)}" aria-label="場所の名前" oninput="Earth.set(${i},'place',this.value)">
              <button type="button" class="chip-btn" ${i ? '' : 'disabled'} onclick="Earth.move(${i},-1)" aria-label="前へ">↑</button>
              <button type="button" class="chip-btn" ${i < this.stops.length - 1 ? '' : 'disabled'} onclick="Earth.move(${i},1)" aria-label="後へ">↓</button>
              <button type="button" class="btn-delete-xs" onclick="Earth.remove(${i})">削除</button></div>
            ${s.address ? `<small class="ea-addr">📍 ${escHtml(s.address)}（ちがう場所なら緯度・経度を直してください）</small>` : ''}
            <div class="ea-nums">
              <label>緯度<input type="number" step="any" value="${s.lat ?? ''}" onchange="Earth.set(${i},'lat',this.value===''?null:Number(this.value))"></label>
              <label>経度<input type="number" step="any" value="${s.lng ?? ''}" onchange="Earth.set(${i},'lng',this.value===''?null:Number(this.value))"></label>
              <label>秒数<input type="number" min="3" max="60" value="${s.seconds}" onchange="Earth.set(${i},'seconds',Math.min(60,Math.max(3,Number(this.value)||10)))"></label>
            </div>
            <textarea rows="3" aria-label="ナレーション" oninput="Earth.set(${i},'narration',this.value)">${escHtml(s.narration)}</textarea>
          </div>`).join('')}
      </section>
      <section class="form-card mt-2">
        <h2>3. 書き出す</h2>
        <div class="share-btns">
          <button type="button" class="btn-primary" onclick="Earth.saveKml()">🗺️ 地図データ（KML）</button>
          <button type="button" class="btn-primary" id="ea-voice" onclick="Earth.makeVoice()">🎙️ ナレーション音声を作る</button>
          <button type="button" class="btn-secondary" onclick="copyText(Earth.shotList())">📋 撮影メモをコピー</button>
        </div>
        <div id="ea-audio" role="status"></div>
        <pre class="ea-shot" id="ea-shot"></pre>
      </section>
      <section class="form-card mt-2">
        <h2>4. Google Earth Studio で映像にする</h2>
        <ol class="ea-steps">
          <li><a href="https://earth.google.com/studio/" target="_blank" rel="noopener">Google Earth Studio を開く ↗</a>（パソコンのChrome。はじめての方は利用申請が必要です）</li>
          <li>新しいプロジェクトで「ポイント・トゥ・ポイント」を選び、長さを撮影メモの合計秒数にします。</li>
          <li>「ファイル」→「インポート」で、上の地図データ（KML）を読み込むと、めぐる場所の目印が出ます。</li>
          <li>撮影メモの時刻ごとに、緯度・経度・高度を入れてキーフレームを打ちます。</li>
          <li>「レンダリング」で書き出し、動画編集アプリで上のナレーション音声を重ねます。音声は各場所の時刻に合わせてあります。</li>
        </ol>
        <p class="vis-note">画面に入る「Google Earth」などの表示は、消したり隠したりせずにお使いください（利用条件です）。</p>
      </section>
      <section class="form-card mt-2">
        <h2>5. できた映像を日記に残す</h2>
        <div class="form-group"><label for="ea-video">映像のリンク（YouTube または Googleドライブ）</label>
          <input type="url" id="ea-video" placeholder="https://…">
          <p class="vis-note">家族だけに見せたい映像は、YouTubeなら「限定公開」、Googleドライブなら相手への共有設定をしておいてください。</p></div>
        <button type="button" class="btn-primary" onclick="Earth.toDiary()">📖 日記の下書きにする</button>
      </section>`;
    this.refreshShot();
  },
  set(i, k, v) { this.stops[i][k] = v; if (k === 'lat' || k === 'lng') this.stops[i].address = ''; this.refreshShot(); },
  move(i, d) { const s = this.stops.splice(i, 1)[0]; this.stops.splice(i + d, 0, s); this.render(); },
  remove(i) {
    if (!confirm(`「${this.stops[i].place}」を外しますか？`)) return;
    this.stops.splice(i, 1);
    if (this.stops.length) this.render(); else document.getElementById('ea-result').innerHTML = '';
  },
  refreshShot() { const el = document.getElementById('ea-shot'); if (el) el.textContent = this.shotList(); },

  shotList() {
    let t = 0;
    const total = this.stops.reduce((n, s) => n + s.seconds, 0);
    return `${this.title}（合計 ${total}秒）\n` + this.stops.map((s, i) => {
      const line = `\n${timecode_(t)}  ${i + 1}. ${s.place}\n  緯度 ${s.lat ?? '未設定'}　経度 ${s.lng ?? '未設定'}　高度 800m　チルト 60°\n  語り：${s.narration}`;
      t += s.seconds;
      return line;
    }).join('\n') + `\n\n${timecode_(t)}  おわり`;
  },

  saveKml() {
    const ok = this.stops.filter(validPos_);
    if (ok.length < this.stops.length) { showToast('緯度・経度が入っていない場所があります', 'error'); return; }
    const x = v => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
  <name>${x(this.title)}</name>
  <Style id="route"><LineStyle><color>ff1a89d4</color><width>4</width></LineStyle></Style>
${ok.map((s, i) => `  <Placemark>
    <name>${i + 1}. ${x(s.place)}</name>
    <description>${x(s.narration)}</description>
    <LookAt><longitude>${s.lng}</longitude><latitude>${s.lat}</latitude><altitude>0</altitude><heading>0</heading><tilt>60</tilt><range>1200</range></LookAt>
    <Point><coordinates>${s.lng},${s.lat},0</coordinates></Point>
  </Placemark>`).join('\n')}
${ok.length > 1 ? `  <Placemark>
    <name>道のり</name>
    <styleUrl>#route</styleUrl>
    <LineString><tessellate>1</tessellate><coordinates>${ok.map(s => `${s.lng},${s.lat},0`).join(' ')}</coordinates></LineString>
  </Placemark>\n` : ''}</Document>
</kml>`;
    download_(new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' }), 'sora-no-tabi.kml');
  },

  // 場所ごとに声を作り、それぞれの開始時刻に合わせて1本の音声（WAV）にまとめる
  async makeVoice() {
    const btn = document.getElementById('ea-voice');
    const box = document.getElementById('ea-audio');
    btn.disabled = true;
    try {
      const clips = [];
      let rate = 0;
      for (let i = 0; i < this.stops.length; i++) {
        const text = this.stops[i].narration.trim();
        const pcm = [];
        for (let part = 0, parts = text ? 1 : 0; part < parts; part++) {
          showLoading(box, `ナレーションを録音しています（${i + 1} / ${this.stops.length}）...`);
          const res = await Auth.postLong({ action: 'speakText', token: Auth.getToken(), text, part });
          if (!res.success) throw new Error(res.error);
          parts = res.parts;
          const w = readWav_(res.data);
          if (rate && w.rate !== rate) throw new Error('音声の形式がそろいませんでした。もう一度お試しください');
          rate = w.rate;
          pcm.push(w.pcm);
        }
        clips.push(pcm);
      }
      if (!rate) throw new Error('ナレーションが入っていません');
      let longer = 0;
      const out = [];
      clips.forEach((pcm, i) => {
        const len = pcm.reduce((n, a) => n + a.length, 0);
        const need = Math.ceil(len / 2 / rate + 0.5); // 語りの長さ＋ひと呼吸
        if (need > this.stops[i].seconds) { this.stops[i].seconds = need; longer++; }
        out.push(...pcm, new Uint8Array(this.stops[i].seconds * rate * 2 - len));
      });
      if (longer) this.render(); // 秒数の表示を更新（このとき音声欄も作り直される）
      if (this.wavUrl) URL.revokeObjectURL(this.wavUrl);
      this.wavUrl = URL.createObjectURL(makeWav_(out, rate));
      document.getElementById('ea-audio').innerHTML = `
        <audio controls src="${this.wavUrl}"></audio>
        <a class="btn-secondary" href="${this.wavUrl}" download="sora-no-tabi.wav">⬇️ 音声を保存（WAV）</a>
        ${longer ? `<p class="vis-note">語りが長かった${longer}か所は、秒数をのばしました。撮影メモにも反映しています。</p>` : ''}
        <p class="vis-note">場所・秒数・ナレーションを直したときは、音声を作り直してください。</p>`;
    } catch (e) {
      box.innerHTML = '';
      showToast('音声を作れませんでした：' + e.message, 'error');
    }
    document.getElementById('ea-voice').disabled = false;
  },

  toDiary() {
    const url = document.getElementById('ea-video').value.trim();
    if (url && !/^https:\/\//.test(url)) { showToast('映像のリンクは https:// で始まるものを入れてください', 'error'); return; }
    sessionStorage.setItem('diaryDraft', JSON.stringify({
      title: this.title, tags: '空の旅, 思い出',
      content: (url ? url + '\n\n' : '') + this.stops.map(s => `📍 ${s.place}\n${s.narration}`).join('\n\n') }));
    location.href = 'diary.html';
  }
};
function validPos_(s) { return typeof s.lat === 'number' && typeof s.lng === 'number' && Math.abs(s.lat) <= 90 && Math.abs(s.lng) <= 180; }
function timecode_(t) { return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); }
function download_(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function readWav_(b64) {
  const bin = atob(b64), a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  const v = new DataView(a.buffer);
  let rate = 24000, p = 12;
  while (p + 8 <= a.length) {
    const id = String.fromCharCode(a[p], a[p + 1], a[p + 2], a[p + 3]);
    const size = v.getUint32(p + 4, true);
    if (id === 'fmt ') rate = v.getUint32(p + 12, true);
    if (id === 'data') {
      const end = Math.min(a.length, p + 8 + size);
      return { rate, pcm: a.slice(p + 8, end - ((end - p - 8) % 2)) };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error('音声データを読み取れませんでした');
}
function makeWav_(chunks, rate) {
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const h = new DataView(new ArrayBuffer(44));
  const s = (o, t) => { for (let i = 0; i < t.length; i++) h.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); h.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true);
  h.setUint16(32, 2, true); h.setUint16(34, 16, true); s(36, 'data'); h.setUint32(40, n, true);
  return new Blob([h.buffer, ...chunks], { type: 'audio/wav' });
}
document.addEventListener('DOMContentLoaded', () => Earth.init());
