'use strict';
// SAFETY ENGINE: the only part of Declutter allowed to move files.
//
//   check -> show details to the user -> user approves -> check AGAIN -> move
//
// It can move a file into the Holding Area and back, and to a better folder and back
// (tidy.js). There is no permanent-delete function here, on purpose.
//
// Holding Area layout, one folder per file:
//   <holdingRoot>/<name> (<id>)/info.json      where it came from, and its fingerprint
//   <holdingRoot>/<name> (<id>)/content.held   the file itself
// ".held" means a stored program cannot be started by double-clicking it.

const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createPolicy } = require('./policy');
const { createTidy } = require('./tidy');
const { describeFolder, kindOf, safeForDisplay, sha256, identify, sameFile, sameContent, writeDurably } = require('./files');

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FOLDER_ID = /(?:^|\()([0-9a-f-]{36})\)?$/;
const CONTENT = 'content.held';

class Blocked extends Error {}

async function createEngine(options) {
  const { allowedRoots, holdingRoots, logFile, askUser, policyOptions = {}, move = fsp.rename,
    folderParents = [], tidyRoots = [], askTidy = async () => [], onProgress = () => {} } = options;
  if (typeof askUser !== 'function') throw new Error('An askUser function is required: nothing moves without approval');
  if (!allowedRoots?.length || !holdingRoots?.length || !logFile) throw new Error('allowedRoots, holdingRoots and logFile are required');

  await fsp.mkdir(path.dirname(logFile), { recursive: true });
  const holdings = [];
  for (const folder of holdingRoots) {
    await fsp.mkdir(folder, { recursive: true });
    // On a shared PC, someone else could plant a link here to collect the files we move.
    if ((await fsp.lstat(folder)).isSymbolicLink()) throw new Error('The Holding Area folder is a link to another place, so it cannot be used');
    const real = await fsp.realpath(folder);
    holdings.push({ folder: real, device: String((await fsp.stat(real, { bigint: true })).dev) });
  }
  const policy = createPolicy({
    ...policyOptions,
    protectedRoots: [...(policyOptions.protectedRoots || []), ...holdings.map(h => h.folder), path.dirname(logFile)]
  });
  // Putting a file back into a folder the user protected later is fine, so that rule is left out here.
  const restorePolicy = createPolicy({ ...policyOptions, userProtected: [], protectedRoots: [...(policyOptions.protectedRoots || []), ...holdings.map(h => h.folder), path.dirname(logFile)] });
  const roots = [];
  for (const root of allowedRoots) {
    const real = await fsp.realpath(root);
    if (path.dirname(real) === real) throw new Error('Choose a folder, not a whole drive');
    roots.push(real);
  }

  const parents = [];
  for (const parent of folderParents) parents.push(await fsp.realpath(parent));

  // One operation at a time, so two requests can never race over the same file.
  let last = Promise.resolve();
  const oneAtATime = work => (last = last.then(work, work));

  const log = (event, data) =>
    writeDurably(logFile, JSON.stringify({ time: new Date().toISOString(), event, ...data }) + '\n', 'a');

  function assertAllowed(filePath, rules = policy) {
    const reason = rules.whyBlocked(filePath);
    if (reason) throw new Blocked(reason);
    if (!roots.some(root => policy.isInside(filePath, root))) throw new Blocked('Outside the folders you chose');
  }

  async function inspect(requestedPath) {
    if (typeof requestedPath !== 'string' || !path.isAbsolute(requestedPath)) throw new Blocked('Not a valid path');
    const early = policy.whyBlocked(requestedPath);
    if (early) throw new Blocked(early);
    if (!(await identify(requestedPath)).isRegularFile) throw new Blocked('Only normal files are supported, not folders or links');
    // realpath finds the true location, in case a parent folder is a disguised link.
    const realPath = await fsp.realpath(requestedPath);
    assertAllowed(realPath);
    const identity = await identify(realPath);
    if (!identity.isRegularFile) throw new Blocked('Only normal files are supported, not folders or links');
    return { path: realPath, identity };
  }

  // App leftovers are moved as one folder. Only direct children of the app-data
  // folders are accepted, never anything the user keeps their own files in.
  async function inspectFolder(requestedPath) {
    const early = policy.whyFolderBlocked(requestedPath, folderParents);
    if (early) throw new Blocked(early);
    if ((await fsp.lstat(requestedPath)).isSymbolicLink()) throw new Blocked('This folder is a link');
    const realPath = await fsp.realpath(requestedPath);
    const reason = policy.whyFolderBlocked(realPath, parents);
    if (reason) throw new Blocked(reason);
    if (!(await fsp.lstat(realPath)).isDirectory()) throw new Blocked('Not a folder');
    const about = await describeFolder(realPath).catch(error => { throw error.code ? error : new Blocked(error.message); });
    const own = await identify(realPath);
    return { path: realPath, about, identity: { ...own, size: about.size, links: 1, modified: new Date(about.newest).toISOString() } };
  }

  async function checkKeptCopy(filePath, identity, keepPath) {
    const kept = await inspect(keepPath).catch(error => {
      throw new Blocked(error instanceof Blocked ? `The copy that should stay cannot be used: ${error.message}` : 'The copy that should stay is missing');
    });
    if (kept.identity.device === identity.device && kept.identity.fileId === identity.fileId) {
      throw new Blocked('The "other copy" is actually this same file');
    }
    if (!(await sameContent(filePath, kept.path))) throw new Blocked('The other copy is not identical');
    return kept;
  }

  async function prepare(request) {
    const isFolder = request?.isFolder === true;
    const file = isFolder ? await inspectFolder(request.path) : await inspect(request?.path);
    if (file.identity.links > 1) throw new Blocked('This file is shared by more than one location');
    const holding = holdings.find(h => h.device === file.identity.device);
    if (!holding) throw new Blocked('No Holding Area on this drive');
    const reason = safeForDisplay(request.reason || '').trim();
    if (!reason) throw new Blocked('Every file needs a reason to show the user');
    if (request.isDuplicate && !request.keepPath) throw new Blocked('A duplicate must name the copy that stays');
    const kept = request.keepPath ? await checkKeptCopy(file.path, file.identity, request.keepPath) : null;
    const hash = isFolder ? file.about.print : await sha256(file.path);
    return { id: randomUUID(), ref: request.ref ?? null, isFolder, ...file, holding, reason, kept, hash };
  }

  // Exactly what the user is shown. Frozen, so the screen cannot alter it.
  const detailsOf = item => Object.freeze({
    id: item.id,
    ref: item.ref,
    name: safeForDisplay(path.basename(item.path)),
    location: safeForDisplay(path.dirname(item.path)),
    kind: item.isFolder ? 'App folder' : kindOf(item.path),
    files: item.isFolder ? item.about.files : 1,
    size: item.identity.size,
    created: item.identity.created,
    modified: item.identity.modified,
    reason: item.reason,
    copyThatStays: item.kept ? safeForDisplay(item.kept.path) : null
  });

  async function holdOne(item) {
    // Time passed while the user was deciding, so trust nothing from before.
    const now = item.isFolder ? await inspectFolder(item.path) : await inspect(item.path);
    if (now.path !== item.path || now.identity.links > 1 || !sameFile(now.identity, item.identity) ||
        (item.isFolder ? now.about.print : await sha256(item.path)) !== item.hash) {
      throw new Blocked('The file changed after you reviewed it');
    }
    if (item.kept) await checkKeptCopy(item.path, item.identity, item.kept.path);

    // The name is only there so people recognise it in the Recycle Bin. The id is what counts.
    const label = safeForDisplay(path.basename(item.path)).replace(/[<>:"/\\|?*\ufffd]/g, '_').slice(0, 60);
    const folder = path.join(item.holding.folder, `${label} (${item.id})`);
    const content = path.join(folder, CONTENT);
    await fsp.mkdir(folder);
    // Record first, move second. If power fails between the two, we still know everything.
    await writeDurably(path.join(folder, 'info.json'), JSON.stringify({
      id: item.id, originalPath: item.path, sha256: item.hash, size: item.identity.size,
      created: item.identity.created, modified: item.identity.modified,
      reason: item.reason, isFolder: item.isFolder, heldAt: new Date().toISOString()
    }, null, 2), 'wx');
    await log('moving', { id: item.id, from: item.path, sha256: item.hash });
    // A rename on the same drive is all-or-nothing. Across drives it fails, and
    // we do NOT fall back to copy-then-delete.
    await move(item.path, content);
    const arrived = await identify(content);
    const same = item.isFolder ? arrived.device === item.identity.device && arrived.fileId === item.identity.fileId
      : sameFile(arrived, item.identity);
    if (!same) {
      const result = await putBack(content, item.path, folder, item.isFolder);
      await log('put-back', { id: item.id, to: result });
      throw new Blocked('The file was replaced at the last moment, so it was put back');
    }
    return { id: item.id, ref: item.ref, name: safeForDisplay(path.basename(item.path)), size: item.identity.size };
  }

  // Shows details, waits for approval, then moves only the approved files.
  async function requestMove(requests) {
    if (!Array.isArray(requests)) throw new Error('Expected a list of files');
    const items = [];
    const skipped = [];
    const seen = new Set();
    for (const request of requests) {
      onProgress({ stage: 'Checking files', done: items.length + skipped.length, total: requests.length });
      try {
        const item = await prepare(request);
        const key = `${item.identity.device}:${item.identity.fileId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(item);
      } catch (error) { skipped.push(explain(request?.path, error, request?.ref)); }
    }
    // If the copy that should stay is also in this batch, both could vanish. Block it.
    const ready = items.filter(item => {
      if (!item.kept || !seen.has(`${item.kept.identity.device}:${item.kept.identity.fileId}`)) return true;
      skipped.push({ ref: item.ref, path: safeForDisplay(item.path), why: 'The copy that should stay is also selected' });
      return false;
    });

    const result = { held: [], notApproved: [], skipped };
    if (ready.length === 0) return result;

    const answer = await askUser(Object.freeze(ready.map(detailsOf)));
    // Only a list of exact file ids counts. "true" or "yes to all" approves nothing.
    const approved = new Set(Array.isArray(answer) ? answer : []);
    let done = 0;
    for (const item of ready) {
      onProgress({ stage: 'Moving to the Holding Area', done: done++, total: ready.length });
      if (!approved.has(item.id)) { result.notApproved.push(safeForDisplay(item.path)); continue; }
      let held;
      try {
        held = await holdOne(item);
      } catch (error) {
        const problem = explain(item.path, error, item.ref);
        result.skipped.push(problem);
        await log('not-moved', { id: item.id, why: problem.why }).catch(() => {});
        continue;
      }
      result.held.push(held);
      // The move already happened; a full log disk must not make it look like it failed.
      await log('held', { id: item.id }).catch(() => { result.logProblem = true; });
    }
    return result;
  }

  // Moves without ever overwriting: first claim an unused name with an empty file
  // ('wx' fails if the name exists), then replace only that empty file.
  const putBack = (content, target, itemFolder, isFolder) => place(content, target, { isFolder, spare: itemFolder, word: 'restored' });
  async function place(content, target, { isFolder, word, spare = null, before = async () => {} }) {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const { dir, name, ext } = isFolder ? { dir: path.dirname(target), name: path.basename(target), ext: '' } : path.parse(target);
    for (let n = 0; n < 1000; n++) {
      const tag = word ? `${word}${n > 1 ? ' ' + n : ''}` : n + 1; // "a (restored).txt" or "a (2).txt"
      const candidate = n === 0 ? target : path.join(dir, `${name} (${tag})${ext}`);
      if (isFolder) {
        // Windows refuses to rename a folder onto an existing one, so this cannot overwrite.
        if (await fsp.lstat(candidate).catch(() => null)) continue;
        await before(candidate);
        await move(content, candidate);
        return candidate;
      }
      let claimed;
      try {
        await writeDurably(candidate, '', 'wx');
        claimed = await identify(candidate);
      } catch (error) {
        if (error.code === 'EEXIST') continue;
        throw error;
      }
      if (!sameFile(await identify(candidate), claimed)) continue;
      try {
        await before(candidate);
        await move(content, candidate);
        return candidate;
      } catch (error) {
        // Tidy our empty placeholder away by moving it, never by deleting it.
        const away = spare || holdings.find(h => h.device === claimed.device)?.folder || path.dirname(logFile);
        await fsp.rename(candidate, path.join(away, `placeholder-${randomUUID()}`)).catch(() => {});
        throw error;
      }
    }
    throw new Error('Could not find a free name');
  }

  // Reads the Holding Area from disk every time, so it is right even after a crash.
  async function listHeld() {
    const held = [];
    const problems = [];
    for (const holding of holdings) {
      const entries = (await fsp.readdir(holding.folder, { withFileTypes: true })).filter(e => e.isDirectory());
      for (let i = 0; i < entries.length; i += 32) {
        await Promise.all(entries.slice(i, i + 32).map(async entry => {
          const id = entry.name.match(FOLDER_ID)?.[1];
          if (!id || !ID_PATTERN.test(id)) return;
          const folder = path.join(holding.folder, entry.name);
          // One damaged or tampered record must never hide the others, so each stands alone.
          try {
            const content = await fsp.lstat(path.join(folder, CONTENT)).catch(error => {
              if (error.code === 'ENOENT') return null; // never moved, or already restored
              throw error;
            });
            if (!content) return;
            const info = await readRecord(path.join(folder, 'info.json'), id);
            if (info.isFolder ? !content.isDirectory() : !content.isFile()) throw new Error('bad record');
            held.push({ ...info, folder, name: safeForDisplay(path.basename(info.originalPath)), kind: info.isFolder ? 'App folder' : kindOf(info.originalPath) });
          } catch {
            problems.push({ id, folder, why: 'The file is safe, but its record cannot be read' });
          }
        }));
      }
    }
    held.sort((a, b) => (a.heldAt < b.heldAt ? 1 : -1));
    return { held, problems };
  }

  async function restore(id) {
    if (!ID_PATTERN.test(String(id))) throw new Blocked('Not a valid id');
    const item = (await listHeld()).held.find(h => h.id === id);
    if (!item) throw new Blocked('This file is not in the Holding Area');
    // info.json could have been edited by something else, so check it like any other input.
    if (item.isFolder) {
      const reason = restorePolicy.whyFolderBlocked(item.originalPath, parents);
      if (reason) throw new Blocked(reason);
    } else {
      assertAllowed(item.originalPath, restorePolicy);
      let parent = path.dirname(item.originalPath);
      while (!(await fsp.stat(parent).catch(() => null))) parent = path.dirname(parent);
      const realParent = await fsp.realpath(parent);
      if (!roots.some(root => policy.isInside(realParent, root))) throw new Blocked('The original folder now points somewhere else');
    }

    const content = path.join(item.folder, CONTENT);
    const print = item.isFolder ? (await describeFolder(content)).print : await sha256(content);
    if (print !== item.sha256) throw new Blocked('The stored file was altered, so it was left in the Holding Area');
    await log('restoring', { id, to: item.originalPath });
    const restoredTo = await putBack(content, item.originalPath, item.folder, item.isFolder);
    await log('restored', { id, to: restoredTo }).catch(() => {});
    return { id, restoredTo };
  }

  const tidyPlaces = [];
  for (const root of tidyRoots) {
    const real = await fsp.realpath(root);
    if (path.dirname(real) === real) throw new Error('Choose a folder, not a whole drive');
    tidyPlaces.push(real);
  }
  const guarded = [...(policyOptions.userProtected || []), ...(policyOptions.protectedRoots || []), ...holdings.map(h => h.folder), path.dirname(logFile)];
  const tidy = createTidy({
    policy: createPolicy({ ...policyOptions, personalNames: true, protectedRoots: guarded.slice((policyOptions.userProtected || []).length) }),
    roots: tidyPlaces, guarded, journal: path.join(path.dirname(logFile), 'tidy.jsonl'), place, askTidy, onProgress, Blocked, explain
  });

  return Object.freeze({
    requestTidy: requests => oneAtATime(() => tidy.requestTidy(requests)),
    listTidies: () => oneAtATime(() => tidy.listTidies()),
    undoTidy: batch => oneAtATime(() => tidy.undoTidy(batch)),
    makeFolder: (parent, name) => oneAtATime(() => tidy.makeFolder(parent, name)),
    requestMove: requests => oneAtATime(() => requestMove(requests)),
    listHeld: () => oneAtATime(listHeld),
    restore: id => oneAtATime(() => restore(id))
  });
}

// info.json sits on disk where other programs can edit it. Accept only the fields we
// wrote, with the types we wrote.
async function readRecord(file, id) {
  if (!(await fsp.lstat(file)).isFile()) throw new Error('bad record');
  // Check and read through one open handle, and never more than the limit, so the file
  // cannot be swapped or grow in between.
  const limit = 64 * 1024;
  const handle = await fsp.open(file, 'r');
  let text;
  try {
    const bytes = Buffer.alloc(limit + 1);
    let length = 0, bytesRead;
    do { ({ bytesRead } = await handle.read(bytes, length, bytes.length - length, length)); length += bytesRead; } while (bytesRead > 0 && length <= limit);
    if (length > limit) throw new Error('bad record');
    text = bytes.toString('utf8', 0, length);
  } finally { await handle.close(); }
  const raw = JSON.parse(text);
  const needed = ['id', 'originalPath', 'sha256', 'reason', 'heldAt'];
  if (!raw || raw.id !== id || needed.some(key => typeof raw[key] !== 'string') || !Number.isFinite(raw.size)) throw new Error('bad record');
  if (Number.isNaN(Date.parse(raw.heldAt)) || !path.isAbsolute(raw.originalPath)) throw new Error('bad record');
  return { id, originalPath: raw.originalPath, sha256: raw.sha256, reason: raw.reason, heldAt: raw.heldAt, size: raw.size, isFolder: raw.isFolder === true };
}

function explain(filePath, error, ref = null) {
  const byCode = {
    ENOENT: 'The file no longer exists',
    EXDEV: 'That place is on another drive',
    EBUSY: 'Another program is using this file',
    EPERM: 'Windows refused, or another program is using this file',
    EACCES: 'No permission to move this file',
    ENOSPC: 'The disk is full'
  };
  const why = error instanceof Blocked ? error.message : byCode[error.code] || 'Unexpected problem, so nothing was done';
  return { ref, path: safeForDisplay(filePath), why };
}

module.exports = { createEngine, Blocked, explain };
