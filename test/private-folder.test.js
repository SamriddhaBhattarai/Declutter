'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { makePrivate, looksPrivate } = require('../src/app/private-folder');

const ME = 'S-1-5-21-1-2-3-1001';
const OPEN = 'D:\\Hold BUILTIN\\Users:(I)(OI)(CI)(RX)\r\n        PC\\sam:(I)(F)\r\nSuccessfully processed 1 files';
const LOCKED = 'D:\\Hold PC\\sam:(F)\r\n        PC\\sam:(OI)(CI)(F)\r\n        NT AUTHORITY\\SYSTEM:(OI)(CI)(F)\r\n        BUILTIN\\Administrators:(OI)(CI)(F)\r\nSuccessfully processed 1 files';

function setup(t, { failAt, stayOpen = false } = {}) {
  const folder = path.join(__dirname, '..', '.test-files', randomUUID());
  fs.mkdirSync(folder, { recursive: true });
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const calls = [];
  let locked = false;
  const run = async (tool, args) => {
    const step = path.win32.basename(tool) + ' ' + (args[1] || 'show');
    calls.push(step);
    if (tool.endsWith('whoami.exe')) return { ok: true, text: `"pc\\sam","${ME}"` };
    if (failAt && args[1] === failAt) return { ok: false, text: '' };
    if (args[1] === '/inheritance:r' && !stayOpen) locked = true;
    if (args[1] === '/reset') locked = false;
    return { ok: true, text: (locked ? LOCKED : OPEN).replace('D:\\Hold', folder) };
  };
  return { folder, calls, lock: () => makePrivate(folder, { run, platform: 'win32', env: { SystemRoot: 'C:\\Windows' } }) };
}

test('an open, empty folder is locked: access is given before the rest is removed', async t => {
  const s = setup(t);
  assert.equal(await s.lock(), true);
  assert.ok(s.calls.indexOf('icacls.exe /grant:r') < s.calls.indexOf('icacls.exe /inheritance:r'));
  s.calls.length = 0;
  assert.equal(await s.lock(), true);
  assert.deepEqual(s.calls, ['icacls.exe show'], 'the second time there is nothing to do');
});
test('a folder that already holds files is left as it is, and reported', async t => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.folder, 'held'));
  assert.equal(await s.lock(), false);
  assert.deepEqual(s.calls, ['icacls.exe show']);
});
test('if locking fails at any step, normal permissions come back', async t => {
  for (const options of [{ failAt: '/grant:r' }, { stayOpen: true }]) {
    const s = setup(t, options);
    assert.equal(await s.lock(), false);
    assert.equal(s.calls.at(-1), 'icacls.exe /reset');
  }
});
test('extra or inherited entries do not count as private', () => {
  assert.equal(looksPrivate({ ok: true, text: LOCKED }, 'D:\\Hold'), true);
  assert.equal(looksPrivate({ ok: true, text: OPEN }, 'D:\\Hold'), false);
  assert.equal(looksPrivate({ ok: true, text: LOCKED + '\r\n   PC\\guest:(OI)(CI)(RX)' }, 'D:\\Hold'), false);
  assert.equal(looksPrivate({ ok: false, text: LOCKED }, 'D:\\Hold'), false);
});
test('REAL WINDOWS CHECK: the folder is locked and still works for you', { skip: process.platform !== 'win32' && 'only on Windows' }, async t => {
  const folder = path.join(__dirname, '..', '.test-files', randomUUID());
  fs.mkdirSync(folder, { recursive: true });
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  assert.equal(await makePrivate(folder), true);
  const outside = `${folder}-file.txt`;
  t.after(() => fs.rmSync(outside, { force: true }));
  fs.writeFileSync(outside, 'mine');
  fs.mkdirSync(path.join(folder, 'item'));
  fs.renameSync(outside, path.join(folder, 'item', 'content.held'));
  fs.renameSync(path.join(folder, 'item', 'content.held'), outside);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'mine');
});
