'use strict';
const P = window.LiveProtocol;
const $ = (id) => document.getElementById(id);
const els = {
  status: $('status'), level: $('level'), talk: $('talkBtn'), chat: $('chat'),
  input: $('textInput'), settings: $('settings'), provider: $('provider'),
  apiKey: $('apiKey'), keyStatus: $('keyStatus'), testResult: $('testResult'),
  model: $('model'), manualModel: $('manualModel'),
  claudeKey: $('claudeKey'), claudeKeyStatus: $('claudeKeyStatus'),
  claudeTestResult: $('claudeTestResult'), claudeModel: $('claudeModel'),
  claudeManualModel: $('claudeManualModel'),
  openaiKey: $('openaiKey'), openaiKeyStatus: $('openaiKeyStatus'),
  openaiTestResult: $('openaiTestResult'), openaiModel: $('openaiModel'),
  openaiManualModel: $('openaiManualModel'), openaiBaseUrl: $('openaiBaseUrl'),
  voice: $('voice'), voicePreviewResult: $('voicePreviewResult'), ttsVoice: $('ttsVoice'),
  language: $('language'), mic: $('mic'), micResult: $('micResult')
};

let cfg = {
  provider: 'gemini', model: P.MODELS[0], manualModel: '',
  claudeModel: P.CLAUDE_MODELS[0], claudeManualModel: '',
  openaiModel: '', openaiManualModel: '', openaiBaseUrl: 'https://api.openai.com/v1',
  voice: 'Aoede', ttsVoice: '', language: 'ar', micId: ''
};
let hasKeys = { gemini: false, claude: false, openai: false };
let ws = null, wsReady = false, talking = false;
let micStream = null, audioCtx = null, captureNode = null, captureGain = null, playCtx = null;
let playHead = 0, playSources = [];
let candidates = [], modelTryIndex = 0, pendingText = null;
let curUserBubble = null, curNoniBubble = null;
let history = []; /* تاريخ Claude/OpenAI المكتوب */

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
function fillSelect(sel, values, current) {
  const keep = current || sel.value;
  sel.innerHTML = '';
  [...new Set((values || []).filter(Boolean))].forEach((v) => sel.add(new Option(v, v)));
  if (keep && ![...sel.options].some((o) => o.value === keep)) sel.add(new Option(keep, keep));
  if (keep) sel.value = keep;
}
function keyStatusText(provider) {
  const names = { gemini: 'Gemini', claude: 'Claude', openai: 'OpenAI/الخدمة المتوافقة' };
  return hasKeys[provider]
    ? 'مفتاح ' + names[provider] + ' محفوظ مشفر على جهازك ✅'
    : 'لسه مفيش مفتاح ' + names[provider] + ' محفوظ';
}
function refreshKeyStatuses(secure) {
  els.keyStatus.textContent = keyStatusText('gemini');
  els.claudeKeyStatus.textContent = keyStatusText('claude');
  els.openaiKeyStatus.textContent = keyStatusText('openai');
  if (secure === false) els.keyStatus.textContent += ' (تنبيه: التخزين الآمن غير متاح على الجهاز ده)';
}

