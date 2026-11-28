/**
 * Cross-language check.
 *
 * `outcome.ts` is a reimplementation of `programs/artefracts/src/outcome.rs`.
 * Two copies of a consensus-critical function is a liability unless something
 * checks them against each other, so both assert against one committed file of
 * golden vectors generated from the Rust side.
 *
 *   cd backend && node --test --experimental-strip-types src/services/outcome.test.ts
 *
 * If this fails, do not "fix" it by regenerating the vectors. Either the
 * TypeScript drifted, or the change was intended and both implementations have
 * to move together.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { deriveEntropy, fromHex, nextLink, pickEntry, pickTier, toHex, verifyReveal } from './outcome.js';

interface Vectors {
  oddsPpm: number[];
  entries: { artworkId: number; weight: number; remaining: number }[];
  cases: {
    serverSeed: string;
    clientSeed: string;
    drawId: number;
    entropy: string;
    tier: number;
    entryIndex: number;
    commitment: string;
  }[];
}

const here = dirname(fileURLToPath(import.meta.url));
const vectors: Vectors = JSON.parse(readFileSync(join(here, 'outcome.vectors.json'), 'utf8'));

test('entropy derivation matches the Rust program', () => {
  for (const c of vectors.cases) {
    const got = deriveEntropy(fromHex(c.serverSeed), fromHex(c.clientSeed), BigInt(c.drawId));
    assert.equal(toHex(got), c.entropy, `draw ${c.drawId}`);
  }
});

test('tier selection matches the Rust program', () => {
  for (const c of vectors.cases) {
    assert.equal(pickTier(fromHex(c.entropy), vectors.oddsPpm), c.tier, `draw ${c.drawId}`);
  }
});

test('weighted work selection matches the Rust program', () => {
  for (const c of vectors.cases) {
    assert.equal(pickEntry(fromHex(c.entropy), vectors.entries), c.entryIndex, `draw ${c.drawId}`);
  }
});

test('the seal matches the Rust program', () => {
  for (const c of vectors.cases) {
    assert.equal(toHex(nextLink(fromHex(c.serverSeed))), c.commitment, `draw ${c.drawId}`);
    assert.ok(verifyReveal(fromHex(c.serverSeed), fromHex(c.commitment)));
  }
});

test('a wrong seed never satisfies a commitment', () => {
  const [a, b] = vectors.cases;
  assert.ok(!verifyReveal(fromHex(a.serverSeed), fromHex(b.commitment)));
});

test('published odds sum to exactly one million', () => {
  assert.equal(
    vectors.oddsPpm.reduce((x, y) => x + y, 0),
    1_000_000,
  );
});

test('exhausted works are never selected', () => {
  // Entry 1 has `remaining: 0` in the fixture, so it must never come back.
  for (const c of vectors.cases) {
    assert.notEqual(pickEntry(fromHex(c.entropy), vectors.entries), 1);
  }
});
