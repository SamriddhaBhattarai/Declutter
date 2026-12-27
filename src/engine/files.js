'use strict';
// FILE HELPERS: read-only questions about files, plus safe writing of our own records.

const fsp = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');

const KINDS = {
  Photo: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.heic', '.tif', '.tiff'],
  Video: ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v'],
  Audio: ['.mp3', '.wav', '.m4a', '.flac', '.ogg', '.aac', '.wma'],
  Document: ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.md', '.csv', '.rtf'],
  Archive: ['.zip', '.rar', '.7z', '.tar', '.gz', '.iso'],
  'Program or installer': ['.exe', '.msi', '.msix', '.appx', '.bat', '.cmd', '.ps1', '.vbs', '.js', '.scr', '.com', '.lnk']
};

function kindOf(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return Object.keys(KINDS).find(kind => KINDS[kind].includes(extension)) || 'Other file';
}

// Some invisible characters reverse text, so "photo\u202Egpj.exe" LOOKS like "photoexe.jpg".
// Replace them with a visible mark before showing a name to anyone.
function safeForDisplay(text) {
  return String(text).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '\ufffd');
}

// A hash is a fingerprint of the content: change one byte and it changes completely.
function sha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(filePath)
      .on('error', reject)
      .on('data', chunk => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

// lstat looks at a link itself; stat would follow it to wherever it points.
// bigint keeps Windows file IDs exact, because normal JS numbers would round them.
async function identify(filePath) {
  const s = await fsp.lstat(filePath, { bigint: true });
  return {
    isRegularFile: s.isFile(),
    device: String(s.dev),
    fileId: String(s.ino),
    links: Number(s.nlink),
    size: Number(s.size),
    modifiedNs: String(s.mtimeNs),
    created: new Date(Number(s.birthtimeMs)).toISOString(),
    modified: new Date(Number(s.mtimeMs)).toISOString()
  };
}

function sameFile(a, b) {
  return a.device === b.device && a.fileId === b.fileId &&
    a.size === b.size && a.modifiedNs === b.modifiedNs;
}

// A fingerprint for a whole folder: every name, size and date inside it.
// If anything is added, removed or edited, the fingerprint changes.
async function describeFolder(folder, limit = 20000) {
  const hash = createHash('sha256');
  const kinds = {};
  let files = 0, size = 0, newest = 0, entries = 0;
  const waiting = [''];
  while (waiting.length) {
    const inside = waiting.pop();
    const list = await fsp.readdir(path.join(folder, inside), { withFileTypes: true });
    list.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of list) {
      if (++entries > limit) throw new Error('Too many files in this folder');
      const relative = path.join(inside, entry.name);
      if (entry.isDirectory()) { hash.update(`d ${relative}\n`); waiting.push(relative); continue; }
      if (!entry.isFile()) throw new Error('This folder contains links');
      const file = await identify(path.join(folder, relative));
      hash.update(`f ${relative} ${file.size} ${file.modifiedNs}\n`);
      files++;
      size += file.size;
      newest = Math.max(newest, Date.parse(file.modified));
      const kind = kindOf(relative);
      kinds[kind] = (kinds[kind] || 0) + 1;
    }
  }
  return { files, size, newest, kinds, print: hash.digest('hex') };
}

// Hashes already make a false match practically impossible. Comparing every byte
// removes even that doubt before we call something an exact duplicate.
async function sameContent(pathA, pathB) {
  const a = await fsp.open(pathA, 'r');
  try {
    const b = await fsp.open(pathB, 'r');
    try {
      const [statA, statB] = await Promise.all([a.stat(), b.stat()]);
      if (statA.size !== statB.size) return false;
      const bufferA = Buffer.alloc(1024 * 1024);
      const bufferB = Buffer.alloc(1024 * 1024);
      let position = 0;
      while (position < statA.size) {
        const wanted = Math.min(bufferA.length, statA.size - position);
        await readFully(a, bufferA, wanted, position);
        await readFully(b, bufferB, wanted, position);
        if (bufferA.compare(bufferB, 0, wanted, 0, wanted) !== 0) return false;
        position += wanted;
      }
      return true;
    } finally { await b.close(); }
  } finally { await a.close(); }
}

async function readFully(handle, buffer, wanted, position) {
  let done = 0;
  while (done < wanted) {
    const { bytesRead } = await handle.read(buffer, done, wanted - done, position + done);
    if (bytesRead === 0) throw new Error('File changed while it was being read');
    done += bytesRead;
  }
}

// sync() asks the disk to really store the data, so it survives a power cut.
// Flag 'wx' = create only; never overwrite. Flag 'a' = add to the end.
async function writeDurably(filePath, text, flag) {
  const handle = await fsp.open(filePath, flag);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally { await handle.close(); }
}

module.exports = { describeFolder, kindOf, safeForDisplay, sha256, identify, sameFile, sameContent, writeDurably };
