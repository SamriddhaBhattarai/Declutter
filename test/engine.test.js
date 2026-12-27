'use strict';
// Every file here is fake and lives in .test-files inside this project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createEngine } = require('../src/engine');

const BASE = path.join(__dirname, '..', '.test-files');
const approveAll = details => details.map(d => d.id);

async function setup(t, options = {}) {
  const dir = path.join(BASE, randomUUID());
  const user = path.join(dir, 'user');
  await fsp.mkdir(user, { recursive: true });
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const config = {
    allowedRoots: [user], holdingRoots: [path.join(dir, 'holding')], logFile: path.join(dir, 'log', 'moves.jsonl'),
    askUser: approveAll, policyOptions: { projectSearchStop: dir }, ...options
  };
  return {
    dir, user, config, engine: await createEngine(config),
    file: async (name, content = 'hello') => {
      const p = path.join(user, name);
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(p, content);
      return p;
    }
  };
}
const ask = (p, extra = {}) => [{ path: p, reason: 'Old installer', ...extra }];
const heldFolder = (s, id) => path.join(s.dir, 'holding', fs.readdirSync(path.join(s.dir, 'holding')).find(n => n.includes(id)));
const read = p => fs.readFileSync(p, 'utf8');

test('the user sees full details, and an approved file is held then restored intact', async t => {
  let shown;
  const s = await setup(t, { askUser: d => { shown = d; return approveAll(d); } });
  const p = await s.file('setup.exe', 'program');
  const before = fs.statSync(p).mtimeMs;
  const result = await s.engine.requestMove(ask(p));
  assert.equal(shown[0].name, 'setup.exe');
  assert.equal(shown[0].location, fs.realpathSync(s.user));
  assert.equal(shown[0].kind, 'Program or installer');
  assert.equal(shown[0].size, 7);
  assert.equal(shown[0].reason, 'Old installer');
  assert.ok(shown[0].created && shown[0].modified);
  assert.equal(fs.existsSync(p), false);
  await s.engine.restore(result.held[0].id);
  assert.equal(read(p), 'program');
  assert.equal(fs.statSync(p).mtimeMs, before);
});

for (const [label, answer] of [['nothing', []], ['true', true], ['null', null], ['a made-up id', ['x']], ['the word all', 'all']]) {
  test(`answering ${label} moves nothing`, async t => {
    const s = await setup(t, { askUser: () => answer });
    const p = await s.file('a.txt');
    const r = await s.engine.requestMove(ask(p));
    assert.equal(r.held.length, 0);
    assert.equal(read(p), 'hello');
  });
}

test('closing or crashing the approval screen moves nothing, and the engine still works after', async t => {
  let crash = true;
  const s = await setup(t, { askUser: d => { if (crash) throw new Error('closed'); return approveAll(d); } });
  const p = await s.file('a.txt');
  await assert.rejects(s.engine.requestMove(ask(p)));
  assert.equal(read(p), 'hello');
  crash = false;
  assert.equal((await s.engine.requestMove(ask(p))).held.length, 1);
});

test('the engine cannot be created without an approval function', async t => {
  const s = await setup(t);
  await assert.rejects(createEngine({ ...s.config, askUser: undefined }));
});

test('only the files that were ticked are moved', async t => {
  const s = await setup(t, { askUser: d => [d[1].id] });
  const a = await s.file('a.txt'), b = await s.file('b.txt', 'other');
  await s.engine.requestMove([...ask(a), ...ask(b)]);
  assert.equal(fs.existsSync(a), true);
  assert.equal(fs.existsSync(b), false);
});

test('a file edited during approval is skipped, even with its old date put back', async t => {
  let p;
  const s = await setup(t, { askUser: d => {
    fs.writeFileSync(p, 'HELLO'); // same size, same file, same date: only the content differs
    fs.utimesSync(p, 1600000000, 1600000000);
    return approveAll(d);
  } });
  p = await s.file('a.txt');
  fs.utimesSync(p, 1600000000, 1600000000);
  const r = await s.engine.requestMove(ask(p));
  assert.equal(r.held.length, 0);
  assert.equal(read(p), 'HELLO');
});

