'use strict';
const { app, BrowserWindow, ipcMain, safeStorage, Tray, Menu, nativeImage, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { ICON_PNG_BASE64, TRAY_PNG_BASE64 } = require('./icon-data');
const { PROVIDERS: PROVIDER_DEFS, providerById, modelsFromResponse, preferFreeModels } = require('./live-protocol');

let win = null;
let tray = null;
let trayReady = false;
let quitting = false;

/* نسخة واحدة بس: فتح البرنامج تاني يظهر النافذة الموجودة */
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
/* خروج حقيقي: نضّف الميك والاتصال في الواجهة الأول، وبعدين اقفل */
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
/* مفتاح Gemini القديم يفضل مكانه عشان التحديث ما يضيّعش المفتاح المحفوظ */
const keyPath = (provider) => path.join(app.getPath('userData'),
  provider === 'gemini' ? 'gemini-key.bin' : provider + '-key.bin');

function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); }
  catch { return {}; }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2));
}
function readKey(provider) {
  try {
    if (!fs.existsSync(keyPath(provider))) return null;
    return safeStorage.decryptString(fs.readFileSync(keyPath(provider)));
  } catch { return null; }
}
function hasKeys() {
  const out = {};
  for (const p of PROVIDERS) out[p] = fs.existsSync(keyPath(p));
  return out;
}
function cleanBaseUrl(u) {
  const base = String(u || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  const url = new URL(base);
  if (url.protocol !== 'https:') throw new Error('رابط الخدمة لازم يكون https');
  return base;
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
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  try {
    fs.mkdirSync(path.dirname(windowStatePath()), { recursive: true });
    fs.writeFileSync(windowStatePath(), JSON.stringify(win.getBounds()));
  } catch {}
}

function createWindow() {
  const saved = readWindowState();
  win = new BrowserWindow({
    width: saved.width || 470, height: saved.height || 600, center: !(Number.isFinite(saved.x) && Number.isFinite(saved.y)),
    ...(Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { x: saved.x, y: saved.y } : {}),
    minWidth: 400, minHeight: 520,
    title: 'Noni Live', backgroundColor: '#0b1020', autoHideMenuBar: true,
    icon: nativeImage.createFromDataURL('data:image/png;base64,' + ICON_PNG_BASE64),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  let saveTimer = null;
  const queueSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveWindowState, 400); };
  win.on('resize', queueSave);
  win.on('move', queueSave);
  /* القفل يصغّر جنب الساعة بس لو الأيقونة موجودة فعلاً، غير كده يخرج خالص */
  win.on('close', (e) => {
    saveWindowState();
    if (!quitting && trayReady) { e.preventDefault(); win.hide(); }
    else { quitting = true; app.isQuitting = true; }
  });
}

app.whenReady().then(() => {
  if (!gotLock) return;
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');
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

ipcMain.handle('settings:get', () => {
  const s = readSettings();
  const keys = hasKeys();
  return { ...s, hasKey: keys.gemini, hasKeys: keys, secureStorage: safeStorage.isEncryptionAvailable() };
});

ipcMain.handle('settings:save', (_e, s) => {
  const { apiKey, apiKeys, ...rest } = s || {};
  writeSettings({ ...readSettings(), ...rest });
  const incoming = { ...(apiKeys || {}) };
  if (apiKey) incoming.gemini = apiKey;
  for (const p of PROVIDERS) {
    if (!incoming[p]) continue;
    if (!safeStorage.isEncryptionAvailable()) {
      return { ok: false, error: 'secure-storage-unavailable', hasKeys: hasKeys() };
    }
    fs.mkdirSync(path.dirname(keyPath(p)), { recursive: true });
    fs.writeFileSync(keyPath(p), safeStorage.encryptString(String(incoming[p]).trim()));
  }
  const keys = hasKeys();
  return { ok: true, hasKey: keys.gemini, hasKeys: keys };
});

ipcMain.handle('key:get', (_e, provider) => readKey(PROVIDERS.includes(provider) ? provider : 'gemini'));

ipcMain.handle('key:clear', (_e, provider) => {
  const p = PROVIDERS.includes(provider) ? provider : 'gemini';
  try { fs.unlinkSync(keyPath(p)); } catch {}
  return { ok: true, hasKeys: hasKeys() };
});

const ALLOWED_LINKS = [...new Set(PROVIDER_DEFS.map((p) => new URL(p.keyUrl).hostname))];
ipcMain.handle('link:open', async (_e, url) => {
  try {
    const u = new URL(String(url));
    if (u.protocol !== 'https:' || !ALLOWED_LINKS.includes(u.hostname)) return { ok: false };
    await shell.openExternal(u.toString());
    return { ok: true };
  } catch { return { ok: false }; }
});

/* عنوان المزود من السجل الثابت — الواجهة ما تقدرش تبعتنا لعنوان غريب.
   الاستثناء الوحيد OpenAI: رابط خدمة متوافقة يكتبه المستخدم، https بس. */
function providerBase(def, opts) {
  if (def.id === 'openai' && opts && opts.baseUrl) return cleanBaseUrl(opts.baseUrl);
  return def.baseUrl;
}
function errText(data, status) {
  const m = data && data.error && (data.error.message || data.error);
  return 'http-' + status + (m ? ': ' + String(m).slice(0, 300) : '');
}

/* اختبار اتصال حقيقي لكل مزود: قائمة الموديلات بمفتاح المستخدم */
ipcMain.handle('provider:test', async (_e, opts) => {
  const def = providerById(opts && opts.provider);
  if (!def) return { ok: false, error: 'unknown-provider' };
  const key = readKey(def.id);
  if (!key) return { ok: false, error: 'no-key' };
  try {
    if (def.kind === 'live') {
      const res = await fetch(def.baseUrl + '/v1beta/models?pageSize=200', {
        headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(30000)
      });
      if (!res.ok) return { ok: false, error: 'http-' + res.status };
      const data = await res.json();
      const models = data.models || [];
      const live = models.filter((m) => {
        const name = (m.name || '').replace('models/', '');
        return /live|native-audio/.test(name) || (m.supportedGenerationMethods || []).includes('bidiGenerateContent');
      }).map((m) => (m.name || '').replace('models/', ''));
      return { ok: true, liveModels: live, models: models.map((m) => (m.name || '').replace('models/', '')) };
    }
    if (def.kind === 'anthropic') {
      const res = await fetch(def.baseUrl + '/models?limit=100', {
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        signal: AbortSignal.timeout(30000)
      });
      if (!res.ok) return { ok: false, error: 'http-' + res.status };
      return { ok: true, models: modelsFromResponse(await res.json()) };
    }
    const base = def.modelsBaseUrl || providerBase(def, opts);
    const res = await fetch(base + (def.modelsPath || '/models'), {
      headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(30000)
    });
    if (!res.ok) return { ok: false, error: 'http-' + res.status };
    const models = preferFreeModels(def.id, modelsFromResponse(await res.json()));
    return { ok: true, models: models.slice(0, 300) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

/* دردشة مكتوبة عبر العملية الرئيسية (من غير CORS): Claude بواجهته،
   والباقي متوافق مع OpenAI. الرد نص ويتقال بصوت الجهاز في الواجهة. */
ipcMain.handle('chat:send', async (_e, opts) => {
  const def = providerById(opts && opts.provider);
  if (!def || def.kind === 'live') return { ok: false, error: 'unknown-provider' };
  const key = readKey(def.id);
  if (!key) return { ok: false, error: 'no-key' };
  const model = String((opts && opts.model) || '').trim().slice(0, 200);
  if (!model) return { ok: false, error: 'no-model' };
  const messages = ((opts && opts.messages) || [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .slice(-12)
    .map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 8000) }));
  if (!messages.length) return { ok: false, error: 'no-message' };
  const system = (opts && opts.language) === 'en'
    ? 'You are Noni, a warm friendly assistant. Speak English, keep replies short and natural. You only chat; you cannot control the computer or execute commands.'
    : 'انت نوني، مساعدة ودودة. اتكلمي بالعربي المصري البسيط، وخلي ردودك قصيرة وطبيعية. انت للدردشة بس، ما تقدريش تتحكمي في الكمبيوتر ولا تنفذي أوامر.';
  try {
    if (def.kind === 'anthropic') {
      const res = await fetch(def.baseUrl + '/messages', {
        method: 'POST',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model, max_tokens: 1024, system, messages }),
        signal: AbortSignal.timeout(90000)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: errText(data, res.status), status: res.status };
      const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      return text ? { ok: true, text } : { ok: false, error: 'empty-reply' };
    }
    const res = await fetch(providerBase(def, opts) + '/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, ...messages] }),
      signal: AbortSignal.timeout(90000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: errText(data, res.status), status: res.status };
    const text = ((data.choices && data.choices[0] && data.choices[0].message.content) || '').trim();
    return text ? { ok: true, text } : { ok: false, error: 'empty-reply' };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});
