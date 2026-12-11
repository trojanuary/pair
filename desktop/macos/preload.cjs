const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('pairedxFiles', {
  ready: () => ipcRenderer.invoke('reader-ready'),
  open: () => ipcRenderer.invoke('pick-files'),
  drop: files => ipcRenderer.invoke('drop-files', files.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  save: document => ipcRenderer.invoke('save-pdf', document),
  saveHTML: (name, html) => ipcRenderer.invoke('share-html', name, html),
  exportNotes: (name, pageSize) => ipcRenderer.invoke('export-notes', name, pageSize),
  providerStatus: () => ipcRenderer.invoke('provider-status'),
  storeKeys: changes => ipcRenderer.invoke('set-provider-keys', changes),
  requestAI: (kind, request) => ipcRenderer.invoke('ask-provider', kind, request),
  onCommand: callback => { ipcRenderer.on('reader-command', (_, action, value) => callback(action, value)); },
});
