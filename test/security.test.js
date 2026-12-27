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
const INTERNET = /['"](node:)?(http|https|http2|net|tls|dgram|dns)['"]|https?:\/\/(?!www\.w3\.org\/2000\/svg')/;
const TEXT_AS_CODE = /\beval\s*\(|new Function|['"](node:)?vm['"]/;
const PROGRAMS = /child_process|worker_threads/;

never([...engine, ...scanner, ...app, ...ui], { 'permanent delete': DELETE, 'internet access': INTERNET, 'running text as code': TEXT_AS_CODE });
never([...engine, ...scanner, ...app.filter(f => f.name !== 'src/app/installed-apps.js'), ...ui], { 'running programs': PROGRAMS });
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

test('the only outside link is the fixed Windows uninstall page', () => {
  assert.deepEqual(app.map(f => f.code).join('').match(/openExternal\([^)]*\)/g), ["openExternal('ms-settings:appsfeatures')"]);
});

test('only one program can be run: the fixed Windows registry reader, without a shell', () => {
  const { code } = app.find(f => f.name === 'src/app/installed-apps.js');
  assert.equal(code.match(/execFile\(/g).length, 1);
  assert.match(code, /'System32', 'reg\.exe'/);
  assert.doesNotMatch(code, /shell:\s*true|\bexec\(|\bspawn\(/);
});

test('files can leave Declutter in exactly one place, through the Recycle Bin', () => {
  assert.equal(app.map(f => f.code).join('').match(/trashItem\(/g).length, 1);
});

test('the page keeps its strict content policy and has no inline scripts', () => {
  const main = app.find(f => f.name === 'src/app/main.js').code;
  assert.match(main, /default-src 'none'; script-src 'self'; style-src 'self'/);
  assert.doesNotMatch(main, /unsafe-inline|unsafe-eval/);
  const page = fs.readFileSync(path.join(root, 'ui', 'index.html'), 'utf8');
  assert.doesNotMatch(page, /<script>|\son\w+=|https?:/);
});

test('Electron is the only package, pinned to one exact version', () => {
  const pkg = require('../package.json');
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(Object.keys(pkg.devDependencies), ['electron']);
  assert.match(pkg.devDependencies.electron, /^\d+\.\d+\.\d+$/);
});
