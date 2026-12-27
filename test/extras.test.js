'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { scanTemp, scanLeftovers, belongsToInstalledApp } = require('../src/scanner/extras');
const { parseRegistry } = require('../src/app/installed-apps');

const LATER = Date.now() + 200 * 24 * 60 * 60 * 1000;
const APPS = ['Blender Foundation', 'blender 4.2', 'Visual Studio Code', 'VLC media player', 'Git', 'Obsidian'];

function setup(t) {
  const dir = path.join(__dirname, '..', '.test-files', randomUUID());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const local = path.join(dir, 'AppData', 'Local');
  const file = (name, text = 'x') => {
    const p = path.join(local, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p;
  };
  fs.mkdirSync(local, { recursive: true });
  return { dir, local, file, policyOptions: { projectSearchStop: dir } };
}

test('temp: only old program-made files, never documents or photos', async t => {
  const s = setup(t);
  for (const f of ['a.tmp', 'sub/b.log', 'essay.docx', 'photo.jpg', 'setup.exe', 'data.bin', 'passport.tmp']) s.file('Temp/' + f);
  const run = now => scanTemp({ tempFolder: path.join(s.local, 'Temp'), now, policyOptions: s.policyOptions });
  assert.deepEqual((await run(LATER)).map(x => path.basename(x.path)).sort(), ['a.tmp', 'b.log']);
  assert.equal((await run(Date.now())).length, 0);
});

test('leftovers: only old folders with no matching app and nothing personal inside', async t => {
  const s = setup(t);
  for (const f of ['OldGame/cache/a.bin', 'Blender/x.bin', 'VisualStudio/x.bin', 'Google/x.bin', 'MyNotes/a.docx',
    'CoolGame/Saves/1.bin', 'Vault/data.sqlite', 'Recent/x.bin']) s.file(f);
  fs.mkdirSync(path.join(s.local, 'Empty'));
  fs.utimesSync(path.join(s.local, 'Recent', 'x.bin'), LATER / 1000, LATER / 1000);
  const run = extra => scanLeftovers({ parents: [s.local], installedNames: APPS, now: LATER, policyOptions: s.policyOptions, ...extra });
  assert.deepEqual((await run()).suggestions.map(x => path.basename(x.path)), ['OldGame']);
  assert.equal((await run({ now: Date.now() })).suggestions.length, 0);
});

test('leftovers: no list of installed apps means no suggestions at all', async t => {
  const s = setup(t);
  s.file('OldGame/a.bin');
  for (const installedNames of [null, [], ['one']]) {
    assert.deepEqual(await scanLeftovers({ parents: [s.local], installedNames, now: LATER }), { suggestions: [], unavailable: true });
  }
});

test('app matching is generous', () => {
  for (const name of ['vlc', 'VLC Media', 'Code', 'git-cache', 'obsidian-updater', 'BlenderFoundation']) assert.ok(belongsToInstalledApp(name, APPS), name);
  for (const name of ['OldGame', 'PhotoLab', 'zzz']) assert.equal(belongsToInstalledApp(name, APPS), false, name);
});

test('the installed-app list is read from registry text', () => {
  const text = [
    'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Git_is1',
    '    DisplayName    REG_SZ    Git', '    Publisher    REG_SZ    The Git Development Community',
    '    InstallLocation    REG_SZ    C:\\Program Files\\Git\\', '    EstimatedSize    REG_DWORD    0x1234', ''
  ].join('\r\n');
  assert.deepEqual(parseRegistry(text), ['Git_is1', 'Git', 'The Git Development Community', 'Git']);
});
