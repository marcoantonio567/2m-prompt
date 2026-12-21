const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('assistant', {
  do: (name, ...args) => ipcRenderer.invoke('assistant:do', name, ...args),
  onEvent: (cb) => ipcRenderer.on('assistant:event', (_e, ev) => cb(ev)),
});
