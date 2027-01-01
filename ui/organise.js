'use strict';
// ORGANISE: two ways to put files in their place.
//   Quick tidy  - basic rules suggest a place for loose files, with a reason
//   Look around - see what is where, pick things up, and put them somewhere else
// It uses the small helpers from app.js.

const tidy = { view: 'quick', plan: null, look: null, off: new Set(), all: new Set(), picked: new Set(), carrying: new Map(), naming: false };

async function openOrganise(view = tidy.view, practice) {
  const slow = setTimeout(() => working(view === 'quick' ? 'Looking at your files' : 'Adding up folders', true), 250);
  const result = await ask(view === 'quick' ? 'tidyPlan' : 'look', { practice });
  clearTimeout(slow);
  working(null);
  if (!result) return;
  tidy.view = view;
  tidy.carrying.clear();
  takePlace(result);
  go('organise');
}
function takePlace(result) {
  // Practice files and real files never mix: switching starts a clean slate.
  if (state.scan && Boolean(state.scan.practice) !== result.practice) { state.scan = null; state.review = null; state.held = null; state.items = new Map(); state.piles = []; }
  $('practice').hidden = !result.practice;
  tidy.picked.clear();
  tidy.naming = false;
  if (tidy.view === 'quick') { tidy.plan = result; tidy.off.clear(); } else tidy.look = result;
}
const keepScroll = () => { const top = $('main').scrollTop; render(); $('main').scrollTop = top; };

function organiseScreen() {
  const now = tidy.view === 'quick' ? tidy.plan : tidy.look;
  const tab = (view, title, text) => {
    const b = el('button', { className: 'way', onclick: () => openOrganise(view) }, el('strong', {}, title), el('span', {}, text));
    if (tidy.view === view) b.setAttribute('aria-current', 'true');
    return b;
  };
  return el('div', { className: 'narrow' },
    el('div', { className: 'row' }, el('div', { className: 'grow' }, heading('Put things in their place'), el('p', { className: 'lead' }, 'I suggest, you decide. Nothing is deleted, and you can undo every move.')),
      el('button', { onclick: () => openOrganise(tidy.view, !now.practice) }, now.practice ? 'Use my real files' : 'Practise first')),
    el('div', { className: 'ways' }, tab('quick', 'Quick tidy', 'Basic rules for your Desktop and Downloads'), tab('look', 'Look around', 'See what is where, and move it yourself')),
    recentTidies(now.recent),
    now.unavailable.map(u => el('p', { className: 'careful' }, `I left ${u.name} alone. ${u.why}.`)),
    tidy.view === 'quick' ? quickTidy(tidy.plan) : lookAround(tidy.look));
}

// The latest tidy is always here with its undo, also after closing the app.
function recentTidies(list) {
  if (!list.length) return null;
  const line = b => el('div', { className: 'row' }, el('span', { className: 'grow' }, `${shortDate(b.time)}: moved ${b.names.join(', ')}${b.count > b.names.length ? ` and ${b.count - b.names.length} more` : ''}`),
    el('button', { onclick: () => undoTidy(b.id) }, '\u21a9 Put back'));
  return el('section', { className: 'recent' }, line(list[0]), list.length > 1 && el('details', {}, el('summary', {}, 'Earlier moves'), list.slice(1).map(line)));
}
async function undoTidy(id) {
  working('Putting files back');
  const result = await ask('tidyUndo', id);
  working(null);
  if (!result) return;
  await refresh();
  const problem = result.problems[0];
  toast(problem ? `${problem.name}: ${problem.why}` : result.renamed ? `Put back. One is now called "${result.renamed}", because its old name was taken` : `${many(result.back, 'item')} put back where ${result.back === 1 ? 'it was' : 'they were'}`);
}
async function refresh() {
  const result = await ask(tidy.view === 'quick' ? 'tidyPlan' : 'look', { id: tidy.look?.here });
  if (result) takePlace(result);
  keepScroll();
}
function afterMove(result) {
  if (state.review && result.forgotten.ids.length) {
    result.forgotten.ids.forEach(id => state.items.delete(id));
    state.piles = state.piles.map(p => ({ ...p, ids: p.ids.filter(id => state.items.has(id)) })).filter(p => p.ids.length);
    takeReview(result.forgotten.review);
  }
  const renamed = result.moved.find(m => m.renamed);
  if (result.problems.length) toast(`${many(result.problems.length, 'item')} stayed. ${result.problems[0].name}: ${result.problems[0].why}`);
  else if (renamed) toast(`Moved. One is now called "${renamed.renamed}", because that name was taken there`);
  else toast(result.moved.length ? `${many(result.moved.length, 'item')} moved. You can put ${result.moved.length === 1 ? 'it' : 'them'} back at the top` : 'Nothing was moved');
}

