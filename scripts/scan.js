'use strict';
// READ-ONLY report:  npm run scan -- "C:\path\to\folder"
const os = require('node:os');
const path = require('node:path');
const { scan } = require('../src/scanner/scanner');
const { safeForDisplay } = require('../src/engine/files');

const TITLES = { duplicate: 'Exact duplicates', installer: 'Old installers', screenshot: 'Old screenshots', photo: 'Photos to review' };

function sizeText(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${bytes.toFixed(i ? 1 : 0)} ${units[i]}`;
}

async function main() {
  const folders = process.argv.slice(2);
  if (folders.length === 0) {
    console.log('Tell me which folder to look at, for example:\n  npm run scan -- "C:\\Users\\YourName\\Downloads"');
    return;
  }
  console.log('Read-only scan. Nothing will be moved or changed.');
  let lastStage = '';
  const { suggestions, skipped, filesChecked } = await scan({
    folders: folders.map(f => path.resolve(f)),
    downloadsFolder: path.join(os.homedir(), 'Downloads'),
    onProgress: p => { if (p.stage !== lastStage) console.log(`${lastStage = p.stage}...`); }
  });

  console.log(`\nFiles checked: ${filesChecked}`);
  for (const [type, title] of Object.entries(TITLES)) {
    const list = suggestions.filter(s => s.type === type).sort((a, b) => b.size - a.size);
    console.log(`\n${title}: ${list.length} (${sizeText(list.reduce((sum, s) => sum + s.size, 0))})`);
    for (const s of list.slice(0, 5)) {
      console.log(`  ${sizeText(s.size).padStart(9)}  ${safeForDisplay(s.path)}`);
      if (s.keepPath) console.log(`${' '.repeat(13)}stays: ${safeForDisplay(s.keepPath)}`);
    }
    if (list.length > 5) console.log(`${' '.repeat(13)}...and ${list.length - 5} more`);
  }
  console.log('\nSkipped for safety:');
  if (skipped.length === 0) console.log('  nothing');
  for (const s of skipped) console.log(`  ${s.count} x ${s.reason}\n      e.g. ${safeForDisplay(s.examples[0])}`);
}

main().catch(error => {
  console.error('Scan failed:', error.message);
  process.exitCode = 1;
});
