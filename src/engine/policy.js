'use strict';
// POLICY: decides which paths Declutter must never touch.
// It only answers "is this blocked, and why?". It never changes a file.
// When a rule is unsure, it blocks: a missed cleanup is cheap, a lost file is not.

const fs = require('node:fs');
const nodePath = require('node:path');

const SYSTEM_FOLDERS = new Set([
  'windows', 'windows.old', 'program files', 'program files (x86)', 'programdata',
  'system32', 'winsxs', 'recovery', 'boot', 'perflogs', '$recycle.bin',
  'system volume information', 'appdata'
]);

// Matches "OneDrive", "OneDrive - School", "Dropbox (Work)", "My Drive" and so on.
const CLOUD_FOLDER = /^(onedrive|dropbox|google ?drive|my drive|icloud ?drive|iclouddrive|mega|box sync|nextcloud)($|[\s\-_(])/i;

// Password databases, keys, certificates, mailboxes and crypto wallets.
const SENSITIVE_EXTENSIONS = new Set([
  '.kdbx', '.kdb', '.1pif', '.pfx', '.p12', '.pem', '.key', '.ppk', '.gpg', '.asc',
  '.jks', '.keystore', '.wallet', '.pst', '.ost'
]);

// Letters must not continue on either side, so "taxi" does not match "tax".
const SENSITIVE_NAME = /(?<!\p{L})(passports?|citizenship|nagarikta|lalpurja|licen[cs]es?|visas?|tax|taxes|pan ?card|national ?id|id ?card|birth|marriage|certificates?|transcripts?|marksheets?|contracts?|agreements?|deeds?|insurance|invoices?|bank|medical|prescriptions?|passwords?|wallet|seed ?phrase|recovery ?codes?|backup ?codes?)(?!\p{L})/iu;

// A folder that holds one of these is a code project: its files depend on each other.
const PROJECT_MARKERS = [
  '.git', '.hg', '.svn', 'package.json', 'pyproject.toml', 'requirements.txt',
  'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'CMakeLists.txt', 'ProjectSettings'
];

// App-data folders that many programs share, or that hold passwords, wallets, messages
// or game saves. These are never treated as "left over", whatever else we find.
const KEEP_APP_FOLDERS = new Set([
  'microsoft', 'windows', 'packages', 'temp', 'programs', 'comms', 'publishers', 'virtualstore', 'crashdumps',
  'connecteddevicesplatform', 'd3dscache', 'package cache', 'placeholdertilelogofolder', 'peerdistrepub', 'identities',
  'application data', 'history', 'temporary internet files', 'nvidia', 'nvidia corporation', 'amd', 'intel', 'realtek',
  'npm', 'npm-cache', 'pip', 'python', 'nuget', 'yarn', 'pnpm', 'gnupg', 'ssh', 'electron', 'declutter',
  'google', 'mozilla', 'thunderbird', 'bravesoftware', 'opera software', 'vivaldi',
  'signal', 'whatsapp', 'telegram desktop', 'discord', 'skype', 'zoom',
  'keepass', '1password', 'bitwarden', 'lastpass', 'authy desktop', 'bitcoin', 'ethereum', 'electrum', 'exodus',
  'monero', 'ledger live', 'atomic', 'onedrive', 'dropbox', 'saved games', '.minecraft', 'my games'
]);

function createPolicy(options = {}) {
  const {
    path = nodePath,
    env = process.env,
    protectedRoots = [],
    userProtected = [], // folders the user asked Declutter to leave alone
    openLocations = [], // system places the user agreed to include, such as their Temp folder
    personalNames = false, // true only for moves the user picks by hand: nothing leaves their folders
    exists = fs.existsSync,
    projectSearchStop = null // tests and the demo use this; the real app leaves it null
  } = options;

  const isWindows = path.sep === '\\';
  const comparable = p => {
    const resolved = path.resolve(p);
    return isWindows ? resolved.toLowerCase() : resolved;
  };

  // Compare whole folder names. A plain startsWith("C:\\Users\\Sam") would also
  // match "C:\\Users\\Samantha".
  function isInside(child, parent) {
    const relative = path.relative(comparable(parent), comparable(child));
    return relative === '' ||
      (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  }

  const systemRoots = [env.SystemRoot, env.WINDIR, env.ProgramFiles, env['ProgramFiles(x86)'],
    env.ProgramData, env.APPDATA, env.LOCALAPPDATA].filter(Boolean);
  const cloudRoots = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter(Boolean);

  function insideProject(filePath) {
    const stop = projectSearchStop ? comparable(projectSearchStop) : null;
    let folder = path.dirname(filePath);
    while (true) {
      if (stop && comparable(folder) === stop) return false;
      if (PROJECT_MARKERS.some(marker => exists(path.join(folder, marker)))) return true;
      const parent = path.dirname(folder);
      if (parent === folder) return false;
      folder = parent;
    }
  }

  // Returns null when allowed, or a sentence explaining why it is blocked.
  function whyBlocked(filePath) {
    if (typeof filePath !== 'string' || filePath === '') return 'Not a valid path';
    if (/[\u0000-\u001f]/.test(filePath)) return 'Path contains hidden control characters';
    if (isWindows && /^[\\/]{2}/.test(filePath)) return 'Network and device paths are not supported';
    if (!path.isAbsolute(filePath)) return 'Path must be complete, not relative';
    if (isWindows && !/^[a-z]:[\\/]/i.test(filePath)) return 'Path must start with a drive letter';

    const root = path.parse(filePath).root;
    const segments = filePath.slice(root.length).split(isWindows ? /[\\/]+/ : /\/+/).filter(Boolean);
    if (segments.length === 0) return 'A whole drive cannot be selected';
    if (segments.includes('..')) return 'Path must not contain ".."';
    if (isWindows && segments.some(s => s.includes(':'))) return 'Hidden data streams are not supported';
    // Windows silently drops trailing dots and spaces, so "Windows." means "Windows".
    if (isWindows && segments.some(s => /[. ]$/.test(s))) return 'Path has an unsafe ending';

    if (userProtected.some(r => isInside(filePath, r))) return 'You asked me to leave this alone';
    const opened = openLocations.some(r => isInside(filePath, r) && comparable(filePath) !== comparable(r));
    if (!opened && segments.some(s => SYSTEM_FOLDERS.has(s.toLowerCase()))) return 'Windows or app data location';
    if (!opened && systemRoots.some(r => isInside(filePath, r))) return 'Windows or app data location';
    if (protectedRoots.some(r => isInside(filePath, r))) return 'Location reserved by Declutter';
    if (segments.some(s => CLOUD_FOLDER.test(s)) || cloudRoots.some(r => isInside(filePath, r))) {
      return 'Cloud-synced folder: removing it here could remove it from every device';
    }

    const name = segments[segments.length - 1];
    if (SENSITIVE_EXTENSIONS.has(path.extname(name).toLowerCase())) return 'Looks like a key, password or mail file';
    // Treat _ - and . as spaces so "my_passport-scan.jpg" is recognised.
    // Folder names count too, so "Tax\2019\scan1.pdf" is protected.
    if (!personalNames && segments.some(s => SENSITIVE_NAME.test(s.replace(/[_\-.]+/g, ' ')))) return 'Name suggests an important personal document';
    if (insideProject(filePath)) return 'Part of a code project';
    return null;
  }

  // Whole app-data folders follow a separate, stricter rule.
  function whyFolderBlocked(folderPath, parents) {
    if (typeof folderPath !== 'string' || !path.isAbsolute(folderPath)) return 'Not a valid path';
    if (!parents.some(p => comparable(p) === comparable(path.dirname(folderPath)))) return 'Only app-data folders can be moved whole';
    const name = path.basename(folderPath);
    if (userProtected.some(r => isInside(folderPath, r) || isInside(r, folderPath))) return 'You asked me to leave this alone';
    if (KEEP_APP_FOLDERS.has(name.toLowerCase())) return 'Shared or important app data';
    if (CLOUD_FOLDER.test(name)) return 'Cloud-synced folder: removing it here could remove it from every device';
    if (SENSITIVE_NAME.test(name.replace(/[_\-.]+/g, ' '))) return 'Name suggests an important personal document';
    if (protectedRoots.some(r => isInside(folderPath, r) || isInside(r, folderPath))) return 'Location reserved by Declutter';
    return null;
  }

  return { whyBlocked, whyFolderBlocked, isInside };
}

module.exports = { createPolicy, PROJECT_MARKERS };
