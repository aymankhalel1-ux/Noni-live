'use strict';
const P = window.LiveProtocol;
const $ = (id) => document.getElementById(id);
const els = {
  status: $('status'), level: $('level'), talk: $('talkBtn'), chat: $('chat'),
  input: $('textInput'), settings: $('settings'), version: $('versionSpan'),
  modelBtn: $('modelBtn'), modelBtnName: $('modelBtnName'), modelBtnMode: $('modelBtnMode'),
  modelBtnModel: $('modelBtnModel'),
  modelMenu: $('modelMenu'), autoSwitch: $('autoSwitch'), autoSwitchSettings: $('autoSwitchSettings'),
  providerSettings: $('providerSettings'), versionBtn: $('versionBtn'), versionBtnModel: $('versionBtnModel'),
  versionMenu: $('versionMenu'), autoReadSettings: $('autoReadSettings'),
  attachBtn: $('attachBtn'), attachMenu: $('attachMenu'), attachPreview: $('attachPreview'),
  attachHint: $('attachHint'), dictateBtn: $('dictateBtn'),
  imageInput: $('imageInput'), videoInput: $('videoInput'), fileInput: $('fileInput'),
  sendBtn: $('sendBtn'), cancelBtn: $('cancelBtn'),
  voice: $('voice'), voicePreviewResult: $('voicePreviewResult'), ttsVoice: $('ttsVoice'),
  language: $('language'), mic: $('mic'), micResult: $('micResult')
};
/* عناصر إعدادات كل مزود بتتبنى من السجل: refs[id] = {key, model, manual, status, result, details} */
const refs = {};

let cfg = {
  provider: 'gemini', autoSwitch: false, autoRead: true,
  geminiTypedModel: P.GEMINI_TYPED_MODEL, dynamicTypedModels: [],
  models: {}, dynamicModels: {}, providerStatus: {}, baseUrls: {},
  voice: 'Aoede', ttsVoice: '', language: 'ar', micId: ''
};
for (const d of P.PROVIDERS) cfg.models[d.id] = { model: d.defaultModels[0] || '', manual: '' };
let hasKeys = {};
for (const d of P.PROVIDERS) hasKeys[d.id] = false;
let ws = null, wsReady = false, talking = false, wsIntentionalClose = false;
let pendingAttachment = null, pendingPreviewUrl = '';
let requestPending = false, currentRequestId = null;
let dictating = false, dictateStop = null, dictatePeak = 0;
let micStream = null, audioCtx = null, captureNode = null, captureGain = null, playCtx = null;
let playHead = 0, playSources = [];
let candidates = [], modelTryIndex = 0;
let curUserBubble = null, curNoniBubble = null;
let history = []; /* تاريخ الدردشة المكتوبة */
/* عدّادات قياس الصوت (0.1.14): أرقام من الجهاز نفسه قبل أي تغيير */
const diag = { liveConnectMs: null, liveFirstAudioMs: null, liveTurnMs: null,
  liveUnderruns: 0, ttsFirstSoundMs: null, ttsGapsMs: [] };
let diagConnectAt = 0, diagReadyAt = 0, diagLastVoiceAt = 0, diagTurnArmed = false;
function renderDiag() { const el = $('diagText'); if (el) el.textContent = P.diagText(diag); }

function setStatus(t) { els.status.textContent = t; }
function bubble(kind, text) {
  const d = document.createElement('div');
  d.className = 'bubble ' + kind;
  const span = document.createElement('span');
  span.className = 'bubbleText'; span.textContent = text;
  d.appendChild(span);
  if (kind === 'noni' && text) addReadBtn(d);
  els.chat.appendChild(d);
  els.chat.scrollTop = els.chat.scrollHeight;
  requestAnimationFrame(() => { els.chat.scrollTop = els.chat.scrollHeight; });
  return d;
}
function appendBubble(kind, delta) {
  let cur = kind === 'me' ? curUserBubble : curNoniBubble;
  if (!cur) { cur = bubble(kind, ''); if (kind === 'me') curUserBubble = cur; else curNoniBubble = cur; }
  cur.querySelector('.bubbleText').textContent += delta;
  if (!appendBubble._raf) appendBubble._raf = requestAnimationFrame(() => {
    appendBubble._raf = 0; els.chat.scrollTop = els.chat.scrollHeight;
  });
}
function endTurn() {
  if (curNoniBubble && curNoniBubble.querySelector('.bubbleText').textContent.trim()
      && !curNoniBubble.querySelector('.readBtn')) addReadBtn(curNoniBubble);
  curUserBubble = null; curNoniBubble = null;
}
function addReadBtn(bubbleEl) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'readBtn'; b.textContent = '🔊 اقرأ الرد';
  b.title = 'اقرأ الرد ده بصوت الجهاز، ودوس تاني عشان توقف';
  b.onclick = () => speakReply(bubbleEl.querySelector('.bubbleText').textContent, b);
  bubbleEl.appendChild(b);
}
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
function providerStateText(id) {
  return P.providerStatusText((cfg.providerStatus || {})[id], hasKeys[id]);
}
async function persistProviderStatus() {
  try { await window.noni.saveSettings({ providerStatus: cfg.providerStatus }); } catch {}
}
function setProviderStatus(id, status) {
  cfg.providerStatus = { ...(cfg.providerStatus || {}), [id]: status };
  persistProviderStatus();
  refreshKeyStatuses();
}
function refreshKeyStatuses(secure) {
  for (const d of P.PROVIDERS) {
    const r = refs[d.id];
    if (!r) continue;
    r.status.textContent = keyStatusText(d.id) + ' — الحالة: ' + providerStateText(d.id)
      + (secure === false && d.id === 'gemini' ? ' (تنبيه: التخزين الآمن غير متاح على الجهاز ده)' : '');
    r.sumKey.textContent = providerStateText(d.id);
  }
  renderPicker();
  updateAttachState();
}

