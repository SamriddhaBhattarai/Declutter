'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { howToOpen } = require('../src/app/opening');
const { parseApps } = require('../src/app/installed-apps');

test('things that can run are never opened', () => {
  for (const name of ['a.exe', 'a.EXE', 'a.msi', 'a.bat', 'a.cmd', 'a.ps1', 'a.vbs', 'a.js', 'a.lnk', 'a.scr', 'a.com', 'a.hta', 'a.jar', 'a.url',
    'a.html', 'a.svg', 'a.iso', 'a.docm', 'a.xlsm', 'a.reg', 'a.chm', 'noextension', 'a.unknown', 'photo.jpg.exe', 'a.pdf ', 'a.pdf.', 'a.jpg\u0000.exe']) {
    assert.equal(howToOpen('/x/' + name), 'no', name);
  }
});
test('a disguised name is never opened, even with a safe ending', () => assert.equal(howToOpen('/x/photo\u202egpj.exe.png'), 'no'));
test('viewable files open, risky documents ask first', () => {
  for (const name of ['a.jpg', 'a.PDF', 'a.mp4', 'a.txt', 'a.heic']) assert.equal(howToOpen('/x/' + name), 'view', name);
  for (const name of ['a.docx', 'a.xls', 'a.zip', 'a.csv']) assert.equal(howToOpen('/x/' + name), 'careful', name);
});
test('folders open, except names Windows treats as commands', () => {
  assert.equal(howToOpen('/x/OldGame', { isFolder: true }), 'folder');
  assert.equal(howToOpen('/x/Old.{645FF040-5081-101B-9F08-00AA002F954E}', { isFolder: true }), 'no');
});
test('installed apps are read with their details, without Windows parts', () => {
  const block = (key, lines) => [`HKEY_LOCAL_MACHINE\\Software\\Uninstall\\${key}`, ...lines.map(([n, t, v]) => `    ${n}    ${t}    ${v}`), ''].join('\r\n');
  const text = block('Git', [['DisplayName', 'REG_SZ', 'Git'], ['DisplayVersion', 'REG_SZ', '2.4'], ['EstimatedSize', 'REG_DWORD', '0x400'], ['InstallDate', 'REG_SZ', '20250203']]) +
    '\r\n' + block('Part', [['DisplayName', 'REG_SZ', 'Hidden'], ['SystemComponent', 'REG_DWORD', '0x1']]) + '\r\n' + block('Empty', []);
  assert.deepEqual(parseApps(text), [{ name: 'Git', publisher: '', version: '2.4', size: 1048576, installed: '2025-02-03' }]);
});
