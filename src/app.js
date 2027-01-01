'use strict';
const P = window.LiveProtocol;
const $ = (id) => document.getElementById(id);
const els = {
  status: $('status'), level: $('level'), talk: $('talkBtn'), chat: $('chat'),
  input: $('textInput'), settings: $('settings'),
  modelBtn: $('modelBtn'), modelBtnName: $('modelBtnName'), modelBtnModel: $('modelBtnModel'),
  modelMenu: $('modelMenu'), autoSwitch: $('autoSwitch'), autoSwitchSettings: $('autoSwitchSettings'),
  providerSettings: $('providerSettings'),
  voice: $('voice'), voicePreviewResult: $('voicePreviewResult'), ttsVoice: $('ttsVoice'),
  language: $('language'), mic: $('mic'), micResult: $('micResult')
};
/* عناصر إعدادات كل مزود بتتبنى من السجل: refs[id] = {key, model, manual, status, result, details} */
const refs = {};

let cfg = {
  provider: 'gemini', autoSwitch: false,
  models: {}, dynamicModels: {}, openaiBaseUrl: 'https://api.openai.com/v1',
  voice: 'Aoede', ttsVoice: '', language: 'ar', micId: ''
};
for (const d of P.PROVIDERS) cfg.models[d.id] = { model: d.defaultModels[0] || '', manual: '' };
let hasKeys = {};
for (const d of P.PROVIDERS) hasKeys[d.id] = false;
let ws = null, wsReady = false, talking = false;
let micStream = null, audioCtx = null, captureNode = null, captureGain = null, playCtx = null;
let playHead = 0, playSources = [];
let candidates = [], modelTryIndex = 0, pendingText = null;
let curUserBubble = null, curNoniBubble = null;
let history = []; /* تاريخ الدردشة المكتوبة */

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
function selectedModel(id) {
  const m = cfg.models[id] || {};
  const def = P.providerById(id);
  return (m.manual || '').trim() || m.model || (def && def.defaultModels[0]) || '';
}
function keyStatusText(id) {
  const def = P.providerById(id);
  return hasKeys[id]
    ? 'مفتاح ' + def.name + ' محفوظ مشفر على جهازك ✅'
    : 'لسه مفيش مفتاح ' + def.name + ' محفوظ';
}
function refreshKeyStatuses(secure) {
  for (const d of P.PROVIDERS) {
    const r = refs[d.id];
    if (!r) continue;
    r.status.textContent = keyStatusText(d.id)
      + (secure === false && d.id === 'gemini' ? ' (تنبيه: التخزين الآمن غير متاح على الجهاز ده)' : '');
    r.sumKey.textContent = hasKeys[d.id] ? 'المفتاح محفوظ ✅' : 'من غير مفتاح';
  }
  renderPicker();
}

/* ---------- قائمة اختيار الموديل في الواجهة ---------- */
function renderPicker() {
  const def = P.providerById(cfg.provider) || P.PROVIDERS[0];
  els.modelBtnName.textContent = def.name;
  els.modelBtnModel.textContent = selectedModel(def.id);
  els.modelMenu.innerHTML = '';
  for (const d of P.PROVIDERS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'modelRow'; b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', d.id === cfg.provider ? 'true' : 'false');
    const check = document.createElement('span');
    check.className = 'check'; check.textContent = d.id === cfg.provider ? '✓' : '';
    const body = document.createElement('span');
    const name = document.createElement('span');
    name.className = 'mName'; name.textContent = d.name;
    const model = document.createElement('span');
    model.className = 'mModel'; model.dir = 'ltr'; model.textContent = selectedModel(d.id);
    const desc = document.createElement('div');
    desc.className = 'mDesc'; desc.textContent = d.desc;
    const key = document.createElement('div');
    key.className = 'mKey';
    key.textContent = hasKeys[d.id] ? 'المفتاح محفوظ ✅' : 'لسه من غير مفتاح — اختاره وهيفتحلك مكانه في الإعدادات';
    body.append(name, model, desc);
    if (d.warn) {
      const w = document.createElement('div');
      w.className = 'mWarn'; w.textContent = d.warn;
      body.appendChild(w);
    }
    body.appendChild(key);
    b.append(check, body);
    b.onclick = () => selectProvider(d.id);
    els.modelMenu.appendChild(b);
  }
}
function closePicker() {
  els.modelMenu.hidden = true;
  els.modelBtn.setAttribute('aria-expanded', 'false');
}
els.modelBtn.onclick = (e) => {
  e.stopPropagation();
  const open = els.modelMenu.hidden;
  if (open) renderPicker();
  els.modelMenu.hidden = !open;
  els.modelBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
};
document.addEventListener('click', (e) => {
  if (!els.modelMenu.hidden && !els.modelMenu.contains(e.target)) closePicker();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePicker(); });