/* ---------- قائمة اختيار الموديل في الواجهة ---------- */
function renderPicker() {
  const def = P.providerById(cfg.provider) || P.PROVIDERS[0];
  els.modelBtnName.textContent = def.name;
  els.modelBtnMode.textContent = def.modeLabel;
  els.modelBtnModel.textContent = selectedModel(def.id);
  els.modelBtnModel.title = selectedModel(def.id)
    + (def.id === 'gemini' ? ' · كتابة: ' + cfg.geminiTypedModel : '');
  renderVersionBtn();
  els.modelMenu.innerHTML = '';
  for (const d of P.PROVIDERS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'modelRow'; b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', d.id === cfg.provider ? 'true' : 'false');
    const check = document.createElement('span');
    check.className = 'check'; check.textContent = d.id === cfg.provider ? '✓' : '';
    const body = document.createElement('span');
    body.className = 'mBody';
    const name = document.createElement('span');
    name.className = 'mName'; name.textContent = d.name;
    const mode = document.createElement('span');
    mode.className = 'mMode'; mode.textContent = d.modeLabel;
    const model = document.createElement('span');
    model.className = 'mModel'; model.dir = 'ltr'; model.textContent = selectedModel(d.id);
    model.title = selectedModel(d.id);
    const desc = document.createElement('div');
    desc.className = 'mDesc'; desc.textContent = d.desc;
    const key = document.createElement('div');
    key.className = 'mKey';
    key.textContent = providerStateText(d.id)
      + (hasKeys[d.id] ? '' : ' — اختاره وهيفتحلك مكانه في الإعدادات');
    body.append(name, mode, model, desc, key);
    b.append(check, body);
    b.onclick = () => selectProvider(d.id);
    els.modelMenu.appendChild(b);
  }
}
function closePicker() {
  els.modelMenu.hidden = true;
  els.modelBtn.setAttribute('aria-expanded', 'false');
}
function currentVersionLabel() {
  return cfg.provider === 'gemini'
    ? selectedModel('gemini') + ' · ✍ ' + cfg.geminiTypedModel
    : selectedModel(cfg.provider);
}
function renderVersionBtn() {
  if (!els.versionBtnModel) return;
  els.versionBtnModel.textContent = currentVersionLabel();
  els.versionBtnModel.title = currentVersionLabel();
}
function versionOptions() {
  const id = cfg.provider, def = P.providerById(id);
  if (id === 'gemini') {
    const live = [...new Set([...(cfg.dynamicModels.gemini || []), ...P.MODELS])];
    const typed = [...new Set([...(cfg.dynamicTypedModels || []), ...P.GEMINI_TYPED_FALLBACKS])];
    return [...live.map((m) => ({ model: m, kind: 'live' })),
            ...typed.map((m) => ({ model: m, kind: 'typed' }))];
  }
  return [...new Set([...(cfg.dynamicModels[id] || []), ...def.defaultModels])]
    .map((m) => ({ model: m, kind: 'typed' }));
}
function closeVersionMenu() {
  els.versionMenu.hidden = true;
  els.versionBtn.setAttribute('aria-expanded', 'false');
}
function renderVersionMenu() {
  const def = P.providerById(cfg.provider);
  els.versionMenu.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'mDesc';
  head.textContent = 'إصدارات ' + def.name + ' — دوس على إصدار عشان تبدّل له على طول:';
  els.versionMenu.appendChild(head);
  for (const o of versionOptions()) {
    const cur = cfg.provider === 'gemini'
      ? (o.kind === 'live' ? o.model === selectedModel('gemini') : o.model === cfg.geminiTypedModel)
      : o.model === selectedModel(cfg.provider);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'modelRow'; b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', cur ? 'true' : 'false');
    const check = document.createElement('span');
    check.className = 'check'; check.textContent = cur ? '✓' : '';
    const body = document.createElement('span'); body.className = 'mBody';
    const name = document.createElement('span');
    name.className = 'mName'; name.dir = 'ltr'; name.textContent = o.model;
    const desc = document.createElement('div');
    desc.className = 'mDesc'; desc.textContent = P.modelDescAr(cfg.provider, o.model);
    body.append(name, desc); b.append(check, body);
    b.onclick = () => selectVersion(o);
    els.versionMenu.appendChild(b);
  }
}
async function selectVersion(o) {
  closeVersionMenu();
  if (cfg.provider === 'gemini' && o.kind === 'typed') cfg.geminiTypedModel = o.model;
  else {
    cfg.models[cfg.provider] = { model: o.model, manual: '' };
    if (refs[cfg.provider]) { fillProviderModels(cfg.provider); refs[cfg.provider].model.value = o.model; refs[cfg.provider].manual.value = ''; }
    if (cfg.provider === 'gemini') closeWsIntentionally();
  }
  renderPicker(); updateAttachState();
  await window.noni.saveSettings({ models: cfg.models, geminiTypedModel: cfg.geminiTypedModel,
    provider: cfg.provider, autoSwitch: !!cfg.autoSwitch, autoRead: !!cfg.autoRead });
  bubble('sys', 'بقيت على إصدار ' + o.model + ' — ' + P.modelDescAr(cfg.provider, o.model));
}
els.versionBtn.onclick = (e) => {
  e.stopPropagation();
  const open = els.versionMenu.hidden;
  if (open) renderVersionMenu();
  els.versionMenu.hidden = !open;
  els.versionBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
};
els.modelBtn.onclick = (e) => {
  e.stopPropagation();
  const open = els.modelMenu.hidden;
  if (open) renderPicker();
  els.modelMenu.hidden = !open;
  els.modelBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
};
document.addEventListener('click', (e) => {
  if (!els.modelMenu.hidden && !els.modelMenu.contains(e.target)) closePicker();
  if (!els.versionMenu.hidden && !els.versionMenu.contains(e.target)) closeVersionMenu();
  if (!els.attachMenu.hidden && !els.attachMenu.contains(e.target)
      && e.target !== els.attachBtn) closeAttachMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closePicker(); closeVersionMenu(); closeAttachMenu(); }
});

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
  updateAttachState();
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
if (els.autoReadSettings) els.autoReadSettings.onchange = async () => {
  cfg.autoRead = els.autoReadSettings.checked;
  if (!cfg.autoRead && 'speechSynthesis' in window) speechSynthesis.cancel();
  await window.noni.saveSettings({ autoRead: cfg.autoRead });
  bubble('sys', cfg.autoRead ? 'قراءة الرد المكتوب تلقائياً اتشغّلت 🔊' : 'قراءة الرد التلقائية اتقفلت — زرار 🔊 تحت كل رد لسه شغال.');
};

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
    desc.className = 'hint'; desc.textContent = d.modeLabel + ' — ' + d.desc;
    details.appendChild(desc);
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
    if (d.id !== 'gemini') {
      baseUrl = document.createElement('input');
      baseUrl.type = 'text'; baseUrl.dir = 'ltr'; baseUrl.autocomplete = 'off';
      baseUrl.placeholder = d.baseUrl;
      baseUrl.value = (cfg.baseUrls && cfg.baseUrls[d.id]) || '';
      mk('رابط خدمة مخصص (اختياري — فاضي يعني الرسمي، https عام بس)', baseUrl);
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
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = d.id === 'gemini'
      ? 'اختبر الاتصال عشان القائمة تتعبى بموديلات Live المتاحة لمفتاحك فعلاً. الكتابة والصور والفيديو والـPDF بيروحوا لموديل كتابة بنفس المفتاح.'
      : d.id === 'openrouter'
        ? 'بعد اختبار الاتصال القائمة هتتعبى بالموديلات المجانية (:free) المتاحة دلوقتي. ' + P.visionHintAr(d.id, selectedModel(d.id))
        : P.visionHintAr(d.id, selectedModel(d.id));
    details.appendChild(hint);
    refs[d.id] = { details, sumKey, key, status, result, model, manual, baseUrl };
    els.providerSettings.appendChild(details);
  }
}

