'use strict';
// MAIN PROCESS: owns the window, checks every request from it, and asks the user
// with a real Windows dialog before anything moves. The page cannot fake that dialog.

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, screen, session: sessions, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createPolicy, ReviewSession, explain } = require('../engine');
const { safeForDisplay } = require('../engine/files');
const { Link } = require('./link');
const { howToOpen } = require('./opening');
const { makePrivate } = require('./private-folder');
const { Store } = require('./store');
const { makePractice, latestPractice } = require('./practice');
const { createOrganiser, everyday } = require('./organise');
const { PAGE, newestVersion, isNewer } = require('./updates');

const ORIGIN = 'app://declutter';
const UI = path.join(__dirname, '..', '..', 'ui');
// The installed app cannot write next to its own files, so practice files go in the user's folder.
const PRACTICE = app.isPackaged ? path.join(app.getPath('home'), 'Declutter Practice Files') : path.join(__dirname, '..', '..', '.demo');
const HOLDING_NAME = 'Declutter Holding Area';
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
const PRACTICE_APPS = [['Old Puzzle Game', 'Example Studio', '1.2', 2.4e9, '2023-02-11'], ['Photo Editor', 'Example Soft', '9.0', 8.1e8, '2024-06-02'],
  ['Music Player', 'Example Audio', '4.4', 1.2e8, '2025-09-20']].map(([name, publisher, version, size, installed]) => ({ name, publisher, version, size, installed }));
const PREVIEWS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob:; connect-src 'self'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'; webrtc 'block'";
const ORDER = ['duplicate', 'temp', 'installer', 'large', 'leftover', 'screenshot', 'photo'];
// Nothing is lost by clearing these. For every other type, only the user can know.
const SAFE = new Set(['duplicate', 'temp']);

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
app.enableSandbox();
// Declutter needs no internet, so the browser engine gets none: no name lookups here, and no
// video-call channel below, which ignores the other blocks. A taken-over page has no way out.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let inspector = null;       // the small Keep/Delete window shown while a file is open
let inspected = null;
let store = null;
let cache = null;
let mode = null;            // where we are working: practice files or chosen folders
let items = new Map();      // id -> suggestion, including its real path (never sent to the page)
let review = new ReviewSession([]);
let held = new Map();       // id -> held file, for previews
let busy = null;
let scanCount = 0;

const send = p => { if (win && !win.isDestroyed()) win.webContents.send('progress', p); };
const scanner = new Link('scan', { onProgress: send });
const mover = new Link('move', { onProgress: send, onQuestion: details => (Array.isArray(details) ? confirmMove(details) : organiser.confirm(details.tidy)) });

// ---------------------------------------------------------------- places

const real = p => fsp.realpath(p).catch(() => null);
// Settings are a file on disk that other programs can damage or edit. Folders from it get
// the same checks as a folder picked by hand, and bad ones are skipped.
async function usable(list) {
  const policy = createPolicy();
  const good = [];
  for (const folder of list) {
    const r = await real(folder);
    if (r && !good.includes(r) && !policy.whyBlocked(r) && !policy.whyBlocked(path.join(r, 'x'))) good.push(r);
  }
  return good;
}

const EVERYDAY = { desktop: 'Desktop', downloads: 'Downloads', documents: 'Documents', pictures: 'Pictures', videos: 'Videos', music: 'Music' };

async function practiceMode(root) {
  const pc = path.join(root, 'PC');
  const local = path.join(pc, 'AppData', 'Local');
  const policyOptions = { projectSearchStop: root };
  for (const name of Object.values(EVERYDAY)) fs.mkdirSync(path.join(pc, name), { recursive: true });
  return {
    tidy: await everyday(Object.entries(EVERYDAY).map(([key, name]) => ({ key, name, folder: path.join(pc, name) })), policyOptions),
    practice: true, folders: ['Downloads', 'Pictures', 'Documents', 'OneDrive'].map(n => path.join(pc, n)), downloads: path.join(pc, 'Downloads'),
    temp: path.join(local, 'Temp'), appData: [local], installedNames: ['Blender', 'VLC media player', 'Git', 'Obsidian', 'Firefox'],
    holdings: [path.join(root, 'Holding Area')], logFile: path.join(root, 'log', 'moves.jsonl'), policyOptions,
    now: Date.now() + 60 * 24 * 60 * 60 * 1000 // the files were made just now, so pretend it is later
  };
}

