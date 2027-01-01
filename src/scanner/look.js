'use strict';
// LOOK: shows what is in a folder and how much space each part uses. It only reads.

const fsp = require('node:fs/promises');
const path = require('node:path');
const { createPolicy } = require('../engine/policy');
const { kindOf, identify } = require('../engine/files');

const AT_ONCE = 64;
const LIMIT = 50000; // after this many, a folder is shown as "more than ..."
const HIDDEN = /^(desktop\.ini|thumbs\.db|\..*|~\$.*)$/i;

// Adds up everything inside a folder. Links are not followed, so nothing is counted twice.
async function measure(folder, tick = () => {}) {
  let size = 0, files = 0, seen = 0;
  const waiting = [folder];
  while (waiting.length) {
    const here = waiting.pop();
    const entries = await fsp.readdir(here, { withFileTypes: true }).catch(() => []);
    for (let i = 0; i < entries.length; i += AT_ONCE) {
      const sizes = await Promise.all(entries.slice(i, i + AT_ONCE).map(async entry => {
        if (entry.isDirectory()) waiting.push(path.join(here, entry.name));
        if (!entry.isFile()) return null;
        return fsp.lstat(path.join(here, entry.name)).then(s => s.size, () => null);
      }));
      for (const s of sizes) if (s !== null) { size += s; files++; }
      seen += Math.min(AT_ONCE, entries.length - i);
      if (seen >= LIMIT) return { size, files, more: true };
    }
    tick(files);
  }
  return { size, files, more: false };
}

async function lookIn({ folder, policyOptions = {}, onProgress = () => {} }) {
  const policy = createPolicy({ ...policyOptions, personalNames: true });
  const entries = await fsp.readdir(folder, { withFileTypes: true });
  const folders = [], files = [];
  let counted = 0;
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (HIDDEN.test(entry.name) || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      const inside = await measure(full, n => onProgress({ stage: 'Adding up folders', files: counted + n }));
      counted += inside.files;
      folders.push({ path: full, isFolder: true, kind: 'Folder', ...inside, modified: null, blocked: policy.whyBlocked(full) || policy.whyBlocked(path.join(full, 'x')) });
    } else if (entry.isFile()) {
      const own = await identify(full).catch(() => null);
      if (own) files.push({ path: full, isFolder: false, kind: kindOf(full), size: own.size, files: 1, more: false, modified: own.modified, blocked: policy.whyBlocked(full) });
    }
  }
  const bySize = (a, b) => b.size - a.size || (a.path < b.path ? -1 : 1);
  return { folders: folders.sort(bySize), files: files.sort(bySize) };
}

module.exports = { lookIn, measure };
