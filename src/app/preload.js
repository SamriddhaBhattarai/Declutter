'use strict';
// The ONLY things the window can ask for. It has no access to the disk. It refers to
// files by the ids it was given, and the main process checks every request.
const { contextBridge, ipcRenderer } = require('electron');

const ask = name => input => ipcRenderer.invoke(name, input);
contextBridge.exposeInMainWorld('declutter', {
  home: ask('home'),
  addFolder: ask('add-folder'),
  toggleFolder: ask('toggle-folder'),
  setExtras: ask('set-extras'),
  forgetKept: ask('forget-kept'),
  scan: ask('scan'),
  cancelScan: ask('cancel-scan'),
  decide: ask('decide'),
  undo: ask('undo'),
  show: ask('show'),
  move: ask('move'),
  held: ask('held'),
  restore: ask('restore'),
  recycle: ask('recycle'),
  onProgress: callback => ipcRenderer.on('progress', (_event, p) => callback(p))
});
