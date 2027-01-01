'use strict';
// THE WINDOW. It draws what the main process sends and passes choices back.
// File names are always added as text (textContent), never as HTML, so a file with a
// malicious name cannot run anything.

const api = window.declutter;
const $ = id => document.getElementById(id);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const PAGE = 300; // draw at most this many at once, so huge folders stay quick

const state = {
  alike: null, apps: null,
  screen: 'start', home: null, scan: null, items: new Map(), piles: [], review: null,
  streak: 0, offer: false, picked: new Set(), unticked: new Set(), held: null, chosen: new Set(), limit: PAGE, shownSize: 0
};

// ------------------------------------------------------------ small helpers

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}
function sizeText(bytes) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${bytes.toFixed(i ? 1 : 0)} ${units[i]}`;
}
const many = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const date = iso => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const shortDate = iso => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const dayText = day => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }); };
const total = ids => ids.reduce((n, id) => n + (state.items.get(id)?.size || 0), 0);

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 5000);
}
// Asks the main process, and shows problems in plain words.
async function ask(name, input) {
  const { ok, error } = await api[name](input);
  if (error) { toast(error); return null; }
  return ok ?? true;
}

function working(text, canStop = false) {
  $('working').hidden = !text;
  if (!text) return;
  $('working-text').textContent = text;
  $('working-bar').removeAttribute('value');
  $('working-stop').hidden = !canStop;
}
api.onProgress(p => {
  if ($('working').hidden) return;
  $('working-text').textContent = p.files ? `${p.stage}: ${many(p.files, 'file')} so far` : p.total ? `${p.stage}: ${p.done} of ${p.total}` : p.stage;
  if (p.total) { $('working-bar').max = p.total; $('working-bar').value = p.done; } else $('working-bar').removeAttribute('value');
});
$('working-stop').addEventListener('click', () => { if (state.screen !== 'gallery') api.cancelScan(); });

// ------------------------------------------------------------ pictures

// Photos are decoded here, in the locked-down window process, a few at a time and only
// when they come into view. Small copies are kept instead of the full-size photos.
const small = new Map();
let decoding = 0;
const queue = [];
function nextPicture() {
  while (decoding < 4 && queue.length) {
    const job = queue.pop(); // newest first: that is what the user is looking at
    if (!job.canvas.isConnected) { job.canvas.dataset.waiting = ''; continue; }
    decoding++;
    loadSmall(job.url).then(bitmap => draw(job.canvas, bitmap)).catch(() => job.canvas.replaceWith(drawing('photo')))
      .finally(() => { decoding--; nextPicture(); });
  }
}
async function loadSmall(url) {
  if (small.has(url)) return small.get(url);
  const response = await fetch(url);
  if (!response.ok) throw new Error('No preview');
  const bitmap = await createImageBitmap(await response.blob(), { resizeWidth: 360, resizeQuality: 'medium' });
  small.set(url, bitmap);
  if (small.size > 600) { const [oldest] = small.keys(); small.get(oldest).close(); small.delete(oldest); }
  return bitmap;
}
function draw(canvas, bitmap) {
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
}
const seen = new IntersectionObserver(entries => {
  for (const entry of entries) if (entry.isIntersecting) { seen.unobserve(entry.target); queue.push({ canvas: entry.target, url: entry.target.dataset.url }); }
  nextPicture();
}, { root: $('main'), rootMargin: '300px' });

const SVG = 'http://www.w3.org/2000/svg';
function drawing(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'pic');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#p-${name}`);
  use.setAttribute('width', '100%');
  use.setAttribute('height', '100%');
  svg.append(use);
  return svg;
}
const KIND_ART = { Video: 'video', Audio: 'audio', Document: 'document', Archive: 'archive', 'Program or installer': 'setup', 'Temporary file': 'temp', 'App folder': 'leftover', Photo: 'photo' };
function picture(item, from = 'photo', full = false, onMissing = () => {}) {
  if (!item.preview) return drawing(KIND_ART[item.kind] || 'document');
  if (full) {
    const image = el('img', { className: 'pic', alt: '', src: `/${from}/${item.id}`, draggable: false });
    image.addEventListener('error', () => { image.replaceWith(drawing('photo')); onMissing(); });
    return image;
  }
  const canvas = el('canvas', { className: 'pic', width: 4, height: 3 });
  canvas.dataset.url = `/${from}/${item.id}`;
  seen.observe(canvas);
  return canvas;
}

// ------------------------------------------------------------ data

// Temporary files are decided together, as one card. Everything else is one card each.
function takeScan(scan) {
  state.scan = scan;
  state.items = new Map(scan.items.map(i => [i.id, i]));
  const temp = scan.items.filter(i => i.type === 'temp');
  const firstTemp = temp[0]?.id;
  state.piles = scan.items.filter(i => i.type !== 'temp' || i.id === firstTemp).map(i => (i.id === firstTemp
    ? { ids: temp.map(t => t.id), item: { ...i, name: many(temp.length, 'temporary file'), size: temp.reduce((n, t) => n + t.size, 0), group: temp } }
    : { ids: [i.id], item: i }));
  Object.assign(state, { streak: 0, offer: false, limit: PAGE, shownSize: 0 });
  state.picked.clear(); state.unticked.clear(); prints.clear(); small.clear();
  takeReview(scan.review);
}
function takeReview(review) {
  state.review = review;
  state.open = new Set(review.undecided);
}
const currentPile = () => state.piles.find(p => state.open.has(p.ids[0]));
const openPhotos = () => [...state.items.values()].filter(i => i.type === 'photo' && state.open.has(i.id));

async function startScan(input) {
  working('Looking through folders', true);
  const scan = await ask('scan', input);
  working(null);
  if (!scan) return;
  takeScan(scan);
  state.held = null;
  $('practice').hidden = !scan.practice;
  go('start');
}

// ------------------------------------------------------------ screens

