'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { explainFile, gather, whatIs, programDetails, websiteFrom, columnsIn, installedMatch } = require('../src/scanner/about');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'declutter-about-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name, bytes) => { const p = path.join(dir, name); fs.writeFileSync(p, bytes); return p; };
const item = (p, type, kind = 'Archive') => ({ path: p, type, kind });

// The smallest file that is laid out like a Windows program with a version record.
function fakeProgram(values) {
  const strings = Object.entries(values).map(([key, text]) => {
    const name = Buffer.from(`${key}\0`, 'utf16le'), value = Buffer.from(`${text}\0`, 'utf16le');
    const pad = Buffer.alloc((6 + name.length) % 4 ? 2 : 0);
    const head = Buffer.alloc(6);
    head.writeUInt16LE(text ? text.length + 1 : 0, 2);
    return Buffer.concat([head, name, pad, value, Buffer.alloc(value.length % 4 ? 2 : 0)]);
  });
  const record = Buffer.concat([Buffer.alloc(40), ...strings]);
  const file = Buffer.alloc(0x400 + 0x80);
  file.write('MZ'); file.writeUInt32LE(0x80, 60);
  file.write('PE\0\0', 0x80, 'latin1');
  file.writeUInt16LE(1, 0x86); file.writeUInt16LE(240, 0x94); file.writeUInt16LE(0x20b, 0x98);
  file.writeUInt32LE(0x1000, 0x98 + 112 + 16);
  const section = 0x98 + 240;
  file.writeUInt32LE(0x1000, section + 12); file.writeUInt32LE(0x1000, section + 16); file.writeUInt32LE(0x400, section + 20);
  const level = (at, id, next) => { file.writeUInt16LE(1, at + 14); file.writeUInt32LE(id, at + 16); file.writeUInt32LE(next, at + 20); };
  level(0x400, 16, 0x80000018); level(0x418, 1, 0x80000030); level(0x430, 1033, 0x48);
  file.writeUInt32LE(0x1080, 0x448); file.writeUInt32LE(record.length, 0x44c);
  return Buffer.concat([file, record]);
}

test('a program tells its name and maker, without being run', async () => {
  const p = put('a.exe', fakeProgram({ CompanyName: 'Example Soft', FileDescription: '', ProductName: 'Photo Editor' }));
  assert.deepEqual(await programDetails(p), { product: 'Photo Editor', description: '', maker: 'Example Soft' });
});
test('broken and hostile programs only make it say less', async () => {
  const good = fakeProgram({ ProductName: 'X' });
  for (let i = 0; i < 400; i++) { // flip bytes in the parts it reads, cut it short
    const bad = Buffer.from(good.subarray(0, i % 5 === 0 ? (i * 37) % good.length : good.length));
    for (let k = 0; k < 6; k++) if (bad.length) bad[(i * 7919 + k * 104729) % bad.length] = (i * 31 + k * 97) % 256;
    const facts = await gather(item(put('bad.exe', bad), 'installer', 'Program or installer'), false);
    assert.ok(facts.program === null || typeof facts.program.product === 'string');
  }
  assert.equal((await gather(item(put('empty.exe', ''), 'installer'), false)).program, null);
});
test('a squeezed table shows its columns', async () => {
  const p = put('train.csv.gz', zlib.gzipSync('id,age,fare\n1,2,3\n'));
  const e = explainFile(item(p, 'large'), await gather(item(p, 'large'), false));
  assert.match(e.what, /table of data/);
  assert.deepEqual(e.clues, ['Its columns are: id, age, fare.']);
});
test('a zip bomb is refused and damaged files are fine', async () => {
  const bomb = zlib.gzipSync(Buffer.alloc(16 * 1024 * 1024));
  assert.deepEqual((await gather(item(put('bomb.csv.gz', bomb), 'large'), false)).columns, []);
  assert.deepEqual((await gather(item(put('junk.csv.gz', 'not gzip'), 'large'), false)).columns, []);
});
test('someone\'s data is never shown as if it were column names', () => {
  assert.deepEqual(columnsIn('Ram,9841000000,ram@mail.com\nx'), []);
  assert.deepEqual(columnsIn('just one line of text\nx'), []);
  assert.deepEqual(columnsIn('name;city\nx'), ['name', 'city']);
});
test('only the website name is used, never the private link', () => {
  assert.equal(websiteFrom('[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://www.python.org/downloads/?token=SECRET\r\nHostUrl=https://cdn.example.com/x\r\n'), 'python.org');
  assert.equal(websiteFrom('HostUrl=https://user:pw@files.example.com/a'), 'files.example.com');
  for (const note of ['', 'HostUrl=about:internet', 'HostUrl=javascript:alert(1)', 'HostUrl=file:///C:/x', 'HostUrl=%%%']) assert.equal(websiteFrom(note), '', note);
});
test('"already installed" needs every word to match, not just the maker', () => {
  const apps = ['Microsoft Edge', 'Discord', 'Node.js', 'Python 3.12.1 (64-bit)', 'Visual Studio Code (User)', 'Photo Editor'];
  assert.equal(installedMatch(['Discord - https://discord.com/', 'DiscordSetup'], apps), 'Discord');
  assert.equal(installedMatch(['node-v20.10.0-x64'], apps), 'Node.js');
  assert.equal(installedMatch(['python-3.12.1-amd64'], apps), 'Python 3.12.1 (64-bit)');
  assert.equal(installedMatch(['PhotoEditorSetup'], apps), 'Photo Editor');
  for (const name of ['Microsoft Office', 'Microsoft Setup', 'setup', 'Installer 2.0', 'Visual Studio Installer Blend', 'Photo Viewer', '']) assert.equal(installedMatch([name], apps), null, name);
});
test('an installer without a matching app is not called useless', () => {
  const e = explainFile(item('/x/FooSetup.exe', 'installer', 'Program or installer'), {}, ['Discord']);
  assert.match(e.why, /could not find this app/);
});
test('every type gets a full explanation', () => {
  for (const type of ['duplicate', 'temp', 'installer', 'large', 'leftover', 'screenshot', 'photo']) {
    for (const name of ['a.exe', 'a.msi', 'a.csv.gz', 'a.tar.gz', 'a.zip', 'a.mp4', 'a.iso', 'a']) {
      const e = explainFile(item(`/x/${name}`, type, 'Other file'));
      for (const key of ['what', 'why', 'lose']) assert.ok(e[key].length > 5 && !/undefined|null/.test(e[key]), `${type} ${name} ${key}`);
    }
  }
  assert.match(whatIs(item('/x/a.msi', 'installer')), /installer package/);
});
test('REAL WINDOWS: reads a real program and the real download note', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  assert.match((await programDetails(process.execPath)).product, /node/i);
  const p = put('download.msi', 'pretend');
  fs.writeFileSync(`${p}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://nodejs.org/dist/node.msi\r\n');
  assert.equal((await gather(item(p, 'installer'))).website, 'nodejs.org');
});