/* تبديل يدوي بس — بيتحفظ على طول */
async function selectProvider(id) {
  closePicker();
  if (id === cfg.provider && hasKeys[id]) return;
  cfg.provider = id;
  if (talking && id !== 'gemini') stopTalking(false);
  renderPicker();
  await window.noni.saveSettings({ provider: id, autoSwitch: !!cfg.autoSwitch });
  const def = P.providerById(id);
  if (!hasKeys[id]) {
    openSettingsFor(id);
    setStatus('حط مفتاح ' + def.name + ' مرة واحدة وبعدين احفظ');
    return;
  }
  setStatus(id === 'gemini'
    ? 'Gemini Live — دوس ابدأ الكلام أو اكتب تحت'
    : def.name + ' — اكتب تحت والرد هيظهر ويتقال بصوت الجهاز');
}
function openSettingsFor(id) {
  els.settings.hidden = false;
  for (const d of P.PROVIDERS) if (refs[d.id]) refs[d.id].details.open = d.id === id;
  if (refs[id]) refs[id].details.scrollIntoView({ block: 'start' });
  listMics(); listTtsVoices();
}
async function setAutoSwitch(on) {
  cfg.autoSwitch = !!on;
  els.autoSwitch.checked = cfg.autoSwitch;
  els.autoSwitchSettings.checked = cfg.autoSwitch;
  await window.noni.saveSettings({ autoSwitch: cfg.autoSwitch });
  bubble('sys', cfg.autoSwitch
    ? 'التبديل التلقائي اتشغّل: لو مزود فشل أو خلص حده هجرب اللي بعده اللي عنده مفتاح، وهقولك في فقاعة.'
    : 'التبديل التلقائي مقفول: التبديل بين الموديلات يدوي بس.');
}
els.autoSwitch.onchange = () => setAutoSwitch(els.autoSwitch.checked);
els.autoSwitchSettings.onchange = () => setAutoSwitch(els.autoSwitchSettings.checked);