test('both copies of a duplicate can never go together', async t => {
  const s = await setup(t);
  const a = await s.file('a.jpg', 'same'), b = await s.file('b.jpg', 'same');
  await s.engine.requestMove([
    ...ask(a, { isDuplicate: true, keepPath: b }), ...ask(b, { isDuplicate: true, keepPath: a })
  ]);
  assert.ok(fs.existsSync(a) && fs.existsSync(b));
  assert.equal((await s.engine.requestMove(ask(a, { isDuplicate: true, keepPath: b }))).held.length, 1);
  assert.equal((await s.engine.requestMove(ask(b, { isDuplicate: true, keepPath: a }))).held.length, 0);
  assert.equal(read(b), 'same');
});

test('a duplicate is skipped if its other copy differs, is missing, is unnamed, or vanishes', async t => {
  let vanish = false, b;
  const s = await setup(t, { askUser: d => { if (vanish) fs.rmSync(b); return approveAll(d); } });
  const a = await s.file('a.jpg', 'same');
  b = await s.file('b.jpg', 'sane');
  for (const keepPath of [b, path.join(s.user, 'none.jpg'), undefined, a]) {
    assert.equal((await s.engine.requestMove(ask(a, { isDuplicate: true, keepPath }))).held.length, 0);
  }
  fs.writeFileSync(b, 'same');
  vanish = true;
  const r = await s.engine.requestMove(ask(a, { isDuplicate: true, keepPath: b }));
  assert.equal(r.held.length, 0);
  assert.equal(r.skipped[0].why, 'The copy that should stay is missing');
  assert.equal(read(a), 'same');
});

test('a hard link is not accepted as a second copy', async t => {
  let timesAsked = 0;
  const s = await setup(t, { askUser: d => { timesAsked++; return approveAll(d); } });
  const a = await s.file('a.jpg');
  const b = path.join(s.user, 'b.jpg');
  fs.linkSync(a, b);
  assert.equal((await s.engine.requestMove(ask(a, { isDuplicate: true, keepPath: b }))).held.length, 0);
  assert.equal((await s.engine.requestMove(ask(a))).held.length, 0);
  assert.equal(timesAsked, 0, 'refused before the user is even asked');
});

test('files outside the chosen folder, folders, and the Holding Area itself are refused', async t => {
  const s = await setup(t);
  const outside = path.join(s.dir, 'outside.txt');
  fs.writeFileSync(outside, 'x');
  fs.mkdirSync(path.join(s.user, 'folder'));
  const r = await s.engine.requestMove([...ask(outside), ...ask(path.join(s.user, 'folder')), ...ask(path.join(s.dir, 'holding'))]);
  assert.equal(r.held.length, 0);
  assert.equal(r.skipped.length, 3);
});

test('a folder link that leads outside is refused', async t => {
  const s = await setup(t);
  const secret = path.join(s.dir, 'elsewhere');
  fs.mkdirSync(secret);
  fs.writeFileSync(path.join(secret, 'a.txt'), 'x');
  fs.symlinkSync(secret, path.join(s.user, 'link'), 'junction');
  assert.equal((await s.engine.requestMove(ask(path.join(s.user, 'link', 'a.txt')))).held.length, 0);
  assert.equal(read(path.join(secret, 'a.txt')), 'x');
});

test('restore never overwrites a newer file with the same name', async t => {
  const s = await setup(t);
  const p = await s.file('a.txt', 'old');
  const { held } = await s.engine.requestMove(ask(p));
  fs.writeFileSync(p, 'new');
  const { restoredTo } = await s.engine.restore(held[0].id);
  assert.equal(read(p), 'new');
  assert.equal(read(restoredTo), 'old');
  assert.equal(path.basename(restoredTo), 'a (restored).txt');
});

test('restore recreates a missing folder', async t => {
  const s = await setup(t);
  const p = await s.file(path.join('notes', 'a.txt'));
  const { held } = await s.engine.requestMove(ask(p));
  fs.rmdirSync(path.dirname(p));
  await s.engine.restore(held[0].id);
  assert.equal(read(p), 'hello');
});

test('a tampered record cannot send a file somewhere else', async t => {
  const s = await setup(t);
  const { held: [{ id }] } = await s.engine.requestMove(ask(await s.file('a.txt')));
  const record = path.join(heldFolder(s, id), 'info.json');
  const original = JSON.parse(read(record));
  // One target outside the chosen folder, one inside it but in a blocked place.
  for (const target of [path.join(s.dir, 'evil.txt'), path.join(s.user, 'AppData', 'evil.txt')]) {
    fs.writeFileSync(record, JSON.stringify({ ...original, originalPath: target }));
    await assert.rejects(s.engine.restore(id));
    assert.equal(fs.existsSync(target), false);
  }
  await assert.rejects(s.engine.restore('../../user'));
});

