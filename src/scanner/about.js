'use strict';
// ABOUT: explains a suggested file in plain words, so nobody has to guess.
//   what  - what kind of file this is
//   clues - what this exact file says about itself, and where it came from
//   why   - why it is being shown
//   lose  - what happens if it is deleted
// It only reads, and only small parts of a file. It never runs or unpacks anything to disk.

const { createReadStream } = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// ---------------------------------------------------------------- what kind of file

const WHAT = {
  '.exe': 'A Windows program. Opening it runs it.',
  '.msi': 'A Windows installer package. Opening it installs an app.',
  '.msix': 'A Windows app package. Opening it installs an app.',
  '.zip': 'A zip file: several files packed into one.',
  '.rar': 'A RAR file: several files packed into one, like a zip.',
  '.7z': 'A 7-Zip file: several files packed into one, like a zip.',
  '.tar': 'A tar file: several files packed into one, often from Linux or coding tools.',
  '.gz': 'A file squeezed to take less space, often from Linux, coding or data tools.',
  '.iso': 'A copy of a whole disc, often used to install Windows, Linux or a game.',
  '.csv': 'A table of data that opens in Excel, like a spreadsheet.',
  '.json': 'Data that programs and websites use.',
  '.sql': 'A database backup.',
  '.pdf': 'A PDF document.', '.txt': 'A plain text file.', '.md': 'A text file, often notes for a coding project.', '.rtf': 'A text document.',
  '.doc': 'A Word document.', '.docx': 'A Word document.', '.xls': 'An Excel spreadsheet.', '.xlsx': 'An Excel spreadsheet.',
  '.ppt': 'A PowerPoint presentation.', '.pptx': 'A PowerPoint presentation.'
};
Object.assign(WHAT, { '.msixbundle': WHAT['.msix'], '.appx': WHAT['.msix'], '.appxbundle': WHAT['.msix'], '.tgz': 'A tar file, squeezed: several files packed into one, often from Linux or coding tools.' });
const WHAT_KIND = { Photo: 'A picture.', Video: 'A video.', Audio: 'A sound recording or music.' };

function whatIs(item) {
  if (item.type === 'temp') return 'Working files that programs made for themselves.';
  if (item.type === 'leftover') return 'A folder where an app kept its own settings and data.';
  if (item.type === 'screenshot') return 'A picture of your screen.';
  const name = path.parse(item.path);
  const extension = name.ext.toLowerCase();
  if (item.type === 'installer' && extension === '.exe') return 'An installer: a program whose only job is to put an app on your PC.';
  if (extension === '.gz') {
    const inner = path.extname(name.name).toLowerCase();
    if (inner === '.tar') return WHAT['.tgz'];
    if (inner === '.csv') return 'A table of data, like a spreadsheet, squeezed to take less space. Often used for data or coding work.';
    if (WHAT[inner]) return `${WHAT[inner].slice(0, -1)}, squeezed to take less space.`;
  }
  return WHAT[extension] || WHAT_KIND[item.kind] || 'A file.';
}

// ---------------------------------------------------------------- what this file says

const tidy = text => String(text).replace(/\s+/g, ' ').trim().slice(0, 80);

// Reads one piece of a file. A read stream cannot write, which is why it is used here.
async function piece(filePath, from, length) {
  const parts = [];
  if (length > 0) for await (const part of createReadStream(filePath, { start: from, end: from + length - 1 })) parts.push(part);
  return Buffer.concat(parts);
}
const withFile = (filePath, work) => work((from, length) => piece(filePath, from, length));