/* ---------- إعدادات كل مزود (قابلة للطي) ---------- */
function providerModelOptions(id) {
  const def = P.providerById(id);
  const dyn = cfg.dynamicModels[id] || [];
  return [...new Set([...dyn, ...def.defaultModels])];
}
function fillProviderModels(id) {
  const r = refs[id];
  if (!r) return;
  fillSelect(r.model, providerModelOptions(id), (cfg.models[id] || {}).model);
}
function buildProviderSettings() {
  els.providerSettings.innerHTML = '';
  for (const d of P.PROVIDERS) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = d.name + ' ';
    const sumKey = document.createElement('span');
    sumKey.className = 'sumKey';
    summary.appendChild(sumKey);
    details.appendChild(summary);

    const desc = document.createElement('p');
    desc.className = 'hint'; desc.textContent = d.desc;
    details.appendChild(desc);
    if (d.warn) {
      const w = document.createElement('p');
      w.className = 'warn'; w.textContent = d.warn;
      details.appendChild(w);
    }
    const mk = (labelText, input) => {
      const label = document.createElement('label');
      label.textContent = labelText;
      label.appendChild(input);
      details.appendChild(label);
      return input;
    };
    const key = document.createElement('input');
    key.type = 'password'; key.autocomplete = 'off';
    key.placeholder = 'الصق مفتاح ' + d.name + ' مرة واحدة — بيتحفظ مشفر لوحده';
    mk('مفتاح ' + d.name, key);

    const row1 = document.createElement('div'); row1.className = 'row';
    const link = document.createElement('button');
    link.type = 'button'; link.className = 'linkBtn';
    link.textContent = 'هات مفتاح ' + d.name + ' من هنا ↗';
    link.onclick = () => window.noni.openLink(d.keyUrl);
    row1.appendChild(link);
    details.appendChild(row1);

    const status = document.createElement('div'); status.className = 'hint';
    details.appendChild(status);

    let baseUrl = null;
    if (d.id === 'openai') {
      baseUrl = document.createElement('input');
      baseUrl.type = 'text'; baseUrl.dir = 'ltr'; baseUrl.autocomplete = 'off';
      baseUrl.value = cfg.openaiBaseUrl;
      mk('رابط الخدمة (OpenAI أو خدمة متوافقة، https بس)', baseUrl);
    }

    const row2 = document.createElement('div'); row2.className = 'row';
    const testBtn = document.createElement('button');
    testBtn.type = 'button'; testBtn.textContent = 'اختبر اتصال ' + d.name;
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button'; clearBtn.textContent = 'امسح مفتاح ' + d.name;
    testBtn.onclick = () => testProvider(d.id);
    clearBtn.onclick = () => clearProviderKey(d.id);
    row2.append(testBtn, clearBtn);
    details.appendChild(row2);

    const result = document.createElement('div'); result.className = 'hint';
    details.appendChild(result);

    const model = document.createElement('select');
    mk('موديل ' + d.name, model);
    const manual = document.createElement('input');
    manual.type = 'text'; manual.dir = 'ltr'; manual.autocomplete = 'off';
    manual.placeholder = 'اكتب اسم الموديل زي ما الخدمة بتسميه';
    mk('أو اكتب اسم موديل بنفسك (اختياري، بيتلغي لو فاضي)', manual);
    if (d.id === 'gemini') {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = 'اختبر الاتصال عشان القائمة تتعبى بموديلات Live المتاحة لمفتاحك فعلاً. الموديل اليدوي بيتجرب الأول، ولو مش متاح البرنامج بيكمل على اللي بعده.';
      details.appendChild(hint);
    }
    if (d.id === 'openrouter') {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = 'بعد اختبار الاتصال القائمة هتتعبى بالموديلات المجانية (:free) المتاحة دلوقتي.';
      details.appendChild(hint);
    }
    refs[d.id] = { details, sumKey, key, status, result, model, manual, baseUrl };
    els.providerSettings.appendChild(details);
  }
}