/* ---------- الإعدادات ---------- */
async function loadSettings() {
  fillSelect(els.model, P.MODELS, cfg.model);
  fillSelect(els.claudeModel, P.CLAUDE_MODELS, cfg.claudeModel);
  fillSelect(els.openaiModel, [], cfg.openaiModel);
  P.VOICES.forEach((v) => els.voice.add(new Option(v, v)));
  const s = await window.noni.getSettings();
  cfg = { ...cfg, ...s };
  hasKeys = s.hasKeys || { gemini: !!s.hasKey, claude: false, openai: false };
  els.provider.value = cfg.provider || 'gemini';
  fillSelect(els.model, P.MODELS, cfg.model);
  fillSelect(els.claudeModel, P.CLAUDE_MODELS, cfg.claudeModel);
  fillSelect(els.openaiModel, cfg.openaiModel ? [cfg.openaiModel] : [], cfg.openaiModel);
  els.manualModel.value = cfg.manualModel || '';
  els.claudeManualModel.value = cfg.claudeManualModel || '';
  els.openaiManualModel.value = cfg.openaiManualModel || '';
  els.openaiBaseUrl.value = cfg.openaiBaseUrl || 'https://api.openai.com/v1';
  els.voice.value = cfg.voice; els.language.value = cfg.language;
  refreshKeyStatuses(s.secureStorage);
  listTtsVoices();
  await listMics();
  if (!hasKeys.gemini && !hasKeys.claude && !hasKeys.openai) {
    els.settings.hidden = false;
    setStatus('حط مفتاح مرة واحدة من الإعدادات');
  }
}
async function listMics() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    els.mic.innerHTML = '';
    els.mic.add(new Option('الميكروفون الافتراضي', ''));
    devs.filter((d) => d.kind === 'audioinput').forEach((d, i) =>
      els.mic.add(new Option(d.label || ('ميكروفون ' + (i + 1)), d.deviceId)));
    if (cfg.micId && [...els.mic.options].some((o) => o.value === cfg.micId)) els.mic.value = cfg.micId;
    else if (cfg.micId) { cfg.micId = ''; els.mic.value = ''; } /* جهاز قديم مش موجود: نرجع للافتراضي */
  } catch {}
}
function collectSettings() {
  return {
    provider: els.provider.value,
    model: els.model.value, manualModel: els.manualModel.value.trim(),
    claudeModel: els.claudeModel.value, claudeManualModel: els.claudeManualModel.value.trim(),
    openaiModel: els.openaiModel.value, openaiManualModel: els.openaiManualModel.value.trim(),
    openaiBaseUrl: els.openaiBaseUrl.value.trim() || 'https://api.openai.com/v1',
    voice: els.voice.value, ttsVoice: els.ttsVoice.value,
    language: els.language.value, micId: els.mic.value
  };
}
async function saveFromForm() {
  cfg = { ...cfg, ...collectSettings() };
  const apiKeys = {};
  if (els.apiKey.value.trim()) apiKeys.gemini = els.apiKey.value.trim();
  if (els.claudeKey.value.trim()) apiKeys.claude = els.claudeKey.value.trim();
  if (els.openaiKey.value.trim()) apiKeys.openai = els.openaiKey.value.trim();
  const res = await window.noni.saveSettings({ ...cfg, apiKeys });
  els.apiKey.value = ''; els.claudeKey.value = ''; els.openaiKey.value = '';
  if (res.hasKeys) hasKeys = res.hasKeys;
  refreshKeyStatuses();
  return res;
}

/* ---------- الميك: سلسلة بدائل واحدة للاختبار والدردشة ---------- */
async function getMicStream(micId) {
  let lastErr = null;
  for (const constraints of P.micAttempts(micId)) {
    try { return await navigator.mediaDevices.getUserMedia(constraints); }
    catch (err) { lastErr = err; }
  }
  throw lastErr || new Error('getUserMedia failed');
}