async function realMode() {
  const home = app.getPath('home');
  const folders = await usable(store.data.folders);
  const localTemp = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Temp');
  const temp = store.data.temp && process.platform === 'win32' && localTemp ? await real(localTemp) : null;
  const appData = store.data.leftovers && process.platform === 'win32'
    ? [process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean) : [];
  // A rename is instant and safe only within one drive, so each drive gets its own Holding Area.
  // Each person gets their own on a second drive: a folder locked to one Windows account
  // would not work for the others.
  const everydayList = Object.entries(EVERYDAY).map(([key, name]) => { try { const p = app.getPath(key); return { key, name, folder: p === home ? null : p }; } catch { return { key, name, folder: null }; } });
  const tidy = await everyday([...everydayList, ...(await usable(store.data.known)).map(p => ({ key: p, name: path.basename(p), folder: p }))], { userProtected: store.data.protect });
  const person = os.userInfo().username.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
  const drives = new Map();
  for (const folder of [home, ...folders, ...tidy.roots.map(r => r.path)]) {
    const root = path.parse(folder).root.toLowerCase();
    if (!drives.has(root)) drives.set(root, folder === home ? path.join(home, HOLDING_NAME) : path.join(path.parse(folder).root, `${HOLDING_NAME} (${person})`));
  }
  const holdings = [], shared = [];
  for (const place of drives.values()) {
    try {
      await fsp.mkdir(place, { recursive: true });
      // Never change permissions through a link. The engine refuses links as well.
      if ((await fsp.lstat(place)).isSymbolicLink()) continue;
      const inProfile = path.dirname(place) === home; // already private in Windows
      await fsp.readdir(place); // stop here if this folder belongs to someone else
      if (!inProfile && !(await makePrivate(place).catch(() => false))) shared.push(safeForDisplay(place));
      holdings.push(place);
    } catch { /* read-only drive: its files will be refused */ }
  }
  // Earlier versions used one folder for everybody. Keep it readable while it holds files.
  for (const root of drives.keys()) {
    const old = path.join(root, HOLDING_NAME);
    const info = await fsp.lstat(old).catch(() => null);
    if (holdings.includes(old) || !info?.isDirectory()) continue;
    const inside = await fsp.readdir(old, { withFileTypes: true }).catch(() => []);
    if (inside.some(entry => entry.isDirectory())) { holdings.push(old); shared.push(safeForDisplay(old)); }
  }
  return { tidy, knownCount: store.data.known.length, practice: false, shared, folders, downloads: app.getPath('downloads'), temp, appData, holdings,
    logFile: path.join(app.getPath('userData'), 'moves.jsonl'), policyOptions: { userProtected: store.data.protect } };
}

async function openMode(next) {
  mode = next;
  const roots = [...mode.folders];
  // Folders used before stay valid for restoring, even if they are not ticked now.
  if (!mode.practice) for (const r of await usable(store.data.known)) if (!roots.includes(r)) roots.push(r);
  if (mode.temp) roots.push(mode.temp);
  if (roots.length === 0) roots.push(...mode.holdings);
  await mover.call('open', {
    allowedRoots: roots, tidyRoots: mode.tidy.roots.map(r => r.path), holdingRoots: mode.holdings, logFile: mode.logFile, folderParents: mode.appData,
    policyOptions: { ...mode.policyOptions, openLocations: mode.temp ? [mode.temp] : [] }
  });
}

// If the mover process ever stops, start it again with the same folders before asking it
// anything. Without this, the Holding Area would wrongly look empty after a crash.
async function engine(job, input) {
  if (!mover.running) await openMode(mode);
  return mover.call(job, input);
}

// ---------------------------------------------------------------- what the page may know