/* ---------- تحميل وحفظ الإعدادات (مع ترحيل إعدادات 0.1.3) ---------- */
async function loadSettings() {
  buildProviderSettings();
  P.VOICES.forEach((v) => els.voice.add(new Option(v, v)));
  const s = await window.noni.getSettings();
  const { hasKey, hasKeys: savedKeys, secureStorage, ...saved } = s;
  cfg = { ...cfg, ...saved, models: { ...cfg.models }, dynamicModels: saved.dynamicModels || {} };
  for (const d of P.PROVIDERS) {
    cfg.models[d.id] = { ...cfg.models[d.id], ...((saved.models || {})[d.id] || {}) };
  }
  /* ترحيل الحقول القديمة لو مفيش models محفوظة */
  if (!saved.models) {
    if (saved.model || saved.manualModel) cfg.models.gemini = { model: saved.model || cfg.models.gemini.model, manual: saved.manualModel || '' };
    if (saved.claudeModel || saved.claudeManualModel) cfg.models.claude = { model: saved.claudeModel || cfg.models.claude.model, manual: saved.claudeManualModel || '' };
    if (saved.openaiModel || saved.openaiManualModel) cfg.models.openai = { model: saved.openaiModel || '', manual: saved.openaiManualModel || '' };
  }
  if (!P.providerById(cfg.provider)) cfg.provider = 'gemini';
  cfg.autoSwitch = !!saved.autoSwitch; /* مقفول افتراضياً */
  hasKeys = { ...hasKeys, ...(savedKeys || { gemini: !!hasKey }) };
  for (const d of P.PROVIDERS) {
    fillProviderModels(d.id);
    refs[d.id].manual.value = cfg.models[d.id].manual || '';
  }
  if (refs.openai.baseUrl) refs.openai.baseUrl.value = cfg.openaiBaseUrl || 'https://api.openai.com/v1';
  els.autoSwitch.checked = cfg.autoSwitch;
  els.autoSwitchSettings.checked = cfg.autoSwitch;
  els.voice.value = cfg.voice; els.language.value = cfg.language;
  refreshKeyStatuses(secureStorage);
  listTtsVoices();
  await listMics();
  if (!P.PROVIDERS.some((d) => hasKeys[d.id])) {
    openSettingsFor(cfg.provider);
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
    else if (cfg.micId) { cfg.micId = ''; els.mic.value = ''; }
  } catch {}
}
function collectSettings() {
  const models = {};
  for (const d of P.PROVIDERS) {
    const r = refs[d.id];
    models[d.id] = r
      ? { model: r.model.value, manual: r.manual.value.trim() }
      : { ...cfg.models[d.id] };
  }
  return {
    provider: cfg.provider, autoSwitch: !!cfg.autoSwitch,
    models, dynamicModels: cfg.dynamicModels,
    /* حقول قديمة للتوافق لو رجع لإصدار أقدم */
    model: models.gemini.model, manualModel: models.gemini.manual,
    claudeModel: models.claude.model, claudeManualModel: models.claude.manual,
    openaiModel: models.openai.model, openaiManualModel: models.openai.manual,
    openaiBaseUrl: (refs.openai && refs.openai.baseUrl && refs.openai.baseUrl.value.trim())
      || cfg.openaiBaseUrl || 'https://api.openai.com/v1',
    voice: els.voice.value, ttsVoice: els.ttsVoice.value,
    language: els.language.value, micId: els.mic.value
  };
}
async function saveFromForm() {
  cfg = { ...cfg, ...collectSettings() };
  const apiKeys = {};
  for (const d of P.PROVIDERS) {
    const v = refs[d.id] && refs[d.id].key.value.trim();
    if (v) apiKeys[d.id] = v;
  }
  const res = await window.noni.saveSettings({ ...cfg, apiKeys });
  for (const d of P.PROVIDERS) if (refs[d.id]) refs[d.id].key.value = '';
  if (res.hasKeys) hasKeys = { ...hasKeys, ...res.hasKeys };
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
  return [...new Set([selectedModel('gemini'), ...P.MODELS])].filter(Boolean);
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
  bubble('me', text);
  if (!selectedModel(cfg.provider)) {
    bubble('sys', 'اختار موديل أو اكتب اسمه في الإعدادات الأول، واختبر الاتصال عشان القائمة تتعبى.');
    openSettingsFor(cfg.provider);
    return;
  }
  history.push({ role: 'user', content: text });
  history = history.slice(-12);
  setStatus('بفكر…');
  /* يدوي افتراضياً: المختار بس. التبديل التلقائي (لو شغّله) بيكمل على
     باقي المزودين اللي عندهم مفتاح وموديل، مع فقاعة تنبيه لكل تبديلة. */
  const order = cfg.autoSwitch
    ? P.autoSwitchOrder(cfg.provider, hasKeys, selectedModel)
    : [cfg.provider];
  if (!order.length) order.push(cfg.provider);
  if (order[0] !== cfg.provider) {
    bubble('sys', 'الموديل المختار من غير مفتاح أو موديل — التبديل التلقائي هيبدأ بـ'
      + P.providerById(order[0]).name + '.');
  }
  let lastError = '';
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    const def = P.providerById(id);
    if (i > 0) bubble('sys', 'التبديل التلقائي: بجرب ' + def.name + ' (' + selectedModel(id) + ')…');
    const r = await window.noni.sendChat({
      provider: id, model: selectedModel(id), baseUrl: cfg.openaiBaseUrl,
      language: cfg.language, messages: history
    });
    if (r.ok) {
      if (id !== cfg.provider) {
        cfg.provider = id;
        renderPicker();
        await window.noni.saveSettings({ provider: id, autoSwitch: !!cfg.autoSwitch });
        bubble('sys', 'كمّلت على ' + def.name + ' — بقى هو المختار دلوقتي.');
      }
      history.push({ role: 'assistant', content: r.text });
      bubble('noni', r.text);
      setStatus('جاهزة — اكتب تاني');
      speakDevice(r.text);
      return;
    }
    lastError = r.error === 'no-key'
      ? 'مفيش مفتاح محفوظ لـ' + def.name + ' — حطه في الإعدادات'
      : 'فشل رد ' + def.name + ': ' + r.error;
    if (i + 1 < order.length) bubble('sys', lastError);
  }
  history.pop();
  setStatus('الرد فشل');
  bubble('sys', lastError + (cfg.autoSwitch ? ' — وجربت كل المزودين اللي عندهم مفتاح.' : ''));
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
    setStatus('الصوت الفوري على Gemini Live بس — اكتب هنا أو بدّل الموديل من القائمة فوق');
    bubble('sys', 'الموديل الحالي للدردشة المكتوبة والرد بصوت الجهاز. للدردشة الصوتية الفورية اختار Gemini Live من قائمة الموديلات فوق.');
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
  if (ws && wsReady) { sendTextNow(text); return; }
  pendingText = text;
  if (!(await connect())) {
    pendingText = null;
    if (cfg.autoSwitch && P.autoSwitchOrder('gemini', hasKeys, selectedModel).length) {
      bubble('sys', 'Gemini Live ما وصلش — التبديل التلقائي هيجرب مزود مكتوب.');
      cfg.provider = P.autoSwitchOrder('gemini', hasKeys, selectedModel)[0];
      renderPicker();
      sendTypedToProvider(text);
    }
  }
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
  const model = selectedModel('gemini') || P.MODELS[0];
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
$('settingsBtn').onclick = () => openSettingsFor(cfg.provider);
$('closeSettingsBtn').onclick = () => { els.settings.hidden = true; };
$('voicePreviewBtn').onclick = previewGeminiVoice;
$('ttsPreviewBtn').onclick = () => {
  cfg = { ...cfg, ...collectSettings() };
  speakDevice(els.language.value === 'en' ? 'Hello, I am Noni. This is the device voice.' : 'أهلاً بيك، أنا نوني. ده صوت الجهاز.');
};
$('saveBtn').onclick = async () => {
  const res = await saveFromForm();
  if (!res.ok) { bubble('sys', 'التخزين الآمن غير متاح على الجهاز ده، المفتاح ما اتحفظش'); return; }
  if (ws) { ws.close(); ws = null; wsReady = false; }
  els.settings.hidden = true;
  renderPicker();
  setStatus(cfg.provider === 'gemini'
    ? 'اتحفظت الإعدادات — دوس ابدأ الكلام أو اكتب'
    : 'اتحفظت الإعدادات — اكتب تحت والرد هيظهر ويتقال بصوت الجهاز');
};
async function clearProviderKey(id) {
  const r = await window.noni.clearKey(id);
  if (r.hasKeys) hasKeys = { ...hasKeys, ...r.hasKeys };
  refreshKeyStatuses();
}

