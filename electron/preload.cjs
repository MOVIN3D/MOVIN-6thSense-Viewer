const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('viewerWindow', {
  setInspectorMinimumHeight: (height) => ipcRenderer.send('viewer:inspector-min-height', height),
});