const whereIs = item => {
  if (item.type === 'temp') return 'Temp folder';
  if (item.type === 'leftover') return 'App data';
  return placeOf(item.path);
};
function placeOf(filePath) {
  const folder = path.dirname(filePath);
  const root = mode.folders.find(f => folder === f || folder.startsWith(f + path.sep));
  return safeForDisplay(root ? path.relative(path.dirname(root), folder).split(path.sep).join(' \u203a ') : folder);
}
// Organise can be opened before any scan, and can switch between practice and real files.
async function useMode(practice, onSwitch) {
  const next = practice ?? mode?.practice ?? false;
  if (!mode || mode.practice !== next) {
    await openMode(next ? await practiceMode(latestPractice(PRACTICE) || makePractice(PRACTICE)) : await realMode());
    inspector?.close();
    items = new Map(); held = new Map(); review = new ReviewSession([]);
    onSwitch();
  } else if (!next && mode.knownCount !== store.data.known.length) await openMode(await realMode()); // a folder was added
  return mode;
}
// Files that Organise moved are no longer where the scan saw them, so they leave that list.
function forgetMoved(paths) {
  const touched = p => p && paths.some(m => p === m || p.startsWith(m + path.sep));
  const ids = [...items].filter(([, i]) => touched(i.path) || touched(i.keepPath)).map(([id]) => id);
  review.forget(ids);
  ids.forEach(id => items.delete(id));
  return { ids, review: snapshot() };
}
const hasPreview = filePath => PREVIEWS.has(path.extname(filePath).toLowerCase());
const forPage = (id, item) => ({
  id, type: item.type, safe: SAFE.has(item.type), kind: item.kind, name: safeForDisplay(path.basename(item.path)), folder: whereIs(item), reason: safeForDisplay(item.reason),
  about: { what: item.about.what, clues: item.about.clues.map(safeForDisplay), why: safeForDisplay(item.about.why), lose: safeForDisplay(item.about.lose) },
  size: item.size, files: item.files || 1, created: item.created, modified: item.modified, day: item.day,
  stays: item.keepPath ? `${placeOf(item.keepPath)} \u203a ${safeForDisplay(path.basename(item.keepPath))}` : null,
  open: item.type === 'temp' ? 'no' : howToOpen(item.path, { isFolder: item.isFolder }),
  preview: item.kind === 'Photo' && hasPreview(item.path)
});
const snapshot = () => ({ last: review.last, queue: review.queue, kept: review.kept.length, undecided: review.undecided, canUndo: review.canUndo });
const keptKey = item => `${item.path}|${item.size}|${item.modified}`;

// ---------------------------------------------------------------- requests from the page

// Every request must come from our own page. Results are { ok } or { error } in plain words.
// Even our own page may not open or create things endlessly, in case it was taken over.
const LIMITED = new Set(['open', 'show', 'make-folder', 'uninstall-page', 'check-updates', 'get-update']);
const recentCalls = [];
function slowDown() {
  const now = Date.now();
  while (recentCalls.length && now - recentCalls[0] > 10000) recentCalls.shift();
  if (recentCalls.length >= 15) throw new Error('That was a lot at once. Please wait a few seconds');
  recentCalls.push(now);
}
function handle(name, work) {
  ipcMain.handle(name, async (event, input) => {
    if (event.senderFrame !== win?.webContents.mainFrame || !event.senderFrame.url.startsWith(`${ORIGIN}/`)) return { error: 'Not allowed' };
    // Our own errors are written for people. System errors can contain private paths, so they are reworded.
    try { if (LIMITED.has(name)) slowDown(); return { ok: await work(input) }; } catch (error) { return { error: error.code ? explain('', error).why : error.message }; }
  });
}
async function alone(what, work) {
  if (busy) throw new Error(`Please wait, still ${busy}`);
  busy = what;
  try { return await work(); } finally { busy = null; }
}
const idList = (ids, known) => {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('Not a valid list');
  return [...new Set(ids)].filter(id => known.has(id));
};

async function home() {
  const policy = createPolicy({ userProtected: store.data.protect });
  const names = { downloads: 'Downloads', pictures: 'Pictures', desktop: 'Desktop', documents: 'Documents', videos: 'Videos' };
  const places = new Map();
  for (const [key, name] of Object.entries(names)) {
    let p = null;
    try { p = await real(app.getPath(key)); } catch { /* this folder does not exist here */ }
    if (p && p !== app.getPath('home')) places.set(p, name);
  }
  for (const folder of store.data.known) { const r = await real(folder); if (r && !places.has(r)) places.set(r, path.basename(r)); }
  const chosen = new Set(store.data.folders);
  return {
    folders: [...places].map(([p, name]) => ({ id: p, name: safeForDisplay(name), path: safeForDisplay(p), chosen: chosen.has(p), blocked: policy.whyBlocked(p) })),
    protect: store.data.protect.map(p => ({ id: p, path: safeForDisplay(p) })),
    temp: store.data.temp, leftovers: store.data.leftovers, windows: process.platform === 'win32', keptCount: Object.keys(store.data.kept).length
  };
}

