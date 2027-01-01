'use strict';
// Remembers choices between runs: folders, and files the user already decided to keep.

const fs = require('node:fs');
const path = require('node:path');

class Store {
  constructor(file, defaults) {
    this.file = file;
    this.data = { ...defaults };
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      // Accept only known settings of the expected type, in case the file was damaged.
      for (const key of Object.keys(defaults)) {
        const same = Array.isArray(defaults[key]) ? Array.isArray(saved[key]) && saved[key].every(v => typeof v === 'string')
          : saved[key] !== null && !Array.isArray(saved[key]) && typeof saved[key] === typeof defaults[key];
        if (same) this.data[key] = saved[key];
      }
    } catch { /* first run, or unreadable: start with defaults */ }
  }

  // Write a new file, then swap it in, so a power cut can never leave half a file.
  save() {
    clearTimeout(this.timer);
    this.timer = null;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.new`, JSON.stringify(this.data));
    fs.renameSync(`${this.file}.new`, this.file);
  }

  // Antivirus tools sometimes hold a file for a moment. Losing a preference is not worth
  // a crash, so try again shortly instead.
  saveSoon(wait = 800) {
    this.timer ??= setTimeout(() => { try { this.save(); } catch { this.saveSoon(5000); } }, wait);
  }
  flush() { if (this.timer) try { this.save(); } catch { /* closing: keep the previous settings */ } }
}

module.exports = { Store };
