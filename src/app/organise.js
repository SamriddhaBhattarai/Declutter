'use strict';
// ORGANISE: answers the page's requests for "Quick tidy" and "Look around".
// The page only ever holds ids. Real paths stay here, and the safety engine checks each
// move again. Folder choices are made in real Windows dialogs.

const { dialog } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createPolicy } = require('../engine');
const { safeForDisplay } = require('../engine/files');
const { RULE_KEYS } = require('../scanner/tidy-plan');

// The everyday folders that may be organised, and why any of them cannot be.
async function everyday(list, policyOptions) {
  const policy = createPolicy({ ...policyOptions, personalNames: true });
  const roots = [], unavailable = [];
  for (const { key, name, folder } of list) {
    const real = folder && await fsp.realpath(folder).catch(() => null);
    if (!real || roots.some(r => r.path === real)) continue;
    const why = policy.whyBlocked(real) || policy.whyBlocked(path.join(real, 'x'));
    if (why) unavailable.push({ name, why }); else roots.push({ key, name, path: real });
  }
  return { roots, unavailable };
}

function createOrganiser({ handle, alone, engine, scanner, useMode, window, settings, sizeText, hasPreview, howToOpen, forget }) {
  let places = new Map(); // id -> { path, isFolder, size, modified, to }
  let count = 0;
  let expected = new Map();
  let practiceChoices = {};
  const give = entry => { const id = `p${++count}`; places.set(id, entry); return id; };
  const mode = practice => useMode(practice, () => { places = new Map(); practiceChoices = {}; });

  // "Documents > PDFs" instead of a long path.
  const label = (m, full) => {
    const root = m.tidy.roots.filter(r => full === r.path || full.startsWith(r.path + path.sep)).sort((a, b) => b.path.length - a.path.length)[0];
    return root ? [root.name, ...path.relative(root.path, full).split(path.sep).filter(Boolean)].map(safeForDisplay).join(' \u203a ') : safeForDisplay(full);
  };
  const forPage = (m, e, extra = {}) => ({
    id: give(e), name: safeForDisplay(path.basename(e.path)), kind: e.kind, isFolder: Boolean(e.isFolder), size: e.size, modified: e.modified,
    preview: e.kind === 'Photo' && hasPreview(e.path), open: e.isFolder ? 'no' : howToOpen(e.path), ...extra
  });
  const recent = async () => (await engine('listTidies')).map(b => ({ id: b.id, time: b.time, count: b.count, names: b.names }));
  const choicesOf = m => (m.practice ? practiceChoices : settings().data.homes);

  async function plan(practice) {
    const m = await mode(practice);
    const find = key => m.tidy.roots.find(r => r.key === key)?.path;
    const inRoots = p => typeof p === 'string' && m.tidy.roots.some(r => p === r.path || p.startsWith(r.path + path.sep));
    const chosen = Object.fromEntries(Object.entries(choicesOf(m)).filter(([key, p]) => RULE_KEYS.includes(key) && inRoots(p)));
    const result = await scanner.call('plan', {
      sources: ['desktop', 'downloads'].map(find).filter(Boolean), homes: Object.fromEntries(m.tidy.roots.map(r => [r.key, r.path])), chosen,
      policyOptions: { ...m.policyOptions, protectedRoots: m.holdings }
    });
    places = new Map();
    return {
      practice: m.practice, unavailable: m.tidy.unavailable, recent: await recent(),
      left: result.left.map(l => ({ why: l.why, count: l.count, example: safeForDisplay(l.example) })),
      groups: result.groups.map(g => ({ key: g.key, title: g.title, why: g.why, changed: g.changed, fallback: g.moved,
        items: g.items.map(i => forPage(m, i, { from: label(m, path.dirname(i.path)), to: label(m, i.to) })) }))
    };
  }

  handle('tidy-plan', input => alone('looking at your files', () => plan(input?.practice)));
  handle('tidy-choose', key => alone('choosing a folder', async () => {
    if (!RULE_KEYS.includes(key)) throw new Error('Not a valid choice');
    let m = await mode();
    const { canceled, filePaths } = await dialog.showOpenDialog(window(), { title: 'Where should these go?', defaultPath: m.tidy.roots.find(r => r.key === 'documents')?.path, buttonLabel: 'Put them here', properties: ['openDirectory', 'createDirectory', 'promptToCreate'] });
    if (!canceled && filePaths[0]) {
      const folder = await fsp.realpath(filePaths[0]).catch(() => null);
      const why = folder ? createPolicy({ ...m.policyOptions, personalNames: true }).whyBlocked(path.join(folder, 'x')) : 'This folder could not be opened';
      if (why) throw new Error(`${why}. Please choose another folder`);
      const source = m.tidy.roots.find(r => r.key === 'downloads' || r.key === 'desktop');
      if (source && fs.statSync(folder).dev !== fs.statSync(source.path).dev) throw new Error('That folder is on another drive. For now I only move files within one drive, where nothing can get lost on the way');
      if (!m.tidy.roots.some(r => folder === r.path || folder.startsWith(r.path + path.sep))) {
        if (m.practice) throw new Error('While practising, choose a folder inside the practice files');
        settings().data.known = [...new Set([...settings().data.known, folder])];
        m = await mode();
      }
      choicesOf(m)[key] = folder;
      if (!m.practice) settings().saveSoon();
    }
    return plan();
  }));
  handle('tidy-usual', key => alone('looking at your files', async () => { delete choicesOf(await mode())[key]; settings().saveSoon(); return plan(); }));

  async function move(m, list) {
    expected = new Map(list.map(({ id, to }) => [id, { ...places.get(id), to }]));
    const result = await engine('requestTidy', list.map(({ id, to }) => ({ path: places.get(id).path, isFolder: places.get(id).isFolder === true, to, ref: id })));
    const moved = result.moved.map(r => places.get(r.ref).path);
    return {
      batch: result.batch, moved: result.moved.map(r => ({ id: r.ref, name: r.name, renamed: r.renamed, to: label(m, r.to) })), cancelled: result.notApproved,
      problems: result.skipped.map(s => ({ name: safeForDisplay(path.basename(s.path)), why: s.why })), forgotten: forget(moved), recent: await recent()
    };
  }
  const known = ids => {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('Not a valid list');
    return [...new Set(ids)].filter(id => places.has(id));
  };
  handle('tidy-move', ids => alone('moving files', async () => {
    const list = known(ids).filter(id => places.get(id).to).map(id => ({ id, to: places.get(id).to }));
    if (!list.length) throw new Error('Nothing is ticked');
    return move(await mode(), list);
  }));
  handle('tidy-undo', batch => alone('moving files', async () => {
    if (typeof batch !== 'string') throw new Error('Not a valid choice');
    await mode();
    const { back, problems } = await engine('undoTidy', batch);
    return { back: back.length, renamed: back.find(b => b.renamed)?.name || null, problems: problems.map(p => ({ name: safeForDisplay(path.basename(p.path)), why: p.why })), recent: await recent() };
  }));

  // ---------------------------------------------------------------- look around

  const folderOf = (m, id) => {
    const place = places.get(id);
    if (!place?.isFolder || !m.tidy.roots.some(r => place.path === r.path || place.path.startsWith(r.path + path.sep))) throw new Error('This folder is no longer in the list');
    return place.path;
  };
  async function look(m, folder) {
    if (!folder) {
      const sizes = await scanner.call('measure', m.tidy.roots.map(r => r.path));
      return { practice: m.practice, here: null, crumbs: [], unavailable: m.tidy.unavailable, recent: await recent(), files: [],
        folders: m.tidy.roots.map((r, i) => ({ ...forPage(m, { path: r.path, isFolder: true, kind: 'Folder', ...sizes[i], modified: null }, { files: sizes[i].files, more: sizes[i].more, blocked: 'Main folder' }), name: safeForDisplay(r.name) }))
          .sort((a, b) => b.size - a.size) };
    }
    const real = await fsp.realpath(folder);
    if (real !== folder) throw new Error('This folder now points somewhere else');
    const inside = await scanner.call('look', { folder, policyOptions: { ...m.policyOptions, protectedRoots: m.holdings } });
    const root = m.tidy.roots.filter(r => folder === r.path || folder.startsWith(r.path + path.sep)).sort((a, b) => a.path.length - b.path.length)[0];
    const crumbs = [root.path];
    for (const part of path.relative(root.path, folder).split(path.sep).filter(Boolean)) crumbs.push(path.join(crumbs.at(-1), part));
    const row = e => forPage(m, e, { files: e.files, more: e.more, blocked: m.tidy.roots.some(r => r.path === e.path) ? 'Main folder' : e.blocked });
    const trail = crumbs.map(p => ({ id: give({ path: p, isFolder: true }), name: p === root.path ? safeForDisplay(root.name) : safeForDisplay(path.basename(p)) }));
    return { practice: m.practice, here: trail.at(-1).id, crumbs: trail, unavailable: [], recent: await recent(), folders: inside.folders.map(row), files: inside.files.map(row) };
  }
  handle('look', input => alone('looking through your folders', async () => {
    const m = await mode(input?.practice);
    return look(m, input?.id ? folderOf(m, input.id) : null);
  }));
  handle('put-here', input => alone('moving files', async () => {
    const m = await mode();
    const to = folderOf(m, input?.into);
    const list = known(input.ids).map(id => ({ id, to }));
    if (!list.length) throw new Error('Nothing is picked up');
    return { ...await move(m, list), view: await look(m, to) };
  }));
  handle('make-folder', input => alone('making a folder', async () => {
    const m = await mode();
    const parent = folderOf(m, input?.into);
    await engine('makeFolder', { parent, name: input?.name });
    return look(m, parent);
  }));

  // The engine calls this with what is on disk JUST NOW, before anything moves.
  async function confirm(details) {
    const m = await mode();
    const ready = details.filter(d => {
      const shown = expected.get(d.ref);
      return shown && shown.to === d.to && (d.isFolder || (shown.size === d.size && shown.modified === d.modified));
    });
    if (!ready.length) return [];
    const byPlace = Map.groupBy(ready, d => d.to);
    const lines = [...byPlace].slice(0, 14).map(([to, some]) => `To ${label(m, to)}:\n   ${some.slice(0, 3).map(d => (d.isFolder ? `${d.name} (folder, ${d.files} files)` : d.name)).join(', ')}${some.length > 3 ? ` and ${some.length - 3} more` : ''}`);
    if (byPlace.size > 14) lines.push(`and ${byPlace.size - 14} more places`);
    const { response } = await dialog.showMessageBox(window(), {
      type: 'question', title: 'Declutter', noLink: true, defaultId: 0, cancelId: 0, buttons: ['Cancel', 'Move them'],
      message: `Move ${ready.length === 1 ? '1 item' : `${ready.length} items`} (${sizeText(ready.reduce((n, d) => n + d.size, 0))})?`,
      detail: `${lines.join('\n')}\n\nNothing is deleted or overwritten, and you can undo this. Shortcuts and "recent files" lists may not find moved files.`
    });
    return response === 1 ? ready.map(d => d.id) : [];
  }

  return { confirm, find: id => places.get(id) };
}

module.exports = { createOrganiser, everyday };
