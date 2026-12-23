const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ipcRenderer', {
  on: (channel, listener) => { ipcRenderer.on(channel, (event, ...args) => listener(event, ...args)); },
  off: (channel, listener) => { ipcRenderer.off(channel, listener); },
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
});
contextBridge.exposeInMainWorld('testHost', { call: (name, ...args) => ipcRenderer.invoke('test', name, ...args) });