const organiser = createOrganiser({ handle, alone, engine, scanner, useMode, window: () => win, settings: () => store, sizeText, hasPreview, howToOpen, forget: forgetMoved });

handle('home', home);
handle('add-folder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: 'Choose a folder to look in', properties: ['openDirectory'] });
  if (canceled || !filePaths[0]) return home();
  const folder = await real(filePaths[0]);
  const reason = folder ? createPolicy().whyBlocked(folder) : 'This folder could not be opened';
  if (reason) throw new Error(`${reason}. Please choose another folder`);
  store.data.known = [...new Set([...store.data.known, folder])];
  store.data.folders = [...new Set([...store.data.folders, folder])];
  store.saveSoon();
  return home();
});
handle('toggle-folder', async id => {
  const place = (await home()).folders.find(f => f.id === id && !f.blocked);
  if (!place) throw new Error('This folder cannot be used');
  const on = !store.data.folders.includes(id);
  store.data.folders = on ? [...store.data.folders, id] : store.data.folders.filter(f => f !== id);
  if (on) store.data.known = [...new Set([...store.data.known, id])];
  store.saveSoon();
  return home();
});
handle('protect-folder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: 'Choose a folder to leave alone', properties: ['openDirectory'] });
  const folder = !canceled && filePaths[0] ? await real(filePaths[0]) : null;
  if (folder) { store.data.protect = [...new Set([...store.data.protect, folder])]; store.saveSoon(); }
  return home();
});
handle('unprotect-folder', async id => { store.data.protect = store.data.protect.filter(p => p !== id); store.saveSoon(); return home(); });

handle('set-extras', async input => {
  for (const key of ['temp', 'leftovers']) if (typeof input?.[key] === 'boolean') store.data[key] = input[key];
  store.saveSoon();
  return home();
});
handle('forget-kept', async () => { store.data.kept = {}; store.saveSoon(); return home(); });

// ---------------- updates: off until the user says yes, at most one question to GitHub a day
async function lookForUpdate() {
  if (store.data.updates !== 'yes') return;
  store.data.lastLook = Date.now();
  store.data.newest = await newestVersion();
  store.saveSoon();
}
const updateState = () => ({ choice: store.data.updates, version: app.getVersion(), newest: store.data.updates === 'yes' && isNewer(store.data.newest, app.getVersion()) ? store.data.newest : null });
handle('updates', async () => {
  const since = Date.now() - store.data.lastLook;
  if (since > 20 * 3600 * 1000 || since < 0) await lookForUpdate().catch(() => {}); // offline is fine: try again tomorrow
  return updateState();
});
handle('set-updates', on => { store.data.updates = on === true ? 'yes' : 'no'; store.data.lastLook = 0; store.saveSoon(); return updateState(); });
handle('check-updates', async () => {
  await lookForUpdate().catch(() => { throw new Error('I could not reach GitHub. Are you online?'); });
  return updateState();
});
handle('get-update', async () => { await shell.openExternal(PAGE); });

// Privacy: wipes Declutter's own notes. The Holding Area keeps its files and can still restore them.
handle('forget-everything', () => alone('forgetting', async () => {
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', title: 'Declutter', noLink: true, defaultId: 0, cancelId: 0, buttons: ['Cancel', 'Forget everything'],
    message: 'Forget everything Declutter remembers?',
    detail: 'This clears your chosen and protected folders, the files you chose to keep, and the record of earlier moves. You can no longer undo earlier tidies.\n\nYour files and the Holding Area are not touched.'
  });
  if (response !== 1) return { done: false };
  const folder = app.getPath('userData');
  for (const name of ['moves.jsonl', 'tidy.jsonl']) if (fs.existsSync(path.join(folder, name))) fs.writeFileSync(path.join(folder, name), '');
  Object.assign(store.data, { folders: [], known: [], protect: [], temp: false, leftovers: false, kept: {}, homes: {}, updates: 'ask', newest: '', lastLook: 0 });
  cache.data.prints = {};
  store.save(); cache.save();
  inspector?.close();
  items = new Map(); review = new ReviewSession([]); mode = null;
  return { done: true };
}));

