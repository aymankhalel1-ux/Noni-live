'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('noni', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  getKey: (provider) => ipcRenderer.invoke('key:get', provider),
  clearKey: (provider) => ipcRenderer.invoke('key:clear', provider),
  testProvider: (opts) => ipcRenderer.invoke('provider:test', opts),
  sendChat: (opts) => ipcRenderer.invoke('chat:send', opts),
  openLink: (url) => ipcRenderer.invoke('link:open', url),
  quit: () => ipcRenderer.invoke('app:quit'),
  onCleanup: (cb) => ipcRenderer.on('app:cleanup', () => cb())
});
