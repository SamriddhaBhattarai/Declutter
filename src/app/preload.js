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
  open: ask('open'),
  apps: ask('apps'),
  uninstallPage: ask('uninstall-page'),
  protectFolder: ask('protect-folder'),
  unprotectFolder: ask('unprotect-folder'),
  move: ask('move'),
  held: ask('held'),
  restore: ask('restore'),
  recycle: ask('recycle'),
  tidyPlan: ask('tidy-plan'),
  tidyChoose: ask('tidy-choose'),
  tidyUsual: ask('tidy-usual'),
  tidyMove: ask('tidy-move'),
  tidyUndo: ask('tidy-undo'),
  look: ask('look'),
  putHere: ask('put-here'),
  makeFolder: ask('make-folder'),
  forgetEverything: ask('forget-everything'),
  updates: ask('updates'),
  setUpdates: ask('set-updates'),
  checkUpdates: ask('check-updates'),
  getUpdate: ask('get-update'),
  onInspected: callback => ipcRenderer.on('inspected', (_event, answer) => callback(answer)),
  onProgress: callback => ipcRenderer.on('progress', (_event, p) => callback(p))
});