function go(screen) {
  if (screen !== state.screen) state.limit = PAGE;
  if (screen !== 'gallery') { state.picked.clear(); state.alike = null; }
  Object.assign(state, { screen, offer: false, streak: 0 });
  render();
  $('main').scrollTop = 0;
  $('main').querySelector('h1')?.focus();
}

function render() {
  const queued = state.review?.queue.length || 0;
  const tabs = [['start', 'Start'], ['sort', 'Sort'], ['box', `Box (${queued})`], ['held', state.held ? `Holding Area (${state.held.held.length})` : 'Holding Area'], ['organise', 'Organise'], ['apps', 'Apps']];
  $('tabs').replaceChildren(...tabs.map(([key, label]) => {
    const here = state.screen === key || (key === 'sort' && state.screen === 'gallery');
    const button = el('button', { onclick: () => (key === 'held' ? openHeld() : key === 'apps' ? openApps() : key === 'organise' ? openOrganise() : go(key)), disabled: !state.scan && (key === 'sort' || key === 'box') }, label);
    if (here) button.setAttribute('aria-current', 'page');
    return button;
  }));
  $('main').replaceChildren({ start: startScreen, sort: sortScreen, gallery: galleryScreen, box: boxScreen, held: heldScreen, apps: appsScreen, organise: organiseScreen, privacy: privacyScreen }[state.screen]());
}
const heading = text => el('h1', { tabIndex: -1 }, text);

const NAMES = { duplicate: 'Exact duplicates', temp: 'Temporary files', installer: 'Old installers', large: 'Large files and videos', leftover: 'App leftovers', screenshot: 'Old screenshots', photo: 'Photos to review' };
// Two plain groups, so nobody has to guess how careful to be.
const GROUPS = {
  safe: { title: 'Safe to clear', text: 'You lose nothing by deleting these.' },
  yours: { title: 'Your decision', text: 'Only you know if you still need these. If unsure, keep them.' }
};
const groupOf = item => (item.safe ? 'safe' : 'yours');
// Always the last words on a file: I explain, the user decides.
const decision = item => el('div', { className: 'decision' }, item.safe ? "Safe to clear, but it's still your decision." : "It's your decision. If you are not sure, keep it.");
const label = item => el('div', { className: `label ${groupOf(item)}` }, GROUPS[groupOf(item)].title);
const TYPE_ART = { large: 'video', duplicate: 'archive', installer: 'setup', temp: 'temp', leftover: 'leftover', screenshot: 'shot', photo: 'photo' };

function startScreen() {
  const { scan, home } = state;
  if (!scan || state.choosing) return chooseScreen(home);
  const left = state.open.size;
  const groups = Object.keys(NAMES).map(type => ({ type, list: scan.items.filter(i => i.type === type && state.items.has(i.id)) })).filter(g => g.list.length);
  const none = scan.items.length === 0;
  const safeLeft = scan.items.filter(i => i.safe && state.open.has(i.id)).map(i => i.id);
  const part = key => {
    const mine = groups.filter(g => groupOf(g.list[0]) === key);
    return mine.length > 0 && el('section', { className: 'part' },
      el('div', { className: 'row' }, el('h2', { className: `label big ${key}` }, GROUPS[key].title), el('span', { className: 'grow' }, GROUPS[key].text),
        key === 'safe' && safeLeft.length > 0 && el('button', { onclick: () => boxSafe(safeLeft) }, 'Put all of these in the box')),
      el('div', { className: 'tiles' }, mine.map(g => el('div', { className: 'print' },
        g.list[0].preview ? picture(g.list[0]) : drawing(TYPE_ART[g.type]),
        el('h2', {}, NAMES[g.type]), el('div', {}, `${many(g.list.length, 'file')}, ${sizeText(g.list.reduce((n, i) => n + i.size, 0))}`)))));
  };
  return el('div', { className: 'start' },
    el('section', {},
      el('div', {}, heading(none ? 'Nothing to tidy up here' : `I found ${many(scan.items.length, 'file')} for you to sort`),
        el('p', { className: 'lead' }, none ? 'These folders look tidy already. You could try another folder.' : 'Nothing has moved. You decide on every file, and you can get it back from the Holding Area.')),
      el('div', { className: 'row' },
        !none && el('button', { className: 'big dark', onclick: () => go(left ? 'sort' : 'box') }, left ? (left < scan.items.length ? 'Keep sorting' : 'Start sorting') : 'Look in the box'),
        el('button', { onclick: () => { state.choosing = true; openHome(); } }, 'Choose other folders'),
        scan.practice && el('button', { onclick: () => startScan({ practice: true, fresh: true }) }, 'New practice files')),
      part('safe'), part('yours')),
    el('aside', {},
      el('h2', {}, 'Where I looked'), el('div', {}, scan.folders.length ? scan.folders.join(', ') : 'Temporary files and app data only'),
      el('div', {}, `${many(scan.filesChecked, 'file')} checked`),
      scan.hiddenKept > 0 && el('div', {}, `${many(scan.hiddenKept, 'file')} hidden, because you chose to keep ${scan.hiddenKept === 1 ? 'it' : 'them'} before`),
      scan.leftoversUnavailable && el('div', {}, 'App leftovers were not checked, because the list of installed apps could not be read'),
      el('h2', {}, 'What I left alone'),
      scan.skipped.length ? scan.skipped.map(s => el('div', {}, el('strong', {}, `${s.reason}`), el('div', {}, s.count > 1 ? `${s.example} and ${s.count - 1} more` : s.example)))
        : el('div', {}, 'Nothing was skipped')));
}

// A shortcut for the safe group only. It still goes through the box, the ticks and the
// Windows confirmation like everything else.
async function boxSafe(ids) {
  const review = await ask('decide', { ids, choice: 'delete' });
  if (!review) return;
  takeReview(review);
  go('box');
  toast('In the box, but nothing has moved yet. Look through them here.');
}

