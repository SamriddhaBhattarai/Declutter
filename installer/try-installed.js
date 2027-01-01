'use strict';
// Installs the finished app on Windows, uses it, checks its locks, and uninstalls it.
const { chromium } = require('playwright-core');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dist = path.join(__dirname, '..', 'dist');
let failed = 0;
const check = (name, good, more = '') => { if (!good) failed++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${more ? `  [${more}]` : ''}`); };
const wait = ms => new Promise(done => setTimeout(done, ms));
async function until(test, seconds) { for (let i = 0; i < seconds * 2; i++) { if (await test()) return true; await wait(500); } return false; }

async function main() {
  const setup = path.join(dist, fs.readdirSync(dist).find(n => /^Declutter-Setup-.*\.exe$/.test(n)));
  const place = path.join(process.env.LOCALAPPDATA, 'Programs', 'Declutter Try');
  execFileSync(setup, ['/S', `/D=${place}`], { timeout: 180000, windowsVerbatimArguments: true });
  const exe = path.join(place, 'Declutter.exe');
  check('installs without administrator rights', await until(() => fs.existsSync(exe), 60));

  const child = spawn(exe, ['--remote-debugging-port=9333'], { stdio: 'ignore' });
  let browser = null;
  await until(async () => { browser = await chromium.connectOverCDP('http://127.0.0.1:9333').catch(() => null); return browser; }, 40);
  const page = browser.contexts()[0].pages().find(p => p.url().startsWith('app://'));
  await page.getByText('Where should I look?').waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Practise first', exact: true }).click();
  const works = await page.getByText('for you to sort').waitFor({ timeout: 60000 }).then(() => true, () => false);
  check('installed app opens and scans', works, works ? '' : await page.innerText('#toast'));
  await wait(800);
  await page.screenshot({ path: path.join(dist, 'screens', '9-installed.png') });
  check('page is locked in', await page.evaluate(async () => {
    const web = await fetch('https://example.com').then(() => 'open', () => 'blocked');
    return web === 'blocked' && typeof require === 'undefined' && typeof process === 'undefined';
  }));
  await browser.close();
  execFileSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f']);
  await wait(2000);

  // With this switch an unlocked Electron app would run any script it is given.
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'declutter-'));
  const proof = path.join(own, 'proof.txt');
  const script = path.join(own, 'proof.js');
  fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(proof)}, 'ran')`);
  const abuse = spawn(exe, [script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
  await wait(6000);
  check('the app cannot be misused to run other scripts', !fs.existsSync(proof));
  try { execFileSync('taskkill.exe', ['/pid', String(abuse.pid), '/t', '/f'], { stdio: 'ignore' }); } catch { /* already closed */ }
  await wait(2000);

  const settings = path.join(process.env.APPDATA, 'declutter', 'settings.json');
  const before = fs.existsSync(settings) && fs.readFileSync(settings, 'utf8');
  execFileSync(setup, ['/S', `/D=${place}`], { timeout: 180000, windowsVerbatimArguments: true });
  check('a new version installs over the old one and keeps the settings', await until(() => fs.existsSync(exe), 60) && (fs.existsSync(settings) && fs.readFileSync(settings, 'utf8')) === before);

  const practice = path.join(os.homedir(), 'Declutter Practice Files');
  execFileSync(path.join(place, 'Uninstall Declutter.exe'), ['/S'], { timeout: 180000 });
  check('uninstalls', await until(() => !fs.existsSync(exe), 60));
  check('uninstalling leaves the user\'s files alone', fs.existsSync(path.join(practice, 'practice-1', 'PC', 'Pictures', 'trip.jpg')));
}

main().catch(error => { failed++; console.log('FAIL', error.message); }).finally(() => { console.log(failed ? `${failed} FAILED` : 'ALL GOOD'); process.exit(failed ? 1 : 0); });
