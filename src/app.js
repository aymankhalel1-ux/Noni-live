'use strict';
const P = window.LiveProtocol;
const $ = (id) => document.getElementById(id);
const els = {
  status: $('status'), level: $('level'), talk: $('talkBtn'), chat: $('chat'),
  input: $('textInput'), settings: $('settings'), apiKey: $('apiKey'),
  keyStatus: $('keyStatus'), testResult: $('testResult'), model: $('model'),
  voice: $('voice'), language: $('language'), mic: $('mic'), micResult: $('micResult')
};

let cfg = { model: P.MODELS[0], voice: 'Aoede', language: 'ar', micId: '' };
let ws = null, wsReady = false, talking = false;
let micStream = null, audioCtx = null, captureNode = null, playCtx = null;
let playHead = 0, playSources = [];
let modelTryIndex = 0, pendingText = null;
let curUserBubble = null, curNoniBubble = null;

function setStatus(t) { els.status.textContent = t; }
function bubble(kind, text) {
  const d = document.createElement('div');
  d.className = 'bubble ' + kind;
  d.textContent = text;
  els.chat.appendChild(d);
  els.chat.scrollTop = els.chat.scrollHeight;
  requestAnimationFrame(() => { els.chat.scrollTop = els.chat.scrollHeight; });
  return d;
}
function appendBubble(kind, delta) {
  let cur = kind === 'me' ? curUserBubble : curNoniBubble;
  if (!cur) { cur = bubble(kind, ''); if (kind === 'me') curUserBubble = cur; else curNoniBubble = cur; }
  cur.textContent += delta;
  els.chat.scrollTop = els.chat.scrollHeight;
}
function endTurn() { curUserBubble = null; curNoniBubble = null; }

/* ---------- الإعدادات ---------- */
async function loadSettings() {
  P.MODELS.forEach((m) => els.model.add(new Option(m, m)));
  P.VOICES.forEach((v) => els.voice.add(new Option(v, v)));
  const s = await window.noni.getSettings();
  cfg = { ...cfg, ...s };
  els.model.value = cfg.model; els.voice.value = cfg.voice; els.language.value = cfg.language;
  els.keyStatus.textContent = s.hasKey
    ? 'المفتاح محفوظ مشفر على جهازك ✅'
    : 'لسه مفيش مفتاح — حط مفتاح Gemini المجاني عشان الدردشة تشتغل';
  if (!s.secureStorage) els.keyStatus.textContent += ' (تنبيه: التخزين الآمن غير متاح على الجهاز ده)';
  await listMics();
  if (!s.hasKey) { els.settings.hidden = false; setStatus('حط مفتاح Gemini مرة واحدة من الإعدادات'); }
}
async function listMics() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    els.mic.innerHTML = '';
    els.mic.add(new Option('الميكروفون الافتراضي', ''));
    devs.filter((d) => d.kind === 'audioinput').forEach((d, i) =>
      els.mic.add(new Option(d.label || ('ميكروفون ' + (i + 1)), d.deviceId)));
    if (cfg.micId) els.mic.value = cfg.micId;
  } catch {}
}

