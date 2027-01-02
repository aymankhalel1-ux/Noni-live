'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('noni', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  /* مفتاح Gemini بس اللي يطلع للواجهة (اتصال Live) — باقي المفاتيح في العملية الرئيسية */
  getKey: (provider) => ipcRenderer.invoke('key:get', provider),
  clearKey: (provider) => ipcRenderer.invoke('key:clear', provider),
  testProvider: (opts) => ipcRenderer.invoke('provider:test', opts),
  sendChat: (opts) => ipcRenderer.invoke('chat:send', opts),
  cancelChat: (requestId) => ipcRenderer.invoke('chat:cancel', requestId),
  transcribe: (opts) => ipcRenderer.invoke('gemini:transcribe', opts),
  geminiTts: (opts) => ipcRenderer.invoke('gemini:tts', opts),
  getVersion: () => ipcRenderer.invoke('app:version'),
  openLink: (url) => ipcRenderer.invoke('link:open', url),
  quit: () => ipcRenderer.invoke('app:quit'),
  onCleanup: (cb) => ipcRenderer.on('app:cleanup', () => cb())
});