/* ---------- الاتصال بـ Gemini Live ---------- */
function geminiCandidates() {
  const first = (cfg.manualModel || '').trim() || cfg.model;
  return [...new Set([first, ...P.MODELS])].filter(Boolean);
}
async function connect() {
  const key = await window.noni.getKey('gemini');
  if (!key) { els.settings.hidden = false; setStatus('محتاجة مفتاح Gemini الأول'); return false; }
  if (ws && wsReady) return true;
  candidates = geminiCandidates();
  modelTryIndex = 0;
  return connectWithModel(key);
}
function connectWithModel(key) {
  return new Promise((resolve) => {
    const model = candidates[modelTryIndex];
    setStatus('بوصل بـ ' + model + '…');
    ws = new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(key));
    ws.binaryType = 'arraybuffer';
    let settled = false;
    const fail = () => {
      if (settled) return; settled = true; wsReady = false;
      if (modelTryIndex + 1 < candidates.length) {
        modelTryIndex++;
        bubble('sys', 'الموديل ' + model + ' مش متاح، بجرب ' + candidates[modelTryIndex]);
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

/* ---------- دردشة Claude / OpenAI المكتوبة + نطق الجهاز ---------- */
function listTtsVoices() {
  if (!('speechSynthesis' in window)) return;
  const voices = speechSynthesis.getVoices();
  const keep = cfg.ttsVoice || els.ttsVoice.value;
  els.ttsVoice.innerHTML = '';
  els.ttsVoice.add(new Option('صوت الجهاز الافتراضي', ''));
  voices.forEach((v) => els.ttsVoice.add(new Option(v.name + ' (' + v.lang + ')', v.voiceURI)));
  if (keep && [...els.ttsVoice.options].some((o) => o.value === keep)) els.ttsVoice.value = keep;
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = listTtsVoices;
function speakDevice(text) {
  if (!('speechSynthesis' in window) || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = cfg.language === 'en' ? 'en-US' : 'ar-EG';
  const voices = speechSynthesis.getVoices();
  const chosen = voices.find((v) => v.voiceURI === (els.ttsVoice.value || cfg.ttsVoice))
    || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(cfg.language === 'en' ? 'en' : 'ar'));
  if (chosen) u.voice = chosen;
  u.onstart = () => document.body.classList.add('speaking');
  u.onend = u.onerror = () => document.body.classList.remove('speaking');
  speechSynthesis.speak(u);
}
async function sendTypedToProvider(text) {
  const provider = cfg.provider;
  const model = provider === 'claude'
    ? (cfg.claudeManualModel || cfg.claudeModel)
    : (cfg.openaiManualModel || cfg.openaiModel);
  bubble('me', text);
  if (!model) {
    bubble('sys', 'اختار موديل أو اكتب اسمه في الإعدادات الأول، واختبر الاتصال عشان القائمة تتعبى.');
    els.settings.hidden = false;
    return;
  }
  history.push({ role: 'user', content: text });
  history = history.slice(-12);
  setStatus('بفكر…');
  const r = await window.noni.sendChat({
    provider, model, baseUrl: cfg.openaiBaseUrl, language: cfg.language, messages: history
  });
  if (!r.ok) {
    history.pop();
    setStatus('الرد فشل');
    bubble('sys', r.error === 'no-key'
      ? 'مفيش مفتاح محفوظ للمزود ده — حطه في الإعدادات'
      : 'فشل الرد: ' + r.error);
    return;
  }
  history.push({ role: 'assistant', content: r.text });
  bubble('noni', r.text);
  setStatus('جاهزة — اكتب تاني');
  speakDevice(r.text);
}

/* ---------- الصوت: التقاط 16kHz وتشغيل 24kHz ---------- */
async function startMic() {
  micStream = await getMicStream(cfg.micId);
  try {
    audioCtx = new AudioContext();
    await audioCtx.resume();
    const src = audioCtx.createMediaStreamSource(micStream);
    let buf = [];
    const process = (samples) => {
      if (!audioCtx) return; /* رسائل متأخرة بعد الإيقاف */
      els.level.style.width = Math.round(P.levelOf(samples) * 100) + '%';
      buf.push(samples.slice ? samples.slice(0) : samples);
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
    try {
      const workletCode = `class Cap extends AudioWorkletProcessor{process(i){const c=i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('cap',Cap)`;
      const url = URL.createObjectURL(new Blob([workletCode], { type: 'text/javascript' }));
      await audioCtx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      captureNode = new AudioWorkletNode(audioCtx, 'cap');
      captureNode.port.onmessage = (e) => process(e.data);
      src.connect(captureNode);
    } catch {
      /* بديل لو الـ Worklet اتمنع: التقاط مباشر من غير Blob */
      captureNode = audioCtx.createScriptProcessor(4096, 1, 1);
      captureGain = audioCtx.createGain();
      captureGain.gain.value = 0;
      captureNode.onaudioprocess = (e) => process(e.inputBuffer.getChannelData(0));
      src.connect(captureNode);
      captureNode.connect(captureGain);
      captureGain.connect(audioCtx.destination);
    }
  } catch (err) {
    stopMic();
    throw err;
  }
}
function stopMic() {
  if (captureNode) { try { captureNode.disconnect(); } catch {} captureNode.onaudioprocess = null; }
  if (captureGain) { try { captureGain.disconnect(); } catch {} }
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  if (audioCtx) audioCtx.close().catch(() => {});
  captureNode = captureGain = micStream = audioCtx = null;
  els.level.style.width = '0';
}
function playPcm24k(b64) {
  if (!playCtx) playCtx = new AudioContext({ sampleRate: 24000 });
  if (playCtx.state === 'suspended') playCtx.resume();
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
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}

/* ---------- التحكم ---------- */
async function startTalking() {
  if (cfg.provider !== 'gemini') {
    setStatus('الصوت الفوري على Gemini Live بس — اكتب هنا أو بدّل المزود من الإعدادات');
    bubble('sys', 'المزود الحالي للدردشة المكتوبة والرد بصوت الجهاز. للدردشة الصوتية الفورية اختار Gemini Live من الإعدادات.');
    return;
  }
  talking = true; /* قبل فتح الميك عشان أول قطع صوت ما تضيعش */
  try { await startMic(); }
  catch (err) {
    talking = false;
    const why = P.micErrorAr(err);
    setStatus(why);
    bubble('sys', why);
    return;
  }
  if (!(await connect())) { stopTalking(false); return; }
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

/* تنضيف كامل قبل الخروج: ميك، تشغيل، اتصال، صوت الجهاز */
function cleanupAll() {
  talking = false;
  stopMic(); stopPlayback();
  if (ws) { try { ws.close(); } catch {} ws = null; wsReady = false; }
  if (playCtx) { playCtx.close().catch(() => {}); playCtx = null; }
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}
async function exitApp() {
  cleanupAll();
  setStatus('بقفل البرنامج…');
  try { await window.noni.quit(); } catch {}
}
$('exitBtn').onclick = exitApp;
$('exitSettingsBtn').onclick = exitApp;
if (window.noni.onCleanup) window.noni.onCleanup(cleanupAll);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && talking) stopTalking(); });

$('inputRow').onsubmit = async (e) => {
  e.preventDefault();
  const text = els.input.value.trim();
  if (!text) return;
  els.input.value = '';
  if (cfg.provider !== 'gemini') { sendTypedToProvider(text); return; }
  if (ws && wsReady) sendTextNow(text);
  else { pendingText = text; if (!(await connect())) pendingText = null; }
};

/* ---------- معاينة الصوت قبل الحفظ ---------- */
async function previewGeminiVoice() {
  const voice = els.voice.value;
  const sample = cfg.language === 'en' || els.language.value === 'en'
    ? 'Hello, I am Noni. This is my voice.'
    : 'أهلاً بيك، أنا نوني. ده صوتي.';
  els.voicePreviewResult.textContent = 'بجهز المعاينة…';
  const key = await window.noni.getKey('gemini');
  if (!key) {
    els.voicePreviewResult.textContent = 'مفيش مفتاح Gemini محفوظ، دي معاينة تقريبية بصوت الجهاز مش صوت ' + voice + ' الحقيقي.';
    speakDevice(sample);
    return;
  }
  if (talking) stopTalking(false);
  const model = (els.manualModel.value.trim() || els.model.value || P.MODELS[0]);
  const pws = new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(key));
  pws.binaryType = 'arraybuffer';
  let done = false;
  const finish = (msg) => {
    if (done) return; done = true;
    els.voicePreviewResult.textContent = msg;
    try { pws.close(); } catch {}
  };
  const timer = setTimeout(() => finish('المعاينة خدت وقت طويل — اتأكد من المفتاح والموديل وجرب تاني.'), 20000);
  pws.onopen = () => pws.send(JSON.stringify(P.buildSetup({ model, voice, language: els.language.value })));
  pws.onerror = () => { clearTimeout(timer); finish('فشلت معاينة الصوت — الموديل أو المفتاح مش متاحين دلوقتي.'); };
  pws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); }
    catch { return; }
    if (msg.setupComplete) {
      pws.send(JSON.stringify(P.buildTextTurn('قول بالظبط من غير أي كلام زيادة: ' + sample)));
      return;
    }
    const sc = msg.serverContent;
    if (!sc) return;
    const parts = (sc.modelTurn && sc.modelTurn.parts) || [];
    for (const part of parts) if (part.inlineData && part.inlineData.data) playPcm24k(part.inlineData.data);
    if (sc.turnComplete) { clearTimeout(timer); finish('دي معاينة صوت ' + voice + ' الحقيقي من Gemini Live ✅'); }
  };
}

