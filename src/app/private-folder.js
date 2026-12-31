'use strict';
// PRIVATE FOLDER: locks a Holding Area so other accounts on this PC cannot look inside.
//
// Folders in your user profile are already private in Windows. A folder on a second
// drive is not: every account can usually read it. This sets the folder's permissions to
// you, Windows itself and administrators.
//
// It runs two fixed Windows tools with fixed options, and never a shell.

const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const path = require('node:path');

const SYSTEM = '*S-1-5-18', ADMINISTRATORS = '*S-1-5-32-544';
const NOTE = 'About this folder.txt';

const runTool = (tool, args) => new Promise(resolve => {
  execFile(tool, args, { windowsHide: true, timeout: 20000 }, (error, stdout) => resolve({ ok: !error, text: String(stdout) }));
});

// Private means: nothing inherited from the drive, and access for exactly three names.
// Windows may list one name twice (it adds an entry for the folder's owner), so names
// are counted, not lines. Real output looks like "D:\\Folder PC\\sam:(OI)(CI)(F)".
function looksPrivate({ ok, text }, folder) {
  if (!ok || /\(I\)/.test(text)) return false;
  const lines = text.split(/\r?\n/).filter(line => line.includes(':('));
  const names = new Set(lines.map(line => line.replace(folder, '').split(':(')[0].trim().toLowerCase()));
  return names.size === 3;
}

// Returns true when the folder is private, false when it is not.
async function makePrivate(folder, { run = runTool, env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32' || !env.SystemRoot) return false;
  const tool = name => path.win32.join(env.SystemRoot, 'System32', name);
  const icacls = (...args) => run(tool('icacls.exe'), [folder, ...args]);
  if (looksPrivate(await icacls(), folder)) return true;

  // Changing permissions on a folder that already holds files would also change those
  // files, and they should go back exactly as they were. So only an empty one is locked.
  const entries = await fsp.readdir(folder);
  if (entries.some(name => name !== NOTE)) return false;

  const me = (await run(tool('whoami.exe'), ['/user', '/fo', 'csv', '/nh'])).text.match(/S-1-5-21(?:-\d+){4}|S-1-12-1(?:-\d+){4}/)?.[0];
  if (!me) return false;
  // Give access first and take the rest away second, so a failure halfway can never lock you out.
  const access = id => `${id}:(OI)(CI)F`;
  const granted = await icacls('/grant:r', access(`*${me}`), access(SYSTEM), access(ADMINISTRATORS));
  if (granted.ok) {
    await icacls('/inheritance:r');
    try {
      await fsp.writeFile(path.join(folder, NOTE), 'Declutter keeps files here that you chose to delete, so you can put them back.\r\nPlease use the Holding Area screen in Declutter instead of changing this folder.\r\n');
      if (looksPrivate(await icacls(), folder)) return true;
    } catch { /* we cannot write here any more: undo below */ }
  }
  await icacls('/reset');
  return false;
}

module.exports = { makePrivate, looksPrivate };