function chooseScreen(home) {
  if (!home) return el('div');
  const ready = home.folders.some(f => f.chosen && !f.blocked) || home.temp || home.leftovers;
  const extra = (key, title, text) => el('label', { className: home.windows ? '' : 'off' },
    el('input', { type: 'checkbox', checked: home[key], disabled: !home.windows, onchange: async e => { state.home = await ask('setExtras', { [key]: e.target.checked }) || home; render(); } }),
    el('span', {}, el('strong', {}, title), el('small', {}, home.windows ? text : 'Only on Windows')));
  return el('div', { className: 'start' },
    el('section', {},
      askUpdates(),
      el('div', {}, heading('Where should I look?'), el('p', { className: 'lead' }, 'I only look. Nothing moves until you have seen it and said yes.')),
      el('div', { className: 'choices' }, home.folders.map(f => el('label', { className: f.blocked ? 'off' : '' },
        el('input', { type: 'checkbox', checked: f.chosen && !f.blocked, disabled: Boolean(f.blocked), onchange: async () => { state.home = await ask('toggleFolder', f.id) || home; render(); } }),
        el('span', {}, el('strong', {}, f.name), el('small', {}, f.blocked ? `Left alone. ${f.blocked}` : f.path)))),
        extra('temp', 'Temporary files', 'Old files that programs made for themselves and forgot'),
        extra('leftovers', 'App leftovers', 'Data folders of apps you removed. Look closely, as this is a careful guess')),
      el('div', { className: 'row' },
        el('button', { className: 'big dark', disabled: !ready, onclick: () => { state.choosing = false; startScan({}); } }, 'Start looking'),
        el('button', { onclick: async () => { state.home = await ask('addFolder') || home; render(); } }, 'Add a folder'),
        state.scan && el('button', { className: 'link', onclick: () => { state.choosing = false; render(); } }, 'Back'))),
    el('aside', {},
      el('h2', {}, 'Never touch'), el('div', {}, home.protect.length ? 'I leave these folders alone:' : 'Have a folder I should always leave alone?'),
      home.protect.map(p => el('div', {}, el('strong', {}, p.path), ' ', el('button', { className: 'link', onclick: async () => { state.home = await ask('unprotectFolder', p.id) || home; render(); } }, 'Remove'))),
      el('button', { onclick: async () => { state.home = await ask('protectFolder') || home; render(); } }, 'Protect a folder'),
      el('h2', {}, 'New here?'), el('div', {}, 'Try it with pretend files first. Nothing of yours is touched.'),
      el('button', { onclick: () => { state.choosing = false; startScan({ practice: true }); } }, 'Practise first'),
      el('h2', {}, 'How it works'), el('div', {}, 'Files you delete go to a Holding Area on your own computer. You can put them back whenever you like.'),
      el('button', { className: 'link', onclick: () => go('privacy') }, 'Privacy'),
      home.keptCount > 0 && el('button', { className: 'link', onclick: async () => { state.home = await ask('forgetKept') || home; render(); toast('Files you kept before will be shown again'); } }, `Show the ${many(home.keptCount, 'file')} I kept before`)));
}
// ---------------- Updates

function takeUpdates(u) {
  if (!u) return;
  state.updates = u;
  $('update').hidden = !u.newest;
  $('update').textContent = u.newest ? `Version ${u.newest} is here` : '';
}
$('update').addEventListener('click', async () => { if (await ask('getUpdate')) toast('Your browser opens the download page. Install the new version over this one'); });
async function setUpdates(on) {
  takeUpdates(await ask('setUpdates', on));
  if (on) await checkUpdates();
  render();
}
async function checkUpdates() {
  const u = await ask('checkUpdates');
  takeUpdates(u);
  if (u) toast(u.newest ? `Version ${u.newest} is ready to download` : `You have the newest version, ${u.version}`);
}
const askUpdates = () => state.updates?.choice === 'ask' && el('div', { className: 'offer updates', role: 'status' }, el('span', { className: 'grow' }, el('strong', {}, 'Want to know about new versions? '), 'If yes, I ask GitHub once a day for the newest version number. Nothing about you or your files is sent.'),
  el('button', { className: 'dark', onclick: () => setUpdates(true) }, 'Yes, tell me'), el('button', { className: 'link', onclick: () => setUpdates(false) }, 'No, stay offline'));

// ---------------- Privacy (the full text is in docs/PRIVACY.md)

function privacyScreen() {
  const part = (title, ...lines) => el('section', { className: 'left' }, el('h2', {}, title), lines.map(l => el('p', {}, l)));
  return el('div', { className: 'narrow' },
    el('div', {}, heading('Your privacy'), el('p', { className: 'lead' }, 'Your files stay on this PC. Declutter has no account, no server and no tracking.')),
    el('div', { className: 'receipt policy' },
      part('What it reads', 'The names, sizes and dates of files in the folders you choose. It compares the content of files to find exact copies, shows previews of photos, and reads small parts of some files to tell you what they are.'),
      part('What it remembers, only on this PC', 'The folders you chose or protected, the files you chose to keep, file fingerprints that make the next scan faster, and where it moved files, so it can put them back.'),
      part('What it shares', 'Nothing. I never see your files, their names, or how you use the app.'),
      el('section', { className: 'left' }, el('h2', {}, 'Going online'), el('p', {}, 'Only if you switch this on. Once a day, Declutter asks GitHub for the newest version number. GitHub sees your internet address, as with any website, but nothing about you or your files.'),
        el('label', { className: 'switch' }, el('input', { type: 'checkbox', checked: state.updates?.choice === 'yes', onchange: e => setUpdates(e.target.checked) }), 'Tell me about new versions'),
        el('div', { className: 'row' }, el('span', {}, `You have version ${state.updates?.version || ''}`), state.updates?.choice === 'yes' && el('button', { className: 'link', onclick: checkUpdates }, 'Check now'))),
      part('Other people on this PC', 'Each Windows account has its own settings and Holding Area. Administrators of the PC can open any folder, as with all Windows files.')),
    el('div', { className: 'row' }, el('button', { onclick: async () => {
      const result = await ask('forgetEverything');
      if (!result?.done) return;
      Object.assign(state, { scan: null, review: null, held: null, items: new Map(), piles: [] });
      $('practice').hidden = true;
      takeUpdates(await ask('updates')); await openHome(); go('start');
      toast('Forgotten. Your files and the Holding Area were not touched');
    } }, 'Forget everything Declutter remembers'), el('button', { className: 'link', onclick: () => go('start') }, 'Back')));
}
async function openHome() { state.home = await ask('home'); render(); }

