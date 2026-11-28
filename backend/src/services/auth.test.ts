import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ed25519 } from '@noble/curves/ed25519';
import { PublicKey } from '@solana/web3.js';

import { actionMessage, verifyAction } from './auth.js';

const priv = ed25519.utils.randomPrivateKey();
const owner = new PublicKey(ed25519.getPublicKey(priv)).toBase58();

/** Exactly what web/src/lib/pay.ts signs. If the two drift, selling breaks. */
function signLikeTheBrowser(action: 'sell' | 'claim', certId: number, issuedAt: number): string {
  const text = `Artefracts\nAction: ${action} certificate ${certId}\nIssued: ${issuedAt}`;
  assert.equal(text, actionMessage(action, certId, issuedAt));
  return Buffer.from(ed25519.sign(new TextEncoder().encode(text), priv)).toString('base64');
}

test('accepts a fresh signature from the holder', () => {
  const issuedAt = Date.now();
  verifyAction({ action: 'sell', certId: 7, owner, issuedAt, signature: signLikeTheBrowser('sell', 7, issuedAt) });
});

test('rejects a signature reused for a different certificate', () => {
  const issuedAt = Date.now();
  const signature = signLikeTheBrowser('sell', 7, issuedAt);
  assert.throws(() => verifyAction({ action: 'sell', certId: 8, owner, issuedAt, signature }), /does not match/);
});

test('rejects a claim signature used to sell', () => {
  const issuedAt = Date.now();
  const signature = signLikeTheBrowser('claim', 7, issuedAt);
  assert.throws(() => verifyAction({ action: 'sell', certId: 7, owner, issuedAt, signature }), /does not match/);
});

test('rejects a signature from another wallet', () => {
  const issuedAt = Date.now();
  const other = new PublicKey(ed25519.getPublicKey(ed25519.utils.randomPrivateKey())).toBase58();
  assert.throws(
    () => verifyAction({ action: 'sell', certId: 7, owner: other, issuedAt, signature: signLikeTheBrowser('sell', 7, issuedAt) }),
    /does not match/,
  );
});

test('rejects an old signature', () => {
  const issuedAt = Date.now() - 10 * 60 * 1000;
  assert.throws(
    () => verifyAction({ action: 'sell', certId: 7, owner, issuedAt, signature: signLikeTheBrowser('sell', 7, issuedAt) }),
    /expired/,
  );
});
