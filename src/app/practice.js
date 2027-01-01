'use strict';
// Makes a folder of pretend files, so anyone can try Declutter without risk.

const fs = require('node:fs');
const path = require('node:path');

const PICTURES = path.join(__dirname, '..', '..', 'practice');

function makePractice(base) {
  const existing = fs.existsSync(base) ? fs.readdirSync(base).map(n => Number(n.match(/^practice-(\d+)$/)?.[1] || 0)) : [];
  const root = path.join(base, `practice-${Math.max(0, ...existing) + 1}`);
  const pc = path.join(root, 'PC');
  const write = (name, content, date) => {
    const file = path.join(pc, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    if (date) fs.utimesSync(file, new Date(date), new Date(date));
  };
  // Pictures ignore extra bytes at the end, so each copy can be a "different" photo.
  const photo = (picture, extra, kb = 120) => Buffer.concat([
    fs.readFileSync(path.join(PICTURES, `${picture}.jpg`)), Buffer.alloc(kb * 1024, 0), Buffer.from(String(extra))
  ]);

  const trip = photo('lake', 'trip', 900);
  write('Pictures/trip.jpg', trip, '2026-03-03T10:00');
  write('Downloads/trip - Copy.jpg', trip, '2026-03-03T10:00');
  const sunset = photo('hills', 'sunset', 700);
  write('Pictures/sunset.jpg', sunset, '2026-04-11T18:20');
  write('Downloads/sunset (1).jpg', sunset, '2026-04-11T18:20');
  write('Downloads/history essay.pdf', 'pretend essay '.repeat(9000), '2026-02-02T09:00');
  write('Documents/history essay.pdf', 'pretend essay '.repeat(9000), '2026-02-02T09:00');
  write('Downloads/PhotoEditorSetup.exe', Buffer.alloc(18 * 1024 * 1024, 'not a real program '), '2026-01-09T12:00');
  write('Downloads/lecture recording.mp4', Buffer.alloc(52 * 1024 * 1024, 'pretend video '), '2026-01-20T12:00');
  write('Pictures/Screenshots/Screenshot 2026-02-18.png', photo('shot', 1, 200), '2026-02-18T12:00');
  write('Pictures/Screenshots/Screenshot 2026-07-02.png', photo('shot', 2, 150), '2026-07-02T12:00');
  for (let i = 0; i < 20; i++) {
    write(`Pictures/IMG_${2101 + i}.jpg`, photo(`notes${i % 3 + 1}`, i, 250 + i * 9), `2026-05-14T09:${10 + i}`);
  }
  ['hills', 'lake', 'city'].forEach((p, i) => write(`Pictures/IMG_${2140 + i}.jpg`, photo(p, `v${i}`, 400), `2026-06-20T18:1${i}`));
  // A messy Desktop, for trying Organise.
  write('Desktop/recipe book.pdf', 'pretend recipes '.repeat(4000), '2026-08-12T10:00');
  write('Desktop/shopping list.txt', 'rice, lentils, tea', '2026-09-01T10:00');
  write('Desktop/holiday budget.xlsx', 'pretend numbers '.repeat(900), '2026-07-20T10:00');
  write('Desktop/song idea.m4a', Buffer.alloc(600 * 1024, 3), '2026-06-11T10:00');
  write('Desktop/Screenshot 2026-08-20.png', photo('shot', 9, 90), '2026-08-20T12:00');
  write('Desktop/beach.jpg', photo('lake', 'desk', 300), '2025-12-28T12:00');
  write('Desktop/Browser.lnk', 'pretend shortcut');
  write('Desktop/New folder/old plan.docx', 'pretend plan '.repeat(500), '2026-03-02T10:00');
  write('Documents/letter from 2009.docx', 'old, but never suggested', '2009-01-01T10:00');
  write('Documents/passport scan.jpg', photo('city', 'p'), '2019-01-01T10:00');
  write('OneDrive/holiday.jpg', photo('lake', 'cloud'), '2020-01-01T10:00');
  write('Downloads/Hero Outfits/Models/hero.fbx', 'pretend model');
  write('Downloads/Hero Outfits/Textures/T_Hero_BaseColor.png', photo('city', 't'));
  for (let i = 0; i < 12; i++) write(`AppData/Local/Temp/~install${i}.tmp`, Buffer.alloc((40 + i * 30) * 1024, 1), '2026-06-01T10:00');
  write('AppData/Local/OldPuzzle/cache/level.bin', Buffer.alloc(2 * 1024 * 1024, 2), '2025-06-01T10:00');
  return root;
}

function latestPractice(base) {
  if (!fs.existsSync(base)) return null;
  const numbers = fs.readdirSync(base).map(n => Number(n.match(/^practice-(\d+)$/)?.[1] || 0));
  const last = Math.max(0, ...numbers);
  return last ? path.join(base, `practice-${last}`) : null;
}

module.exports = { makePractice, latestPractice };
