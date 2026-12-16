// Local fork: --shard i/n rolling sweep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseShard, shardOf, checkpointCompatible } from '../scan-ats-full.mjs';

test('parseShard reads i/n', () => {
  assert.equal(parseShard(null), null);
  assert.deepEqual(parseShard('3/24'), { i: 3, n: 24 });
});

test('slices are stable, cover every company once, and are balanced', () => {
  const list = Array.from({ length: 4800 }, (_, k) => `company-${k}`);
  const counts = new Array(24).fill(0);
  for (const c of list) counts[shardOf(c, 24)]++;
  assert.equal(counts.reduce((a, b) => a + b, 0), list.length);
  assert.ok(Math.min(...counts) > 120 && Math.max(...counts) < 280);
  assert.equal(shardOf('company-7', 24), shardOf('company-7', 24));
});

test('a sliced run never resumes a checkpoint', () => {
  const cp = { ats: ['greenhouse'], limit: null, includeUndated: false };
  const opts = { ats: ['greenhouse'], limit: Infinity, includeUndated: false, shuffle: false };
  assert.equal(checkpointCompatible(cp, opts), true);
  assert.equal(checkpointCompatible(cp, { ...opts, shard: { i: 0, n: 24 } }), false);
});