async function testProvider(id) {
  const def = P.providerById(id);
  const r0 = refs[id];
  r0.result.textContent = 'بختبر…';
  await saveFromForm();
  const r = await window.noni.testProvider({ provider: id, baseUrl: cfg.openaiBaseUrl });
  if (!r.ok) {
    r0.result.textContent = 'فشل اختبار ' + def.name + ': '
      + (r.error === 'no-key' ? 'مفيش مفتاح محفوظ — الصق المفتاح الأول' : r.error)
      + (def.warn ? ' — ' + def.warn : '');
    return;
  }
  const models = id === 'gemini' ? (r.liveModels || []) : (r.models || []);
  if (models.length) {
    cfg.dynamicModels = { ...cfg.dynamicModels, [id]: models.slice(0, 300) };
    if (!cfg.models[id].model || !models.includes(cfg.models[id].model)) {
      /* ما نغيّرش اختيار المستخدم لو الموديل لسه متاح */
      if (!providerModelOptions(id).includes(cfg.models[id].model)) cfg.models[id].model = models[0];
    }
    fillProviderModels(id);
    refs[id].model.value = cfg.models[id].model;
    await saveFromForm();
  }
  r0.result.textContent = 'الاتصال بـ' + def.name + ' شغال ✅ '
    + (models.length
      ? 'الموديلات المتاحة لمفتاحك اتحطت في القائمة (' + models.length + '): '
        + models.slice(0, 20).join('، ') + (models.length > 20 ? '…' : '')
      : 'بس مفيش موديلات ظاهرة — اكتب اسم الموديل يدوياً تحت.');
}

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