// ---------------- Sort

function sortScreen() {
  const { review } = state;
  const pile = currentPile();
  const queuedItems = review.queue.map(id => state.items.get(id));

  const box = $('box-art').content.firstElementChild.cloneNode(true);
  box.querySelector('.peek').append(...queuedItems.slice(-3).map(i => el('div', {}, picture(i))));
  box.querySelector('.on-box span').textContent = many(review.queue.length, 'file');
  countTo(box.querySelector('.on-box strong'), total(review.queue));
  const album = $('album-art').content.firstElementChild.cloneNode(true);
  album.querySelector('.on-album strong').textContent = review.kept.toLocaleString();
  album.querySelector('.on-album span').textContent = review.kept === 1 ? 'file' : 'files';

  box.title = 'Look in the box';
  box.addEventListener('click', () => (state.review.queue.length ? go('box') : toast('The box is empty. Files you delete land here first.')));

  const middle = el('section', { className: 'middle' });
  if (state.offer) {
    middle.append(el('div', { className: 'offer', role: 'status' }, el('strong', {}, 'Lots to delete? Pick many at once.'),
      el('button', { className: 'dark', onclick: () => go('gallery') }, 'Show my photos'),
      el('button', { className: 'link', onclick: () => { state.offer = false; state.streak = 0; render(); } }, 'Not now')));
  }
  if (pile) {
    middle.append(
      el('div', { className: 'stack' }, state.open.size > 1 && [el('div', { className: 'sheet' }), el('div', { className: 'sheet' })], card(pile, box, album)),
      el('div', { className: 'verdict' },
        el('button', { className: 'big red', onclick: () => throwCard('delete') }, 'Delete'),
        undoButton(review),
        el('button', { className: 'big blue', onclick: () => throwCard('keep') }, 'Keep')));
    $('announce').textContent = `${GROUPS[groupOf(pile.item)].title}. ${pile.item.name}. ${pile.item.about.what} ${pile.item.about.why} ${sizeText(pile.item.size)}`;
  } else {
    middle.append(el('div', { className: 'done' }, heading(state.items.size ? "That's the whole pile!" : 'All tidy'),
      el('p', { className: 'lead' }, review.queue.length ? 'Look through the box once more before anything moves.' : 'Nothing is waiting in the box.'),
      review.queue.length > 0 && el('button', { className: 'big dark', onclick: () => go('box') }, 'Check the box'),
      review.canUndo && undoButton(review)));
  }
  const left = state.piles.filter(p => state.open.has(p.ids[0]));
  const safe = left.filter(p => p.item.safe).length;
  const counts = [safe && `${safe} safe to clear`, left.length - safe && `${(left.length - safe).toLocaleString()} for you to decide`].filter(Boolean).join(', ');
  return el('div', { className: 'desk' },
    el('section', { className: 'side box', ariaLabel: 'Files to delete' }, box, el('button', { disabled: !review.queue.length, onclick: () => go('box') }, 'Check the box')),
    middle,
    el('section', { className: 'side album', ariaLabel: 'Files to keep' }, album, el('button', { disabled: !openPhotos().length, onclick: () => go('gallery') }, 'Pick many photos')),
    el('div', { className: 'pile' }, pile ? `Drag it to the box or the album, or press the \u2190 and \u2192 keys. Left: ${counts}.` : ''));
}

// Undo sits between Delete and Keep and names what it takes back, so it is hard to miss.
// Its place is kept free before the first choice, so the buttons never jump.
function undoButton({ last }) {
  const name = last && (last.count > 1 ? many(last.count, 'file') : state.items.get(last.id)?.name || 'the last file');
  const did = last && ({ delete: 'You deleted', keep: 'You kept' }[last.choice] || 'You took back');
  return el('button', { className: `undo${last ? '' : ' empty'}`, disabled: !last, onclick: undo, title: last ? `${did} ${name}. Press Ctrl+Z to undo` : '', ariaLabel: 'Undo' },
    el('b', {}, '\u21a9 Undo'), last && el('small', {}, `${did} ${name}`));
}

// Opening shows what is inside, in the app Windows normally uses for that file.
const canOpen = item => item.open === 'view' || item.open === 'careful' || item.open === 'folder';
async function openItem(item) {
  const result = await ask('open', item.id);
  if (result?.opened && result.asks) toast('Opened. Use the small window to keep or delete it when you have looked.');
}
function openLinks(item) {
  return el('div', { className: 'links' },
    canOpen(item) ? el('button', { onclick: () => openItem(item) }, item.open === 'folder' ? 'Look inside' : 'Open and check')
      : el('span', {}, item.type === 'installer' ? 'Not opened here, because opening an installer runs it.' : 'Not opened here, because this type could run a program.'),
    el('button', { className: 'link', onclick: () => ask('show', item.id) }, 'Show in folder'));
}
api.onInspected(async ({ id, choice }) => {
  if (!state.items.has(id)) return;
  const review = await ask('decide', { ids: [id], choice });
  if (!review) return;
  takeReview(review);
  if (state.screen === 'gallery') state.picked.delete(id);
  render();
  toast(`${state.items.get(id).name}: ${choice === 'delete' ? 'put in the box' : 'kept'}`);
});