// ---------------- Quick tidy

const TIDY_ART = { installer: 'setup', screenshot: 'shot', photo: 'photo', video: 'video', audio: 'audio', zip: 'archive' };
const SHORT = 4;
function quickTidy(plan) {
  const everything = plan.groups.flatMap(g => g.items);
  const text = el('strong');
  const go = el('button', { className: 'blue', onclick: moveTicked }, 'Move them');
  const ticked = () => everything.filter(i => !tidy.off.has(i.id));
  const updates = [];
  const update = () => {
    const some = ticked();
    text.textContent = some.length ? `${many(some.length, 'file')} ticked, ${sizeText(some.reduce((n, i) => n + i.size, 0))}` : 'Nothing ticked';
    go.disabled = !some.length;
    updates.forEach(u => u());
  };
  async function moveTicked() {
    working('Checking files');
    const result = await ask('tidyMove', ticked().map(i => i.id));
    working(null);
    if (!result) return;
    if (result.moved.length) { await refresh(); $('main').scrollTop = 0; }
    afterMove(result);
  }
  const group = g => {
    const shown = tidy.all.has(g.key) ? g.items : g.items.slice(0, SHORT);
    const places = [...new Set(g.items.map(i => i.to))];
    const all = el('input', { type: 'checkbox', ariaLabel: `All ${g.title}`, onchange: e => { g.items.forEach(i => (e.target.checked ? tidy.off.delete(i.id) : tidy.off.add(i.id))); update(); } });
    updates.push(() => { const on = g.items.filter(i => !tidy.off.has(i.id)).length; all.checked = on === g.items.length; all.indeterminate = on > 0 && on < g.items.length; });
    const change = async (name, key) => { const result = await ask(name, key); if (result) { takePlace(result); keepScroll(); } };
    return el('section', { className: 'receipt group' },
      el('div', { className: 'head' }, all, drawing(TIDY_ART[g.key] || 'document'),
        el('div', { className: 'grow' }, el('h2', {}, `${g.title}, ${many(g.items.length, 'file')}`),
          el('div', { className: 'goes' }, '\u2192 ', places.slice(0, 3).join(' and '), places.length > 3 && ` and ${places.length - 3} more`),
          el('div', {}, g.changed ? 'You chose this place.' : g.why, g.fallback && ' The usual folder cannot be used, so they stay close by.')),
        el('div', { className: 'links' }, el('button', { onclick: () => change('tidyChoose', g.key) }, 'Change place'), g.changed && el('button', { className: 'link', onclick: () => change('tidyUsual', g.key) }, 'Use the usual place'))),
      shown.map(i => {
        const tick = el('input', { type: 'checkbox', onchange: e => { e.target.checked ? tidy.off.delete(i.id) : tidy.off.add(i.id); update(); } });
        updates.push(() => { tick.checked = !tidy.off.has(i.id); });
        return el('div', { className: 'file' }, el('label', {}, tick, el('strong', {}, i.name), el('span', {}, `on ${i.from}`.replace('on Downloads', 'in Downloads')), places.length > 1 && el('span', {}, `\u2192 ${i.to.split(' \u203a ').pop()}`), el('span', {}, `${sizeText(i.size)}, ${shortDate(i.modified)}`)), fileLinks(i));
      }),
      g.items.length > shown.length && el('button', { className: 'link', onclick: () => { tidy.all.add(g.key); keepScroll(); } }, `Show all ${g.items.length}`));
  };
  const parts = [
    !plan.groups.length && el('p', { className: 'lead' }, 'No loose files to tidy on your Desktop or in Downloads.'),
    plan.groups.map(group),
    plan.left.length > 0 && el('section', { className: 'left' }, el('h2', {}, 'What I left alone'), plan.left.map(l => el('div', {}, el('strong', {}, `${l.why}: `), l.count > 1 ? `${l.example} and ${l.count - 1} more` : l.example))),
    everything.length > 0 && el('div', { className: 'row bar' }, text, go)
  ];
  update();
  return parts.flat().filter(Boolean);
}
const fileLinks = i => el('span', { className: 'small-links' }, canOpen(i) && el('button', { className: 'link', onclick: () => openItem(i) }, 'Open'), el('button', { className: 'link', onclick: () => ask('show', i.id) }, 'Show in folder'));

// ---------------- Look around

