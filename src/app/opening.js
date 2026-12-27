'use strict';
// OPENING: decides which files may be opened from Declutter so the user can look inside.
// Opening a program RUNS it, so only types on these lists are ever opened. Anything
// unknown is refused, never guessed.

const path = require('node:path');

// Shown by a viewer or player. These cannot run commands by design.
const VIEW = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.heic', '.tif', '.tiff',
  '.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v', '.mp3', '.wav', '.m4a', '.flac', '.ogg', '.aac', '.wma', '.txt', '.pdf']);
// Useful to look into, but can carry macros, formulas or programs. The user is warned first.
const CAREFUL = new Set(['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.rtf', '.csv', '.md', '.zip', '.rar', '.7z', '.tar', '.gz']);
// Windows treats a folder named like "Name.{1234-...}" as a special command, not a folder.
const SPECIAL_FOLDER = /\.\{[0-9a-f-]{30,}\}?$/i;
const HIDDEN_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

// 'view', 'careful', 'folder' or 'no'
function howToOpen(filePath, { isFolder = false } = {}) {
  const name = path.basename(filePath);
  if (HIDDEN_CHARACTERS.test(name) || /[. ]$/.test(name)) return 'no';
  if (isFolder) return SPECIAL_FOLDER.test(name) ? 'no' : 'folder';
  const extension = path.extname(name).toLowerCase();
  if (VIEW.has(extension)) return 'view';
  return CAREFUL.has(extension) ? 'careful' : 'no';
}

module.exports = { howToOpen };
