'use strict';
// TIDY PLAN: suggests a better place for loose files on the Desktop and in Downloads.
// Basic rules only, based on the kind of file, and every rule says why. It only reads:
// the user can change any place, and nothing moves without their approval.

const fsp = require('node:fs/promises');
const path = require('node:path');
const { createPolicy } = require('../engine/policy');
const { kindOf, identify } = require('../engine/files');
const { isInstaller, isScreenshot } = require('./scanner');

const types = (...list) => file => list.includes(path.extname(file.path).toLowerCase());
// The first rule that fits wins. "home" is the everyday folder, "sub" the folder inside it.
const RULES = [
  { key: 'installer', title: 'Installers', fits: isInstaller, home: 'downloads', sub: ['Installers'], why: 'These only put apps on your PC. In one folder they are easy to find, and easy to clear later.' },
  { key: 'screenshot', title: 'Screenshots', fits: isScreenshot, home: 'pictures', sub: ['Screenshots'], why: 'Windows keeps screenshots here too, so they will all be together and not mixed with your photos.' },
  { key: 'photo', title: 'Photos', fits: f => f.kind === 'Photo', home: 'pictures', sub: f => [String(new Date(f.modified).getFullYear())], why: 'Photo apps look in Pictures first. Sorting by year keeps the folders small.' },
  { key: 'video', title: 'Videos', fits: f => f.kind === 'Video', home: 'videos', sub: [], why: 'Video players look in Videos first, and big files are easier to spot together.' },
  { key: 'audio', title: 'Music and recordings', fits: f => f.kind === 'Audio', home: 'music', sub: [], why: 'Music players look in Music first.' },
  { key: 'pdf', title: 'PDFs', fits: types('.pdf'), home: 'documents', sub: ['PDFs'], why: 'PDFs are usually for reading, so they get one place of their own.' },
  { key: 'word', title: 'Word documents', fits: types('.doc', '.docx', '.rtf'), home: 'documents', sub: ['Word documents'], why: 'Word opens and saves in Documents by default, so you will find them faster.' },
  { key: 'sheet', title: 'Spreadsheets', fits: types('.xls', '.xlsx', '.csv'), home: 'documents', sub: ['Spreadsheets'], why: 'Tables and data stay together, next to your other documents.' },
  { key: 'slides', title: 'Presentations', fits: types('.ppt', '.pptx'), home: 'documents', sub: ['Presentations'], why: 'Slides stay together, next to your other documents.' },
  { key: 'text', title: 'Text notes', fits: types('.txt', '.md'), home: 'documents', sub: ['Notes'], why: 'Small text files are often notes, and they get lost easily on a full Desktop.' },
  { key: 'zip', title: 'Zip files and disc copies', fits: f => f.kind === 'Archive', home: 'downloads', sub: ['Zip files'], why: 'These are packed files that you usually unpack once. Together they are easy to check and clear.' }
];
const HOMES = ['documents', 'pictures', 'videos', 'music', 'downloads'];
const IGNORE = /^(desktop\.ini|thumbs\.db|\..*|~\$.*)$/i; // files Windows and Office keep for themselves

async function planTidy({ sources, homes = {}, chosen = {}, policyOptions = {} }) {
  const policy = createPolicy(policyOptions);
  const groups = new Map();
  const left = new Map(); // why it was left alone -> { count, example }
  const leave = (why, filePath) => {
    const entry = left.get(why) || { why, count: 0, example: path.basename(filePath) };
    entry.count++;
    left.set(why, entry);
  };
  for (const source of sources) {
    const real = await fsp.realpath(source).catch(() => null);
    if (!real) continue;
    const entries = await fsp.readdir(real, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(real, entry.name);
      if (IGNORE.test(entry.name)) continue;
      if (entry.isSymbolicLink() || /\.(lnk|url)$/i.test(entry.name)) { leave('Shortcuts', full); continue; }
      if (entry.isDirectory()) { leave('Folders, because you already arranged those', full); continue; }
      if (!entry.isFile()) continue;
      const blocked = policy.whyBlocked(full);
      if (blocked) { leave(blocked, full); continue; }
      const own = await identify(full).catch(() => null);
      if (!own) { leave('File could not be read', full); continue; }
      const file = { path: full, kind: kindOf(full), ...own };
      const rule = RULES.find(r => r.fits(file));
      if (!rule) { leave('Programs and types I am not sure about', full); continue; }
      const sub = typeof rule.sub === 'function' ? rule.sub(file) : rule.sub;
      // A place the user picked comes first. If the usual folder cannot be used, stay close by.
      const to = chosen[rule.key] || path.join(homes[rule.home] || homes.downloads || real, ...sub);
      if (path.relative(to, real) === '') continue; // already there
      if (!groups.has(rule.key)) groups.set(rule.key, { key: rule.key, title: rule.title, why: rule.why, changed: Boolean(chosen[rule.key]), moved: !chosen[rule.key] && !homes[rule.home], items: [] });
      groups.get(rule.key).items.push({ path: full, to, kind: file.kind, size: own.size, modified: own.modified });
    }
  }
  const order = RULES.map(r => r.key);
  return { groups: [...groups.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)), left: [...left.values()].sort((a, b) => b.count - a.count) };
}

module.exports = { planTidy, RULE_KEYS: RULES.map(r => r.key), HOMES };
