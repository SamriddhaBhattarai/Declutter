'use strict';
// SCANNER: looks through chosen folders and explains what may be worth reviewing.
// It only reads. It has no code that can move, change or delete a file.
//
//   walk folders -> leave out blocked places -> look for duplicates,
//   old installers, screenshots and photos -> return suggestions with reasons

const fsp = require('node:fs/promises');
const { existsSync, createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { createPolicy } = require('../engine/policy');
const { kindOf, sha256, identify } = require('../engine/files');

const DAY = 24 * 60 * 60 * 1000;
const MIN_AGE_DAYS = 30;
// Smaller images are usually icons and web graphics, not photos someone took.
const MIN_PHOTO_BYTES = 50 * 1024;

const LARGE_BYTES = 200 * 1024 * 1024;
const LARGE_VIDEO_BYTES = 50 * 1024 * 1024;
// Only things a person can recognise and judge. A large unknown file may be a database
// or a virtual machine that some program needs.
const LARGE_KINDS = new Set(['Video', 'Archive', 'Audio', 'Document', 'Photo']);

const PACKAGE_INSTALLERS = new Set(['.msi', '.msix', '.msixbundle', '.appx', '.appxbundle']);
const INSTALLER_NAME = /(?<!\p{L})(setup|installer|install)(?!\p{L})|(setup|installer)$/iu;
const SCREENSHOT_NAME = /^(screen ?shot|screen capture|snip)(?!\p{L})/iu;
const SCREENSHOT_FOLDER = /^screen ?shots?$/i;
const COPY_NAME = /( - copy( \(\d+\))?| ?\(\d+\)| copy( \d+)?)$|^copy of /i;
const DUPLICATE_KINDS = new Set(['Photo', 'Video', 'Audio', 'Document', 'Archive']);
// Files that only make sense together. Finding one marks its whole folder as a set.
const PROGRAM_FILE = new Set(['.dll']);
const ASSET_FILE = new Set(['.fbx', '.obj', '.gltf', '.glb', '.blend', '.dae', '.mtl', '.uasset', '.umap', '.unitypackage', '.spine', '.aseprite']);
const TEXTURE_NAME = /_(base ?color|albedo|diffuse|normal|roughness|metallic|orm|ao|height|emissive|opacity)$/i;
// Everyday folders hold unrelated things, so a set never grows to include one of them.
const EVERYDAY_FOLDER = /^(downloads?|documents?|pictures|photos|desktop|videos|music)$/i;

// To tell large files apart, the first 64 KB is usually enough.
const PEEK_BYTES = 64 * 1024;
const AT_ONCE = 32;
const READ_AT_ONCE = 8;

const plainName = filePath => path.parse(filePath).name.replace(/[_.\-]+/g, ' ').trim();
const localDay = iso => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function scan(options) {
  const { folders, downloadsFolder = null, now = Date.now(), signal, onProgress = () => {}, policyOptions = {},
    remembered = {} } = options;
  if (!Array.isArray(folders) || folders.length === 0) throw new Error('Choose at least one folder');

  // The project rule asks "does this exist?" many times. Remember answers for this scan.
  const known = new Map();
  const exists = p => {
    if (!known.has(p)) known.set(p, existsSync(p));
    return known.get(p);
  };
  const policy = createPolicy({ exists, ...policyOptions });
  const downloads = downloadsFolder ? await fsp.realpath(downloadsFolder).catch(() => null) : null;

  const skipped = new Map(); // reason -> { count, examples }
  const skip = (filePath, reason) => {
    const entry = skipped.get(reason) || { reason, count: 0, examples: [] };
    entry.count++;
    if (entry.examples.length < 5) entry.examples.push(filePath);
    skipped.set(reason, entry);
  };

  const roots = [];
  for (const folder of folders) {
    const real = await fsp.realpath(folder).catch(() => null);
    const blocked = real ? policy.whyBlocked(real) : 'Folder could not be opened';
    if (blocked) skip(folder, blocked);
    else roots.push(real);
  }

  const files = await walk(roots, policy, skip, signal, onProgress);
  const fresh = {};
  const { suggestions: duplicates, spokenFor } = await findDuplicates(files, downloads, policy, signal, onProgress, fingerprints(remembered, fresh));

  const suggestions = [...duplicates];
  for (const file of files) {
    // Already suggested, or it is the copy we promised to keep.
    if (spokenFor.has(file.path)) continue;
    const suggestion = classify(file, { downloads, now, policy });
    if (suggestion) suggestions.push(suggestion);
  }
  return { suggestions, skipped: [...skipped.values()], filesChecked: files.length, remembered: fresh };
}

async function walk(roots, policy, skip, signal, onProgress) {
  const files = [];
  const sets = new Map(); // folder -> why it must stay together
  const visited = new Set();
  const waiting = [...roots];
  const rootSet = new Set(roots);

  while (waiting.length) {
    signal?.throwIfAborted();
    const folder = waiting.pop();
    if (visited.has(folder)) continue; // the user may choose a folder and its parent
    visited.add(folder);

    // Asking about an imaginary file inside tells us if the whole folder is off limits.
    const folderBlocked = policy.whyBlocked(path.join(folder, 'file'));
    if (folderBlocked) { skip(folder, folderBlocked); continue; }

    let entries;
    try {
      entries = await fsp.readdir(folder, { withFileTypes: true });
    } catch {
      skip(folder, 'Folder could not be opened');
      continue;
    }
    const setReason = whyTogether(entries);
    const setFolder = setReason && topOfSet(folder, rootSet);
    if (setFolder && !sets.has(setFolder)) sets.set(setFolder, setReason);

    const readable = [];
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) { skip(full, 'Link to another location'); continue; }
      if (entry.isDirectory() && entry.name.startsWith('.')) { skip(full, 'Hidden app folder'); continue; }
      const blocked = policy.whyBlocked(full);
      if (blocked) { skip(full, blocked); continue; }
      if (entry.isDirectory()) waiting.push(full);
      else if (entry.isFile()) readable.push(full);
    }
    // Most of the time is spent waiting for the disk, so wait for many files together.
    for (let i = 0; i < readable.length; i += AT_ONCE) {
      const found = await Promise.all(readable.slice(i, i + AT_ONCE).map(async full => {
        try {
          return { path: full, kind: kindOf(full), ...(await identify(full)) };
        } catch {
          skip(full, 'File could not be read');
          return null;
        }
      }));
      for (const file of found) if (file) files.push(file);
    }
    onProgress({ stage: 'Looking through folders', files: files.length });
  }

  for (const [folder, reason] of sets) skip(folder, reason);
  const together = [...sets.keys()];
  return files.filter(file => !together.some(folder => policy.isInside(file.path, folder)));
}

