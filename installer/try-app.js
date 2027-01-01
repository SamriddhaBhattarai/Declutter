'use strict';
// Uses the real app like a person would, with fake files. On Windows it also checks the
// parts that only exist there: the Recycle Bin, the app list, Temp and the folder lock.
const { _electron } = require('playwright-core');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const windows = process.platform === 'win32';
const shots = path.join(root, 'dist', 'screens');
fs.mkdirSync(shots, { recursive: true });
let failed = 0;
const check = (name, good, more = '') => { if (!good) failed++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${more ? `  [${more}]` : ''}`); };

async function main() {
  fs.rmSync(path.join(root, '.demo'), { recursive: true, force: true });
  const app = await _electron.launch({ args: [root, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'declutter-'))}`], executablePath: require(path.join(root, 'node_modules', 'electron')) });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const text = () => page.innerText('body');
  const button = name => page.getByRole('button', { name, exact: true });
  const wait = ms => page.waitForTimeout(ms);
  const shot = name => page.screenshot({ path: path.join(shots, `${name}.png`) });
  // Answer the Windows dialogs, and choose folders, the way a user would.
  const answer = n => app.evaluate(({ dialog }, r) => { dialog.showMessageBox = async () => ({ response: r }); }, n);
  const choose = folder => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, folder);
  const toStart = async () => { await button('Start').click(); if (await button('Choose other folders').count()) await button('Choose other folders').click(); await page.getByText('Where should I look?').waitFor(); };

  await page.getByText('Where should I look?').waitFor();
  await shot('1-start');
  await button('Practise first').click();
  await page.getByText('for you to sort').waitFor({ timeout: 60000 });
  await wait(800);
  await shot('2-found');
  await button('Start sorting').click();
  await wait(500);
  await page.keyboard.press('ArrowLeft');
  await wait(500);
  check('arrow key deletes', /Box \(1\)/.test(await text()));
  await button('Undo').click();
  await wait(400);
  check('undo', /Box \(0\)/.test(await text()));
  await button('Start').click();
  await button('Put all of these in the box').click();
  await wait(500);
  await shot('3-box');
  await answer(1);
  await button('Move to Holding Area').click();
  await page.getByText('in the Holding Area').first().waitFor({ timeout: 60000 });
  await wait(700);
  await shot('4-holding');
  const pc = path.join(root, '.demo', 'practice-1', 'PC');
  check('copies moved, originals stay', !fs.existsSync(path.join(pc, 'Downloads', 'trip - Copy.jpg')) && fs.existsSync(path.join(pc, 'Pictures', 'trip.jpg')));
  await button('Pick all').click();
  await button('Put back').click();
  await page.getByText('The Holding Area is empty').waitFor({ timeout: 60000 });
  check('everything put back', fs.existsSync(path.join(pc, 'Downloads', 'trip - Copy.jpg')));

  // A real folder, on a second drive where there is one.
  const drive = windows && fs.existsSync('D:\\') ? 'D:\\' : os.homedir();
  const mine = path.join(drive, 'Declutter Try');
  fs.rmSync(mine, { recursive: true, force: true });
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, 'essay.txt'), 'same words '.repeat(900));
  fs.writeFileSync(path.join(mine, 'essay - Copy.txt'), 'same words '.repeat(900));
  await toStart();
  await choose(mine);
  await button('Add a folder').click();
  await wait(500);
  if (windows) for (const name of ['Temporary files', 'App leftovers']) { await page.getByRole('checkbox', { name: new RegExp(name) }).check(); await wait(300); }
  await shot('5-choose');
  await button('Start looking').click();
  await page.getByText(/for you to sort|tidy up here/).waitFor({ timeout: 180000 });
  await wait(500);
  await shot('6-real-found');
  const found = await text();
  check('real scan finds the copy', /Exact duplicates/.test(found));
  if (windows) check('app leftovers could be checked', !/could not be read/.test(found), (found.match(/App leftovers\n[^\n]*/) || ['none suggested'])[0].replaceAll('\n', ' '));
  await button('Start sorting').click();
  await wait(500);
  check('the copy comes first', /essay - Copy/.test(await page.locator('#card h1').innerText()));
  await button('Delete').click();
  await wait(500);
  await button('Check the box').first().click();
  await button('Move to Holding Area').click();
  await page.getByText('1 item in the Holding Area').waitFor({ timeout: 60000 });
  check('real file moved', !fs.existsSync(path.join(mine, 'essay - Copy.txt')) && fs.existsSync(path.join(mine, 'essay.txt')));
  const held = await text();
  await shot('7-real-holding');
  if (windows && drive === 'D:\\') {
    check('Holding Area on the second drive is locked', !/Other people who use this PC/.test(held));
    console.log(require('node:child_process').execFileSync('icacls.exe', [`D:\\Declutter Holding Area (${os.userInfo().username})`], { encoding: 'utf8' }).trim());
  }
  if (windows) {
    await button('Pick all').click();
    await button('Send to Recycle Bin').click();
    await wait(4000);
    check('real Recycle Bin', /The Holding Area is empty/.test(await text()), await page.locator('#toast').innerText());
    await button('Apps').click();
    await page.getByText('Your installed apps').waitFor({ timeout: 60000 });
    const count = await page.locator('.apps tbody tr').count();
    check('installed apps are listed', count > 3, `${count} apps`);
    await shot('8-apps');
  }
  // Organise: a real loose file on the real Desktop, moved and put back.
  if (windows) {
    const desktop = await app.evaluate(({ app: a }) => a.getPath('desktop'));
    const documents = await app.evaluate(({ app: a }) => a.getPath('documents'));
    fs.mkdirSync(desktop, { recursive: true });
    fs.writeFileSync(path.join(desktop, 'declutter try.pdf'), 'pretend');
    await button('Organise').click();
    await page.getByText('Put things in their place').waitFor({ timeout: 60000 });
    await wait(800);
    await shot('9-organise');
    check('Organise finds the loose file', /declutter try\.pdf/.test(await text()));
    await button('Move them').click();
    await page.getByRole('button', { name: /Put back/ }).first().waitFor({ timeout: 60000 });
    check('real file tidied', fs.existsSync(path.join(documents, 'PDFs', 'declutter try.pdf')) && !fs.existsSync(path.join(desktop, 'declutter try.pdf')));
    await page.getByRole('button', { name: /Put back/ }).first().click();
    await wait(2500);
    check('real file put back', fs.existsSync(path.join(desktop, 'declutter try.pdf')));
    await page.getByRole('button', { name: /Look around/ }).click();
    await page.getByText('All places').waitFor({ timeout: 60000 });
    await wait(800);
    await shot('10-look');
    check('Look around lists the real folders', /Documents/.test(await text()) && /Downloads/.test(await text()));
    fs.rmSync(path.join(desktop, 'declutter try.pdf'), { force: true });
  }
  // Update notes: off at first, then really ask GitHub.
  await button('Start').click();
  if (await button('Choose other folders').count()) await button('Choose other folders').click();
  check('asks before going online', await page.getByText('Want to know about new versions?').isVisible());
  await shot('11-updates');
  await button('Yes, tell me').click();
  let said = '';
  for (let i = 0; i < 24 && !/version|reach GitHub/.test(said); i++) { await wait(500); said = await page.locator('#toast').textContent(); }
  check('GitHub answers the update question', /newest version|ready to download/.test(said), said);
  check('no errors in the page', errors.length === 0, errors[0] || '');
  await app.close();
  fs.rmSync(mine, { recursive: true, force: true });
}

main().catch(error => { failed++; console.log('FAIL', error.message); }).finally(() => { console.log(failed ? `${failed} FAILED` : 'ALL GOOD'); process.exit(failed ? 1 : 0); });