// Programs carry a small "version" record with their name and maker. We find it through
// the file's own table of contents. Every position is checked: a broken or hostile file
// only makes this give up.
function programDetails(filePath) {
  return withFile(filePath, async read => {
    const dos = await read(0, 64);
    if (dos.toString('latin1', 0, 2) !== 'MZ') return null;
    const start = dos.readUInt32LE(60);
    const head = await read(start, 4096);
    if (head.toString('latin1', 0, 4) !== 'PE\0\0') return null;
    const sections = head.readUInt16LE(6), optionalSize = head.readUInt16LE(20), wide = head.readUInt16LE(24) === 0x20b;
    const resources = head.readUInt32LE(24 + (wide ? 112 : 96) + 16);
    let base = null;
    for (let i = 0; i < Math.min(sections, 40); i++) {
      const at = 24 + optionalSize + i * 40;
      const address = head.readUInt32LE(at + 12), size = head.readUInt32LE(at + 16), raw = head.readUInt32LE(at + 20);
      if (resources >= address && resources < address + size) base = { shift: raw - address, raw: raw + resources - address };
    }
    if (!base || !resources) return null;
    // Three levels: kind of resource (16 = version), name, language.
    let offset = 0;
    for (let level = 0; level < 3; level++) {
      const top = await read(base.raw + offset, 16);
      const count = Math.min(top.readUInt16LE(12) + top.readUInt16LE(14), 500);
      const list = await read(base.raw + offset + 16, count * 8);
      let next = null;
      for (let i = 0; i < count && next === null; i++) if (level > 0 || list.readUInt32LE(i * 8) === 16) next = list.readUInt32LE(i * 8 + 4);
      if (next === null || (level < 2) !== (next >= 0x80000000)) return null;
      offset = next % 0x80000000;
    }
    const entry = await read(base.raw + offset, 8);
    const record = await read(entry.readUInt32LE(0) + base.shift, Math.min(entry.readUInt32LE(4), 64 * 1024));
    const value = key => {
      const at = record.indexOf(Buffer.from(`${key}\0`, 'utf16le'));
      if (at < 6 || record.readUInt16LE(at - 4) === 0) return ''; // the length just before the key says "empty"
      let from = at + (key.length + 1) * 2;
      while (from + 1 < record.length && record.readUInt16LE(from) === 0) from += 2;
      let to = from;
      while (to + 1 < record.length && record.readUInt16LE(to) !== 0) to += 2;
      return tidy(record.toString('utf16le', from, to));
    };
    return { product: value('ProductName'), description: value('FileDescription'), maker: value('CompanyName') };
  });
}

// Windows marks downloads with a small hidden note saying which website they came from.
// Only the website's name is used: full links can contain private codes.
function websiteFrom(note) {
  for (const key of ['ReferrerUrl', 'HostUrl']) {
    const link = note.match(new RegExp(`^${key}=(.+)$`, 'm'))?.[1];
    try {
      const url = new URL(link.trim());
      if (/^https?:$/.test(url.protocol) && url.hostname) return url.hostname.replace(/^www\./, '').slice(0, 80);
    } catch { /* no usable link */ }
  }
  return '';
}
const downloadNote = filePath => withFile(`${filePath}:Zone.Identifier`, async read => websiteFrom((await read(0, 4096)).toString('utf8')));

// The first line of a table names its columns, which often shows what the data is about.
function columnsIn(text) {
  const end = text.search(/\r?\n/);
  if (end < 1) return [];
  const cells = text.slice(0, end).replace(/^\ufeff/, '').split(/[,;\t]/).map(c => tidy(c.replace(/^"|"$/g, '')));
  // Without a real header the first line is somebody's data, so it is not shown.
  const isHeader = cells.length > 1 && cells.every(c => /^\p{L}[\p{L}\p{N} _.()\-/%]{0,39}$/u.test(c)) && new Set(cells).size === cells.length;
  return isHeader ? cells : [];
}
function tableColumns(filePath, squeezed) {
  return withFile(filePath, async read => {
    const start = await read(0, 16 * 1024);
    // Unpacks only this first piece, in memory, with a limit, so a "zip bomb" cannot hurt.
    const text = squeezed ? zlib.gunzipSync(start, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: 4 * 1024 * 1024 }) : start;
    return columnsIn(text.toString('utf8', 0, 16 * 1024));
  });
}

// ---------------------------------------------------------------- is that app installed?

const EMPTY_WORDS = new Set(['setup', 'installer', 'install', 'installation', 'installing', 'package', 'user', 'system', 'win', 'windows', 'win32', 'win64', 'x64', 'x86',
  'amd64', 'arm64', 'bit', 'web', 'online', 'offline', 'full', 'latest', 'stable', 'release', 'version', 'edition', 'for', 'the', 'and', 'of', 'inc', 'app', 'application',
  'update', 'updater', 'launcher', 'bootstrapper', 'software', 'desktop', 'client', 'free', 'self', 'extracting', 'archive', 'cabinet', 'copy', 'new', 'final']);
// A maker's name alone says nothing about which of its apps this is.
const MAKERS = new Set(['microsoft', 'google', 'adobe', 'apple', 'nvidia', 'intel', 'amd', 'oracle', 'autodesk', 'hp', 'dell', 'lenovo', 'asus', 'acer', 'samsung', 'logitech', 'jetbrains', 'corporation']);
const wordsIn = text => String(text).replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u)
  .filter(w => w && !EMPTY_WORDS.has(w) && !/^v?\d+$/.test(w));