function whyTogether(entries) {
  const names = entries.filter(e => e.isFile()).map(e => path.parse(e.name));
  if (names.some(n => PROGRAM_FILE.has(n.ext.toLowerCase()))) return 'Contains a program that needs its files';
  if (names.some(n => ASSET_FILE.has(n.ext.toLowerCase()) || TEXTURE_NAME.test(n.name))) {
    return 'Game or design files that belong together';
  }
  return null;
}

// Climbs from the folder where we noticed the set to the top of the set, so
// "Downloads/Pack/Textures/Peasant" protects all of "Downloads/Pack".
function topOfSet(folder, rootSet) {
  const isShared = f => rootSet.has(f) || EVERYDAY_FOLDER.test(path.basename(f));
  if (isShared(folder)) return null; // a loose file, not a set
  let top = folder;
  while (!isShared(path.dirname(top)) && path.dirname(top) !== top) top = path.dirname(top);
  return top;
}

const isInstaller = file => {
  const extension = path.extname(file.path).toLowerCase();
  return PACKAGE_INSTALLERS.has(extension) || (extension === '.exe' && INSTALLER_NAME.test(plainName(file.path)));
};

const isScreenshot = file => file.kind === 'Photo' &&
  (SCREENSHOT_NAME.test(plainName(file.path)) ||
    path.dirname(file.path).split(path.sep).some(part => SCREENSHOT_FOLDER.test(part)));

// Copying a file gives it a new "created" date but keeps the old "modified" date,
// so the later of the two tells us how long it has really been here.
const ageInDays = (file, now) => (now - Math.max(Date.parse(file.created), Date.parse(file.modified))) / DAY;

function toSuggestion(file, type, reason, extra = {}) {
  return {
    path: file.path, type, reason, kind: file.kind, size: file.size,
    created: file.created, modified: file.modified, day: localDay(file.modified),
    isDuplicate: false, keepPath: null, ...extra
  };
}