handle('scan', input => alone('looking through your folders', async () => {
  const practice = input?.practice === true;
  if (practice) await openMode(await practiceMode(input.fresh ? makePractice(PRACTICE) : latestPractice(PRACTICE) || makePractice(PRACTICE)));
  else {
    if (store.data.folders.length === 0 && !store.data.temp && !store.data.leftovers) throw new Error('Choose at least one folder first');
    await openMode(await realMode());
  }
  const main = {
    folders: mode.folders, downloadsFolder: mode.downloads, now: mode.now,
    policyOptions: { ...mode.policyOptions, protectedRoots: mode.holdings }, remembered: practice ? {} : cache.data.prints
  };
  const result = await scanner.call('scan', {
    main, appNames: practice ? PRACTICE_APPS.map(a => a.name) : undefined,
    temp: mode.temp && { tempFolder: mode.temp, now: mode.now, policyOptions: mode.policyOptions },
    leftovers: mode.appData.length ? { parents: mode.appData, installedNames: mode.installedNames, now: mode.now && mode.now + 90 * 864e5, policyOptions: mode.policyOptions } : null
  });
  if (!practice) { cache.data.prints = result.remembered; cache.saveSoon(); }

  const wanted = result.suggestions.filter(s => practice || !store.data.kept[keptKey(s)]);
  const size = s => (s.type === 'photo' ? 0 : s.size);
  wanted.sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || size(b) - size(a) ||
    (a.day < b.day ? 1 : a.day > b.day ? -1 : 0) || (a.path < b.path ? -1 : 1));
  // Ids are never reused, so an answer about an old list can never land on a new file.
  inspector?.close();
  scanCount++;
  items = new Map(wanted.map((s, i) => [`s${scanCount}f${i}`, s]));
  review = new ReviewSession(items.keys());
  return {
    practice, items: [...items].map(([id, item]) => forPage(id, item)), review: snapshot(), filesChecked: result.filesChecked,
    hiddenKept: result.suggestions.length - wanted.length, leftoversUnavailable: result.leftoversUnavailable,
    folders: mode.folders.map(f => safeForDisplay(path.basename(f))),
    skipped: result.skipped.map(s => ({ reason: s.reason, count: s.count, example: safeForDisplay(path.basename(s.examples[0])) }))
  };
}));
handle('cancel-scan', () => { scanner.stop(); });

// Remembers what was kept, so it is not shown again next time. Only looks at the
// items that just changed: checking all of them made every decision slow.
function remember(ids) {
  if (mode?.practice) return;
  const kept = new Set(review.kept);
  for (const id of ids) {
    if (kept.has(id)) store.data.kept[keptKey(items.get(id))] = 1;
    else delete store.data.kept[keptKey(items.get(id))];
  }
  store.saveSoon();
}
handle('decide', input => {
  const ids = idList(input?.ids, items);
  review.decide(ids, input.choice);
  remember(ids);
  return snapshot();
});
handle('undo', () => { remember(review.undo()); return snapshot(); });
handle('show', id => {
  const item = items.get(id) || organiser.find(id);
  if (item) shell.showItemInFolder(item.path); // shows it in Explorer; never opens or runs it
});

// Opens a file so the user can see what is in it, then shows a small window for the
// decision. The page sends only an id; what may be opened is decided here, from the
// real path on disk right now.
handle('open', async id => {
  const item = items.get(id) || organiser.find(id);
  if (!item) throw new Error('This file is no longer in the list');
  const how = item.type === 'temp' ? 'no' : howToOpen(item.path, { isFolder: item.isFolder });
  if (how === 'no') throw new Error('I do not open this type, because opening it could run a program');
  const info = await fsp.lstat(item.path);
  const isRight = item.isFolder ? info.isDirectory() : info.isFile();
  if (!isRight || (await fsp.realpath(item.path)) !== item.path) throw new Error('This file changed since the scan. Please scan again');
  if (how === 'careful') {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', title: 'Declutter', noLink: true, defaultId: 0, cancelId: 0, buttons: ['Cancel', 'Open it'],
      message: `Open ${safeForDisplay(path.basename(item.path))}?`,
      detail: 'This type can carry macros or programs. Open it only if you know where it came from, and do not press "Enable content" or run anything inside.'
    });
    if (response !== 1) return { opened: false };
  }
  const problem = await shell.openPath(item.path);
  if (problem) throw new Error('Windows could not open this file. There may be no app for it');
  if (items.has(id)) showInspector(id);
  return { opened: true, asks: items.has(id) };
});