/* ---------- أزرار الإعدادات ---------- */
$('settingsBtn').onclick = () => { els.settings.hidden = false; listMics(); listTtsVoices(); };
$('closeSettingsBtn').onclick = () => { els.settings.hidden = true; };
document.querySelectorAll('.linkBtn').forEach((b) => {
  b.onclick = () => window.noni.openLink(b.dataset.url);
});
$('voicePreviewBtn').onclick = previewGeminiVoice;
$('ttsPreviewBtn').onclick = () => {
  cfg = { ...cfg, ...collectSettings() };
  speakDevice(els.language.value === 'en' ? 'Hello, I am Noni. This is the device voice.' : 'أهلاً بيك، أنا نوني. ده صوت الجهاز.');
};
$('saveBtn').onclick = async () => {
  const res = await saveFromForm();
  if (!res.ok) { els.keyStatus.textContent = 'التخزين الآمن غير متاح، المفتاح ما اتحفظش'; return; }
  if (ws) { ws.close(); ws = null; wsReady = false; }
  els.settings.hidden = true;
  setStatus(cfg.provider === 'gemini'
    ? 'اتحفظت الإعدادات — دوس ابدأ الكلام أو اكتب'
    : 'اتحفظت الإعدادات — اكتب تحت والرد هيظهر ويتقال بصوت الجهاز');
};
async function clearProviderKey(provider) {
  const r = await window.noni.clearKey(provider);
  if (r.hasKeys) hasKeys = r.hasKeys;
  refreshKeyStatuses();
}
$('clearKeyBtn').onclick = () => clearProviderKey('gemini');
$('claudeClearKeyBtn').onclick = () => clearProviderKey('claude');
$('openaiClearKeyBtn').onclick = () => clearProviderKey('openai');