function classify(file, { downloads, now, policy }) {
  if (file.links > 1 || file.size === 0) return null;
  const oldEnough = ageInDays(file, now) >= MIN_AGE_DAYS;
  if (isInstaller(file)) {
    if (!oldEnough || !downloads || !policy.isInside(file.path, downloads)) return null;
    return toSuggestion(file, 'installer', 'Installer in Downloads. Make sure you can download it again');
  }
  if (isScreenshot(file)) {
    return oldEnough ? toSuggestion(file, 'screenshot', `Screenshot, not changed since ${localDay(file.modified)}`) : null;
  }
  if (oldEnough && LARGE_KINDS.has(file.kind) && file.size >= (file.kind === 'Video' ? LARGE_VIDEO_BYTES : LARGE_BYTES)) {
    return toSuggestion(file, 'large', `Large ${file.kind.toLowerCase()}, not changed since ${localDay(file.modified)}`);
  }
  if (file.kind === 'Photo' && file.size >= MIN_PHOTO_BYTES) {
    return toSuggestion(file, 'photo', 'Photo for you to review');
  }
  return null; // Everything else is left alone, however old it is.
}

function groupBy(list, keyOf) {
  const groups = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()].filter(group => group.length > 1);
}

// Decides which copy stays: a clean name first, then one outside Downloads, then the older one.
function bestFirst(downloads, policy) {
  const rank = file => [
    COPY_NAME.test(path.parse(file.path).name) ? 1 : 0,
    downloads && policy.isInside(file.path, downloads) ? 1 : 0,
    Date.parse(file.modified),
    file.path.length
  ];
  return (a, b) => {
    const [x, y] = [rank(a), rank(b)];
    const i = x.findIndex((value, n) => value !== y[n]);
    return i < 0 ? (a.path < b.path ? -1 : 1) : x[i] - y[i];
  };
}

async function findDuplicates(files, downloads, policy, signal, onProgress, print) {
  const suggestions = [];
  const spokenFor = new Set();
  const eligible = files.filter(f => f.size > 0 && f.links === 1 && (DUPLICATE_KINDS.has(f.kind) || isInstaller(f)));
  // Reading whole files is slow. Files of different sizes cannot be identical,
  // so only files that share a size are read at all.
  const sameSize = groupBy(eligible, f => f.size);
  // Then compare just the beginning. Two different videos almost always differ there,
  // so only files that still look equal are read to the end.
  const sameStart = [];
  for (const group of sameSize) {
    signal?.throwIfAborted();
    sameStart.push(...await splitBy(group, f => print(f, 'start', hashStart)));
  }
  let done = 0;
  for (const group of sameStart) {
    signal?.throwIfAborted();
    const matching = group[0].size <= PEEK_BYTES ? [group] : await splitBy(group, f => print(f, 'all', sha256));
    for (const matches of matching) {
      const [keep, ...copies] = matches.sort(bestFirst(downloads, policy));
      for (const copy of copies) {
        spokenFor.add(copy.path);
        spokenFor.add(keep.path);
        // The safety engine still compares every byte before it moves anything.
        suggestions.push(toSuggestion(copy, 'duplicate', `Exact duplicate of ${path.basename(keep.path)}`,
          { isDuplicate: true, keepPath: keep.path }));
      }
    }
    onProgress({ stage: 'Comparing possible duplicates', done: ++done, total: sameStart.length });
  }
  return { suggestions, spokenFor };
}

// Groups files that share a fingerprint. Unreadable files are left out, never guessed.
async function splitBy(group, fingerprint) {
  const known = [];
  for (let i = 0; i < group.length; i += READ_AT_ONCE) {
    known.push(...await Promise.all(group.slice(i, i + READ_AT_ONCE).map(async file => {
      try { return { file, print: await fingerprint(file) }; } catch { return null; } // changed or in use: leave it alone
    })));
  }
  return groupBy(known.filter(Boolean), k => k.print).map(matches => matches.map(k => k.file));
}

// Reading a big file is slow, so a fingerprint is reused while the file's id, size and
// date are all the same. This only speeds up FINDING files: the safety engine never
// uses it, and reads the real content again before moving anything.
function fingerprints(old, fresh) {
  return async (file, part, compute) => {
    const key = `${part}:${file.device}:${file.fileId}:${file.size}:${file.modifiedNs}`;
    fresh[key] = old[key] || await compute(file.path);
    return fresh[key];
  };
}

async function hashStart(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath, { end: PEEK_BYTES - 1 })) hash.update(chunk);
  return hash.digest('hex');
}

module.exports = { scan, isInstaller, isScreenshot };
