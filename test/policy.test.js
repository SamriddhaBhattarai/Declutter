'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createPolicy } = require('../src/engine');

// path.win32 applies Windows path rules even when the tests run on another system.
const policy = createPolicy({
  path: path.win32,
  exists: p => p === 'D:\\Code\\game\\package.json',
  env: { SystemRoot: 'E:\\MyWin', OneDrive: 'D:\\Synced' }
});

const blocked = [
  'C:\\Windows\\System32\\a.dll', 'c:\\WINDOWS\\a.txt', 'C:/Program Files/x/a.exe',
  'C:\\Users\\sam\\AppData\\Local\\a.tmp', 'E:\\MyWin\\a.txt', 'C:\\Windows.\\a.txt',
  '\\\\server\\share\\a.txt', '\\\\?\\C:\\Users\\sam\\a.txt', 'C:\\', 'a.txt', 'C:a.txt', '\\a.txt',
  'C:\\Users\\sam\\..\\..\\Windows\\a.txt', 'C:\\Users\\sam\\a.txt:hidden', 'C:\\Users\\sam\\a\u0000.txt',
  'C:\\Users\\sam\\OneDrive\\a.jpg', 'C:\\Users\\sam\\OneDrive - School\\a.jpg', 'D:\\Synced\\a.jpg',
  'D:\\x\\vault.kdbx', 'D:\\x\\my_passport-scan.jpg', 'D:\\x\\Tax2019.pdf', 'D:\\x\\citizenship.png', 'D:\\Papers\\Tax\\2019\\scan1.pdf',
  'D:\\Code\\game\\img\\a.png', '', null, 42
];
for (const p of blocked) test(`blocks ${JSON.stringify(p)}`, () => assert.ok(policy.whyBlocked(p)));

const allowed = [
  'C:\\Users\\sam\\Downloads\\setup.exe', 'C:\\Users\\sam\\Pictures\\IMG_2031.jpg',
  'D:\\x\\taxi photo.jpg', 'C:\\Users\\sam\\Downloads\\windows-tips.txt', 'D:\\Synced2\\a.jpg'
];
for (const p of allowed) test(`allows ${p}`, () => assert.equal(policy.whyBlocked(p), null));

test('a similar folder name is not "inside"', () => {
  assert.equal(policy.isInside('C:\\Users\\Samantha\\a', 'C:\\Users\\Sam'), false);
  assert.equal(policy.isInside('C:\\USERS\\sam\\a', 'C:\\Users\\Sam'), true);
});
