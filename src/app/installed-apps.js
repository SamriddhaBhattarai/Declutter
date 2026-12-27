'use strict';
// Lists installed apps, so leftovers of REMOVED apps can be told apart.
// It runs one fixed Windows tool (reg.exe) with fixed arguments and only reads.
// No text from the user or from file names ever becomes part of a command.

const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const path = require('node:path');

const UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const KEYS = [`HKLM\\${UNINSTALL}`, 'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', `HKCU\\${UNINSTALL}`];

function parseRegistry(text) {
  const names = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) { names.push(line.split('\\').pop().trim()); continue; }
    const match = line.match(/^\s+(DisplayName|Publisher|InstallLocation)\s+REG_\w+\s+(.+)$/);
    if (!match) continue;
    names.push(match[1] === 'InstallLocation' ? path.win32.basename(match[2].trim().replace(/[\\"]+$/, '')) : match[2].trim());
  }
  return names.filter(Boolean);
}

// The same registry text, as a list people can read. Windows' own parts are left out.
function parseApps(text) {
  const apps = [];
  for (const block of text.split(/\r?\n(?=HKEY_)/)) {
    const value = {};
    for (const line of block.split(/\r?\n/)) {
      const match = line.match(/^\s+(\w+)\s+REG_\w+\s+(.+)$/);
      if (match) value[match[1]] = match[2].trim();
    }
    if (!value.DisplayName || value.SystemComponent === '0x1' || value.ParentKeyName) continue;
    const day = (value.InstallDate || '').match(/^(\d{4})(\d\d)(\d\d)$/);
    apps.push({
      name: value.DisplayName, publisher: value.Publisher || '', version: value.DisplayVersion || '',
      size: (Number(value.EstimatedSize) || 0) * 1024, installed: day ? `${day[1]}-${day[2]}-${day[3]}` : ''
    });
  }
  return apps;
}

async function listAppDetails(env = process.env) {
  if (process.platform !== 'win32' || !env.SystemRoot) return null;
  const regExe = path.join(env.SystemRoot, 'System32', 'reg.exe');
  const texts = (await Promise.all(KEYS.map(key => readKey(regExe, key)))).filter(Boolean);
  const unique = new Map(texts.flatMap(parseApps).map(a => [`${a.name}|${a.version}`, a]));
  return [...unique.values()].sort((a, b) => b.size - a.size || (a.name < b.name ? -1 : 1));
}

function readKey(regExe, key) {
  return new Promise(resolve => {
    execFile(regExe, ['query', key, '/s'], { windowsHide: true, timeout: 20000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => resolve(error ? null : stdout));
  });
}

const namesIn = async (folder, recursive = false) => (await fsp.readdir(folder, { recursive }).catch(() => []))
  .map(n => path.parse(n).name);

// Returns null when the list cannot be trusted. Then no leftovers are suggested.
async function listInstalledApps(env = process.env) {
  if (process.platform !== 'win32' || !env.SystemRoot) return null;
  const regExe = path.join(env.SystemRoot, 'System32', 'reg.exe');
  const [machine, machine32, user] = await Promise.all(KEYS.map(key => readKey(regExe, key)));
  if (!machine) return null;
  const names = [machine, machine32, user].filter(Boolean).flatMap(parseRegistry);
  // Portable apps and some games are missing from the registry but still have a folder or a shortcut.
  const folders = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')];
  const menus = [env.ProgramData, env.APPDATA].filter(Boolean).map(p => path.join(p, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  for (const folder of folders.filter(Boolean)) names.push(...await namesIn(folder));
  for (const menu of menus) names.push(...await namesIn(menu, true));
  return [...new Set(names)];
}

module.exports = { listInstalledApps, listAppDetails, parseRegistry, parseApps };
