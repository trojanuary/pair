const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('pairedxFiles', {
  ready: () => ipcRenderer.invoke('reader-ready'),
  open: () => ipcRenderer.invoke('pick-pdf'),
  drop: files => ipcRenderer.invoke('drop-pdfs', files.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  save: document => ipcRenderer.invoke('save-pdf', document),
  saveHTML: (name, html) => ipcRenderer.invoke('share-html', name, html),
  readKeys: () => ipcRenderer.invoke('read-keys'),
  storeKeys: keys => ipcRenderer.invoke('store-keys', keys),
  onCommand: callback => { ipcRenderer.on('reader-command', (_, action, value) => callback(action, value)); },
});