async function enter(id) {
  const slow = setTimeout(() => working('Adding up folders', true), 250);
  const result = await ask('look', { id });
  clearTimeout(slow);
  working(null);
  if (!result) return;
  takePlace(result);
  state.limit = PAGE;
  render();
  $('main').scrollTop = 0;
}
function lookAround(view) {
  const list = [...view.folders, ...view.files];
  const biggest = Math.max(1, ...list.map(i => i.size));
  const text = el('strong');
  const pick = el('button', { className: 'dark', onclick: () => { for (const i of list) if (tidy.picked.has(i.id)) tidy.carrying.set(i.id, i); tidy.picked.clear(); keepScroll(); } }, 'Pick up');
  const update = () => {
    const some = list.filter(i => tidy.picked.has(i.id));
    text.textContent = some.length ? `${many(some.length, 'item')} ticked, ${sizeText(some.reduce((n, i) => n + i.size, 0))}` : 'Tick what you want to move, then pick it up';
    pick.disabled = !some.length;
  };
  const row = i => {
    const tick = el('input', { type: 'checkbox', ariaLabel: `Pick ${i.name}`, disabled: Boolean(i.blocked) || tidy.carrying.has(i.id), checked: tidy.picked.has(i.id), title: i.blocked || '', onchange: e => { e.target.checked ? tidy.picked.add(i.id) : tidy.picked.delete(i.id); update(); } });
    const bar = el('progress', { className: 'size', max: biggest, value: i.size, ariaLabel: 'Share of space' });
    const about = i.isFolder ? `${i.more ? 'more than ' : ''}${many(i.files, 'file')}` : `Changed ${shortDate(i.modified)}`;
    return el('div', { className: 'place' }, view.here ? tick : el('span'), i.isFolder ? drawing('folder') : picture(i, 'place'),
      el('div', { className: 'grow' }, i.isFolder ? el('button', { className: 'link name', onclick: () => enter(i.id) }, i.name) : el('strong', {}, i.name),
        el('div', {}, tidy.carrying.has(i.id) ? 'Picked up' : about, view.here && i.blocked && `. Stays here: ${i.blocked}`)),
      el('div', { className: 'weight' }, el('strong', {}, `${i.more ? 'over ' : ''}${sizeText(i.size)}`), bar), i.isFolder ? el('span') : fileLinks(i));
  };
  const carried = [...tidy.carrying.values()];
  async function putHere() {
    working('Checking files');
    const result = await ask('putHere', { ids: carried.map(i => i.id), into: view.here });
    working(null);
    if (!result) return;
    if (result.moved.length) { result.moved.forEach(m => tidy.carrying.delete(m.id)); takePlace({ ...result.view, recent: result.recent }); }
    keepScroll();
    afterMove(result);
  }
  const name = el('input', { type: 'text', className: 'name', maxLength: 80, ariaLabel: 'Name of the new folder', placeholder: 'Name, for example Work' });
  const make = async e => { e.preventDefault(); const result = await ask('makeFolder', { into: view.here, name: name.value }); if (result) { toast(`Made the folder "${name.value.trim()}"`); takePlace(result); keepScroll(); } };
  const parts = [
    el('div', { className: 'row crumbs' }, el('button', { className: 'link', disabled: !view.here, onclick: () => enter(null) }, 'All places'),
      view.crumbs.map((c, n) => [' \u203a ', n === view.crumbs.length - 1 ? el('strong', {}, c.name) : el('button', { className: 'link', onclick: () => enter(c.id) }, c.name)]).flat(), el('span', { className: 'grow' }),
      view.here && (tidy.naming ? el('form', { className: 'row', onsubmit: make }, name, el('button', { className: 'dark' }, 'Make it'), el('button', { type: 'button', className: 'link', onclick: () => { tidy.naming = false; keepScroll(); } }, 'Cancel'))
        : el('button', { onclick: () => { tidy.naming = true; keepScroll(); document.querySelector('input.name')?.focus(); } }, 'New folder'))),
    el('div', { className: 'receipt places' }, list.length ? list.slice(0, state.limit).map(row) : el('p', { className: 'lead' }, 'This folder is empty.')),
    list.length > state.limit && el('div', {}, el('button', { onclick: () => { state.limit += PAGE; keepScroll(); } }, `Show more, ${(list.length - state.limit).toLocaleString()} left`)),
    carried.length ? el('div', { className: 'row bar carrying' }, el('strong', {}, `Carrying ${carried.slice(0, 2).map(i => i.name).join(', ')}${carried.length > 2 ? ` and ${carried.length - 2} more` : ''}`, el('small', {}, view.here ? '' : 'Open the folder where you want to put this down')),
      el('button', { className: 'link', onclick: () => { tidy.carrying.clear(); keepScroll(); } }, 'Never mind'), el('button', { className: 'blue', disabled: !view.here, onclick: putHere }, 'Put down here'))
      : view.here && list.length > 0 && el('div', { className: 'row bar' }, text, pick)
  ];
  update();
  return parts.filter(Boolean);
}