function showInspector(id) {
  inspected = id;
  if (inspector) { inspector.webContents.send('inspect'); inspector.showInactive(); return; }
  const { workArea } = screen.getDisplayMatching(win.getBounds());
  const [width, height] = [360, 210];
  inspector = new BrowserWindow({
    width, height, x: workArea.x + workArea.width - width - 24, y: workArea.y + workArea.height - height - 24,
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false, alwaysOnTop: true, skipTaskbar: true, show: false,
    backgroundColor: '#f4c542', title: 'Declutter', icon: path.join(UI, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'inspect-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false }
  });
  inspector.once('ready-to-show', () => inspector?.showInactive()); // do not steal focus from the opened file
  inspector.on('closed', () => { inspector = null; inspected = null; });
  inspector.loadURL(`${ORIGIN}/inspect.html`);
}
const fromInspector = event => inspector && event.senderFrame === inspector.webContents.mainFrame && event.senderFrame.url.startsWith(`${ORIGIN}/`);
ipcMain.handle('inspect-item', event => {
  const item = fromInspector(event) && items.get(inspected);
  return item ? { name: safeForDisplay(path.basename(item.path)), size: item.size } : null;
});
ipcMain.handle('inspect-decide', (event, choice) => {
  if (!fromInspector(event) || !items.has(inspected) || (choice !== 'keep' && choice !== 'delete')) return;
  win.webContents.send('inspected', { id: inspected, choice }); // the main page records it, so undo works as usual
  inspector.close();
  win.show();
});

handle('apps', async () => {
  if (mode?.practice) {
    return { sample: true, apps: PRACTICE_APPS };
  }
  const apps = await scanner.call('apps');
  return { sample: false, apps: apps && apps.map(a => ({ ...a, name: safeForDisplay(a.name), publisher: safeForDisplay(a.publisher), version: safeForDisplay(a.version) })) };
});
// A fixed Windows Settings page. Declutter never uninstalls anything itself.
handle('uninstall-page', async () => {
  if (process.platform !== 'win32') throw new Error('Only on Windows');
  await shell.openExternal('ms-settings:appsfeatures');
});

let expected = new Map();
handle('move', ids => alone('moving files', async () => {
  const queued = new Set(review.queue);
  const chosen = idList(ids, items).filter(id => queued.has(id));
  if (chosen.length === 0) throw new Error('Nothing is ticked');
  expected = new Map(chosen.map(id => [id, items.get(id)]));
  const result = await engine('requestMove', chosen.map(id => {
    const { path: file, reason, isDuplicate, keepPath, isFolder } = items.get(id);
    return { path: file, reason, isDuplicate, keepPath, isFolder, ref: id };
  })).catch(async error => {
    // The mover stopped partway. Look at the disk to see which files had already moved.
    const { held: now } = await engine('listHeld');
    const safe = new Map(now.map(h => [h.originalPath, h]));
    const moved = chosen.filter(id => safe.has(items.get(id).path) && !fs.existsSync(items.get(id).path));
    return { held: moved.map(ref => ({ ref, size: items.get(ref).size })), notApproved: [], skipped: [], interrupted: error.message };
  });
  const gone = result.held.map(h => h.ref);
  review.forget(gone);
  gone.forEach(id => items.delete(id));
  if (gone.includes(inspected)) inspector?.close();
  return {
    review: snapshot(), moved: gone, size: result.held.reduce((n, h) => n + h.size, 0), cancelled: result.notApproved.length, interrupted: Boolean(result.interrupted),
    problems: result.skipped.map(s => ({ id: s.ref, name: safeForDisplay(path.basename(s.path)), why: s.why }))
  };
}));

// The engine calls this with what it found on disk JUST NOW. Anything that no longer
// matches what the page showed the user is left out.
async function confirmMove(details) {
  const ready = details.filter(d => {
    const shown = expected.get(d.ref);
    return shown && shown.size === d.size && shown.modified === d.modified;
  });
  if (ready.length === 0) return [];
  const total = ready.reduce((n, d) => n + d.size, 0);
  // Temporary files get one line together, so they cannot push real files out of sight.
  const isTemp = d => expected.get(d.ref).type === 'temp';
  const files = ready.filter(d => !isTemp(d)), temp = ready.filter(isTemp);
  const lines = (some, limit) => [...some.slice(0, limit).map(d => `   ${d.name}   (${sizeText(d.size)}, ${d.kind})`),
    ...(some.length > limit ? [`   and ${some.length - limit} more, as listed in the box`] : [])];
  const copies = files.filter(d => SAFE.has(expected.get(d.ref).type)), decided = files.filter(d => !SAFE.has(expected.get(d.ref).type));
  const list = [];
  if (decided.length) list.push('You decided to delete:', ...lines(decided, 10));
  if (copies.length || temp.length) list.push('Safe to clear:', ...lines(copies, 5));
  if (temp.length) list.push(`   ${temp.length} temporary file${temp.length === 1 ? '' : 's'}   (${sizeText(temp.reduce((n, d) => n + d.size, 0))})`);
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', title: 'Declutter', noLink: true, defaultId: 0, cancelId: 0, buttons: ['Cancel', 'Move them'],
    message: `Move ${ready.length === 1 ? '1 item' : `${ready.length} items`} (${sizeText(total)}) to the Holding Area?`,
    detail: `${list.join('\n')}\n\nYou can put them back at any time.`
  });
  return response === 1 ? ready.map(d => d.id) : [];
}
function sizeText(bytes) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${bytes.toFixed(i ? 1 : 0)} ${units[i]}`;
}

async function listHeld() {
  if (!mode) await openMode(await realMode());
  const result = await engine('listHeld');
  for (const h of result.held) if (h.reason?.startsWith('Temporary file')) h.kind = 'Temporary file';
  held = new Map(result.held.map(h => [h.id, h]));
  return {
    practice: mode.practice, shared: mode.shared || [], unreadable: result.problems.length,
    held: result.held.map(h => ({ id: h.id, name: h.name, kind: h.kind, size: h.size, heldAt: h.heldAt,
      folder: safeForDisplay(path.basename(path.dirname(h.originalPath))), preview: h.kind === 'Photo' && hasPreview(h.originalPath) }))
  };
}
handle('held', listHeld);
handle('restore', ids => alone('putting files back', async () => {
  const back = [], problems = [];
  for (const id of idList(ids, held)) {
    send({ stage: 'Putting files back', done: back.length + problems.length, total: ids.length });
    try {
      const { restoredTo } = await engine('restore', id);
      back.push({ id, renamed: path.basename(restoredTo) !== path.basename(held.get(id).originalPath) ? safeForDisplay(path.basename(restoredTo)) : null });
    } catch (error) { problems.push({ name: held.get(id).name, why: error.message }); }
  }
  return { back, problems, ...await listHeld() };
}));

// The one place where files leave Declutter. Windows' own Recycle Bin is used, never a direct delete.
handle('recycle', ids => alone('moving files to the Recycle Bin', async () => {
  const chosen = idList(ids, held).map(id => held.get(id));
  if (chosen.length === 0) throw new Error('Nothing is chosen');
  const list = chosen.slice(0, 12).map(h => `${h.name}   (${sizeText(h.size)})`);
  if (chosen.length > 12) list.push(`and ${chosen.length - 12} more`);
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', title: 'Declutter', noLink: true, defaultId: 0, cancelId: 0, buttons: ['Cancel', 'Send to Recycle Bin'],
    message: `Send ${chosen.length === 1 ? '1 item' : `${chosen.length} items`} (${sizeText(chosen.reduce((n, h) => n + h.size, 0))}) to the Recycle Bin?`,
    detail: `${list.join('\n')}\n\nDeclutter can no longer put them back with one click. Space is freed when you empty the Recycle Bin, and after that they are gone for good.`
  });
  const problems = [];
  let sent = 0;
  if (response === 1) {
    for (const h of chosen) {
      try {
        await shell.trashItem(h.folder);
        if (fs.existsSync(h.folder)) throw new Error('still there');
        sent++;
      } catch { problems.push({ name: h.name, why: 'Windows could not recycle it, so it stays in the Holding Area' }); }
    }
  }
  return { sent, problems, ...await listHeld() };
}));

// ---------------------------------------------------------------- the window

// Serves our own page, and previews of listed photos by id. No other file can be requested.
async function serve(request) {
  const url = new URL(request.url);
  const none = new Response('Not found', { status: 404 });
  if (url.host !== 'declutter' || request.method !== 'GET') return none;
  const name = decodeURIComponent(url.pathname).slice(1) || 'index.html';
  const [kind, id] = name.split('/');
  let file, type;
  if (kind === 'photo' && items.get(id) && hasPreview(items.get(id).path)) {
    file = items.get(id).path;
    type = TYPES[path.extname(file).toLowerCase()];
  } else if (kind === 'place' && organiser.find(id) && !organiser.find(id).isFolder && hasPreview(organiser.find(id).path)) {
    file = organiser.find(id).path;
    type = TYPES[path.extname(file).toLowerCase()];
  } else if (kind === 'held' && held.get(id) && hasPreview(held.get(id).originalPath)) {
    file = path.join(held.get(id).folder, 'content.held');
    type = TYPES[path.extname(held.get(id).originalPath).toLowerCase()];
  } else {
    file = path.join(UI, name);
    type = TYPES[path.extname(file)];
    if (!file.startsWith(UI + path.sep) || !type) return none;
  }
  try {
    const info = await fsp.lstat(file);
    if (!info.isFile()) return none;
    return new Response(Readable.toWeb(fs.createReadStream(file)), {
      headers: { 'content-type': type, 'content-length': String(info.size), 'x-content-type-options': 'nosniff', 'content-security-policy': CSP, 'cache-control': 'no-store' }
    });
  } catch { return none; }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 820, minWidth: 720, minHeight: 560, backgroundColor: '#f4c542', title: 'Declutter', icon: path.join(UI, 'icon.png'), show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false }
  });
  win.once('ready-to-show', () => win.show());
  win.on('close', event => {
    if (busy !== 'moving files') return;
    event.preventDefault(); // each move is safe on its own, but let the batch finish
    dialog.showMessageBox(win, { type: 'info', message: 'Declutter is still moving files. Please wait a moment.' });
  });
  win.on('closed', () => { inspector?.destroy(); win = null; });
  // A damaged or hostile picture can crash the page that draws it. Start the page again
  // instead of leaving an empty window; nothing has moved and files are unaffected.
  let crashes = 0;
  win.webContents.on('render-process-gone', () => {
    // Wait a moment: loading from inside the crash event itself is ignored.
    if (crashes++ < 3) setTimeout(() => win?.loadURL(`${ORIGIN}/index.html`), 300);
  });
  win.loadURL(`${ORIGIN}/index.html`);
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { store?.flush(); cache?.flush(); });

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const folder = app.getPath('userData');
  store = new Store(path.join(folder, 'settings.json'), { folders: [], known: [], protect: [], temp: false, leftovers: false, kept: {}, homes: {}, updates: 'ask', newest: '', lastLook: 0 });
  cache = new Store(path.join(folder, 'fingerprints.json'), { prints: {} });
  const own = sessions.defaultSession;
  own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  own.setPermissionCheckHandler(() => false);
  // Chromium would otherwise fetch a spelling dictionary from the internet by itself.
  own.setSpellCheckerEnabled(false);
  own.setSpellCheckerLanguages([]);
  // Declutter works offline. Anything that is not our own page is cancelled.
  own.webRequest.onBeforeRequest((details, done) => done({ cancel: !/^(app:\/\/declutter\/|blob:app:\/\/declutter\/|devtools:)/.test(details.url) }));
  // Anything that still tried the network would be sent to a dead end on this PC.
  await own.setProxy({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '<-loopback>' });
  protocol.handle('app', serve);
  createWindow();
});
