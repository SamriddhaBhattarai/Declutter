'use strict';
// EXTRAS: temp files and folders left behind by removed apps. Read-only, like the scanner.

const fsp = require('node:fs/promises');
const path = require('node:path');
const { createPolicy } = require('../engine/policy');
const { describeFolder, identify } = require('../engine/files');

const DAY = 24 * 60 * 60 * 1000;
const TEMP_DAYS = 7;
const LEFTOVER_DAYS = 90;
// Only types that programs create for themselves. A document in Temp may be an email
// attachment that someone edited there, so documents and photos are never suggested.
const TEMP_TYPES = new Set(['.tmp', '.temp', '.log', '.etl', '.dmp', '.mdmp', '.cache', '.chk', '.old']);

async function scanTemp({ tempFolder, now = Date.now(), policyOptions = {} }) {
  const root = await fsp.realpath(tempFolder).catch(() => null);
  if (!root) return [];
  const policy = createPolicy({ ...policyOptions, openLocations: [root] });
  const found = [];
  const waiting = [root];
  while (waiting.length) {
    const folder = waiting.pop();
    if (policy.whyBlocked(path.join(folder, 'file'))) continue;
    const entries = await fsp.readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { waiting.push(full); continue; }
      if (!entry.isFile() || !TEMP_TYPES.has(path.extname(entry.name).toLowerCase()) || policy.whyBlocked(full)) continue;
      const file = await identify(full).catch(() => null);
      if (!file || file.links > 1) continue;
      const last = Math.max(Date.parse(file.created), Date.parse(file.modified));
      if (now - last < TEMP_DAYS * DAY) continue;
      found.push({
        path: full, type: 'temp', kind: 'Temporary file', reason: `Temporary file, not changed for ${TEMP_DAYS}+ days`,
        size: file.size, created: file.created, modified: file.modified, day: '', isDuplicate: false, keepPath: null
      });
    }
  }
  return found;
}

// Words that appear in many company names and prove nothing.
const COMMON_WORDS = new Set(['the', 'and', 'for', 'inc', 'ltd', 'llc', 'gmbh', 'corp', 'corporation', 'company', 'software',
  'studio', 'studios', 'app', 'apps', 'application', 'technologies', 'technology', 'systems', 'files', 'program', 'local',
  'data', 'games', 'game', 'version', 'windows', 'x64', 'x86', 'bit', 'edition', 'setup', 'uninstall', 'users']);
const words = text => String(text).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u)
  .filter(w => w.length >= 3 && !COMMON_WORDS.has(w));
const squash = text => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Deliberately generous: ONE shared word is enough to say "this app is still here".
// A wrong match only hides a suggestion; a wrong suggestion could cost someone data.
function belongsToInstalledApp(folderName, installedNames) {
  const own = words(folderName);
  const flat = squash(folderName);
  return installedNames.some(name => {
    const other = squash(name);
    if (flat.length >= 4 && other.includes(flat)) return true;
    if (other.length >= 4 && flat.includes(other)) return true;
    const theirs = new Set(words(name));
    return own.some(w => theirs.has(w));
  });
}

async function scanLeftovers({ parents, installedNames, now = Date.now(), policyOptions = {} }) {
  // Without a trustworthy list of installed apps, everything would look left over.
  if (!Array.isArray(installedNames) || installedNames.length < 5) return { suggestions: [], unavailable: true };
  const policy = createPolicy(policyOptions);
  const suggestions = [];
  for (const parent of parents) {
    const real = await fsp.realpath(parent).catch(() => null);
    if (!real) continue;
    for (const entry of await fsp.readdir(real, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(real, entry.name);
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      if (policy.whyFolderBlocked(full, [real]) || belongsToInstalledApp(entry.name, installedNames)) continue;
      const about = await describeFolder(full).catch(() => null); // links, huge or unreadable: leave alone
      if (!about || about.files === 0 || now - about.newest < LEFTOVER_DAYS * DAY) continue;
      // Someone's own work may be inside. That is never a leftover.
      if (['Document', 'Photo', 'Video', 'Audio', 'Archive'].some(kind => about.kinds[kind]) || await hasSaves(full)) continue;
      const own = await identify(full);
      suggestions.push({
        path: full, type: 'leftover', kind: 'App folder', isFolder: true, files: about.files, size: about.size,
        reason: 'Possibly left over: no matching app found, unused for 90+ days',
        created: own.created, modified: new Date(about.newest).toISOString(), day: '', isDuplicate: false, keepPath: null
      });
    }
  }
  return { suggestions, unavailable: false };
}

async function hasSaves(folder) {
  const names = await fsp.readdir(folder, { recursive: true });
  return names.some(name => /(^|[\\/])(saves?|savegames?|saved games|profiles?|backups?|worlds|projects?)([\\/]|$)|\.(sav|save|db|sqlite3?|wallet|kdbx|key)$/i.test(name));
}

module.exports = { scanTemp, scanLeftovers, belongsToInstalledApp };