/* ---------- الاتصال بـ Gemini Live ---------- */
async function connect() {
  const key = await window.noni.getKey();
  if (!key) { els.settings.hidden = false; setStatus('محتاجة مفتاح Gemini الأول'); return false; }
  if (ws && wsReady) return true;
  modelTryIndex = Math.max(0, P.MODELS.indexOf(cfg.model));
  return connectWithModel(key);
}
function connectWithModel(key) {
  return new Promise((resolve) => {
    const model = P.MODELS[modelTryIndex] || cfg.model;
    setStatus('بوصل بـ ' + model + '…');
    ws = new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(key));
    ws.binaryType = 'arraybuffer';
    let settled = false;
    const fail = () => {
      if (settled) return; settled = true; wsReady = false;
      if (modelTryIndex + 1 < P.MODELS.length) {
        modelTryIndex++;
        bubble('sys', 'الموديل ' + model + ' مش متاح، بجرب ' + P.MODELS[modelTryIndex]);
        connectWithModel(key).then(resolve);
      } else {
        setStatus('الاتصال فشل — اتأكد من المفتاح والإنترنت، أو جرب بعد شوية');
        bubble('sys', 'كل موديلات Live المتاحة فشلت دلوقتي. ممكن يكون الحد المجاني خلص أو ازدحام مؤقت.');
        resolve(false);
      }
    };
    ws.onopen = () => ws.send(JSON.stringify(P.buildSetup({ model, voice: cfg.voice, language: cfg.language })));
    ws.onerror = fail;
    ws.onclose = () => { if (!wsReady) fail(); else { wsReady = false; stopTalking(false); setStatus('الاتصال قفل'); } };
    ws.onmessage = async (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); }
      catch { return; }
      if (msg.setupComplete) {
        wsReady = true; settled = true;
        setStatus(talking ? 'بيسمعك دلوقتي، اتكلم' : 'متصلة — اكتب أو دوس ابدأ الكلام');
        if (pendingText) { sendTextNow(pendingText); pendingText = null; }
        resolve(true);
        return;
      }
      const sc = msg.serverContent;
      if (!sc) return;
      if (sc.interrupted) stopPlayback();
      if (sc.inputTranscription && sc.inputTranscription.text) appendBubble('me', sc.inputTranscription.text);
      if (sc.outputTranscription && sc.outputTranscription.text) appendBubble('noni', sc.outputTranscription.text);
      const parts = (sc.modelTurn && sc.modelTurn.parts) || [];
      for (const part of parts) {
        if (part.inlineData && part.inlineData.data) playPcm24k(part.inlineData.data);
        if (part.text) appendBubble('noni', part.text);
      }
      if (sc.turnComplete) endTurn();
    };
  });
}
function sendTextNow(text) {
  bubble('me', text);
  curNoniBubble = null;
  ws.send(JSON.stringify(P.buildTextTurn(text)));
}

/* ---------- الصوت: التقاط 16kHz وتشغيل 24kHz ---------- */
async function startMic() {
  const constraints = { audio: { echoCancellation: true, noiseSuppression: true,
    ...(cfg.micId ? { deviceId: { exact: cfg.micId } } : {}) } };
  micStream = await navigator.mediaDevices.getUserMedia(constraints);
  audioCtx = new AudioContext();
  const src = audioCtx.createMediaStreamSource(micStream);
  const workletCode = `class Cap extends AudioWorkletProcessor{process(i){const c=i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('cap',Cap)`;
  await audioCtx.audioWorklet.addModule(URL.createObjectURL(new Blob([workletCode], { type: 'text/javascript' })));
  captureNode = new AudioWorkletNode(audioCtx, 'cap');
  let buf = [];
  captureNode.port.onmessage = (e) => {
    const samples = e.data;
    els.level.style.width = Math.round(P.levelOf(samples) * 100) + '%';
    buf.push(samples);
    const total = buf.reduce((a, b) => a + b.length, 0);
    if (total >= audioCtx.sampleRate / 10) { /* قطع 100ms */
      const merged = new Float32Array(total);
      let off = 0; for (const b of buf) { merged.set(b, off); off += b.length; }
      buf = [];
      if (talking && ws && wsReady) {
        const pcm = P.floatToPcm16(P.downsample(merged, audioCtx.sampleRate, 16000));
        ws.send(JSON.stringify(P.buildAudioChunk(P.bytesToBase64(new Uint8Array(pcm.buffer)))));
      }
    }
  };
  src.connect(captureNode);
}
function stopMic() {
  if (captureNode) captureNode.disconnect();
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  if (audioCtx) audioCtx.close();
  captureNode = micStream = audioCtx = null;
  els.level.style.width = '0';
}
function playPcm24k(b64) {
  if (!playCtx) playCtx = new AudioContext({ sampleRate: 24000 });
  const bytes = P.base64ToBytes(b64);
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const float = P.pcm16ToFloat(int16);
  const buffer = playCtx.createBuffer(1, float.length, 24000);
  buffer.copyToChannel(float, 0);
  const src = playCtx.createBufferSource();
  src.buffer = buffer; src.connect(playCtx.destination);
  const now = playCtx.currentTime;
  if (playHead < now) playHead = now + 0.03;
  src.start(playHead);
  playHead += buffer.duration;
  playSources.push(src);
  document.body.classList.add('speaking');
  src.onended = () => {
    playSources = playSources.filter((s) => s !== src);
    if (!playSources.length) document.body.classList.remove('speaking');
  };
}
function stopPlayback() {
  playSources.forEach((s) => { try { s.stop(); } catch {} });
  playSources = []; playHead = 0;
  document.body.classList.remove('speaking');
}