// Strict on purpose: EVERY word must match, because this is shown as a reason to delete.
function installedMatch(names, installed) {
  for (const name of names) {
    const own = wordsIn(name);
    if (!own.some(w => w.length >= 3 && !MAKERS.has(w))) continue;
    const found = installed.filter(app => { const theirs = new Set(wordsIn(app)); return own.every(w => theirs.has(w)); });
    if (found.length) return found.sort((a, b) => a.length - b.length)[0];
  }
  return null;
}

// ---------------------------------------------------------------- putting it together

function explainFile(item, facts = {}, installed = null) {
  const { program, website, columns = [] } = facts;
  const extension = path.extname(item.path).toLowerCase();
  const clues = [];
  const called = program && (program.product || program.description);
  // A file can claim any name, so this never says more than what it calls itself.
  if (called) clues.push(`It calls itself "${called}"${program.maker ? `, made by ${program.maker}` : ''}.`);
  else if (program?.maker) clues.push(`It says it was made by ${program.maker}.`);
  if (columns.length) clues.push(`Its columns are: ${columns.slice(0, 5).join(', ')}${columns.length > 5 ? ` and ${columns.length - 5} more` : ''}.`);
  if (website) clues.push(`You downloaded it from ${website}.`);

  const say = (why, lose) => ({ what: whatIs(item), clues, why, lose });
  const again = website ? `You may be able to download it again from ${website}.` : 'Keep it if you could not get it again.';
  switch (item.type) {
    case 'duplicate': return say('You have the exact same file twice, so this copy only takes up space.', 'Nothing is lost. The other copy stays.');
    case 'temp': return say('Programs normally clean these up. These were left behind and have not changed for over a week.', 'Nothing you made is in here.');
    case 'installer': {
      const match = installed && installedMatch([program?.product, program?.description, path.parse(item.path).name], installed);
      if (match) return say(`Windows lists "${match}" as installed, so this installer has probably done its job.`, `The installed app keeps working. ${again}`);
      if (installed) return say('An installer is not needed once its app is installed. I could not find this app on your PC, so check whether you still plan to install it.', `No installed app is removed. ${again}`);
      return say('An installer is not needed once its app is installed.', `The installed app keeps working. ${again}`);
    }
    case 'large':
      if (extension === '.gz' || ['.csv', '.json', '.sql'].includes(extension)) return say('It is very big and has not changed for a while. People often keep the data of a finished course or project.', `Work that uses this data would stop working. ${again}`);
      if (item.kind === 'Archive') return say('It is very big and has not changed for a while. If you already unpacked it, you have its files twice.', `Everything inside goes with it. Look inside first. ${again}`);
      return say('It is very big and has not changed for a while, so it frees the most space.', 'If this is your only copy, it is gone once you empty the Recycle Bin.');
    case 'leftover': return say('I found no matching app on your PC, and nothing here has changed for over 90 days. This is a careful guess.', 'If you install that app again, it starts fresh without these settings.');
    case 'screenshot': return say('Most screenshots are only needed for a few days.', 'If this is your only copy, it is gone once you empty the Recycle Bin.');
    default: return say('Only if you do not want it. Nothing is wrong with this photo.', 'If this is your only copy, it is gone once you empty the Recycle Bin.');
  }
}

const READS_PROGRAM = new Set(['.exe']);
async function gather(item, windows = process.platform === 'win32') {
  if (['temp', 'leftover', 'photo', 'screenshot'].includes(item.type)) return {};
  const lower = item.path.toLowerCase();
  const quiet = work => work.catch(() => null); // unreadable: say less, never guess
  const [program, website, columns] = await Promise.all([
    READS_PROGRAM.has(path.extname(lower)) ? quiet(programDetails(item.path)) : null,
    windows ? quiet(downloadNote(item.path)) : null,
    /\.csv(\.gz)?$/.test(lower) ? quiet(tableColumns(item.path, lower.endsWith('.gz'))) : null
  ]);
  return { program, website: website || '', columns: columns || [] };
}

// Adds an explanation to every suggestion, a few files at a time.
async function explainAll(suggestions, listInstalled) {
  const installed = suggestions.some(s => s.type === 'installer') ? await listInstalled() : null;
  for (let i = 0; i < suggestions.length; i += 16) {
    await Promise.all(suggestions.slice(i, i + 16).map(async s => { s.about = explainFile(s, await gather(s), installed); }));
  }
}

module.exports = { explainAll, explainFile, gather, whatIs, programDetails, websiteFrom, columnsIn, installedMatch };