/* ---------- تحميل وحفظ الإعدادات (مع ترحيل إعدادات 0.1.3) ---------- */
async function loadSettings() {
  buildProviderSettings();
  P.VOICES.forEach((v) => els.voice.add(new Option(v, v)));
  const s = await window.noni.getSettings();
  const { hasKey, hasKeys: savedKeys, secureStorage, version, ...saved } = s;
  if (version) els.version.textContent = 'Noni Live ' + version;
  else if (window.noni.getVersion) {
    window.noni.getVersion().then((v) => { if (v) els.version.textContent = 'Noni Live ' + v; }).catch(() => {});
  }
  cfg = { ...cfg, ...saved, models: { ...cfg.models },
          dynamicModels: saved.dynamicModels || {},
          providerStatus: saved.providerStatus || {}, baseUrls: saved.baseUrls || {} };
  for (const d of P.PROVIDERS) {
    cfg.models[d.id] = { ...cfg.models[d.id], ...((saved.models || {})[d.id] || {}) };
  }
  if (!saved.models && (saved.model || saved.manualModel)) {
    cfg.models.gemini = { model: saved.model || cfg.models.gemini.model, manual: saved.manualModel || '' };
  }
  /* مزود محفوظ اتشال من القائمة النهائية يرجع Gemini */
  cfg.provider = P.resolveProviderId(cfg.provider);
  cfg.autoSwitch = !!saved.autoSwitch; /* مقفول افتراضياً */
  cfg.autoRead = saved.autoRead !== false; /* القراءة التلقائية شغالة إلا لو قفلها */
  cfg.geminiTypedModel = saved.geminiTypedModel || P.GEMINI_TYPED_MODEL;
  cfg.dynamicTypedModels = saved.dynamicTypedModels || [];
  if (els.autoReadSettings) els.autoReadSettings.checked = cfg.autoRead;
  hasKeys = { ...hasKeys, ...(savedKeys || { gemini: !!hasKey }) };
  for (const d of P.PROVIDERS) {
    fillProviderModels(d.id);
    refs[d.id].manual.value = cfg.models[d.id].manual || '';
    if (refs[d.id].baseUrl) refs[d.id].baseUrl.value = cfg.baseUrls[d.id] || '';
  }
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
  const baseUrls = {};
  for (const d of P.PROVIDERS) {
    const r = refs[d.id];
    baseUrls[d.id] = r && r.baseUrl ? r.baseUrl.value.trim() : ((cfg.baseUrls || {})[d.id] || '');
  }
  return {
    provider: cfg.provider, autoSwitch: !!cfg.autoSwitch, autoRead: !!cfg.autoRead,
    geminiTypedModel: cfg.geminiTypedModel, dynamicTypedModels: cfg.dynamicTypedModels,
    models, dynamicModels: cfg.dynamicModels, providerStatus: cfg.providerStatus, baseUrls,
    model: models.gemini.model, manualModel: models.gemini.manual,
    voice: els.voice.value, ttsVoice: els.ttsVoice.value,
    language: els.language.value, micId: els.mic.value
  };
}
async function saveFromForm() {
  const collected = collectSettings();
  for (const d of P.PROVIDERS) {
    const v = collected.baseUrls[d.id];
    if (v) {
      try { collected.baseUrls[d.id] = P.cleanBaseUrl(v); }
      catch (err) {
        bubble('sys', 'رابط خدمة ' + d.name + ': ' + err.message);
        return { ok: false, error: err.message };
      }
    }
  }
  cfg = { ...cfg, ...collected };
  const apiKeys = {};
  for (const d of P.PROVIDERS) {
    const v = refs[d.id] && refs[d.id].key.value.trim();
    if (v) {
      apiKeys[d.id] = v;
      delete cfg.providerStatus[d.id]; /* مفتاح جديد = لم يُختبر بعد */
    }
  }
  const res = await window.noni.saveSettings({ ...cfg, apiKeys });
  for (const d of P.PROVIDERS) if (refs[d.id]) refs[d.id].key.value = '';
  if (res.hasKeys) hasKeys = { ...hasKeys, ...res.hasKeys };
  if (!res.ok && res.error && res.error !== 'secure-storage-unavailable') {
    bubble('sys', res.error);
  }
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
  return [...new Set([...P.MODELS, selectedModel('gemini')])].filter(Boolean);
}
async function connect() {
  const key = await window.noni.getKey('gemini');
  if (!key) { els.settings.hidden = false; setStatus('محتاجة مفتاح Gemini الأول'); return false; }
  if (ws && wsReady) return true;
  diagConnectAt = performance.now(); diagReadyAt = 0;
  candidates = geminiCandidates();
  modelTryIndex = 0;
  return connectWithModel(key);
}
function closeWsIntentionally() {
  wsIntentionalClose = true;
  if (ws) { try { ws.close(); } catch {} }
  ws = null; wsReady = false;
}
let resumeHandle=null;
function connectWithModel(key, tier) {
  tier = tier || 'full';
  return new Promise((resolve) => {
    const model = candidates[modelTryIndex];
    setStatus('بوصل بـ ' + model + '…');
    wsIntentionalClose = false;
    const socket = new WebSocket('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(key));
    ws = socket;
    socket.binaryType = 'arraybuffer';
    let settled = false;
    const timer = setTimeout(() => {
      bubble('sys', 'الاتصال بـ' + model + ' خد وقت طويل — بجرب الإعداد البسيط');
      try { socket.close(); } catch {}
      fail();
    }, 20000);
    const fail = () => {
      if (settled || wsIntentionalClose) { clearTimeout(timer); if (!settled) { settled = true; resolve(false); } return; }
      settled = true; wsReady = false; clearTimeout(timer);
      if (tier !== 'plain') { /* سلم رجوع: كامل ثم آمن ثم بسيط */
        const next = tier === 'full' ? 'safe' : 'plain';
        bubble('sys', 'بجرب ' + model + ' بإعداد أبسط…');
        connectWithModel(key, next).then(resolve);
      } else if (modelTryIndex + 1 < candidates.length) {
        modelTryIndex++;
        bubble('sys', 'الموديل ' + model + ' مش متاح، بجرب ' + candidates[modelTryIndex]);
        connectWithModel(key).then(resolve);
      } else {
        setStatus('الاتصال فشل — اتأكد من المفتاح والإنترنت، أو جرب بعد شوية');
        bubble('sys', 'كل موديلات Live المتاحة فشلت دلوقتي. ممكن يكون الحد المجاني خلص أو ازدحام مؤقت.');
        resolve(false);
      }
    };
    socket.onopen = () => socket.send(JSON.stringify(P.buildSetup({ model, voice: cfg.voice, language: cfg.language, tier, resumeHandle })));
    socket.onerror = fail;
    socket.onclose = () => {
      if (wsIntentionalClose) return; /* قفل مقصود: لا فشل ولا تبديل تلقائي */
      if (!wsReady) fail();
      else { wsReady = false; stopTalking(false); setStatus('الاتصال قفل'); }
    };
    socket.onmessage = async (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); }
      catch { return; }
      if (msg.setupComplete) {
        wsReady = true; settled = true; clearTimeout(timer);
        diagReadyAt = performance.now();
        if (diagConnectAt) diag.liveConnectMs = diagReadyAt - diagConnectAt;
        renderDiag();
        setStatus(talking ? 'بيسمعك دلوقتي، اتكلم' : 'متصلة — اكتب أو دوس ابدأ الكلام');
        resolve(true);
        return;
      }
      if (msg.sessionResumptionUpdate && msg.sessionResumptionUpdate.newHandle)
        resumeHandle = msg.sessionResumptionUpdate.newHandle;
      if (msg.goAway && talking) { /* تجديد الجلسة قبل ما تقفل */
        const old = ws; wsIntentionalClose = true;
        connectWithModel(key).then((ok)=>{ if(ok&&old) try{old.close();}catch{} });
        return;
      }
      const sc = msg.serverContent;
      if (!sc) return;
      if (sc.interrupted) stopPlayback();
      if (sc.inputTranscription && sc.inputTranscription.text) appendBubble('me', sc.inputTranscription.text);
      if (sc.outputTranscription && sc.outputTranscription.text) appendBubble('noni', sc.outputTranscription.text);
      const parts = (sc.modelTurn && sc.modelTurn.parts) || [];
      for (const part of parts) {
        if (part.inlineData && part.inlineData.data) playPcm24k(part.inlineData.data, 24000, { live: true });
        if (part.text) appendBubble('noni', part.text);
      }
      if (sc.turnComplete) endTurn();
    };
  });
}
/* ---------- الدردشة المكتوبة + نطق الجهاز ---------- */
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
let speakingBtn = null;
function resetReadBtn() {
  if (speakingBtn) speakingBtn.textContent = '🔊 اقرأ الرد';
  speakingBtn = null;
  document.body.classList.remove('speaking');
}
function speakDevice(text, btn) {
  if (!('speechSynthesis' in window) || !text || !String(text).trim()) return;
  if (btn && speakingBtn === btn && (speechSynthesis.speaking || speechSynthesis.pending)) {
    speechSynthesis.cancel(); resetReadBtn(); return;
  }
  speechSynthesis.cancel();
  resetReadBtn();
  const u = new SpeechSynthesisUtterance(String(text).slice(0, 2000));
  u.lang = cfg.language === 'en' ? 'en-US' : 'ar-EG';
  const voices = speechSynthesis.getVoices();
  const chosen = voices.find((v) => v.voiceURI === (els.ttsVoice.value || cfg.ttsVoice))
    || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(cfg.language === 'en' ? 'en' : 'ar'));
  if (chosen) u.voice = chosen;
  speakingBtn = btn || null;
  if (btn) btn.textContent = '⏹ وقّف القراءة';
  u.onstart = () => document.body.classList.add('speaking');
  u.onend = u.onerror = resetReadBtn;
  speechSynthesis.resume();
  speechSynthesis.speak(u);
}
/* قراءة الرد: صوت الجهاز لو فيه صوت عربي، وإلا صوت Gemini بمفتاحه */
let geminiTtsSeq = 0, geminiTtsWarned = false;
function hasArabicDeviceVoice() {
  if (!('speechSynthesis' in window)) return false;
  return speechSynthesis.getVoices().some((v) => v.lang && v.lang.toLowerCase().startsWith('ar'));
}
async function speakReply(text, btn) {
  const clean = String(text || '').trim();
  if (!clean) return;
  if (btn && speakingBtn === btn) { geminiTtsSeq++; stopPlayback(); resetReadBtn(); return; }
  const arabic = /[\u0600-\u06FF]/.test(clean);
  if (!arabic || hasArabicDeviceVoice() || !window.noni.geminiTts) { speakDevice(clean, btn); return; }
  const seq = ++geminiTtsSeq;
  speechSynthesis && speechSynthesis.cancel();
  speakingBtn = btn || null;
  if (btn) btn.textContent = '⏳ بيجهز الصوت…';
  try {
    const chunks=P.splitSentences(clean.slice(0,4000));
    const ttsT0=performance.now(); diag.ttsGapsMs=[];
    let nextP=window.noni.geminiTts({text:chunks[0],voice:cfg.voice,language:'ar',ttsModel:cfg.ttsModel||''});
    for(let i=0;i<chunks.length;i++){
      const r=await nextP; if(seq!==geminiTtsSeq) return;
      if(!(r&&r.ok&&r.audio)) throw new Error((r&&r.error)||'Gemini TTS failed');
      if(r.modelUsed&&cfg.ttsModel!==r.modelUsed){cfg.ttsModel=r.modelUsed; if(window.noni.saveConfig)window.noni.saveConfig(cfg);}
      if(i+1<chunks.length) nextP=window.noni.geminiTts({text:chunks[i+1],voice:cfg.voice,language:'ar',ttsModel:cfg.ttsModel||''});
      if(btn)btn.textContent='⏹ وقّف القراءة';
      /* جدولة فورية أول ما المقطع يوصل — مش انتظار نهاية اللي قبله */
      const sched=playPcm24k(r.audio,r.sampleRate||24000,{tts:true,joinGapMs:i?P.TTS_JOIN_GAP_MS:0});
      if(sched){
        if(i===0) diag.ttsFirstSoundMs=(performance.now()-ttsT0)+Math.max(0,(sched.start-playCtx.currentTime)*1000);
        else if(sched.gapMs!=null) diag.ttsGapsMs.push(sched.gapMs);
        renderDiag();
      }
      if(i===chunks.length-1) await new Promise(res=>{playEndedCb=res;});
      if(seq!==geminiTtsSeq) return;
    }
    resetReadBtn(); return;
  } catch (err) {
    if (seq !== geminiTtsSeq) return;
    resetReadBtn();
    if (!geminiTtsWarned) {
      geminiTtsWarned = true;
      bubble('sys', 'صوت Gemini لقراءة الرد ما اشتغلش (' + String(err.message || err) +
        ') — بجرب صوت الجهاز. لو مفيش صوت عربي على الجهاز ثبّته من إعدادات ويندوز.');
    }
    speakDevice(clean, btn);
  }
}
/* ---------- المرفقات: صور / فيديو / ملفات (من غير كاميرا) ---------- */
function closeAttachMenu() {
  els.attachMenu.hidden = true;
  els.attachBtn.setAttribute('aria-expanded', 'false');
}
els.attachBtn.onclick = (e) => {
  e.stopPropagation();
  const open = els.attachMenu.hidden;
  els.attachMenu.hidden = !open;
  els.attachBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
};
els.attachMenu.querySelectorAll('[data-attach]').forEach((b) => {
  b.onclick = () => {
    closeAttachMenu();
    ({ images: els.imageInput, videos: els.videoInput, files: els.fileInput })[b.dataset.attach].click();
  };
});
function updateAttachState() {
  const def = P.providerById(cfg.provider) || P.PROVIDERS[0];
  const model = selectedModel(def.id);
  const hint = def.id === 'gemini'
    ? '📎 صور وفيديو (لحد 15MB) وPDF وملفات نصية — والموديل ده بيشوفها'
    : '📎 ملفات نصية لأي موديل. ' + P.visionHintAr(def.id, model)
      + '. الفيديو والـPDF على Gemini بس.';
  els.attachHint.textContent = hint;
  els.attachBtn.title = hint;
  renderAttachPreview();
}
function clearAttachment() {
  pendingAttachment = null;
  if (pendingPreviewUrl) { URL.revokeObjectURL(pendingPreviewUrl); pendingPreviewUrl = ''; }
  renderAttachPreview();
}
function renderAttachPreview() {
  const att = pendingAttachment;
  els.attachPreview.innerHTML = '';
  els.attachPreview.hidden = !att;
  if (!att) return;
  if (att.kind === 'image' && pendingPreviewUrl) {
    const img = document.createElement('img');
    img.src = pendingPreviewUrl; img.alt = att.name; img.className = 'attachThumb';
    els.attachPreview.appendChild(img);
  } else if (att.kind === 'video' && pendingPreviewUrl) {
    const v = document.createElement('video');
    v.src = pendingPreviewUrl; v.className = 'attachThumb'; v.muted = true; v.playsInline = true;
    els.attachPreview.appendChild(v);
  }
  const label = document.createElement('span');
  label.className = 'attachName';
  label.textContent = ({ image: '🖼 ', video: '🎬 ', pdf: '📄 ', text: '📄 ', audio: '🎧 ' })[att.kind]
    + att.name;
  label.title = att.name;
  els.attachPreview.appendChild(label);
  const check = P.validateAttachment(cfg.provider, selectedModel(cfg.provider), att);
  if (!check.ok) {
    const warn = document.createElement('span');
    warn.className = 'attachWarn';
    warn.textContent = '⚠ ' + check.reason;
    els.attachPreview.appendChild(warn);
  }
  const rm = document.createElement('button');
  rm.type = 'button'; rm.className = 'attachRemove'; rm.textContent = '✕';
  rm.title = 'شيل المرفق';
  rm.onclick = clearAttachment;
  els.attachPreview.appendChild(rm);
}
async function fileToBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return P.bytesToBase64(bytes);
}
function mimeOf(file) {
  const img = P.normalizeImageMime(file.name, file.type);
  if (img) return img;
  if (file.type) return file.type;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
    pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
    m4a: 'audio/mp4', flac: 'audio/flac' }[ext] || '';
}
async function handlePickedFile(file, source) {
  if (!file) return;
  const mime = mimeOf(file);
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  let att = null;
  if (source === 'images' || mime.startsWith('image/')) {
    att = { kind: 'image', name: file.name, mimeType: mime, size: file.size };
  } else if (source === 'videos' || mime.startsWith('video/')) {
    att = { kind: 'video', name: file.name, mimeType: mime, size: file.size };
  } else if (mime === 'application/pdf' || ext === 'pdf') {
    att = { kind: 'pdf', name: file.name, mimeType: 'application/pdf', size: file.size };
  } else if (mime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext)) {
    /* ملف صوتي: يتفرّغ بمفتاح Gemini ويتبعت كنص لأي مزود */
    if (!hasKeys.gemini) {
      bubble('sys', 'تفريغ الملفات الصوتية محتاج مفتاح Gemini — حطه في الإعدادات مرة واحدة، وبعدين ابعت الصوت لأي موديل.');
      openSettingsFor('gemini');
      return;
    }
    if (file.size > P.ATTACH_LIMITS.audio) {
      bubble('sys', 'الملف الصوتي كبير — الحد الأقصى 15MB');
      return;
    }
    setStatus('بفرّغ الملف الصوتي…');
    const r = await window.noni.transcribe({
      mimeType: mime === 'audio/x-m4a' ? 'audio/mp4' : mime, typedModel: cfg.geminiTypedModel,
      dataBase64: await fileToBase64(file), language: cfg.language
    });
    if (r.modelUsed) { cfg.geminiTypedModel = r.modelUsed; renderPicker(); }
    if (!r.ok) {
      bubble('sys', r.display || r.error);
      setStatus('تفريغ الصوت فشل');
      return;
    }
    att = { kind: 'audio', name: file.name, mimeType: mime, size: file.size, text: r.text };
    setStatus('اتفرّغ الصوت — دوس ابعت عشان يروح كنص للموديل المختار');
  } else if (['txt', 'md', 'csv', 'json'].includes(ext) || mime.startsWith('text/')) {
    if (file.size > P.ATTACH_LIMITS.text) {
      bubble('sys', 'الملف النصي كبير — الحد الأقصى 200KB');
      return;
    }
    att = { kind: 'text', name: file.name, mimeType: mime || 'text/plain',
            size: file.size, text: await file.text() };
  } else {
    bubble('sys', 'نوع الملف ده مش مدعوم — صور، فيديو، PDF، نص (.txt/.md/.csv/.json)، أو صوت.');
    return;
  }
  if (att.kind === 'image' && !P.canUseVision(cfg.provider, selectedModel(cfg.provider))) {
    const vision = P.visionModelFor(cfg.provider,
      (cfg.dynamicModels || {})[cfg.provider] || []);
    if (vision) {
      cfg.models[cfg.provider] = { model: vision, manual: '' };
      renderPicker();
      bubble('sys', '📷 الموديل المختار ما بيشوفش صور، فبدّلت لموديل رؤية: ' + vision);
    }
  }
  const check = P.validateAttachment(cfg.provider, selectedModel(cfg.provider), att);
  if (!check.ok) {
    /* ما نرميش المرفق في صمت: نقول السبب والمرفق ما يتلزقش */
    bubble('sys', check.reason);
    setStatus(check.reason);
    return;
  }
  if (att.kind === 'image' || att.kind === 'video' || att.kind === 'pdf') {
    att.dataBase64 = await fileToBase64(file);
  }
  if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
  pendingPreviewUrl = (att.kind === 'image' || att.kind === 'video')
    ? URL.createObjectURL(file) : '';
  pendingAttachment = att;
  renderAttachPreview();
  els.input.focus();
}
els.imageInput.onchange = () => { handlePickedFile(els.imageInput.files[0], 'images'); els.imageInput.value = ''; };
els.videoInput.onchange = () => { handlePickedFile(els.videoInput.files[0], 'videos'); els.videoInput.value = ''; };
els.fileInput.onchange = () => { handlePickedFile(els.fileInput.files[0], 'files'); els.fileInput.value = ''; };