/* ---------- التحكم ---------- */
async function startTalking() {
  if (!(await connect())) return;
  try { await startMic(); }
  catch { setStatus('مش قادرة أوصل للميكروفون — اختبره من الإعدادات'); return; }
  talking = true;
  els.talk.textContent = 'وقف الكلام';
  els.talk.classList.add('on');
  document.body.classList.add('listening');
  setStatus('بيسمعك دلوقتي، اتكلم');
  listMics();
}
function stopTalking(announce = true) {
  talking = false;
  stopMic(); stopPlayback();
  els.talk.textContent = 'ابدأ الكلام';
  els.talk.classList.remove('on');
  document.body.classList.remove('listening');
  if (announce) setStatus('وقفت — اكتب أو دوس ابدأ الكلام');
}
els.talk.onclick = () => (talking ? stopTalking() : startTalking());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && talking) stopTalking(); });

$('inputRow').onsubmit = async (e) => {
  e.preventDefault();
  const text = els.input.value.trim();
  if (!text) return;
  els.input.value = '';
  if (ws && wsReady) sendTextNow(text);
  else { pendingText = text; if (!(await connect())) pendingText = null; }
};

/* ---------- أزرار الإعدادات ---------- */
$('settingsBtn').onclick = () => { els.settings.hidden = false; listMics(); };
$('closeSettingsBtn').onclick = () => { els.settings.hidden = true; };
$('saveBtn').onclick = async () => {
  cfg = { ...cfg, model: els.model.value, voice: els.voice.value, language: els.language.value, micId: els.mic.value };
  const res = await window.noni.saveSettings({ ...cfg, apiKey: els.apiKey.value.trim() || undefined });
  els.apiKey.value = '';
  if (!res.ok) { els.keyStatus.textContent = 'التخزين الآمن غير متاح، المفتاح ما اتحفظش'; return; }
  els.keyStatus.textContent = res.hasKey ? 'المفتاح محفوظ مشفر على جهازك ✅' : 'لسه مفيش مفتاح';
  if (ws) { ws.close(); ws = null; wsReady = false; }
  els.settings.hidden = true;
  setStatus('اتحفظت الإعدادات — دوس ابدأ الكلام أو اكتب');
};
$('clearKeyBtn').onclick = async () => {
  await window.noni.clearKey();
  els.keyStatus.textContent = 'المفتاح اتمسح';
};
$('testBtn').onclick = async () => {
  els.testResult.textContent = 'بختبر…';
  if (els.apiKey.value.trim()) {
    await window.noni.saveSettings({ apiKey: els.apiKey.value.trim() });
    els.apiKey.value = '';
  }
  const r = await window.noni.testProvider();
  els.testResult.textContent = r.ok
    ? 'الاتصال شغال ✅ موديلات Live المتاحة لمفتاحك: ' + (r.liveModels.join('، ') || 'مش ظاهرة')
    : 'فشل الاختبار: ' + (r.error === 'no-key' ? 'مفيش مفتاح محفوظ' : r.error);
};
$('micTestBtn').onclick = async () => {
  els.micResult.textContent = 'اتكلم دلوقتي…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: cfg.micId || els.mic.value ? { deviceId: { exact: els.mic.value || cfg.micId } } : true
    });
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser(); analyser.fftSize = 2048;
    src.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    let peak = 0;
    const t0 = Date.now();
    const tick = () => {
      analyser.getFloatTimeDomainData(data);
      peak = Math.max(peak, P.levelOf(data));
      els.level.style.width = Math.round(P.levelOf(data) * 100) + '%';
      if (Date.now() - t0 < 3000) requestAnimationFrame(tick);
      else {
        stream.getTracks().forEach((t) => t.stop()); ctx.close();
        els.level.style.width = '0';
        els.micResult.textContent = peak < 0.02 ? '🔴 الميك صامت — اتأكد إنه مش مكتوم ومسموح له'
          : peak < 0.15 ? '🟡 الصوت ضعيف — قرّب من الميك أو علّي مستواه من ويندوز'
          : '🟢 الميك شغال والصوت واضح';
        listMics();
      }
    };
    tick();
  } catch { els.micResult.textContent = '🔴 مش قادرة أوصل للميكروفون'; }
};

bubble('sys', 'أهلاً بيك في نوني لايف 💛 دردشة صوتية فورية، من غير تنفيذ أوامر.');
loadSettings();