async function testProvider(provider, resultEl) {
  resultEl.textContent = 'بختبر…';
  await saveFromForm();
  const r = await window.noni.testProvider({ provider, baseUrl: els.openaiBaseUrl.value.trim() });
  if (!r.ok) {
    resultEl.textContent = 'فشل الاختبار: ' + (r.error === 'no-key' ? 'مفيش مفتاح محفوظ' : r.error);
    return;
  }
  if (provider === 'gemini') {
    const live = r.liveModels || [];
    if (live.length) fillSelect(els.model, [...live, ...P.MODELS], els.model.value);
    resultEl.textContent = 'الاتصال شغال ✅ موديلات Live المتاحة لمفتاحك اتحطت في القائمة: '
      + (live.join('، ') || 'مش ظاهرة — اكتب اسم الموديل يدوياً');
  } else if (provider === 'claude') {
    if (r.models && r.models.length) fillSelect(els.claudeModel, r.models, els.claudeModel.value);
    resultEl.textContent = 'الاتصال شغال ✅ موديلات Claude المتاحة لمفتاحك: ' + ((r.models || []).join('، ') || 'مش ظاهرة');
  } else {
    if (r.models && r.models.length) fillSelect(els.openaiModel, r.models, els.openaiModel.value);
    resultEl.textContent = 'الاتصال شغال ✅ الموديلات المتاحة: ' + ((r.models || []).slice(0, 30).join('، ') || 'مش ظاهرة');
  }
  cfg = { ...cfg, ...collectSettings() };
}
$('testBtn').onclick = () => testProvider('gemini', els.testResult);
$('claudeTestBtn').onclick = () => testProvider('claude', els.claudeTestResult);
$('openaiTestBtn').onclick = () => testProvider('openai', els.openaiTestResult);

$('micTestBtn').onclick = async () => {
  els.micResult.textContent = 'اتكلم دلوقتي…';
  let stream = null, ctx = null;
  try {
    stream = await getMicStream(els.mic.value);
    ctx = new AudioContext();
    await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser(); analyser.fftSize = 2048;
    src.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    let peak = 0;
    const t0 = Date.now();
    await new Promise((resolve) => {
      const tick = () => {
        analyser.getFloatTimeDomainData(data);
        peak = Math.max(peak, P.levelOf(data));
        els.level.style.width = Math.round(P.levelOf(data) * 100) + '%';
        if (Date.now() - t0 < 3000) requestAnimationFrame(tick);
        else resolve();
      };
      tick();
    });
    els.micResult.textContent = peak < 0.02 ? '🔴 الميك صامت — اتأكد إنه مش مكتوم ومسموح له'
      : peak < 0.15 ? '🟡 الصوت ضعيف — قرّب من الميك أو علّي مستواه من ويندوز'
      : '🟢 الميك شغال والصوت واضح';
  } catch (err) {
    els.micResult.textContent = '🔴 ' + P.micErrorAr(err);
  } finally {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (ctx) ctx.close().catch(() => {});
    els.level.style.width = '0';
    listMics();
  }
};

bubble('sys', 'أهلاً بيك في نوني لايف 💛 دردشة صوتية فورية، من غير تنفيذ أوامر.');
loadSettings();
