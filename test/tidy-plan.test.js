'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { planTidy } = require('../src/scanner/tidy-plan');
const { lookIn, measure } = require('../src/scanner/look');

function setup(t, names) {
  const dir = path.join(__dirname, '..', '.test-files', randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = fs.realpathSync(dir);
  const at = (...p) => path.join(root, ...p);
  for (const f of ['Desktop', 'Downloads', 'Documents', 'Pictures', 'Videos', 'Music']) fs.mkdirSync(at(f));
  for (const n of names) { fs.mkdirSync(path.dirname(at(n)), { recursive: true }); fs.writeFileSync(at(n), 'x'.repeat(100)); }
  const homes = Object.fromEntries(['documents', 'pictures', 'videos', 'music', 'downloads'].map(k => [k, at(k[0].toUpperCase() + k.slice(1))]));
  return { root, at, homes, options: { sources: [at('Desktop'), at('Downloads')], homes, policyOptions: { projectSearchStop: root } } };
}
const placesOf = (s, plan) => Object.fromEntries(plan.groups.flatMap(g => g.items).map(i => [path.basename(i.path), path.relative(s.root, i.to).split(path.sep).join('/')]));

test('each kind of loose file gets a sensible place, and every rule has a reason', async t => {
  const s = setup(t, ['Desktop/a.pdf', 'Desktop/b.docx', 'Desktop/c.csv', 'Desktop/d.pptx', 'Desktop/e.md', 'Desktop/f.mp4', 'Desktop/g.mp3', 'Downloads/h.zip', 'Downloads/AppSetup.exe', 'Desktop/Screenshot 1.png', 'Desktop/i.jpg']);
  fs.utimesSync(s.at('Desktop/i.jpg'), new Date('2024-06-01'), new Date('2024-06-01'));
  const plan = await planTidy(s.options);
  assert.deepEqual(placesOf(s, plan), { 'a.pdf': 'Documents/PDFs', 'b.docx': 'Documents/Word documents', 'c.csv': 'Documents/Spreadsheets', 'd.pptx': 'Documents/Presentations', 'e.md': 'Documents/Notes',
    'f.mp4': 'Videos', 'g.mp3': 'Music', 'h.zip': 'Downloads/Zip files', 'AppSetup.exe': 'Downloads/Installers', 'Screenshot 1.png': 'Pictures/Screenshots', 'i.jpg': 'Pictures/2024' });
  assert.ok(plan.groups.every(g => g.why.length > 20));
});
test('folders, shortcuts, programs, unknown types, projects and personal documents are left alone, and said so', async t => {
  const s = setup(t, ['Desktop/Trip/a.pdf', 'Desktop/Game.lnk', 'Desktop/tool.exe', 'Desktop/data.xyz', 'Desktop/passport.pdf', 'Desktop/desktop.ini', 'Desktop/~$open.docx', 'Desktop/keys.kdbx', 'Downloads/package.json', 'Downloads/notes.txt']);
  const plan = await planTidy(s.options);
  assert.deepEqual(plan.groups, []);
  const left = Object.fromEntries(plan.left.map(l => [l.example, l.why]));
  assert.match(left['Trip'], /arranged/);
  assert.match(left['Game.lnk'], /Shortcuts/);
  assert.match(left['passport.pdf'], /important/);
  assert.ok(Object.values(left).some(w => /code project/.test(w)) && !('desktop.ini' in left));
});
test('a place the user picked wins, and a missing usual folder falls back close by', async t => {
  const s = setup(t, ['Desktop/a.pdf', 'Desktop/b.txt']);
  const plan = await planTidy({ ...s.options, homes: { downloads: s.homes.downloads }, chosen: { text: s.at('Desktop') } });
  assert.deepEqual(placesOf(s, plan), { 'a.pdf': 'Downloads/PDFs' });
  assert.equal(plan.groups[0].moved, true);
});
test('looking in a folder adds up sizes and says what must stay', async t => {
  const s = setup(t, ['Documents/Work/a/1.txt', 'Documents/Work/2.txt', 'Documents/Code/package.json', 'Documents/passport.pdf', 'Documents/keys.kdbx']);
  const { folders, files } = await lookIn({ folder: s.at('Documents'), policyOptions: { projectSearchStop: s.root } });
  const work = folders.find(f => f.path.endsWith('Work')), code = folders.find(f => f.path.endsWith('Code'));
  assert.equal(work.size, 200); assert.equal(work.files, 2); assert.equal(work.blocked, null);
  assert.match(code.blocked, /code project/);
  assert.equal(files.find(f => f.path.endsWith('passport.pdf')).blocked, null);
  assert.match(files.find(f => f.path.endsWith('keys.kdbx')).blocked, /password/);
  assert.deepEqual(await measure(s.at('Nothing')), { size: 0, files: 0, more: false });
});