function card(pile, box, album) {
  const { item } = pile;
  const facts = [
    el('h1', { tabIndex: -1, title: item.name }, item.name),
    el('div', { className: 'small' }, `${sizeText(item.size)} in ${item.folder}${item.group ? '' : `, last changed ${date(item.modified)}`}`),
    el('dl', {}, [['What is it?', [item.about.what, ...item.about.clues].join(' ')], ['Why delete it?', item.about.why], ['If you do', item.about.lose]]
      .filter(([q]) => !(item.type === 'photo' && q === 'What is it?')).flatMap(([q, a]) => [el('dt', {}, q), el('dd', {}, a)])),
    item.type === 'leftover' && el('div', {}, `${many(item.files, 'file')} inside`),
    item.stays && el('div', { className: 'stays' }, 'This copy stays: ', el('strong', {}, item.stays)),
    item.group ? el('div', { className: 'list' }, item.group.slice(0, PAGE).map(t => el('div', {}, `${t.name}, ${sizeText(t.size)}`)))
      : openLinks(item),
    decision(item)
  ];
  // Never let someone delete a photo while thinking they have seen it.
  const unseen = el('div', { className: 'careful', hidden: !(item.kind === 'Photo' && !item.preview) }, 'I cannot show this picture. Press Open and check before you decide.');
  facts.splice(2, 0, unseen, item.name.includes('\ufffd') && el('div', { className: 'careful' }, 'Careful: this name uses hidden characters, which can disguise what a file is.'));
  const no = el('div', { className: 'stamp no', ariaHidden: 'true' }, 'Delete');
  const yes = el('div', { className: 'stamp yes', ariaHidden: 'true' }, 'Keep');
  const node = el('article', { className: `card${item.preview || item.group ? '' : ' plain'}`, id: 'card' }, el('div', { className: 'tape' }), label(item), picture(item, 'photo', true, () => { unseen.hidden = false; }), no, yes, el('div', { className: 'facts' }, facts.filter(Boolean)));

  let startX = 0, dx = 0, dragging = false;
  const place = () => {
    const pull = Math.min(1, Math.abs(dx) / 130);
    node.style.transform = `translateX(${dx}px) rotate(${Math.max(-16, Math.min(16, dx / 18))}deg)`;
    no.style.opacity = dx < 0 ? pull : 0;
    yes.style.opacity = dx > 0 ? pull : 0;
    box.classList.toggle('near', dx < -60);
    album.classList.toggle('near', dx > 60);
  };
  node.place = x => { dx = x; place(); };
  node.addEventListener('pointerdown', e => {
    if (e.button || e.target.closest('button, .list')) return;
    dragging = true; startX = e.clientX;
    node.setPointerCapture(e.pointerId);
    node.classList.remove('settle');
    node.classList.add('moving');
  });
  node.addEventListener('pointermove', e => { if (dragging) { dx = e.clientX - startX; place(); } });
  const letGo = decided => {
    if (!dragging) return;
    dragging = false;
    node.classList.remove('moving');
    if (decided && Math.abs(dx) > 120) return throwCard(dx < 0 ? 'delete' : 'keep');
    node.classList.add('settle');
    dx = 0; place();
  };
  node.addEventListener('pointerup', () => letGo(true));
  node.addEventListener('pointercancel', () => letGo(false));
  return node;
}

let throwing = false;
async function throwCard(choice) {
  const pile = currentPile();
  if (!pile || throwing) return;
  throwing = true;
  try {
    const node = $('card');
    if (node && !calm.matches) {
      node.classList.add('leave');
      node.place(choice === 'delete' ? -900 : 900);
    }
    const [review] = await Promise.all([ask('decide', { ids: pile.ids, choice }), new Promise(done => setTimeout(done, calm.matches ? 0 : 200))]);
    if (!review) return render();
    takeReview(review);
    state.streak = choice === 'delete' ? state.streak + 1 : 0;
    // Offer the gallery only when it would really help: several photos are still waiting.
    if (choice === 'keep') state.offer = false;
    else if (state.streak >= 3 && openPhotos().length >= 4 && currentPile()?.item.type === 'photo') state.offer = true;
    render();
  } finally { throwing = false; }
}
async function undo() {
  if (throwing) return;
  const review = await ask('undo');
  if (!review) return;
  takeReview(review);
  Object.assign(state, { streak: 0, offer: false });
  render();
}

let counting;
function countTo(node, target) {
  cancelAnimationFrame(counting);
  const from = state.shownSize, begin = performance.now();
  state.shownSize = target;
  if (calm.matches || from === target) { node.textContent = sizeText(target); return; }
  const step = now => {
    const p = Math.min(1, Math.max(0, (now - begin) / 400));
    node.textContent = sizeText(from + (target - from) * (1 - (1 - p) ** 3));
    if (p < 1) counting = requestAnimationFrame(step);
  };
  node.textContent = sizeText(from);
  counting = requestAnimationFrame(step);
}

// ---------------- Gallery

