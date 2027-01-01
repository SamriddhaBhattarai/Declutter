'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { newestVersion, versionIn, isNewer } = require('../src/app/updates');

const BASE = 'https://github.com/SamriddhaBhattarai/Declutter/releases';
test('only a version number from the right GitHub page is accepted', () => {
  assert.equal(versionIn(302, `${BASE}/tag/v1.2.3`), '1.2.3');
  assert.equal(versionIn(302, BASE), ''); // nothing published yet
  for (const [status, location] of [[200, `${BASE}/tag/v1.2.3`], [302, undefined], [302, 'https://evil.example/releases/tag/v9.9.9'], [302, `${BASE}/tag/v1.2.3/../../x`], [302, `${BASE}/tag/v1.2.3\n`],
    [302, `http://github.com/SamriddhaBhattarai/Declutter/releases/tag/v1.2.3`], [302, `${BASE}/tag/v<b>1</b>`], [302, 'https://github.com/Other/Declutter/releases/tag/v9.9.9'], [404, null]]) {
    assert.equal(versionIn(status, location), null, String(location));
  }
});
test('versions are compared as numbers', () => {
  assert.ok(isNewer('0.10.0', '0.9.0') && isNewer('1.0.0', '0.99.99') && isNewer('0.9.1', '0.9.0'));
  for (const [a, b] of [['0.9.0', '0.9.0'], ['0.9.0', '0.10.0'], ['', '0.9.0'], ['x', '0.9.0'], ['1.0', '0.9.0']]) assert.ok(!isNewer(a, b), a);
});
const fake = (status, location, error) => (url, options, answer) => {
  const call = Object.assign(new EventEmitter(), { end() { if (error) call.emit('error', error); else answer({ statusCode: status, headers: { location }, destroy() {} }); } });
  fake.seen = { url, options };
  return call;
};
test('the request is fixed, checks who answers, and says nothing about the user', async () => {
  assert.equal(await newestVersion(fake(302, `${BASE}/tag/v2.0.0`)), '2.0.0');
  assert.equal(fake.seen.url, `${BASE}/latest`);
  const { signal, ...options } = fake.seen.options;
  assert.ok(signal instanceof AbortSignal); // it gives up by itself
  assert.deepEqual(options, { method: 'HEAD', agent: false, rejectUnauthorized: true, headers: { 'user-agent': 'Declutter' } });
});
test('no internet or a strange answer is an error, never a version', async () => {
  await assert.rejects(newestVersion(fake(0, null, new Error('offline'))));
  await assert.rejects(newestVersion(fake(302, 'https://evil.example')));
});