test('altered content is not restored silently, and a broken record is reported', async t => {
  const s = await setup(t);
  const { held: [{ id }] } = await s.engine.requestMove(ask(await s.file('a.txt')));
  const folder = heldFolder(s, id);
  fs.writeFileSync(path.join(folder, 'content.held'), 'virus');
  await assert.rejects(s.engine.restore(id), /altered/);
  fs.writeFileSync(path.join(folder, 'info.json'), '{broken');
  assert.equal((await s.engine.listHeld()).problems.length, 1);
});

test('a failed move leaves the file exactly where it was', async t => {
  const s = await setup(t, { move: async () => { throw Object.assign(new Error(), { code: 'EBUSY' }); } });
  const p = await s.file('a.txt');
  const r = await s.engine.requestMove(ask(p));
  assert.match(r.skipped[0].why, /using this file/);
  assert.equal(read(p), 'hello');
  assert.equal((await s.engine.listHeld()).held.length, 0);
});

test('a crash straight after the move loses nothing', async t => {
  const s = await setup(t, { move: async (a, b) => { fs.renameSync(a, b); throw new Error('power cut'); } });
  const p = await s.file('a.txt');
  await s.engine.requestMove(ask(p));
  const restarted = await createEngine({ ...s.config, move: undefined });
  const { held } = await restarted.listHeld();
  assert.equal(held.length, 1);
  await restarted.restore(held[0].id);
  assert.equal(read(p), 'hello');
});

test('a file swapped at the very last moment is put back', async t => {
  let first = true;
  const s = await setup(t, { move: async (a, b) => {
    if (first) { first = false; fs.renameSync(a, a + '.bak'); fs.writeFileSync(a, 'brand new work'); }
    fs.renameSync(a, b);
  } });
  const p = await s.file('a.txt');
  assert.equal((await s.engine.requestMove(ask(p))).held.length, 0);
  assert.equal(read(p), 'brand new work');
});

test('disguised names are made visible', async t => {
  let shown;
  const s = await setup(t, { askUser: d => { shown = d; return []; } });
  await s.engine.requestMove(ask(await s.file('photo\u202egpj.exe')));
  assert.equal(shown[0].name.includes('\u202e'), false);
  assert.equal(shown[0].kind, 'Program or installer');
});

test('200 files go in and come back identical', async t => {
  const s = await setup(t);
  const files = [];
  for (let i = 0; i < 200; i++) files.push(await s.file(`f${i}.bin`, `content ${i}`));
  const { held } = await s.engine.requestMove(files.flatMap(f => ask(f)));
  assert.equal(held.length, 200);
  for (const h of held) await s.engine.restore(h.id);
  files.forEach((f, i) => assert.equal(read(f), `content ${i}`));
});

// Leftover app folders ---------------------------------------------------------

async function setupApps(t, extra = {}) {
  const box = {};
  const s = await setup(t);
  const appData = path.join(s.dir, 'AppData', 'Local');
  fs.mkdirSync(path.join(appData, 'OldGame', 'cache'), { recursive: true });
  fs.writeFileSync(path.join(appData, 'OldGame', 'cache', 'a.bin'), 'data');
  const engine = await createEngine({ ...s.config, folderParents: [appData], askUser: d => { box.shown = d; box.during?.(); return approveAll(d); }, ...extra });
  return { ...s, appData, engine, box, game: path.join(appData, 'OldGame') };
}
const askFolder = p => [{ path: p, reason: 'Possibly left over', isFolder: true, ref: 'x1' }];

test('a leftover app folder moves whole and comes back whole', async t => {
  const s = await setupApps(t);
  const r = await s.engine.requestMove(askFolder(s.game));
  assert.equal(s.box.shown[0].kind, 'App folder');
  assert.equal(s.box.shown[0].files, 1);
  assert.equal(r.held[0].ref, 'x1');
  assert.equal(fs.existsSync(s.game), false);
  await s.engine.restore(r.held[0].id);
  assert.equal(read(path.join(s.game, 'cache', 'a.bin')), 'data');
});

test('a leftover folder that changes during approval is skipped', async t => {
  const s = await setupApps(t);
  s.box.during = () => fs.writeFileSync(path.join(s.game, 'new.txt'), 'x');
  assert.equal((await s.engine.requestMove(askFolder(s.game))).held.length, 0);
  assert.ok(fs.existsSync(path.join(s.game, 'new.txt')));
});