/* ---------- إملاء الميك 🎤: يكتب في الخانة ومش بيبعت لوحده ---------- */
async function toggleDictation() {
  if (dictating) { if (dictateStop) dictateStop(); return; }
  if (!hasKeys.gemini) {
    bubble('sys', 'الإملاء بالصوت محتاج مفتاح Gemini — حطه في الإعدادات مرة واحدة.');
    openSettingsFor('gemini');
    return;
  }
  let stream = null, ctx = null, node = null, gain = null;
  const chunks = [];
  try {
    stream = await getMicStream(cfg.micId);
    ctx = new AudioContext();
    await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    node = ctx.createScriptProcessor(4096, 1, 1);
    gain = ctx.createGain(); gain.gain.value = 0;
    node.onaudioprocess = (e) => {
      const samples = e.inputBuffer.getChannelData(0).slice(0);
      chunks.push(samples);
      dictatePeak = Math.max(dictatePeak, P.levelOf(samples));
      els.level.style.width = Math.round(P.levelOf(samples) * 100) + '%';
    };
    src.connect(node); node.connect(gain); gain.connect(ctx.destination);
  } catch (err) {
    bubble('sys', P.micErrorAr(err));
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (ctx) ctx.close().catch(() => {});
    return;
  }
  dictating = true; dictatePeak = 0;
  els.dictateBtn.textContent = '⏹';
  els.dictateBtn.classList.add('on');
  setStatus('بسمعك للإملاء… دوس ⏹ لما تخلص (أقصى دقيقة)');
  const sampleRate = ctx.sampleRate;
  const timer = setTimeout(() => { if (dictateStop) dictateStop(); }, 60000);
  dictateStop = async () => {
    clearTimeout(timer);
    dictating = false; dictateStop = null;
    els.dictateBtn.textContent = '🎤';
    els.dictateBtn.classList.remove('on');
    els.level.style.width = '0';
    try { node.disconnect(); gain.disconnect(); } catch {}
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
    const total = chunks.reduce((a, b) => a + b.length, 0);
    if (!total || dictatePeak < 0.02) {
      bubble('sys', 'الإملاء: ما سمعتش صوت واضح — قرّب من الميك واتأكد إنه مش مكتوم، ودوس 🎤 وجرب تاني.');
      setStatus('ما سمعتش صوت واضح');
      return;
    }
    const merged = new Float32Array(total);
    let off = 0; for (const c of chunks) { merged.set(c, off); off += c.length; }
    const wav = P.encodeWavPcm16(P.downsample(merged, sampleRate, 16000), 16000);
    setStatus('بكتب اللي قلته…');
    const r = await window.noni.transcribe({
      mimeType: 'audio/wav', dataBase64: P.bytesToBase64(wav),
      language: cfg.language, typedModel: cfg.geminiTypedModel
    });
    if (r.modelUsed) { cfg.geminiTypedModel = r.modelUsed; renderPicker(); }
    if (!r.ok) {
      bubble('sys', 'الإملاء فشل: ' + (r.display || r.error));
      setStatus('الإملاء فشل — السبب مكتوب فوق');
      return;
    }
    els.input.value = (els.input.value.trim() ? els.input.value.trim() + ' ' : '') + r.text;
    els.input.focus();
    setStatus('اتكتب في الخانة — راجعه ودوس ابعت');
  };
}
els.dictateBtn.onclick = toggleDictation;

