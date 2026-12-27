'use strict';
// Try the engine in a terminal. It creates its own fake files in .demo and uses only those.
const fsp = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline/promises');
const { createEngine } = require('../src/engine');

async function main() {
  const base = path.join(__dirname, '..', '.demo', String(Date.now()));
  const files = path.join(base, 'fake-files');
  await fsp.mkdir(files, { recursive: true });
  const make = async (name, text) => {
    const p = path.join(files, name);
    await fsp.writeFile(p, text);
    return p;
  };
  const installer = await make('old-setup.exe', 'not a real program');
  const photo = await make('notes.jpg', 'pretend photo');
  const copy = await make('notes - Copy.jpg', 'pretend photo');
  const passport = await make('passport scan.jpg', 'pretend passport');

  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  const engine = await createEngine({
    allowedRoots: [files],
    holdingRoots: [path.join(base, 'holding-area')],
    logFile: path.join(base, 'log', 'moves.jsonl'),
    policyOptions: { projectSearchStop: base },
    askUser: async details => {
      const approved = [];
      for (const d of details) {
        console.log(`\n  Name:      ${d.name}\n  Folder:    ${d.location}\n  Type:      ${d.kind}`);
        console.log(`  Size:      ${d.size} bytes\n  Modified:  ${new Date(d.modified).toLocaleString()}\n  Reason:    ${d.reason}`);
        if (d.copyThatStays) console.log(`  Stays:     ${d.copyThatStays}`);
        const answer = await terminal.question('  Move to Holding Area? Type yes: ');
        if (answer.trim().toLowerCase() === 'yes') approved.push(d.id);
      }
      return approved;
    }
  });

  const result = await engine.requestMove([
    { path: installer, reason: 'Installer in Downloads' },
    { path: copy, reason: 'Exact duplicate', isDuplicate: true, keepPath: photo },
    { path: passport, reason: 'Trying to trick the engine' }
  ]);
  console.log(`\nMoved: ${result.held.length}   Not approved: ${result.notApproved.length}`);
  for (const s of result.skipped) console.log(`Refused: ${path.basename(s.path)} (${s.why})`);

  if (result.held.length && (await terminal.question('\nRestore everything? Type yes: ')).trim().toLowerCase() === 'yes') {
    for (const h of result.held) console.log('Restored:', (await engine.restore(h.id)).restoredTo);
  }
  terminal.close();
  console.log(`\nLook inside: ${base}`);
}

main().catch(error => {
  console.error('Demo failed:', error.message);
  process.exitCode = 1;
});