// Look-alikes: shrink each photo to 9 x 8 grey dots and note whether each dot is
// brighter than the next. Similar photos give nearly the same 64 answers. This can only
// say "similar", never "the same", so nothing is picked for the user.
const prints = new Map();
const tiny = new OffscreenCanvas(9, 8).getContext('2d', { willReadFrequently: true });
async function printOf(item) {
  if (prints.has(item.id)) return prints.get(item.id);
  let print = null;
  try {
    const bitmap = await loadSmall(`/photo/${item.id}`);
    tiny.drawImage(bitmap, 0, 0, 9, 8);
    const { data } = tiny.getImageData(0, 0, 9, 8);
    const grey = i => data[i * 4] * 3 + data[i * 4 + 1] * 6 + data[i * 4 + 2];
    print = [];
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) print.push(grey(y * 9 + x) > grey(y * 9 + x + 1) + 20 ? 1 : 0);
    // An almost plain picture (a dark or blank photo) would look like every other plain one.
    const ones = print.reduce((n, b) => n + b, 0);
    if (ones < 6 || ones > 58) print = null;
  } catch { /* cannot be shown: leave it out */ }
  prints.set(item.id, print);
  return print;
}
async function findAlike() {
  const photos = openPhotos().filter(p => p.preview);
  let stopped = false;
  const stop = () => { stopped = true; };
  $('working-stop').addEventListener('click', stop, { once: true });
  const groups = [];
  for (let i = 0; i < photos.length && !stopped; i += 4) {
    working(`Comparing photos: ${i} of ${photos.length}`, true);
    const some = photos.slice(i, i + 4);
    const found = await Promise.all(some.map(printOf));
    found.forEach((print, n) => {
      if (!print) return;
      const near = groups.find(g => g.print.reduce((d, bit, k) => d + (bit !== print[k]), 0) <= 5);
      if (near) near.ids.push(some[n].id); else groups.push({ print, ids: [some[n].id] });
    });
  }
  $('working-stop').removeEventListener('click', stop);
  working(null);
  state.alike = groups.filter(g => g.ids.length > 1).map(g => g.ids.sort((a, b) => state.items.get(b).size - state.items.get(a).size));
  if (!state.alike.length) { state.alike = null; toast('No look-alike photos were found'); }
  state.picked.clear();
  render();
}

function galleryScreen() {
  const photos = state.alike ? state.alike.flat().filter(id => state.open.has(id)).map(id => state.items.get(id)) : openPhotos();
  const shown = photos.slice(0, state.limit);
  const buttons = [];
  const bar = el('strong');
  const add = el('button', { className: 'red', onclick: addPicked }, 'Put in the box');
  const update = () => {
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', state.picked.has(shown[i].id)));
    const n = state.picked.size;
    bar.textContent = n ? `${many(n, 'photo')} picked, ${sizeText(total([...state.picked]))}` : 'No photos picked yet';
    add.disabled = !n;
    for (const b of dayButtons) b.node.textContent = b.ids.every(id => state.picked.has(id)) ? 'Unpick' : b.label;
  };

  // Hold and drag: everything between the first photo and the one under the pointer.
  let drag = null;
  const reach = to => {
    state.picked = new Set(drag.before);
    for (let i = Math.min(drag.from, to); i <= Math.max(drag.from, to); i++) drag.adding ? state.picked.add(shown[i].id) : state.picked.delete(shown[i].id);
    update();
  };
  shown.forEach((item, i) => buttons.push(el('button', {
    className: 'thumb', ariaLabel: `${item.name}, ${sizeText(item.size)}`, title: item.name,
    onpointerdown: e => { if (e.button) return; e.target.releasePointerCapture?.(e.pointerId); drag = { from: i, before: new Set(state.picked), adding: !state.picked.has(item.id) }; reach(i); },
    onclick: e => { if (e.detail === 0) { state.picked.has(item.id) ? state.picked.delete(item.id) : state.picked.add(item.id); update(); } } // keyboard
  }, picture(item))));
  buttons.forEach((b, i) => { b.dataset.i = i; });

  const dayButtons = [];
  const inView = new Set(shown.map(p => p.id));
  const sets = state.alike
    ? state.alike.map(ids => ids.filter(id => inView.has(id))).filter(ids => ids.length > 1).map(ids => ({ title: 'Look-alikes', ids, from: 1 }))
    : [...new Set(shown.map(p => p.day))].map(day => ({ title: dayText(day), ids: shown.filter(p => p.day === day).map(p => p.id), from: 0 }));
  const places = new Map(shown.map((p, i) => [p.id, i]));
  const days = sets.map(({ title, ids, from }) => {
    const some = ids.slice(from); // for look-alikes, the biggest one is left for the user to keep
    const all = el('button', { className: 'link', onclick: () => { const on = !some.every(id => state.picked.has(id)); some.forEach(id => (on ? state.picked.add(id) : state.picked.delete(id))); update(); } });
    dayButtons.push({ node: all, ids: some, label: from ? 'Pick all but the biggest' : 'Pick all' });
    return el('section', {}, el('div', { className: 'row' }, el('h2', { className: 'day' }, title), el('span', {}, many(ids.length, 'photo')), all),
      el('div', { className: 'thumbs' }, ids.map(id => buttons[places.get(id)])));
  });

  const area = el('div', { className: 'groups' }, days.length ? days : el('p', { className: 'lead' }, 'No photos left in the pile.'),
    photos.length > shown.length && el('div', {}, el('button', { onclick: () => { state.limit += PAGE; const top = $('main').scrollTop; render(); $('main').scrollTop = top; } }, `Show more, ${(photos.length - shown.length).toLocaleString()} left`)));
  area.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!e.buttons) { drag = null; return; }
    const thumb = document.elementFromPoint(e.clientX, e.clientY)?.closest('.thumb');
    if (thumb) reach(Number(thumb.dataset.i));
    const main = $('main'), edge = main.getBoundingClientRect(); // keep going past the edge of the window
    if (e.clientY > edge.bottom - 110) main.scrollBy(0, 18); else if (e.clientY < edge.top + 50) main.scrollBy(0, -18);
  });
  area.addEventListener('pointerup', () => { drag = null; });
  update();
  return el('div', { className: 'narrow' },
    el('div', { className: 'row' }, el('div', { className: 'grow' }, heading('Pick many photos'), el('p', { className: 'lead' }, state.alike ? 'These look similar but are not identical. Compare them, then hold and drag to pick.' : 'Hold and drag across them. Click one to put it back.')),
      el('button', { disabled: !state.alike && openPhotos().length < 2, onclick: () => { if (state.alike) { state.alike = null; state.picked.clear(); render(); } else findAlike(); } }, state.alike ? 'Show by day' : 'Find look-alikes'),
      el('button', { onclick: () => go('sort') }, 'Back to one by one')),
    area, el('div', { className: 'row bar' }, bar, add));
}
async function addPicked() {
  const n = state.picked.size;
  const review = await ask('decide', { ids: [...state.picked], choice: 'delete' });
  if (!review) return;
  takeReview(review);
  go('sort');
  toast(`${many(n, 'photo')} put in the box. Undo brings them all back.`);
}

