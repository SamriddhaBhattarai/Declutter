'use strict';
// Runs in its own process, away from the window. Two copies are started: one only
// scans, the other holds the safety engine. If a scan crashes, no move is affected.

const { scan } = require('../scanner/scanner');
const { scanTemp, scanLeftovers } = require('../scanner/extras');
const { explainAll } = require('../scanner/about');
const { planTidy } = require('../scanner/tidy-plan');
const { lookIn, measure } = require('../scanner/look');
const { listInstalledApps, listAppDetails } = require('./installed-apps');
const { createEngine, explain } = require('../engine');

const role = process.argv[2];
const port = process.parentPort;
const waiting = new Map(); // questions we asked the main process
let nextQuestion = 0;
let engine = null;
let lastSent = 0;

// At most ~10 progress messages a second. More would only slow things down.
function progress(p) {
  if (Date.now() - lastSent < 100) return;
  lastSent = Date.now();
  port.postMessage({ progress: p });
}

const askUser = details => new Promise((resolve, reject) => {
  const question = ++nextQuestion;
  waiting.set(question, { resolve, reject });
  port.postMessage({ question, details });
});

const askTidy = details => askUser({ tidy: details });

const jobs = role === 'scan' ? {
  apps: () => listAppDetails(),
  plan: input => planTidy(input),
  look: input => lookIn({ ...input, onProgress: progress }),
  async measure(folders) {
    const sizes = [];
    for (const folder of folders) sizes.push(await measure(folder, files => progress({ stage: 'Adding up folders', files })));
    return sizes;
  },
  async scan({ main, temp, leftovers, appNames }) {
    const result = main.folders.length ? await scan({ ...main, onProgress: progress })
      : { suggestions: [], skipped: [], filesChecked: 0, remembered: main.remembered };
    let leftoversUnavailable = false;
    if (temp) {
      progress({ stage: 'Looking for temporary files' });
      result.suggestions.push(...await scanTemp(temp));
    }
    if (leftovers) {
      progress({ stage: 'Looking for app leftovers' });
      const found = await scanLeftovers({ ...leftovers, installedNames: leftovers.installedNames ?? await listInstalledApps() });
      result.suggestions.push(...found.suggestions);
      leftoversUnavailable = found.unavailable;
    }
    progress({ stage: 'Finding out what these files are' });
    await explainAll(result.suggestions, async () => appNames ?? (await listAppDetails())?.map(a => a.name) ?? null);
    return { ...result, leftoversUnavailable };
  }
} : {
  async open(options) {
    engine = null;
    engine = await createEngine({ ...options, askUser, askTidy, onProgress: progress });
  },
  requestMove: requests => engine.requestMove(requests),
  listHeld: () => (engine ? engine.listHeld() : { held: [], problems: [] }),
  restore: id => engine.restore(id),
  requestTidy: requests => engine.requestTidy(requests),
  listTidies: () => engine.listTidies(),
  undoTidy: batch => engine.undoTidy(batch),
  makeFolder: ({ parent, name }) => engine.makeFolder(parent, name)
};

port.on('message', async ({ data }) => {
  if (data.answerTo) {
    waiting.get(data.answerTo)?.resolve(data.answer);
    waiting.delete(data.answerTo);
    return;
  }
  try {
    port.postMessage({ id: data.id, result: await jobs[data.job](data.input) });
  } catch (error) {
    port.postMessage({ id: data.id, error: error.code ? explain('', error).why : error.message || 'Something went wrong' });
  }
});