/* ---------- قفل الطلب أثناء الانتظار + إلغاء ---------- */
function setRequestPending(on, requestId) {
  requestPending = on;
  currentRequestId = on ? requestId : null;
  els.sendBtn.disabled = on;
  els.attachBtn.disabled = on;
  els.cancelBtn.hidden = !on;
}
els.cancelBtn.onclick = async () => {
  if (currentRequestId && window.noni.cancelChat) await window.noni.cancelChat(currentRequestId);
  setStatus('بلغي الطلب…');
};

async function sendTypedToProvider(text, attachment) {
  if (requestPending) return;
  const shownText = text || P.defaultPromptFor(attachment, cfg.language);
  bubble('me', P.historyContentFor(shownText, attachment));
  if (!selectedModel(cfg.provider) && cfg.provider !== 'gemini') {
    bubble('sys', 'اختار موديل أو اكتب اسمه في الإعدادات الأول، واختبر الاتصال عشان القائمة تتعبى.');
    openSettingsFor(cfg.provider);
    return;
  }
  const check = P.validateAttachment(cfg.provider, selectedModel(cfg.provider), attachment);
  if (!check.ok) {
    bubble('sys', check.reason);
    setStatus(check.reason);
    return;
  }
  /* التاريخ وصف بس — لا base64 ولا نص ملف كامل */
  history.push({ role: 'user', content: P.historyContentFor(shownText, attachment) });
  history = history.slice(-12);
  setStatus('بفكر…');
  const requestId = 'r' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  setRequestPending(true, requestId);
  try {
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
      const attCheck = P.validateAttachment(id, selectedModel(id), attachment);
      if (!attCheck.ok) {
        /* ما نرميش المرفق في صمت عند التبديل */
        bubble('sys', 'تخطيت ' + def.name + ': ' + attCheck.reason);
        lastError = attCheck.reason;
        continue;
      }
      if (i > 0) bubble('sys', 'التبديل التلقائي: بجرب ' + def.name + ' (' + selectedModel(id) + ')…');
      const r = await window.noni.sendChat({
        provider: id, model: selectedModel(id), typedModel: cfg.geminiTypedModel,
        baseUrl: (cfg.baseUrls || {})[id] || '',
        language: cfg.language, messages: history, attachment, requestId
      });
      if (r.modelUsed && r.modelUsed !== cfg.geminiTypedModel) {
        cfg.geminiTypedModel = r.modelUsed; renderPicker();
      }
      if (r.ok) {
        setProviderStatus(id, { state: 'ok', at: Date.now() });
        if (id !== cfg.provider) {
          cfg.provider = id;
          renderPicker(); updateAttachState();
          await window.noni.saveSettings({ provider: id, autoSwitch: !!cfg.autoSwitch });
          bubble('sys', 'كمّلت على ' + def.name + ' — بقى هو المختار دلوقتي.');
        }
        history.push({ role: 'assistant', content: r.text });
        const replyBubble = bubble('noni', r.text);
        setStatus('جاهزة — اكتب تاني');
        if (cfg.autoRead) speakReply(r.text, replyBubble.querySelector('.readBtn'));
        clearAttachment();
        return;
      }
      if (r.cancelled) {
        history.pop();
        setStatus('اتلغى الطلب');
        bubble('sys', 'اتلغى الطلب.');
        return;
      }
      lastError = r.error === 'no-key'
        ? 'مفيش مفتاح محفوظ لـ' + def.name + ' — حطه في الإعدادات'
        : r.error === 'no-model'
          ? 'مفيش موديل مختار لـ' + def.name + ' — اختاره من الإعدادات'
          : 'فشل رد ' + def.name + ': ' + r.error;
      setProviderStatus(id, { state: 'error', reason: lastError, at: Date.now() });
      if (i + 1 < order.length) bubble('sys', lastError);
    }
    history.pop();
    setStatus('الرد فشل');
    bubble('sys', lastError + (cfg.autoSwitch ? ' — وجربت كل المزودين اللي عندهم مفتاح.' : ''));
  } finally {
    setRequestPending(false, null);
  }
}