// ---------------- Box

function boxScreen() {
  const queued = new Set(state.review.queue);
  const piles = state.piles.filter(p => queued.has(p.ids[0]));
  const text = el('strong');
  const move = el('button', { className: 'red', onclick: moveTicked }, 'Move to Holding Area');
  const ticked = () => piles.filter(p => !state.unticked.has(p.ids[0])).flatMap(p => p.ids);
  const update = () => {
    const ids = ticked();
    text.textContent = `${many(ids.length, 'file')} ticked, ${sizeText(total(ids))}`;
    move.disabled = !ids.length;
  };
  async function moveTicked() {
    working('Checking files');
    const result = await ask('move', ticked());
    working(null);
    if (!result) return;
    result.moved.forEach(id => state.items.delete(id));
    state.piles = state.piles.map(p => ({ ...p, ids: p.ids.filter(id => state.items.has(id)) })).filter(p => p.ids.length);
    state.shownSize = 0;
    takeReview(result.review);
    if (result.interrupted) toast(`Stopped partway. ${many(result.moved.length, 'file')} moved safely, the rest stayed where they were`);
    else if (result.problems.length) toast(`${many(result.problems.length, 'file')} stayed where ${result.problems.length === 1 ? 'it was' : 'they were'}. ${result.problems[0].name}: ${result.problems[0].why}`);
    if (result.moved.length) { await openHeld(); if (!result.problems.length && !result.interrupted) toast(`${many(result.moved.length, 'file')} moved to the Holding Area`); }
    else { render(); if (!result.problems.length && !result.interrupted) toast('Nothing was moved'); }
  }
  const shown = piles.slice(0, state.limit);
  const row = ({ ids, item }) => {
    const line = el('div', { className: 'item' },
      el('label', {},
        el('input', { type: 'checkbox', checked: !state.unticked.has(ids[0]), onchange: e => { e.target.checked ? state.unticked.delete(ids[0]) : state.unticked.add(ids[0]); line.classList.toggle('unticked', !e.target.checked); update(); } }),
        picture(item),
        el('span', {}, el('strong', {}, item.name), `In ${item.folder}. ${[item.about.what, ...item.about.clues].join(' ')}`),
        el('span', {}, el('span', { className: 'why' }, item.about.why), el('div', {}, item.about.lose), item.stays && el('div', { className: 'stays' }, `This copy stays: ${item.stays}`)),
        el('span', {}, el('strong', {}, sizeText(item.size)), item.group ? 'All together' : `Changed ${shortDate(item.modified)}`, item.group ? null : el('div', {}, `Added ${shortDate(item.created)}`))),
      el('div', { className: 'links' },
        el('button', { onclick: () => keepAfterAll(ids, item) }, 'Keep it'),
        canOpen(item) && el('button', { className: 'link', onclick: () => openItem(item) }, item.open === 'folder' ? 'Look inside' : 'Open and check')),
      item.group && el('details', {}, el('summary', {}, 'See every file'), el('div', {}, item.group.slice(0, 2000).map(t => el('div', {}, `${t.name}, ${sizeText(t.size)}, ${date(t.modified)}`)))));
    line.classList.toggle('unticked', state.unticked.has(ids[0]));
    return line;
  };
  const receipt = key => {
    const mine = shown.filter(p => groupOf(p.item) === key);
    return mine.length > 0 && el('section', { className: 'part' }, el('div', { className: 'row' }, el('h2', { className: `label big ${key}` }, GROUPS[key].title), el('span', { className: 'grow' }, key === 'safe' ? `${GROUPS.safe.text} It's still your decision.` : 'Only you know if you still need these. Press Keep it for anything you still want.')),
      el('div', { className: 'receipt' }, mine.map(row)));
  };
  update();
  return el('div', { className: 'narrow' },
    el('div', {}, heading(piles.length ? 'One last look in the box' : 'The box is empty'),
      el('p', { className: 'lead' }, piles.length ? 'Only ticked files move. They go to the Holding Area, and you can get them back from there.' : 'Files you delete while sorting wait here first.')),
    piles.length ? [receipt('yours'), receipt('safe')] : el('div', {}, el('button', { className: 'big dark', onclick: () => go('sort') }, 'Back to sorting')),
    piles.length > state.limit && el('div', {}, el('button', { onclick: () => { state.limit += PAGE; render(); } }, `Show more, ${(piles.length - state.limit).toLocaleString()} left`)),
    piles.length > 0 && el('div', { className: 'row bar' }, text, el('button', { className: 'link', onclick: () => go('sort') }, 'Go back'), move));
}

// Takes a file out of the box again, without having to undo everything after it.
async function keepAfterAll(ids, item) {
  const review = await ask('decide', { ids, choice: 'keep' });
  if (!review) return;
  takeReview(review);
  const top = $('main').scrollTop;
  render();
  $('main').scrollTop = top;
  toast(`${item.name} stays where it is`);
}

// ---------------- Apps

