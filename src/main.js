'use strict';
const { app, BrowserWindow, ipcMain, safeStorage, Tray, Menu, nativeImage, session, shell, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { ICON_PNG_BASE64, TRAY_PNG_BASE64 } = require('./icon-data');
const P = require('../shared/protocol.js');
const { PROVIDERS: PROVIDER_DEFS, providerById } = P;

let win = null;
let tray = null;
let trayReady = false;
let quitting = false;
const activeChats = new Map(); /* requestId -> AbortController */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on('second-instance', () => {
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
});

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function requestQuit() {
  if (quitting) return;
  quitting = true; app.isQuitting = true;
  saveWindowState();
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('app:cleanup'); } catch {}
    setTimeout(() => app.quit(), 350);
  } else app.quit();
}
function createTray() {
  try {
    let icon = nativeImage.createFromDataURL('data:image/png;base64,' + TRAY_PNG_BASE64);
    if (icon.isEmpty()) return false;
    icon = icon.resize({ width: 32, height: 32 });
    tray = new Tray(icon);
    tray.setToolTip('نوني لايف — Noni Live');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'افتح نوني لايف', click: showWindow },
      { type: 'separator' },
      { label: 'خروج', click: requestQuit }
    ]));
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
    trayReady = true;
    return true;
  } catch (err) { console.log('[noni] tray unavailable:', err && err.message); tray = null; trayReady = false; return false; }
}

const PROVIDERS = PROVIDER_DEFS.map((p) => p.id);
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const keyPath = (provider) => path.join(app.getPath('userData'),
  provider === 'gemini' ? 'gemini-key.bin' : provider + '-key.bin');

/* كتابة ذرية: ملف مؤقت + rename عشان انقطاع ما يبوّظش الإعدادات */
function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); }
  catch { return {}; }
}
function writeSettings(s) { atomicWrite(settingsPath(), JSON.stringify(s, null, 2)); }
function readKey(provider) {
  try {
    if (!fs.existsSync(keyPath(provider))) return null;
    const key = safeStorage.decryptString(fs.readFileSync(keyPath(provider)));
    return key && key.trim() ? key : null;
  } catch { return null; }
}
/* «عنده مفتاح» يعني المفتاح بيتفك فعلاً، مش مجرد ملف موجود */
function hasKeys() {
  const out = {};
  for (const p of PROVIDERS) out[p] = !!readKey(p);
  return out;
}
/* تنقية الإعدادات المحفوظة: مزود اتشال يرجع Gemini، وباقي الخرائط تتقلم */
function sanitizeSettings(s) {
  const out = { ...(s || {}) };
  out.provider = P.resolveProviderId(out.provider);
  for (const field of ['models', 'dynamicModels', 'providerStatus', 'baseUrls']) {
    if (out[field] && typeof out[field] === 'object') {
      const clean = {};
      for (const id of PROVIDERS) if (out[field][id] !== undefined) clean[id] = out[field][id];
      out[field] = clean;
    }
  }
  delete out.claudeModel; delete out.claudeManualModel;
  delete out.openaiModel; delete out.openaiManualModel; delete out.openaiBaseUrl;
  return out;
}

const windowStatePath = () => path.join(app.getPath('userData'), 'window-state.json');
function readWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(windowStatePath(), 'utf8'));
    const out = {};
    if (Number.isFinite(s.width)) out.width = Math.min(900, Math.max(400, Math.round(s.width)));
    if (Number.isFinite(s.height)) out.height = Math.min(1000, Math.max(520, Math.round(s.height)));
    if (Number.isFinite(s.x)) out.x = Math.round(s.x);
    if (Number.isFinite(s.y)) out.y = Math.round(s.y);
    return out;
  } catch { return {}; }
}
/* النافذة المحفوظة لازم تبقى باينة على شاشة موصلة فعلاً */
function validatedBounds(saved) {
  const width = saved.width || 470;
  const height = saved.height || 600;
  if (!Number.isFinite(saved.x) || !Number.isFinite(saved.y)) return { width, height, center: true };
  try {
    const displays = screen.getAllDisplays();
    const visible = displays.some((d) => {
      const a = d.workArea;
      const overlapX = Math.min(saved.x + width, a.x + a.width) - Math.max(saved.x, a.x);
      const overlapY = Math.min(saved.y + height, a.y + a.height) - Math.max(saved.y, a.y);
      return overlapX >= 120 && overlapY >= 60;
    });
    if (!visible) return { width, height, center: true };
    const nearest = screen.getDisplayNearestPoint({ x: saved.x, y: saved.y }).workArea;
    return {
      width: Math.min(width, nearest.width), height: Math.min(height, nearest.height),
      x: Math.min(Math.max(saved.x, nearest.x - width + 120), nearest.x + nearest.width - 120),
      y: Math.min(Math.max(saved.y, nearest.y), nearest.y + nearest.height - 60),
      center: false
    };
  } catch { return { width, height, center: true }; }
}
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  try { atomicWrite(windowStatePath(), JSON.stringify(win.getBounds())); } catch {}
}

