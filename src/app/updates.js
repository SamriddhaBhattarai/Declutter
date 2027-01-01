'use strict';
// UPDATES: the only code in Declutter that goes online, and only if the user said yes.
// It asks one fixed GitHub address which version is newest. GitHub answers with a
// forwarding address that ends in the version number, and that is all we read: no page,
// no file, nothing to run. Nothing about the user is sent, and nothing installs by itself.

const https = require('node:https');

const PAGE = 'https://github.com/SamriddhaBhattarai/Declutter/releases/latest';
const ANSWER = /^https:\/\/github\.com\/SamriddhaBhattarai\/Declutter\/releases(?:\/tag\/v(\d{1,4}\.\d{1,4}\.\d{1,4}))?$/i;

// Returns the version, '' when nothing is published yet, or null for an unexpected answer.
function versionIn(status, location) {
  const match = status === 302 && typeof location === 'string' && location.length < 200 && location.match(ANSWER);
  return match ? match[1] || '' : null;
}
function isNewer(version, than) {
  const [a, b] = [version, than].map(v => String(v).split('.').map(Number));
  const i = a.findIndex((n, k) => n !== b[k]);
  return /^\d+\.\d+\.\d+$/.test(version) && i >= 0 && a[i] > b[i];
}

function newestVersion(request = https.request) {
  return new Promise((resolve, reject) => {
    // One limit for everything, including finding and reaching GitHub.
    const call = request(PAGE, { method: 'HEAD', agent: false, signal: AbortSignal.timeout(8000), rejectUnauthorized: true, headers: { 'user-agent': 'Declutter' } }, answer => {
      answer.destroy(); // the first lines are enough, so the rest is never read
      const version = versionIn(answer.statusCode, answer.headers.location);
      if (version === null) reject(new Error('Unexpected answer')); else resolve(version);
    });
    call.on('error', reject);
    call.end();
  });
}

module.exports = { PAGE, newestVersion, versionIn, isNewer };