/* ---------- الصوت: التقاط 16kHz وتشغيل 24kHz ---------- */
async function startMic() {
  micStream = await getMicStream(cfg.micId);
  try {
    audioCtx = new AudioContext({ latencyHint: 'interactive' });
    await audioCtx.resume();
    const src = audioCtx.createMediaStreamSource(micStream);
    let buf = [];
    let buffered = 0, lastLevelAt = 0;
    const target = Math.round(audioCtx.sampleRate * P.LIVE_CHUNK_MS / 1000);
    const process = (samples) => {
      if (!audioCtx) return; /* رسائل متأخرة بعد الإيقاف */
      const now = performance.now();
      if (talking && P.levelOf(samples) > 0.12) { diagLastVoiceAt = now; diagTurnArmed = true; }
      if (now - lastLevelAt >= 100) { /* مؤشر المستوى 10 مرات/ثانية بس */
        lastLevelAt = now;
        els.level.style.width = Math.round(P.levelOf(samples) * 100) + '%';
      }
      buf.push(samples.slice ? samples.slice(0) : samples);
      buffered += samples.length;
      while (buffered >= target) { /* قطع 32ms بالظبط، والباقي للقطعة الجاية */
        const merged = new Float32Array(target);
        let off = 0;
        while (off < target) {
          const take = Math.min(buf[0].length, target - off);
          merged.set(buf[0].subarray(0, take), off);
          off += take;
          if (take === buf[0].length) buf.shift(); else buf[0] = buf[0].subarray(take);
        }
        buffered -= target;
        if (talking && ws && wsReady) {
          const pcm = P.floatToPcm16(P.downsample(merged, audioCtx.sampleRate, 16000));
          ws.send(JSON.stringify(P.buildAudioChunk(P.bytesToBase64(new Uint8Array(pcm.buffer)))));
        }
      }
    };
    try {
      const workletCode = `class Cap extends AudioWorkletProcessor{constructor(o){super();this.buf=[];this.n=0;
this.target=Math.round(sampleRate*32/1000);}process(i){const c=i[0][0];if(!c)return true;
this.buf.push(c.slice(0));this.n+=c.length;
while(this.n>=this.target){const m=new Float32Array(this.target);let off=0;
while(off<this.target){const take=Math.min(this.buf[0].length,this.target-off);
m.set(this.buf[0].subarray(0,take),off);off+=take;
if(take===this.buf[0].length)this.buf.shift();else this.buf[0]=this.buf[0].subarray(take);}
this.n-=this.target;const ratio=sampleRate/16000,len=Math.floor(m.length/ratio);
const pcm=new Int16Array(len);let sum=0;
for(let k=0;k<len;k++){const s=Math.floor(k*ratio),e=Math.min(m.length,Math.floor((k+1)*ratio));
let a=0;for(let j=s;j<e;j++)a+=m[j];a/=Math.max(1,e-s);sum+=a*a;
const v=Math.max(-1,Math.min(1,a));pcm[k]=v<0?Math.round(v*32768):Math.round(v*32767);}
const level=Math.min(1,Math.sqrt(sum/Math.max(1,len))*4);
this.port.postMessage({pcm:pcm,level:level},[pcm.buffer]);}return true}}
registerProcessor('cap',Cap)`;
      const url = URL.createObjectURL(new Blob([workletCode], { type: 'text/javascript' }));
      await audioCtx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      captureNode = new AudioWorkletNode(audioCtx, 'cap');
      captureNode.port.onmessage = (e) => { /* PCM16 جاهز من الـWorklet: 31 رسالة/ثانية */
        if (!audioCtx) return;
        const now=performance.now();
        if(e.data.level>0.12&&talking){diagLastVoiceAt=now;diagTurnArmed=true;} if(talking)bargeIn(e.data.level);
        if(now-lastLevelAt>=100){lastLevelAt=now;els.level.style.width=Math.round(e.data.level*100)+'%';}
        if(talking&&ws&&wsReady) ws.send(JSON.stringify(P.buildAudioChunk(
          P.bytesToBase64(new Uint8Array(e.data.pcm.buffer)))));
      };
      src.connect(captureNode);
    } catch {
      /* بديل لو الـ Worklet اتمنع: التقاط مباشر من غير Blob */
      captureNode = audioCtx.createScriptProcessor(4096, 1, 1);
      captureGain = audioCtx.createGain();
      captureGain.gain.value = 0;
      captureNode.onaudioprocess = (e) => process(e.inputBuffer.getChannelData(0).slice(0));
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
function ensurePlayCtx(){ if(!playCtx) playCtx=new AudioContext({sampleRate:24000,latencyHint:'interactive'});
  if(playCtx.state==='suspended') playCtx.resume(); return playCtx; }
let playEndedCb=null;

/* حلقة تشغيل Worklet: صوت Live من غير فجوات جدولة (0.1.15) */
let ringNode=null,ringReady=false,ringActive=false,bargeCount=0;
async function ensureRing(){
  if(ringNode||ringReady==='loading')return;
  ringReady='loading';
  try{
    ensurePlayCtx();
    const code=`class Ring extends AudioWorkletProcessor{constructor(){super();this.buf=new Float32Array(24000*4);this.r=0;this.w=0;this.n=0;
    this.port.onmessage=e=>{if(e.data.clear){this.r=this.w=this.n=0;return;}
    const d=e.data.samples;for(let i=0;i<d.length;i++){this.buf[this.w]=d[i];this.w=(this.w+1)%this.buf.length;if(this.n<this.buf.length)this.n++;else this.r=(this.r+1)%this.buf.length;}};}
    process(i,o){const out=o[0][0];for(let k=0;k<out.length;k++){if(this.n>0){out[k]=this.buf[this.r];this.r=(this.r+1)%this.buf.length;this.n--;}else out[k]=0;}
    if(this.n===0)this.port.postMessage({empty:true});return true}}
    registerProcessor('ring',Ring)`;
    const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    await playCtx.audioWorklet.addModule(url);URL.revokeObjectURL(url);
    ringNode=new AudioWorkletNode(playCtx,'ring');ringNode.connect(playCtx.destination);
    ringNode.port.onmessage=()=>{if(ringActive){ringActive=false;document.body.classList.remove('speaking');}};
    ringReady=true;
  }catch{ringReady=false;}
}
function bargeIn(level){
  if(ringActive||playSources.length){
    if(level>0.16){if(++bargeCount>=2){stopPlayback();bargeCount=0;}}
    else bargeCount=0;
  }
}
function playPcm24k(b64, rate, opts) {
  opts = opts || {};
  ensurePlayCtx();
  const bytes = P.base64ToBytes(b64);
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  let float = P.pcm16ToFloat(int16);
  if (opts.tts) float = P.processTtsSamples(float, rate || 24000).samples;
  if (!float.length) return null;
  if (opts.live) {
    ensureRing();
    if (ringReady === true && ringNode) {
      ringActive = true; document.body.classList.add('speaking');
      ringNode.port.postMessage({ samples: float }, [float.buffer]);
      return { start: playCtx.currentTime, end: playCtx.currentTime + float.length/24000, gapMs: null };
    }
  }
  const buffer = playCtx.createBuffer(1, float.length, rate || 24000);
  buffer.copyToChannel(float, 0);
  const src = playCtx.createBufferSource();
  src.buffer = buffer; src.connect(playCtx.destination);
  const now = playCtx.currentTime;
  const prevEnd = playHead;
  let gapMs = null;
  if (opts.live) {
    if (diagReadyAt && diag.liveFirstAudioMs == null) {
      diag.liveFirstAudioMs = performance.now() - diagReadyAt; renderDiag();
    }
    if (diagTurnArmed && diagLastVoiceAt) {
      diag.liveTurnMs = performance.now() - diagLastVoiceAt;
      diagTurnArmed = false; renderDiag();
    }
    if (prevEnd && prevEnd < now - 0.02 && playSources.length) { diag.liveUnderruns++; renderDiag(); }
  }
  if (playHead < now) playHead = now + P.PLAYBACK_LEAD_MS / 1000;
  else if (opts.joinGapMs) playHead += opts.joinGapMs / 1000;
  if (opts.tts && prevEnd) gapMs = Math.max(0, (playHead - prevEnd) * 1000);
  const startAt = playHead;
  src.start(playHead);
  playHead += buffer.duration;
  playSources.push(src);
  document.body.classList.add('speaking');
  src.onended = () => {
    playSources = playSources.filter((s) => s !== src);
    if (!playSources.length) { document.body.classList.remove('speaking');
      if (playEndedCb) { const cb=playEndedCb; playEndedCb=null; cb(); } }
  };
  return { start: startAt, end: playHead, gapMs };
}
function stopPlayback() {
  if (ringNode) ringNode.port.postMessage({ clear: true });
  ringActive = false;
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
  ensurePlayCtx(); /* تجهيز التشغيل قبل أول رد */
  talking = true; /* قبل فتح الميك عشان أول قطع صوت ما تضيعش */
  els.talk.textContent = 'وقف الكلام';
  /* الميك والاتصال مع بعض بالتوازي — مش واحد يستنى التاني */
  const micP = startMic().then(() => null, (err) => err);
  const connP = connect();
  const micErr = await micP;
  if (micErr) {
    talking = false;
    const why = P.micErrorAr(micErr);
    setStatus(why);
    bubble('sys', why);
    closeWsIntentionally();
    els.talk.textContent = 'ابدأ الكلام';
    return;
  }
  if (!(await connP)) { stopTalking(false); return; }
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
  closeWsIntentionally();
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
  if (requestPending) return; /* Enter مقفول أثناء الانتظار */
  const text = els.input.value.trim();
  if (!text && !pendingAttachment) return;
  els.input.value = '';
  sendTypedToProvider(text, pendingAttachment);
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
$('settingsBtn').onclick = () => { openSettingsFor(cfg.provider); renderDiag(); };
const diagCopyBtn = $('diagCopyBtn');
if (diagCopyBtn) diagCopyBtn.onclick = async () => {
  renderDiag();
  try { await navigator.clipboard.writeText(P.diagText(diag)); diagCopyBtn.textContent = 'اتنسخت ✅'; }
  catch { diagCopyBtn.textContent = 'انسخ النص اللي فوق يدوياً'; }
  setTimeout(() => { diagCopyBtn.textContent = 'انسخ أرقام القياس'; }, 2000);
};
$('closeSettingsBtn').onclick = () => { els.settings.hidden = true; };
$('voicePreviewBtn').onclick = previewGeminiVoice;
$('ttsPreviewBtn').onclick = () => {
  cfg = { ...cfg, ...collectSettings() };
  speakDevice(els.language.value === 'en' ? 'Hello, I am Noni. This is the device voice.' : 'أهلاً بيك، أنا نوني. ده صوت الجهاز.');
};
$('saveBtn').onclick = async () => {
  const res = await saveFromForm();
  if (!res.ok) {
    bubble('sys', res.error === 'secure-storage-unavailable'
      ? 'التخزين الآمن غير متاح على الجهاز ده، المفتاح ما اتحفظش' : (res.error || 'الحفظ فشل'));
    return;
  }
  updateAttachState();
  closeWsIntentionally();
  els.settings.hidden = true;
  renderPicker();
  setStatus(cfg.provider === 'gemini'
    ? 'اتحفظت الإعدادات — دوس ابدأ الكلام أو اكتب'
    : 'اتحفظت الإعدادات — اكتب تحت والرد هيظهر ويتقال بصوت الجهاز');
};
async function clearProviderKey(id) {
  const r = await window.noni.clearKey(id);
  if (r.hasKeys) hasKeys = { ...hasKeys, ...r.hasKeys };
  delete cfg.providerStatus[id];
  refreshKeyStatuses();
}

async function testProvider(id) {
  const def = P.providerById(id);
  const r0 = refs[id];
  r0.result.textContent = 'بختبر…';
  const saved = await saveFromForm();
  if (!saved.ok) { r0.result.textContent = '❌ ' + (saved.error || 'الحفظ فشل'); return; }
  const r = await window.noni.testProvider({
    provider: id, baseUrl: (cfg.baseUrls || {})[id] || ''
  });
  if (!r.ok) {
    const reason = r.error === 'no-key'
      ? 'مفيش مفتاح محفوظ — الصق المفتاح الأول' : r.error;
    if (r.error !== 'no-key') setProviderStatus(id, { state: 'error', reason, at: Date.now() });
    r0.result.textContent = '❌ فشل اختبار ' + def.name + ': ' + reason;
    return;
  }
  setProviderStatus(id, { state: 'ok', at: Date.now() });
  const models = id === 'gemini' ? (r.liveModels || []) : (r.models || []);
  if (id === 'gemini' && (r.textModels || []).length) {
    cfg.dynamicTypedModels = r.textModels.slice(0, 100);
    if (!cfg.dynamicTypedModels.includes(cfg.geminiTypedModel)) {
      cfg.geminiTypedModel = cfg.dynamicTypedModels[0];
    }
    renderPicker();
  }
  if (models.length) {
    cfg.dynamicModels = { ...cfg.dynamicModels, [id]: models.slice(0, 300) };
    if (!providerModelOptions(id).includes(cfg.models[id].model)) cfg.models[id].model = models[0];
    fillProviderModels(id);
    refs[id].model.value = cfg.models[id].model;
    await saveFromForm();
  }
  r0.result.textContent = '✅ شغال — الاتصال بـ' + def.name + ' تمام. '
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
