'use strict';
// Every file here is fake and lives in .test-files inside this project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { scan } = require('../src/scanner/scanner');
const { createEngine } = require('../src/engine');

const LATER = Date.now() + 60 * 24 * 60 * 60 * 1000; // pretend it is 60 days from now
const BIG = 60 * 1024;

function setup(t) {
  const dir = path.join(__dirname, '..', '.test-files', randomUUID());
  const home = path.join(dir, 'home');
  const downloads = path.join(home, 'Downloads');
  fs.mkdirSync(downloads, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const policyOptions = { projectSearchStop: dir };
  return {
    dir, home, downloads, policyOptions,
    file(name, content = randomUUID()) {
      const p = path.join(home, name);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
      return fs.realpathSync(p);
    },
    run: (extra = {}) => scan({ folders: [home], downloadsFolder: downloads, now: LATER, policyOptions, ...extra })
  };
}
const names = (result, type) => result.suggestions.filter(s => !type || s.type === type).map(s => path.basename(s.path)).sort();

test('an old, untouched document is never suggested', async t => {
  const s = setup(t);
  const p = s.file('Documents/letter from 2009.pdf');
  fs.utimesSync(p, 1e9, 1e9);
  s.file('Downloads/big old thing.zip', Buffer.alloc(BIG));
  assert.deepEqual(names(await s.run()), []);
});

test('duplicates: the clean name stays and only the copies are suggested', async t => {
  const s = setup(t);
  const keep = s.file('notes.jpg', 'same');
  s.file('notes - Copy.jpg', 'same');
  s.file('Downloads/notes (1).jpg', 'same');
  fs.utimesSync(keep, new Date(Date.now() + 5000), new Date(Date.now() + 5000)); // newest, so only its name can win
  s.file('other.jpg', 'sane');
  const r = await s.run();
  assert.deepEqual(names(r), ['notes (1).jpg', 'notes - Copy.jpg']);
  assert.ok(r.suggestions.every(x => x.isDuplicate && x.keepPath === keep));
});

test('duplicates: with equal names, the one outside Downloads stays', async t => {
  const s = setup(t);
  s.file('Downloads/report.pdf', 'same');
  const keep = s.file('Work/report.pdf', 'same');
  assert.equal((await s.run()).suggestions[0].keepPath, keep);
});

test('the copy that stays is not suggested for another reason', async t => {
  const s = setup(t);
  s.file('Screenshot 1.png', 'same');
  s.file('Screenshot 1 - Copy.png', 'same');
  assert.deepEqual(names(await s.run()), ['Screenshot 1 - Copy.png']);
});

test('empty files and hard links are not called duplicates', async t => {
  const s = setup(t);
  s.file('a.txt', ''); s.file('b.txt', '');
  const p = s.file('c.txt', 'x');
  fs.linkSync(p, path.join(s.home, 'd.txt'));
  assert.deepEqual(names(await s.run()), []);
});

test('installers: only in Downloads, only when old enough, only with an installer name', async t => {
  const s = setup(t);
  for (const f of ['Downloads/ChromeSetup.exe', 'Downloads/app_installer_x64.exe', 'Downloads/tool.msi',
    'Downloads/portable-game.exe', 'Tools/setup.exe', 'Downloads/presetups.exe']) s.file(f);
  assert.deepEqual(names(await s.run(), 'installer'), ['ChromeSetup.exe', 'app_installer_x64.exe', 'tool.msi']);
  assert.deepEqual(names(await s.run({ now: Date.now() })), [], 'new installers are left alone');
});

test('a freshly copied file with an old date counts as new', async t => {
  const s = setup(t);
  fs.utimesSync(s.file('Downloads/setup.exe'), 1e9, 1e9);
  // Linux and some disks set "created" from the oldest date, so test only where they differ.
  const { birthtimeMs } = fs.statSync(path.join(s.downloads, 'setup.exe'));
  if (Date.now() - birthtimeMs > 1e10) return t.skip('this disk does not keep a separate created date');
  assert.deepEqual(names(await s.run({ now: Date.now() })), []);
});

test('screenshots by name or folder, and photos grouped by day', async t => {
  const s = setup(t);
  s.file('Screenshot 2026-01-02.png'); s.file('Screenshot_20260102.jpg');
  s.file('Pictures/Screenshots/img.png'); s.file('screenshotting guide.jpg');
  const photo = s.file('Pictures/IMG_1.jpg', Buffer.alloc(BIG, 'a'));
  fs.utimesSync(photo, new Date(2026, 4, 3, 12), new Date(2026, 4, 3, 12));
  s.file('Pictures/icon.png');
  const r = await s.run();
  assert.deepEqual(names(r, 'screenshot'), ['Screenshot 2026-01-02.png', 'Screenshot_20260102.jpg', 'img.png']);
  assert.deepEqual(names(r, 'photo'), ['IMG_1.jpg']);
  assert.equal(r.suggestions.find(x => x.type === 'photo').day, '2026-05-03');
});

test('blocked places are left out and reported', async t => {
  const s = setup(t);
  for (const f of ['OneDrive/a.jpg', 'Tax/a.jpg', 'code/package.json', 'code/a.jpg', '.cache/a.jpg',
    'game/bin/x.dll', 'game/art/a.jpg', 'fine/a.jpg', 'fine/a - Copy.jpg']) {
    s.file(f, f.endsWith('.jpg') ? 'same' : 'x');
  }
  fs.symlinkSync(path.join(s.home, 'Tax'), path.join(s.home, 'link'), 'junction');
  const r = await s.run();
  assert.deepEqual(names(r), ['a - Copy.jpg']);
  const text = r.skipped.map(x => x.reason).join('|');
  for (const word of ['Cloud', 'important', 'code project', 'Hidden', 'program', 'Link']) assert.match(text, new RegExp(word));
});

test('choosing a folder and its parent does not make files duplicates of themselves', async t => {
  const s = setup(t);
  s.file('Downloads/a.pdf');
  assert.deepEqual(names(await s.run({ folders: [s.home, s.downloads] })), []);
});

test('a missing or blocked folder is reported, and scanning can be cancelled', async t => {
  const s = setup(t);
  s.file('OneDrive/a.jpg');
  const r = await s.run({ folders: [path.join(s.home, 'nope'), path.join(s.home, 'OneDrive')] });
  assert.equal(r.skipped.length, 2);
  await assert.rejects(s.run({ signal: AbortSignal.abort() }));
});

test('scanning changes nothing on disk', async t => {
  const s = setup(t);
  s.file('a.jpg', 'same'); s.file('a - Copy.jpg', 'same'); s.file('Downloads/setup.exe');
  const picture = () => fs.readdirSync(s.home, { recursive: true }).sort().map(n => {
    const st = fs.statSync(path.join(s.home, n));
    return [n, st.size, st.mtimeMs, st.ctimeMs, st.ino];
  });
  const before = picture();
  await s.run();
  assert.deepEqual(picture(), before);
});

test('scanner suggestions work with the safety engine from step 1', async t => {
  const s = setup(t);
  const keep = s.file('a.jpg', 'same');
  const copy = s.file('a - Copy.jpg', 'same');
  const { suggestions } = await s.run();
  const engine = await createEngine({
    allowedRoots: [s.home], holdingRoots: [path.join(s.dir, 'holding')], logFile: path.join(s.dir, 'log', 'l'),
    policyOptions: s.policyOptions, askUser: d => d.map(x => x.id)
  });
  assert.equal((await engine.requestMove(suggestions)).held.length, 1);
  assert.ok(fs.existsSync(keep) && !fs.existsSync(copy));
});

test('game packs and programs are protected as a whole, but their neighbours are not', async t => {
  const s = setup(t);
  const big = () => Buffer.concat([Buffer.alloc(BIG), Buffer.from(randomUUID())]);
  s.file('Downloads/Outfits/Outfits/FBX/hero.fbx');
  s.file('Downloads/Outfits/Outfits/Textures/Peasant/face.png', big());
  s.file('Downloads/Skins/a/T_Peasant_2_BaseColor.png', big());
  s.file('Downloads/Skins/preview.png', big());
  s.file('Downloads/Editor/app/resources/x.dll');
  s.file('Downloads/Editor/app/splash.png', big());
  s.file('Downloads/loose.dll');
  s.file('Downloads/holiday.jpg', big());
  const r = await s.run();
  assert.deepEqual(names(r), ['holiday.jpg']);
  const examples = r.skipped.flatMap(x => x.examples).map(x => path.basename(x)).sort();
  assert.deepEqual(examples, ['Editor', 'Outfits', 'Skins']);
});

test('a code project is reported once, not once per file', async t => {
  const s = setup(t);
  for (const f of ['package.json', 'a.jpg', 'b.jpg', 'src/c.jpg']) s.file('Downloads/site/' + f);
  assert.deepEqual((await s.run()).skipped.map(x => x.count), [1]);
});

test('large files that differ only at the end are not duplicates', async t => {
  const s = setup(t);
  const body = Buffer.alloc(200 * 1024, 'v');
  s.file('one.mp4', Buffer.concat([body, Buffer.from('1')]));
  s.file('two.mp4', Buffer.concat([body, Buffer.from('2')]));
  s.file('two - Copy.mp4', Buffer.concat([body, Buffer.from('2')]));
  assert.deepEqual(names(await s.run()), ['two - Copy.mp4']);
});

test('a second scan reuses fingerprints, but not for a file that changed', async t => {
  const s = setup(t);
  const body = Buffer.alloc(200 * 1024, 'v');
  s.file('a.mp4', body); const b = s.file('b.mp4', body);
  const first = await s.run();
  assert.equal(first.suggestions.length, 1);
  const poisoned = Object.fromEntries(Object.keys(first.remembered).map(k => [k, 'same']));
  assert.equal((await s.run({ remembered: poisoned })).suggestions.length, 1);
  fs.writeFileSync(b, Buffer.concat([body.subarray(1), Buffer.from('!')]));
  fs.utimesSync(b, 1e9, 1e9);
  assert.equal((await s.run({ remembered: first.remembered })).suggestions.length, 0);
});

test('large files: only recognisable kinds, big enough, and not new', async t => {
  const s = setup(t);
  const sparse = (name, mb) => fs.truncateSync(s.file(name), mb * 1024 * 1024);
  sparse('film.mp4', 60); sparse('clip.mp4', 20); sparse('old.zip', 210); sparse('small.zip', 60); sparse('machine.vdi', 300); sparse('game.exe', 300);
  assert.deepEqual(names(await s.run(), 'large'), ['film.mp4', 'old.zip']);
  assert.deepEqual(names(await s.run({ now: Date.now() })), []);
});
