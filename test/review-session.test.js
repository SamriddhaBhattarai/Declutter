'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ReviewSession } = require('../src/engine');

test('the old undo bug: B must leave the queue when B is undone', () => {
  const s = new ReviewSession(['A', 'B']);
  s.decide(['A'], 'delete');
  s.decide(['B'], 'delete');
  s.unqueue('A');
  assert.deepEqual(s.undo(), ['A']); // first undo reverses "remove A from queue"
  assert.deepEqual(s.undo(), ['B']); // second undo reverses "delete B"
  s.decide(['B'], 'keep');
  assert.deepEqual(s.queue, ['A']);
});

test('a gallery selection of 20 is undone in one step', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `note${i}`);
  const s = new ReviewSession(ids);
  s.decide(['note0'], 'keep');
  s.decide(ids, 'delete');
  assert.equal(s.queue.length, 20);
  s.undo();
  assert.deepEqual(s.queue, []);
  assert.equal(s.undecided.length, 19, 'the earlier keep is remembered');
});

test('bad input changes nothing', () => {
  const s = new ReviewSession(['A']);
  assert.throws(() => s.decide(['A', 'ghost'], 'delete'));
  assert.throws(() => s.decide(['A'], 'destroy'));
  assert.deepEqual(s.queue, []);
  assert.deepEqual(s.undo(), []);
});

test('a file that has moved is forgotten, and undo skips it', () => {
  const s = new ReviewSession(['A', 'B']);
  s.decide(['A', 'B'], 'delete');
  s.decide(['B'], 'keep');
  s.forget(['A']);
  assert.deepEqual([s.queue, s.kept, s.undecided], [[], ['B'], []]);
  s.undo();
  assert.deepEqual(s.queue, ['B']);
  s.undo();
  assert.equal(s.canUndo, false);
  assert.deepEqual(s.undecided, ['B']);
});