const ALLOWED_LINKS = [...new Set(PROVIDER_DEFS.map((p) => new URL(p.keyUrl).hostname))];
function isAllowedExternal(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' && ALLOWED_LINKS.includes(u.hostname);
  } catch { return false; }
}

function createWindow() {
  const b = validatedBounds(readWindowState());
  win = new BrowserWindow({
    width: b.width, height: b.height, center: b.center,
    ...(b.center ? {} : { x: b.x, y: b.y }),
    minWidth: 400, minHeight: 520,
    title: 'Noni Live', backgroundColor: '#0b1020', autoHideMenuBar: true,
    icon: nativeImage.createFromDataURL('data:image/png;base64,' + ICON_PNG_BASE64),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  /* ما نتنقلش بره ملف الواجهة؛ الروابط المسموحة تتفتح في المتصفح */
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) {
      e.preventDefault();
      if (isAllowedExternal(url)) shell.openExternal(url).catch(() => {});
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternal(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  let saveTimer = null;
  const queueSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveWindowState, 400); };
  win.on('resize', queueSave);
  win.on('move', queueSave);
  win.on('close', (e) => {
    saveWindowState();
    if (!quitting && trayReady) { e.preventDefault(); win.hide(); }
    else { quitting = true; app.isQuitting = true; }
  });
}

app.whenReady().then(() => {
  if (!gotLock) return;
  /* الميك لصفحتنا المحلية بس */
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    const url = (wc && wc.getURL && wc.getURL()) || '';
    cb(permission === 'media' && url.startsWith('file://'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
    const origin = requestingOrigin || ((wc && wc.getURL && wc.getURL()) || '');
    return permission === 'media' && String(origin).startsWith('file://');
  });
  createWindow();
  createTray();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', showWindow);
app.on('before-quit', () => {
  quitting = true; app.isQuitting = true;
  saveWindowState();
  if (win && !win.isDestroyed()) { try { win.webContents.send('app:cleanup'); } catch {} }
  if (tray) { try { tray.destroy(); } catch {} tray = null; trayReady = false; }
});

ipcMain.handle('app:quit', () => { requestQuit(); return { ok: true }; });
ipcMain.handle('app:version', () => app.getVersion());

ipcMain.handle('settings:get', () => {
  const s = sanitizeSettings(readSettings());
  const keys = hasKeys();
  return { ...s, hasKey: keys.gemini, hasKeys: keys,
           secureStorage: safeStorage.isEncryptionAvailable(), version: app.getVersion() };
});

ipcMain.handle('settings:save', (_e, s) => {
  const { apiKey, apiKeys, hasKey, hasKeys: _hk, secureStorage, version, ...rest } = s || {};
  /* رابط خدمة مخصص: https عام بس، وإلا ما نحفظش حاجة ونقول السبب */
  if (rest.baseUrls && typeof rest.baseUrls === 'object') {
    for (const id of PROVIDERS) {
      const v = rest.baseUrls[id];
      if (v) {
        try { rest.baseUrls[id] = P.cleanBaseUrl(v); }
        catch (err) { return { ok: false, error: err.message, hasKeys: hasKeys() }; }
      }
    }
  }
  writeSettings(sanitizeSettings({ ...readSettings(), ...rest }));
  const incoming = { ...(apiKeys || {}) };
  if (apiKey) incoming.gemini = apiKey;
  for (const p of PROVIDERS) {
    if (!incoming[p]) continue;
    if (!safeStorage.isEncryptionAvailable()) {
      return { ok: false, error: 'secure-storage-unavailable', hasKeys: hasKeys() };
    }
    atomicWrite(keyPath(p), safeStorage.encryptString(String(incoming[p]).trim()));
  }
  const keys = hasKeys();
  return { ok: true, hasKey: keys.gemini, hasKeys: keys };
});

/* مفتاح Gemini بس يطلع للواجهة (WebSocket Live) — الباقي ما يسيبش العملية الرئيسية */
ipcMain.handle('key:get', (_e, provider) => (provider === 'gemini' ? readKey('gemini') : null));

ipcMain.handle('key:clear', (_e, provider) => {
  const p = PROVIDERS.includes(provider) ? provider : 'gemini';
  try { fs.unlinkSync(keyPath(p)); } catch {}
  const s = sanitizeSettings(readSettings());
  if (s.providerStatus) { delete s.providerStatus[p]; writeSettings(s); }
  return { ok: true, hasKeys: hasKeys() };
});

ipcMain.handle('link:open', async (_e, url) => {
  if (!isAllowedExternal(url)) return { ok: false };
  try { await shell.openExternal(new URL(String(url)).toString()); return { ok: true }; }
  catch { return { ok: false }; }
});

/* عنوان المزود: الرسمي افتراضياً؛ رابط مخصص https عام للمزودين المكتوبين
   (Gemini ثابت لأن الصوت الفوري على عنوانه الرسمي). */
function providerBase(def, opts) {
  if (def.id !== 'gemini' && opts && opts.baseUrl) return P.cleanBaseUrl(opts.baseUrl);
  return def.baseUrl;
}
async function fetchJson(url, init) {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  return { res, data };
}
function failFrom(status, data) {
  const e = P.parseProviderError(status, data);
  return { ok: false, error: e.display, providerMessage: e.providerMessage, status: e.status };
}
let geminiTextCache = null;
async function geminiTextModels(key, signal) {
  if (geminiTextCache) return geminiTextCache;
  try {
    const { res, data } = await fetchJson(providerById('gemini').baseUrl + '/v1beta/models?pageSize=200', {
      headers: { 'x-goog-api-key': key }, signal: signal || AbortSignal.timeout(30000)
    });
    if (res.ok) geminiTextCache = data.models || [];
  } catch {}
  return geminiTextCache || [];
}
/* كتابة/إملاء/صور Gemini: جرّب المختار، ولو اتقفل (404) اللي بعده من قائمة مفتاحك */
async function geminiGenerate(key, preferred, makeBody, signal) {
  const models = await geminiTextModels(key, signal);
  const saved = readSettings().geminiTypedModel;
  const chain = P.geminiTypedChain(preferred || saved, models);
  let last = null;
  for (const model of chain.slice(0, 6)) {
    const { res, data } = await fetchJson(
      providerById('gemini').baseUrl + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify(makeBody(model)), signal
      });
    if (res.ok) {
      const text = P.extractGeminiText(data);
      if (text) {
        try { writeSettings(sanitizeSettings({ ...readSettings(), geminiTypedModel: model })); } catch {}
        return { ok: true, text, modelUsed: model };
      }
      last = { ok: false, error: P.emptyReplyError().display };
      continue;
    }
    last = failFrom(res.status, data);
    if (!P.isModelUnavailable(res.status, last.providerMessage)) return last;
  }
  return last || { ok: false, error: 'مفيش موديل كتابة متاح لمفتاحك دلوقتي' };
}
function networkFail(err) {
  if (err && err.name === 'AbortError') {
    return { ok: false, error: 'الطلب اتلغى', cancelled: true };
  }
  if (err && err.name === 'TimeoutError') {
    return { ok: false, error: 'المزود ما ردش في الوقت — اتأكد من الإنترنت وجرب تاني' };
  }
  return { ok: false, error: 'مش قادرة أوصل للمزود — اتأكد من الإنترنت (' + String((err && err.message) || err) + ')' };
}

ipcMain.handle('provider:test', async (_e, opts) => {
  const def = providerById(opts && opts.provider);
  if (!def) return { ok: false, error: 'مزود مش معروف' };
  const key = readKey(def.id);
  if (!key) return { ok: false, error: 'no-key' };
  try {
    if (def.kind === 'live') {
      const { res, data } = await fetchJson(def.baseUrl + '/v1beta/models?pageSize=200', {
        headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(30000)
      });
      if (!res.ok) return failFrom(res.status, data);
      const models = data.models || [];
      geminiTextCache = models;
      return { ok: true, liveModels: P.liveModelsFrom(models),
               textModels: P.geminiTextModelsFrom(models),
               models: models.map((m) => (m.name || '').replace('models/', '')) };
    }
    const { res, data } = await fetchJson(providerBase(def, opts) + '/models', {
      headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) return failFrom(res.status, data);
    const models = P.preferFreeModels(def.id, P.modelsFromResponse(data));
    return { ok: true, models: models.slice(0, 300) };
  } catch (err) {
    if (err && /رابط الخدمة/.test(err.message || '')) return { ok: false, error: err.message };
    return networkFail(err);
  }
});

/* مرفق جاي من الواجهة: نتحقق من النوع والحجم والبوابة هنا كمان */
function sanitizeAttachment(att) {
  if (!att || typeof att !== 'object') return null;
  const kind = ['image', 'video', 'pdf', 'text', 'audio'].includes(att.kind) ? att.kind : null;
  if (!kind) return null;
  const out = { kind, name: String(att.name || kind).slice(0, 200),
                mimeType: String(att.mimeType || ''), size: Number(att.size) || 0 };
  if (kind === 'text' || kind === 'audio') out.text = String(att.text || '').slice(0, 200 * 1024);
  else out.dataBase64 = String(att.dataBase64 || '');
  if (!out.size && out.dataBase64) out.size = Math.floor(out.dataBase64.length * 3 / 4);
  if (!out.size && out.text) out.size = out.text.length;
  return out;
}

ipcMain.handle('chat:cancel', (_e, requestId) => {
  const c = activeChats.get(String(requestId || ''));
  if (c) c.abort();
  return { ok: !!c };
});

/* دردشة مكتوبة عبر العملية الرئيسية: Gemini بـgenerateContent بنفس مفتاح
   الصوت الفوري، والباقي متوافق مع OpenAI. الرد نص ويتقال بصوت الجهاز. */
ipcMain.handle('chat:send', async (_e, opts) => {
  const def = providerById(opts && opts.provider);
  if (!def) return { ok: false, error: 'مزود مش معروف' };
  const key = readKey(def.id);
  if (!key) return { ok: false, error: 'no-key' };
  const model = String((opts && opts.model) || '').trim().slice(0, 200);
  if (!model && def.id !== 'gemini') return { ok: false, error: 'no-model' };
  const messages = ((opts && opts.messages) || [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .slice(-12)
    .map((m) => ({ role: m.role, content: String(m?.content || '').slice(0, 8000) }));
  if (!messages.length) return { ok: false, error: 'no-message' };
  const attachment = sanitizeAttachment(opts && opts.attachment);
  const check = P.validateAttachment(def.id, model, attachment);
  if (!check.ok) return { ok: false, error: check.reason };
  const language = (opts && opts.language) === 'en' ? 'en' : 'ar';
  const controller = new AbortController();
  const requestId = String((opts && opts.requestId) || '');
  if (requestId) activeChats.set(requestId, controller);
  const signal = AbortSignal.any([AbortSignal.timeout(120000), controller.signal]);
  try {
    if (def.id === 'gemini') {
      const preferred = String((opts && opts.typedModel) || '').trim()
        || (/live|native-audio/.test(model) ? '' : model);
      return await geminiGenerate(key, preferred,
        (m) => P.buildGeminiRequest({ model: m, language, messages, attachment }), signal);
    }
    const { res, data } = await fetchJson(providerBase(def, opts) + '/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(P.buildOpenAIRequest({ model, language, messages, attachment })),
      signal
    });
    if (!res.ok) return failFrom(res.status, data);
    const text = P.extractOpenAIText(data);
    return text ? { ok: true, text } : { ok: false, error: P.emptyReplyError().display };
  } catch (err) {
    if (err && /رابط الخدمة/.test(err.message || '')) return { ok: false, error: err.message };
    return networkFail(err);
  } finally {
    if (requestId) activeChats.delete(requestId);
  }
});

/* تفريغ صوت (إملاء الميك أو ملف صوتي) بمفتاح Gemini — النص يرجع للواجهة
   يتحط في خانة الكتابة أو يتبعت كنص لأي مزود، من غير إرسال تلقائي. */
ipcMain.handle('gemini:transcribe', async (_e, opts) => {
  const key = readKey('gemini');
  if (!key) {
    return { ok: false, error: 'no-gemini-key',
             display: 'الإملاء وتفريغ الصوت محتاجين مفتاح Gemini — حطه في الإعدادات مرة واحدة' };
  }
  const mimeType = String((opts && opts.mimeType) || '');
  const dataBase64 = String((opts && opts.dataBase64) || '');
  if (!P.AUDIO_MIMES.includes(mimeType)) {
    return { ok: false, error: 'نوع الصوت مش مدعوم — wav أو mp3 أو ogg أو m4a' };
  }
  if (!dataBase64 || dataBase64.length > Math.ceil(P.ATTACH_LIMITS.audio * 4 / 3) + 1024) {
    return { ok: false, error: 'الملف الصوتي كبير — الحد الأقصى 15MB' };
  }
  const language = (opts && opts.language) === 'en' ? 'en' : 'ar';
  const prompt = language === 'en'
    ? 'Transcribe this audio exactly as spoken. Return only the transcription text, nothing else.'
    : 'فرّغ الصوت ده نصاً زي ما اتقال بالظبط. رجّع نص التفريغ بس من غير أي كلام زيادة.';
  try {
    const r = await geminiGenerate(key, String((opts && opts.typedModel) || ''),
      () => ({ contents: [{ role: 'user', parts: [
        { text: prompt }, { inlineData: { mimeType, data: dataBase64 } }
      ] }] }), AbortSignal.timeout(120000));
    return r.ok ? r : (r.error && /فاضي/.test(r.error)
      ? { ok: false, error: 'ما سمعتش كلام واضح — جرب تاني وقرّب من الميك' } : r);
  } catch (err) { return networkFail(err); }
});

/* قراءة الرد بصوت Gemini لما صوت الجهاز العربي مش موجود */
ipcMain.handle('gemini:tts', async (_e, opts) => {
  const key = readKey('gemini');
  if (!key) return { ok: false, error: 'مفيش مفتاح Gemini محفوظ' };
  const text = String((opts && opts.text) || '').slice(0, 4000);
  if (!text.trim()) return { ok: false, error: 'مفيش نص يتقري' };
  try {
    const models = await geminiTextModels(key, AbortSignal.timeout(15000));
    let last = null;
    const pref=String((opts&&opts.ttsModel)||'').trim(); const ttsList=[...new Set([pref,...P.ttsModelsFrom(models)].filter(Boolean))].slice(0,5);
    for (const model of ttsList) {
      const { res, data } = await fetchJson(
        providerById('gemini').baseUrl + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
          method: 'POST',
          headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify(P.buildTtsBody(text, (opts && opts.voice) || 'Aoede',
            (opts && opts.language) === 'en' ? 'en' : 'ar')),
          signal: AbortSignal.timeout(60000)
        });
      if (res.ok) {
        const audio = P.extractGeminiAudio(data);
        if (audio) return { ok: true, audio: audio.data, sampleRate: audio.sampleRate, modelUsed: model };
        last = { ok: false, error: 'موديل الصوت رد من غير صوت' };
        continue;
      }
      last = failFrom(res.status, data);
      if (!P.isModelUnavailable(res.status, last.providerMessage)) return last;
    }
    return last || { ok: false, error: 'مفيش موديل صوت Gemini متاح لمفتاحك' };
  } catch (err) { return networkFail(err); }
});
