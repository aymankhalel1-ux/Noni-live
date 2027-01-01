'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('noni', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  getKey: () => ipcRenderer.invoke('key:get'),
  clearKey: () => ipcRenderer.invoke('key:clear'),
  testProvider: () => ipcRenderer.invoke('provider:test')
});
