'use strict';
// TIDY: moves files and folders to a better place on the same drive, and back again.
// It follows the same order as everything else in the safety engine:
//   check -> show the user -> user approves -> check AGAIN -> write it down -> move
// Nothing is overwritten and nothing is deleted. The journal is written before each move,
// so a whole tidy can be undone later, even after a crash.

const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PROJECT_MARKERS } = require('./policy');
const { describeFolder, kindOf, safeForDisplay, identify, sameFile, writeDurably } = require('./files');

const MARKERS = new Set(PROJECT_MARKERS.map(m => m.toLowerCase()));
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i; // names Windows keeps for devices
const LONGEST = 240; // many Windows programs cannot open longer paths

function createTidy({ policy, roots, guarded, journal, place, askTidy, onProgress, Blocked, explain }) {
  const insideRoots = p => roots.some(root => policy.isInside(p, root));
  const isRoot = p => roots.some(root => policy.isInside(p, root) && policy.isInside(root, p));
  const check = p => {
    const reason = policy.whyBlocked(p);
    if (reason) throw new Blocked(reason);
    if (!insideRoots(p)) throw new Blocked('Outside the folders I may organise');
  };

  async function findSource(request) {
    const isFolder = request?.isFolder === true;
    if (typeof request?.path !== 'string' || !path.isAbsolute(request.path)) throw new Blocked('Not a valid path');
    const early = policy.whyBlocked(request.path);
    if (early) throw new Blocked(early);
    const info = await fsp.lstat(request.path);
    if (info.isSymbolicLink() || (isFolder ? !info.isDirectory() : !info.isFile())) throw new Blocked('Only normal files and folders can be moved, not links');
    const real = await fsp.realpath(request.path);
    check(real);
    const identity = await identify(real);
    if (!isFolder) return { path: real, isFolder, identity, size: identity.size, files: 1, print: null };

    if ([...roots, ...guarded].some(r => policy.isInside(r, real))) throw new Blocked('This folder holds a place that must stay where it is');
    check(path.join(real, 'x')); // the same rules, seen from inside: catches code projects
    const about = await describeFolder(real).catch(error => { throw error.code ? error : new Blocked(error.message); });
    const names = (await fsp.readdir(real, { recursive: true })).map(n => path.basename(n).toLowerCase());
    if (names.some(n => MARKERS.has(n))) throw new Blocked('Has a code project inside, which can stop working when moved');
    if (names.some(n => n.endsWith('.dll'))) throw new Blocked('Has a program inside, which can stop working when moved');
    return { path: real, isFolder, identity, size: about.size, files: about.files, print: about.print };
  }

  // The folder may not exist yet. Its nearest existing parent must really be where it says.
  async function findTarget(folder) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Blocked('Not a valid folder');
    check(path.join(folder, 'x'));
    let existing = folder;
    while (!(await fsp.lstat(existing).catch(() => null))) existing = path.dirname(existing);
    const real = await fsp.realpath(existing);
    if (!(await fsp.stat(real)).isDirectory()) throw new Blocked('There is a file with that name, so the folder cannot be made');
    const target = path.join(real, path.relative(existing, folder));
    check(path.join(target, 'x'));
    return { target, device: (await identify(real)).device };
  }

  async function prepare(request) {
    const source = await findSource(request);
    const { target, device } = await findTarget(request.to);
    if (isRoot(source.path)) throw new Blocked('This is one of your main folders, so it stays where it is');
    if (device !== source.identity.device) throw new Blocked('That folder is on another drive. I only move within one drive, where nothing can get lost on the way');
    if (source.isFolder && policy.isInside(target, source.path)) throw new Blocked('A folder cannot go inside itself');
    if (policy.isInside(target, path.dirname(source.path)) && policy.isInside(path.dirname(source.path), target)) throw new Blocked('It is already there');
    if (path.join(target, path.basename(source.path)).length > LONGEST) throw new Blocked('The new path would be too long for some Windows programs');
    return { id: randomUUID(), ref: request.ref ?? null, ...source, target };
  }

  const detailsOf = item => Object.freeze({
    id: item.id, ref: item.ref, name: safeForDisplay(path.basename(item.path)), from: path.dirname(item.path), to: item.target,
    kind: item.isFolder ? 'Folder' : kindOf(item.path), isFolder: item.isFolder, files: item.files, size: item.size, modified: item.identity.modified
  });
  const note = entry => writeDurably(journal, JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n', 'a');
  const same = (a, b) => a.device === b.device && a.fileId === b.fileId;

  async function moveOne(item, batch) {
    // Time passed while the user was deciding, so look at everything again.
    const now = await prepare({ path: item.path, isFolder: item.isFolder, to: item.target });
    const unchanged = item.isFolder ? same(now.identity, item.identity) && now.print === item.print : sameFile(now.identity, item.identity);
    if (now.path !== item.path || now.target !== item.target || !unchanged) throw new Blocked('It changed after you looked at it');
    await fsp.mkdir(item.target, { recursive: true });
    if ((await fsp.realpath(item.target)) !== item.target) throw new Blocked('The folder now points somewhere else');
    const { device, fileId } = item.identity;
    const arrived = await place(item.path, path.join(item.target, path.basename(item.path)), {
      isFolder: item.isFolder, word: '',
      before: to => note({ event: 'moving', batch, id: item.id, from: item.path, to, device, fileId, isFolder: item.isFolder })
    });
    if (!same(await identify(arrived), item.identity)) {
      await place(arrived, item.path, { isFolder: item.isFolder, word: 'restored' });
      throw new Blocked('It was replaced at the last moment, so it was put back');
    }
    return { ref: item.ref, name: safeForDisplay(path.basename(item.path)), renamed: path.basename(arrived) !== path.basename(item.path) ? safeForDisplay(path.basename(arrived)) : null, to: item.target };
  }

  async function requestTidy(requests) {
    if (!Array.isArray(requests)) throw new Error('Expected a list of files');
    const ready = [], skipped = [], seen = new Set();
    for (const request of requests) {
      onProgress({ stage: 'Checking files', done: ready.length + skipped.length, total: requests.length });
      try {
        const item = await prepare(request);
        const key = `${item.identity.device}:${item.identity.fileId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        ready.push(item);
      } catch (error) { skipped.push(explain(request?.path, error, request?.ref)); }
    }
    const result = { batch: null, moved: [], notApproved: 0, skipped };
    if (ready.length === 0) return result;
    const answer = await askTidy(Object.freeze(ready.map(detailsOf)));
    const approved = new Set(Array.isArray(answer) ? answer : []); // only exact ids count
    const batch = randomUUID();
    let done = 0;
    for (const item of ready) {
      onProgress({ stage: 'Moving files', done: done++, total: ready.length });
      if (!approved.has(item.id)) { result.notApproved++; continue; }
      try { result.moved.push(await moveOne(item, batch)); } catch (error) { result.skipped.push(explain(item.path, error, item.ref)); }
    }
    if (result.moved.length) result.batch = batch;
    return result;
  }

  // ---------------------------------------------------------------- undo

  // The journal sits on disk, so it is checked like any other input.
  async function readJournal() {
    const text = await fsp.readFile(journal, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    const batches = new Map();
    for (const line of text.split('\n')) {
      let e;
      try { e = JSON.parse(line); } catch { continue; } // empty, or cut short by a power failure
      if (!e || ['event', 'batch', 'id', 'time'].some(k => typeof e[k] !== 'string')) continue;
      if (!batches.has(e.batch)) batches.set(e.batch, { time: e.time, moves: new Map() });
      const { moves } = batches.get(e.batch);
      if (e.event === 'back') moves.delete(e.id);
      if (e.event === 'moving' && ['from', 'to', 'device', 'fileId'].every(k => typeof e[k] === 'string') && path.isAbsolute(e.from) && path.isAbsolute(e.to)) moves.set(e.id, e);
    }
    return batches;
  }
  // Is it still where this tidy put it?
  const stillThere = async m => { const now = await identify(m.to).catch(() => null); return now !== null && same(now, m); };

  async function listTidies(limit = 5) {
    const list = [];
    for (const [id, { time, moves }] of [...await readJournal()].reverse()) {
      if (list.length >= limit) break;
      const here = [];
      for (const m of moves.values()) if (await stillThere(m)) here.push(m);
      if (here.length) list.push({ id, time, count: here.length, names: here.slice(0, 3).map(m => safeForDisplay(path.basename(m.to))) });
    }
    return list;
  }

  async function undoTidy(batch) {
    const found = (await readJournal()).get(batch);
    if (!found) throw new Blocked('This tidy is no longer known');
    const back = [], problems = [];
    for (const m of [...found.moves.values()].reverse()) {
      onProgress({ stage: 'Putting files back', done: back.length + problems.length, total: found.moves.size });
      try {
        if (!(await stillThere(m))) throw new Blocked('It was moved or replaced since then, so I left it');
        check(await fsp.realpath(m.to));
        const { target } = await findTarget(path.dirname(m.from));
        await fsp.mkdir(target, { recursive: true });
        const to = await place(m.to, path.join(target, path.basename(m.from)), { isFolder: m.isFolder === true, word: 'restored' });
        await note({ event: 'back', batch, id: m.id, to });
        back.push({ name: safeForDisplay(path.basename(to)), renamed: path.basename(to) !== path.basename(m.from) });
      } catch (error) { problems.push(explain(m.to, error)); }
    }
    return { back, problems };
  }

  // ---------------------------------------------------------------- new folders

  async function makeFolder(parent, name) {
    const wanted = typeof name === 'string' ? name.trim() : '';
    if (!wanted) throw new Blocked('Type a name for the folder');
    if (wanted.length > 80) throw new Blocked('That name is too long');
    if (/[<>:"/\\|?*]/.test(wanted) || safeForDisplay(wanted) !== wanted) throw new Blocked('A folder name cannot contain < > : " / \\ | ? *');
    if (/[. ]$/.test(wanted) || wanted.startsWith('.') || RESERVED.test(wanted)) throw new Blocked('Windows does not allow that name');
    const { target } = await findTarget(parent);
    if (!(await fsp.stat(target).catch(() => null))) throw new Blocked('This folder no longer exists');
    const folder = path.join(target, wanted);
    check(path.join(folder, 'x'));
    if (folder.length > LONGEST) throw new Blocked('The path would be too long for some Windows programs');
    await fsp.mkdir(folder).catch(error => { throw error.code === 'EEXIST' ? new Blocked('There is already something with that name') : error; });
    return folder;
  }

  return { requestTidy, listTidies, undoTidy, makeFolder };
}

module.exports = { createTidy };
