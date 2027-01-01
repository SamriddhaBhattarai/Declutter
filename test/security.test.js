'use strict';
// Tripwires: these fail if someone later adds something dangerous.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sources = folder => fs.readdirSync(path.join(root, folder)).filter(f => f.endsWith('.js'))
  .map(f => ({ name: `${folder}/${f}`, code: fs.readFileSync(path.join(root, folder, f), 'utf8') }));
const never = (files, rules) => {
  for (const { name, code } of files) {
    for (const [what, pattern] of Object.entries(rules)) test(`${name} has no ${what}`, () => assert.doesNotMatch(code, pattern));
  }
};
const engine = sources('src/engine'), scanner = sources('src/scanner'), app = sources('src/app'), ui = sources('ui');

const DELETE = /\b(unlink|rm|rmdir|truncate|ftruncate)(Sync)?\s*\(/;
const INTERNET = /['"](node:)?(http|https|http2|net|tls|dgram|dns)['"]|https?:\/\/(?!www\.w3\.org\/2000\/svg'|127\.0\.0\.1:9')/;
const TEXT_AS_CODE = /\beval\s*\(|new Function|['"](node:)?vm['"]/;
const PROGRAMS = /child_process|worker_threads/;

const online = 'src/app/updates.js'; // the one file that may go online
never([...engine, ...scanner, ...app, ...ui], { 'permanent delete': DELETE, 'running text as code': TEXT_AS_CODE });
never([...engine, ...scanner, ...app.filter(f => f.name !== online), ...ui], { 'internet access': INTERNET });
test('going online means one fixed GitHub address, and only after the user said yes', () => {
  const { code } = app.find(f => f.name === online);
  assert.deepEqual([...new Set(code.match(/'https?:\/\/[^']*'/g))], ["'https://github.com/SamriddhaBhattarai/Declutter/releases/latest'"]);
  assert.equal(code.match(/require\(/g).length, 1);
  assert.doesNotMatch(code, /rejectUnauthorized: false|method: 'POST'|\bfs\b/);
  const main = app.find(f => f.name === 'src/app/main.js').code;
  assert.equal(main.match(/newestVersion\(/g).length, 1);
  assert.match(main, /if \(store\.data\.updates !== 'yes'\) return;/);
});
never([...engine, ...scanner, ...app.filter(f => !['src/app/installed-apps.js', 'src/app/private-folder.js'].includes(f.name)), ...ui], { 'running programs': PROGRAMS });
// The scanner may only read, so for it even moving and writing are forbidden.
never(scanner, {
  'moving or writing': /\b(rename|copyFile|cp|writeFile|appendFile|mkdir|open|createWriteStream|symlink|link|chmod|utimes)(Sync)?\s*\(|writeDurably/,
  'access to the moving engine': /engine\/(engine|index)|['"]\.\.\/engine['"]/
});
never(ui, { 'HTML made from text': /innerHTML|outerHTML|insertAdjacentHTML|document\.write/ });
never(app, {
  'weakened window security': /nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|webSecurity:\s*false|no-sandbox/,
});

test('files are opened in exactly one place, after the type check', () => {
  const main = app.find(f => f.name === 'src/app/main.js').code;
  assert.equal(app.map(f => f.code).join('').match(/shell\.openPath\(/g).length, 1);
  assert.ok(main.indexOf("if (how === 'no') throw") < main.indexOf('shell.openPath('));
});

test('file ids are different in every scan', () => {
  assert.match(app.find(f => f.name === 'src/app/main.js').code, /`s\$\{scanCount\}f\$\{i\}`/);
});

test('the only outside links are the Windows uninstall page and the download page', () => {
  assert.deepEqual(app.map(f => f.code).join('').match(/openExternal\([^)]*\)/g), ['openExternal(PAGE)', "openExternal('ms-settings:appsfeatures')"]);
});

test('only one program can be run: the fixed Windows registry reader, without a shell', () => {
  const { code } = app.find(f => f.name === 'src/app/installed-apps.js');
  assert.equal(code.match(/execFile\(/g).length, 1);
  assert.match(code, /'System32', 'reg\.exe'/);
  assert.doesNotMatch(code, /shell:\s*true|\bexec\(|\bspawn\(/);
});

test('the permission tools are fixed Windows tools, run without a shell', () => {
  const { code } = app.find(f => f.name === 'src/app/private-folder.js');
  assert.equal(code.match(/execFile\(/g).length, 1);
  assert.deepEqual([...code.matchAll(/tool\('([^']+)'\)/g)].map(m => m[1]), ['icacls.exe', 'whoami.exe']);
  assert.doesNotMatch(code, /shell:\s*true|\bexec\(|\bspawn\(/);
});

test('no secret keys, tokens or passwords in any file', () => {
  const secret = /-----BEGIN [A-Z ]*PRIVATE KEY|\b(AKIA[0-9A-Z]{16}|gh[pousr]_\w{30,}|github_pat_\w{30,}|sk-[\w-]{20,}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,})|(password|secret|token|api_?key)\s*[:=]\s*['"][^'"\s]{8,}['"]/i;
  for (const { name, code } of [...engine, ...scanner, ...app, ...ui]) assert.doesNotMatch(code, secret, name);
});

test('files can leave Declutter in exactly one place, through the Recycle Bin', () => {
  assert.equal(app.map(f => f.code).join('').match(/trashItem\(/g).length, 1);
});

test('the page keeps its strict content policy and has no inline scripts', () => {
  const main = app.find(f => f.name === 'src/app/main.js').code;
  assert.match(main, /default-src 'none'; script-src 'self'; style-src 'self'/);
  assert.doesNotMatch(main, /unsafe-inline|unsafe-eval/);
  const page = fs.readFileSync(path.join(root, 'ui', 'index.html'), 'utf8');
  assert.doesNotMatch(page, /<script>|\son\w+=|https?:/i);
});

test('Electron is the only package, pinned to one exact version', () => {
  const pkg = require('../package.json');
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(Object.keys(pkg.devDependencies), ['electron']);
  assert.match(pkg.devDependencies.electron, /^\d+\.\d+\.\d+$/);
});

test('the browser engine has no way to reach a network', () => {
  const main = app.find(f => f.name === 'src/app/main.js').code;
  assert.match(main, /host-resolver-rules', 'MAP \* ~NOTFOUND'/);
  assert.match(main, /setWebRTCIPHandlingPolicy\('disable_non_proxied_udp'\)/); // proven: without it a hostile page could send data out
  assert.match(main, /proxyRules: 'http:\/\/127\.0\.0\.1:9'/);
  assert.match(main, /onBeforeRequest\(/);
  assert.match(main, /require-trusted-types-for 'script'; trusted-types 'none'/);
});

test('damaged or planted settings are ignored', t => {
  const { Store } = require('../src/app/store');
  const file = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'declutter-store-')), 'settings.json');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const defaults = { known: [], temp: false, kept: {} };
  for (const bad of ['{"known":[5,null],"temp":"yes","kept":[]}', '{"known":"C:\\\\"}', '[]', 'null', '{', '']) {
    fs.writeFileSync(file, bad);
    assert.deepEqual(new Store(file, defaults).data, defaults, bad);
  }
  fs.writeFileSync(file, '{"known":["D:/x"],"extra":1}');
  assert.deepEqual(new Store(file, defaults).data, { ...defaults, known: ['D:/x'] });
});

test('the installer keeps every lock switched on', () => {
  const { electronFuses: f, asar, publish } = require('../installer/builder.json');
  assert.deepEqual([f.runAsNode, f.enableNodeOptionsEnvironmentVariable, f.enableNodeCliInspectArguments, f.grantFileProtocolExtraPrivileges], [false, false, false, false]);
  assert.ok(f.enableEmbeddedAsarIntegrityValidation && f.onlyLoadAppFromAsar && asar && publish === null);
});

test('every outside step in the build is pinned to an exact version', () => {
  const folder = path.join(root, '.github', 'workflows');
  for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
    const text = fs.readFileSync(path.join(folder, name), 'utf8');
    for (const [, step] of text.matchAll(/uses:\s*(\S+)/g)) assert.match(step, /@[0-9a-f]{40}$/, `${name}: ${step}`);
    assert.doesNotMatch(text, /pull_request_target/);
  }
});
