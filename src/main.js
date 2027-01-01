'use strict';
const { app, BrowserWindow, ipcMain, safeStorage, Tray, Menu, nativeImage, session } = require('electron');
const fs = require('fs');
const path = require('path');

let win = null;
let tray = null;

const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const keyPath = () => path.join(app.getPath('userData'), 'gemini-key.bin');

function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); }
  catch { return {}; }
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2));
}

function createWindow() {
  win = new BrowserWindow({
    width: 520, height: 780, minWidth: 420, minHeight: 600,
    title: 'Noni Live', backgroundColor: '#0b1020', autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); win.hide(); } });
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'media');
  });
  createWindow();
  try {
    tray = new Tray(nativeImage.createEmpty());
    tray.setToolTip('Noni Live');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'افتح نوني لايف', click: () => { win.show(); win.focus(); } },
      { label: 'خروج', click: () => { app.isQuitting = true; app.quit(); } }
    ]));
    tray.on('click', () => { win.show(); win.focus(); });
  } catch { /* الأيقونة اختيارية */ }
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (win) win.show(); else createWindow(); });

ipcMain.handle('settings:get', () => {
  const s = readSettings();
  return { ...s, hasKey: fs.existsSync(keyPath()), secureStorage: safeStorage.isEncryptionAvailable() };
});

ipcMain.handle('settings:save', (_e, s) => {
  const { apiKey, ...rest } = s || {};
  writeSettings({ ...readSettings(), ...rest });
  if (apiKey) {
    if (!safeStorage.isEncryptionAvailable()) {
      return { ok: false, error: 'secure-storage-unavailable' };
    }
    fs.mkdirSync(path.dirname(keyPath()), { recursive: true });
    fs.writeFileSync(keyPath(), safeStorage.encryptString(apiKey));
  }
  return { ok: true, hasKey: fs.existsSync(keyPath()) };
});

ipcMain.handle('key:get', () => {
  try {
    if (!fs.existsSync(keyPath())) return null;
    return safeStorage.decryptString(fs.readFileSync(keyPath()));
  } catch { return null; }
});

ipcMain.handle('key:clear', () => {
  try { fs.unlinkSync(keyPath()); } catch {}
  return { ok: true };
});

/* اختبار اتصال حقيقي: قائمة الموديلات بمفتاح المستخدم */
ipcMain.handle('provider:test', async () => {
  let key = null;
  try { key = safeStorage.decryptString(fs.readFileSync(keyPath())); } catch {}
  if (!key) return { ok: false, error: 'no-key' };
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
      headers: { 'x-goog-api-key': key }
    });
    if (!res.ok) return { ok: false, error: 'http-' + res.status };
    const data = await res.json();
    const live = (data.models || [])
      .map((m) => (m.name || '').replace('models/', ''))
      .filter((n) => /live|native-audio/.test(n));
    return { ok: true, liveModels: live };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});
