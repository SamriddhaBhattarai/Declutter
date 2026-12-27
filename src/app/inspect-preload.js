'use strict';
// The small window can do two things only: ask what is being looked at, and answer.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('inspecting', {
  item: () => ipcRenderer.invoke('inspect-item'),
  decide: choice => ipcRenderer.invoke('inspect-decide', choice),
  onChange: callback => ipcRenderer.on('inspect', () => callback())
});