async function openApps() {
  working('Reading the list of installed apps');
  const result = await ask('apps');
  working(null);
  if (!result) return;
  state.apps = result;
  go('apps');
}
function appsScreen() {
  const { apps, sample } = state.apps;
  const table = apps?.length > 0 && el('table', { className: 'apps' },
    el('thead', {}, el('tr', {}, ['App', 'Made by', 'Version', 'Size', 'Installed'].map(t => el('th', { scope: 'col' }, t)))),
    el('tbody', {}, apps.map(a => el('tr', {}, el('td', {}, el('strong', {}, a.name)), el('td', {}, a.publisher || 'Unknown'), el('td', {}, a.version || '-'),
      el('td', {}, a.size ? sizeText(a.size) : 'Unknown'), el('td', {}, a.installed ? shortDate(`${a.installed}T12:00`) : 'Unknown')))));
  return el('div', { className: 'narrow' },
    el('div', { className: 'row' }, el('div', { className: 'grow' }, heading('Your installed apps'),
      el('p', { className: 'lead' }, sample ? 'These are examples, because you are using practice files.' : 'Biggest first. Windows does not say reliably when you last used an app, so that is for you to judge. I never uninstall anything myself.')),
      apps && el('button', { className: 'big dark', onclick: () => ask('uninstallPage') }, 'Uninstall in Windows Settings')),
    table ? el('div', { className: 'receipt' }, table) : el('p', { className: 'lead' }, apps ? 'No apps were found.' : 'The app list is only available on Windows.'));
}

// ---------------- Holding Area

async function openHeld() {
  const held = await ask('held');
  if (!held) return;
  state.held = held;
  state.chosen.clear();
  $('practice').hidden = !held.practice;
  go('held');
}
// Temporary files are shown as one item here too, so they do not bury everything else.
function heldPiles(held) {
  const temp = held.filter(h => h.kind === 'Temporary file');
  const rest = held.filter(h => h.kind !== 'Temporary file').map(h => ({ ids: [h.id], item: h }));
  if (temp.length) rest.push({ ids: temp.map(t => t.id), item: { ...temp[0], name: many(temp.length, 'temporary file'), size: temp.reduce((n, t) => n + t.size, 0) } });
  return rest;
}
function heldScreen() {
  const { held, unreadable } = state.held;
  const piles = heldPiles(held);
  const text = el('strong');
  const back = el('button', { className: 'blue', onclick: () => act('restore', 'Putting files back') }, 'Put back');
  const bin = el('button', { onclick: () => act('recycle') }, 'Send to Recycle Bin');
  const pickAll = el('button', { className: 'link', onclick: () => { const on = state.chosen.size < held.length; state.chosen = new Set(on ? held.map(h => h.id) : []); render(); } }, state.chosen.size < held.length ? 'Pick all' : 'Pick none');
  const update = () => {
    const chosen = held.filter(h => state.chosen.has(h.id));
    text.textContent = chosen.length ? `${many(chosen.length, 'item')} picked, ${sizeText(chosen.reduce((n, h) => n + h.size, 0))}` : 'Pick files to put back or recycle';
    back.disabled = bin.disabled = !chosen.length;
  };
  async function act(name, message) {
    if (message) working(message);
    const result = await ask(name, [...state.chosen]);
    working(null);
    if (!result) return;
    state.held = result;
    state.chosen.clear();
    render();
    const renamed = result.back?.find(b => b.renamed);
    if (result.problems?.length) toast(`${result.problems[0].name}: ${result.problems[0].why}`);
    else if (renamed) toast(`Put back as "${renamed.renamed}", because the old name was taken`);
    else if (result.back) toast(`${many(result.back.length, 'item')} put back where ${result.back.length === 1 ? 'it was' : 'they were'}`);
    else if (result.sent) toast(`${many(result.sent, 'item')} sent to the Recycle Bin. Empty it to free the space.`);
  }
  update();
  return el('div', { className: 'narrow' },
    el('div', {}, heading(held.length ? `${many(held.length, 'item')} in the Holding Area` : 'The Holding Area is empty'),
      el('p', { className: 'lead' }, held.length ? `They still use ${sizeText(held.reduce((n, h) => n + h.size, 0))}. Give yourself about 30 days, then send what you don't miss to the Recycle Bin.` : 'Files you delete wait here, so you can change your mind.')),
    state.held.shared.map(place => el('p', { className: 'careful' }, `Other people who use this PC may be able to see the names of files in ${place}. Put them back or recycle them, and new files will be private.`)),
    unreadable > 0 && el('p', {}, `${many(unreadable, 'item')} here cannot be read, but nothing was lost.`),
    el('div', { className: 'shelf' }, piles.slice(0, state.limit).map(({ ids, item: h }) => {
      const tick = el('input', { type: 'checkbox', checked: state.chosen.has(h.id), onchange: e => { ids.forEach(id => (e.target.checked ? state.chosen.add(id) : state.chosen.delete(id))); node.classList.toggle('on', e.target.checked); update(); } });
      const node = el('div', { className: `held${state.chosen.has(h.id) ? ' on' : ''}` },
        el('label', {}, tick, el('span', {}, el('strong', {}, h.name), el('div', {}, `${sizeText(h.size)} from ${h.folder}`), el('div', {}, `Here since ${shortDate(h.heldAt)}`))));
      const image = picture(h, 'held');
      node.prepend(image);
      node.addEventListener('click', e => { if (!e.target.closest('label')) tick.click(); });
      return node;
    })),
    piles.length > state.limit && el('div', {}, el('button', { onclick: () => { state.limit += PAGE; render(); } }, 'Show more')),
    held.length > 0 && el('div', { className: 'row bar' }, text, pickAll, bin, back));
}

// ---------------- Keys

document.addEventListener('keydown', e => {
  if (state.screen !== 'sort' || !$('working').hidden || e.repeat || e.altKey || e.metaKey) return;
  if (e.ctrlKey) { if (e.key === 'z') undo(); return; }
  if (e.key === 'ArrowLeft') throwCard('delete');
  if (e.key === 'ArrowRight') throwCard('keep');
  if (e.key === 'o' && currentPile() && canOpen(currentPile().item)) openItem(currentPile().item);
});
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());

openHome();
ask('updates').then(u => { takeUpdates(u); if (state.screen === 'start') render(); });
