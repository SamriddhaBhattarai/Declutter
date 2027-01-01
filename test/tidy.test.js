'use strict';
// Every file here is fake and lives in .test-files inside this project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createEngine } = require('../src/engine');

const yes = details => details.map(d => d.id);
async function setup(t, options = {}) {
  const dir = path.join(__dirname, '..', '.test-files', randomUUID());
  const at = (...p) => path.join(dir, 'user', ...p);
  for (const f of ['Desktop', 'Documents', 'Downloads']) await fsp.mkdir(at(f), { recursive: true });
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const config = {
    allowedRoots: [at('Downloads')], holdingRoots: [path.join(dir, 'holding')], logFile: path.join(dir, 'log', 'moves.jsonl'), askUser: yes,
    tidyRoots: [at('Desktop'), at('Documents'), at('Downloads')], askTidy: yes, ...options,
    policyOptions: { projectSearchStop: dir, ...options.policyOptions }
  };
  const file = (name, content = name) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), content); return at(name); };
  return { dir, at, file, config, engine: await createEngine(config) };
}
const read = p => fs.readFileSync(p, 'utf8');
const why = r => r.skipped[0]?.why;

test('a file goes to a new folder with its content and date, and a tidy can be undone after a restart', async t => {
  let shown;
  const s = await setup(t, { askTidy: d => { shown = d; return yes(d); } });
  const a = s.file('Desktop/a.pdf'), b = s.file('Desktop/b.pdf');
  const date = fs.statSync(a).mtimeMs;
  const r = await s.engine.requestTidy([{ path: a, to: s.at('Documents', 'PDFs'), ref: 1 }, { path: b, to: s.at('Documents', 'PDFs'), ref: 2 }]);
  assert.equal(shown[0].name, 'a.pdf');
  assert.equal(r.moved.length, 2);
  assert.equal(read(s.at('Documents/PDFs/a.pdf')), 'Desktop/a.pdf');
  assert.equal(fs.statSync(s.at('Documents/PDFs/a.pdf')).mtimeMs, date);
  const again = await createEngine(s.config);
  const [last] = await again.listTidies();
  assert.equal(last.count, 2);
  assert.equal((await again.undoTidy(last.id)).back.length, 2);
  assert.ok(fs.existsSync(a) && fs.existsSync(b) && !fs.existsSync(s.at('Documents/PDFs/a.pdf')));
  assert.deepEqual(await again.listTidies(), []);
});
for (const [label, answer] of [['nothing', []], ['true', true], ['a made-up id', ['x']]]) {
  test(`answering ${label} moves nothing and makes no folder`, async t => {
    const s = await setup(t, { askTidy: () => answer });
    const a = s.file('Desktop/a.pdf');
    const r = await s.engine.requestTidy([{ path: a, to: s.at('Documents/PDFs') }]);
    assert.equal(r.moved.length, 0);
    assert.ok(fs.existsSync(a) && !fs.existsSync(s.at('Documents/PDFs')));
  });
}
test('nothing is overwritten, when moving or when putting back', async t => {
  const s = await setup(t);
  const a = s.file('Desktop/a.pdf', 'new');
  s.file('Documents/a.pdf', 'old');
  const r = await s.engine.requestTidy([{ path: a, to: s.at('Documents') }]);
  assert.equal(r.moved[0].renamed, 'a (2).pdf');
  assert.equal(read(s.at('Documents/a.pdf')), 'old');
  assert.equal(read(s.at('Documents/a (2).pdf')), 'new');
  s.file('Desktop/a.pdf', 'third');
  await s.engine.undoTidy(r.batch);
  assert.equal(read(a), 'third');
  assert.equal(read(s.at('Desktop/a (restored).pdf')), 'new');
});
test('a file edited while the user decides is left alone', async t => {
  let a;
  const s = await setup(t, { askTidy: d => { fs.writeFileSync(a, 'edited just now'); return yes(d); } });
  a = s.file('Desktop/a.pdf');
  assert.match(why(await s.engine.requestTidy([{ path: a, to: s.at('Documents') }])), /changed/);
  assert.equal(read(a), 'edited just now');
});
test('a file another program is using stays, with no empty file left behind', async t => {
  const s = await setup(t, { move: async () => { throw Object.assign(new Error('x'), { code: 'EBUSY' }); } });
  const a = s.file('Desktop/a.pdf');
  assert.match(why(await s.engine.requestTidy([{ path: a, to: s.at('Documents') }])), /Another program/);
  assert.ok(fs.existsSync(a));
  assert.deepEqual(fs.readdirSync(s.at('Documents')), []);
  assert.deepEqual(await s.engine.listTidies(), []);
});
test('places outside the everyday folders are refused, both ways', async t => {
  const s = await setup(t);
  const a = s.file('Desktop/a.pdf'), other = s.file('Secret/b.pdf');
  for (const to of [s.at('Secret'), s.dir, s.at('Documents', '..', 'Secret'), 'Documents', s.at('Documents', 'AppData'), s.at('OneDrive')]) assert.equal((await s.engine.requestTidy([{ path: a, to }])).moved.length, 0, to);
  assert.equal((await s.engine.requestTidy([{ path: other, to: s.at('Documents') }])).moved.length, 0);
  assert.ok(fs.existsSync(a) && fs.existsSync(other));
});
test('links cannot lead a move somewhere else', { skip: process.platform === 'win32' && 'links need special rights on Windows' }, async t => {
  const s = await setup(t);
  const a = s.file('Desktop/a.pdf');
  fs.mkdirSync(path.join(s.dir, 'outside'));
  fs.symlinkSync(path.join(s.dir, 'outside'), s.at('Documents/link'));
  assert.equal((await s.engine.requestTidy([{ path: a, to: s.at('Documents/link') }])).moved.length, 0);
  assert.equal((await s.engine.requestTidy([{ path: s.at('Documents/link'), isFolder: true, to: s.at('Desktop') }])).moved.length, 0);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, 'outside')), []);
});
test('a folder moves whole and comes back', async t => {
  const s = await setup(t);
  s.file('Desktop/Trip v1.2/photos/1.jpg'); s.file('Desktop/Trip v1.2/plan.txt');
  s.file('Documents/Trip v1.2/mine.txt');
  const r = await s.engine.requestTidy([{ path: s.at('Desktop/Trip v1.2'), isFolder: true, to: s.at('Documents') }]);
  assert.equal(r.moved[0].renamed, 'Trip v1.2 (2)');
  assert.ok(fs.existsSync(s.at('Documents/Trip v1.2 (2)/photos/1.jpg')));
  await s.engine.undoTidy(r.batch);
  assert.ok(fs.existsSync(s.at('Desktop/Trip v1.2/plan.txt')) && fs.existsSync(s.at('Documents/Trip v1.2/mine.txt')));
});
test('folders that could break, or that matter, stay where they are', async t => {
  const s = await setup(t, { policyOptions: { userProtected: [path.join('/nowhere')] } });
  s.file('Desktop/App/bin/x.dll'); s.file('Desktop/Code/web/package.json'); s.file('Desktop/Project/.git/HEAD');
  for (const [name, text] of [['App', /program/], ['Code', /code project/], ['Project', /code project/]]) {
    assert.match(why(await s.engine.requestTidy([{ path: s.at('Desktop', name), isFolder: true, to: s.at('Documents') }])), text);
  }
  assert.match(why(await s.engine.requestTidy([{ path: s.at('Desktop'), isFolder: true, to: s.at('Documents') }])), /stay/);
  s.file('Desktop/Box/in/a.txt');
  assert.match(why(await s.engine.requestTidy([{ path: s.at('Desktop/Box'), isFolder: true, to: s.at('Desktop/Box/in') }])), /inside itself/);
});
test('a folder holding something the user protected stays', async t => {
  const base = path.join(__dirname, '..', '.test-files');
  const s = await setup(t);
  s.file('Desktop/Box/private/a.txt');
  const engine = await createEngine({ ...s.config, policyOptions: { ...s.config.policyOptions, userProtected: [s.at('Desktop/Box/private')] } });
  assert.equal((await engine.requestTidy([{ path: s.at('Desktop/Box'), isFolder: true, to: s.at('Documents') }])).moved.length, 0);
  assert.ok(base);
});
test('an important document may be moved by hand, but a password file may not', async t => {
  const s = await setup(t);
  const r = await s.engine.requestTidy([{ path: s.file('Desktop/passport.pdf'), to: s.at('Documents') }, { path: s.file('Desktop/my.kdbx'), to: s.at('Documents') }]);
  assert.deepEqual(r.moved.map(m => m.name), ['passport.pdf']);
});
test('a damaged or edited journal cannot move anything it should not', async t => {
  const s = await setup(t);
  const outside = s.file('Secret/keep.txt');
  const { ino, dev } = fs.statSync(outside, { bigint: true });
  const bad = { time: '2026-01-01T00:00:00Z', event: 'moving', batch: 'b', id: '1', from: s.at('Desktop/x.txt'), to: outside, device: String(dev), fileId: String(ino) };
  fs.writeFileSync(path.join(s.dir, 'log', 'tidy.jsonl'), `{"half\nnull\n[]\n${JSON.stringify(bad)}\n`);
  assert.equal((await s.engine.undoTidy('b')).back.length, 0);
  assert.ok(fs.existsSync(outside));
});
test('REAL WINDOWS: the "came from the internet" warning stays on a file that is moved', { skip: process.platform !== 'win32' && 'Windows only' }, async t => {
  const s = await setup(t);
  const a = s.file('Downloads/tool.exe');
  fs.writeFileSync(`${a}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
  const r = await s.engine.requestTidy([{ path: a, to: s.at('Downloads/Installers') }]);
  assert.match(read(`${s.at('Downloads/Installers/tool.exe')}:Zone.Identifier`), /ZoneId=3/);
  await s.engine.undoTidy(r.batch);
  const held = (await s.engine.requestMove([{ path: a, reason: 'Old installer' }])).held[0];
  await s.engine.restore(held.id);
  assert.match(read(`${a}:Zone.Identifier`), /ZoneId=3/);
});
test('a file replaced after the tidy is not touched by undo', async t => {
  const s = await setup(t);
  const r = await s.engine.requestTidy([{ path: s.file('Desktop/a.txt'), to: s.at('Documents') }]);
  fs.renameSync(s.at('Documents/a.txt'), s.at('Documents/mine.txt'));
  s.file('Documents/a.txt', 'other');
  assert.equal((await s.engine.undoTidy(r.batch)).problems.length, 1);
  assert.equal(read(s.at('Documents/a.txt')), 'other');
});
test('new folders: good names work, risky names are refused', async t => {
  const s = await setup(t);
  assert.equal(path.basename(await s.engine.makeFolder(s.at('Documents'), ' Work ')), 'Work');
  for (const name of ['Work', '', '..', '../x', 'a/b', 'a\\b', 'CON', 'nul.txt', 'x.', 'a:b', 'AppData', 'OneDrive', 'a\u202eb', 'x'.repeat(90), null, '.git']) {
    await assert.rejects(s.engine.makeFolder(s.at('Documents'), name), undefined, String(name));
  }
  await assert.rejects(s.engine.makeFolder(s.at('Secret'), 'ok'));
  assert.deepEqual(fs.readdirSync(s.at('Documents')), ['Work']);
});
test('without everyday folders or an approval screen, nothing can be organised', async t => {
  const s = await setup(t, { tidyRoots: [], askTidy: undefined });
  assert.equal((await s.engine.requestTidy([{ path: s.file('Desktop/a.txt'), to: s.at('Documents') }])).moved.length, 0);
});