test('only direct app-data folders can move whole, and important ones never', async t => {
  const s = await setupApps(t);
  for (const name of ['Google', 'Bitcoin', 'OneDrive', 'Packages']) fs.mkdirSync(path.join(s.appData, name));
  fs.symlinkSync(s.user, path.join(s.appData, 'Linked'), 'junction');
  const tries = [s.user, s.appData, path.join(s.game, 'cache'), ...['Google', 'Bitcoin', 'OneDrive', 'Packages', 'Linked'].map(n => path.join(s.appData, n))];
  assert.equal((await s.engine.requestMove(tries.flatMap(askFolder))).skipped.length, tries.length);
});

test('restoring a folder never merges into a newer one', async t => {
  const s = await setupApps(t);
  const { held } = await s.engine.requestMove(askFolder(s.game));
  fs.mkdirSync(s.game);
  fs.writeFileSync(path.join(s.game, 'new'), 'new');
  const { restoredTo } = await s.engine.restore(held[0].id);
  assert.equal(path.basename(restoredTo), 'OldGame (restored)');
  assert.deepEqual(fs.readdirSync(s.game), ['new']);
});

test('the Temp folder works only when it was opened on purpose', async t => {
  const s = await setup(t);
  const temp = path.join(s.dir, 'AppData', 'Local', 'Temp');
  fs.mkdirSync(temp, { recursive: true });
  const file = path.join(temp, 'a.tmp'), outside = path.join(s.dir, 'AppData', 'Local', 'b.tmp');
  fs.writeFileSync(file, 'x'); fs.writeFileSync(outside, 'x');
  const roots = [s.user, path.join(s.dir, 'AppData', 'Local')];
  const closed = await createEngine({ ...s.config, allowedRoots: roots });
  assert.equal((await closed.requestMove(ask(file))).held.length, 0);
  const open = await createEngine({ ...s.config, allowedRoots: roots, policyOptions: { ...s.config.policyOptions, openLocations: [temp] } });
  assert.equal((await open.requestMove([...ask(file), ...ask(outside)])).held.length, 1);
  assert.ok(fs.existsSync(outside));
});

// Found in the security audit ----------------------------------------------------

test('SEC-002: a Holding Area that is really a link is refused', async t => {
  const s = await setup(t);
  const trap = path.join(s.dir, 'someone-else');
  fs.mkdirSync(trap);
  fs.symlinkSync(trap, path.join(s.dir, 'planted'), 'junction');
  await assert.rejects(createEngine({ ...s.config, holdingRoots: [path.join(s.dir, 'planted')] }), /link/);
});

test('SEC-003: one damaged record never hides the other files', async t => {
  const s = await setup(t);
  const ids = [];
  for (const n of ['a', 'b', 'c', 'd']) ids.push((await s.engine.requestMove(ask(await s.file(n + '.txt', n)))).held[0].id);
  const spoil = (id, change) => {
    const f = path.join(heldFolder(s, id), 'info.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(read(f)), ...change }));
  };
  spoil(ids[0], { reason: 5 });
  spoil(ids[1], { heldAt: 'never' });
  spoil(ids[2], { size: 'big' });
  const { held, problems } = await s.engine.listHeld();
  assert.deepEqual(held.map(h => h.id), [ids[3]]);
  assert.equal(problems.length, 3);
});

test('SEC-004: stored content swapped for a link is not listed or restored', async t => {
  const s = await setup(t);
  const { held: [{ id }] } = await s.engine.requestMove(ask(await s.file('a.txt')));
  const content = path.join(heldFolder(s, id), 'content.held');
  fs.rmSync(content);
  fs.symlinkSync(s.user, content, 'junction');
  assert.equal((await s.engine.listHeld()).held.length, 0);
  await assert.rejects(s.engine.restore(id));
});

test('a folder the user protected is never touched, but restoring into it still works', async t => {
  const s = await setup(t);
  const p = await s.file('mine/a.txt');
  const { held: [{ id }] } = await s.engine.requestMove(ask(p));
  const strict = await createEngine({ ...s.config, policyOptions: { ...s.config.policyOptions, userProtected: [path.dirname(fs.realpathSync(path.dirname(p)) + '/x')] } });
  await strict.restore(id);
  assert.equal(read(p), 'hello');
  assert.match((await strict.requestMove(ask(p))).skipped[0].why, /leave this alone/);
});
