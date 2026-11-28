/**
 * The outcome algorithm, in TypeScript.
 *
 * This is a deliberate reimplementation of `programs/artefracts/src/outcome.rs`
 * and it exists twice for two different reasons:
 *
 *  - The **settler** needs it to know which accounts to put in the transaction.
 *    Solana requires every touched account to be named up front, so the settler
 *    must work out the tier and the artwork before it can build the settle. The
 *    program then recomputes and rejects a mismatch, so this copy being wrong
 *    produces a failed transaction, never a wrong prize.
 *
 *  - The **public verifier** needs it so a collector can check their own draw
 *    without trusting our server or even our website. Keep this file
 *    dependency-light and copy-pasteable for exactly that reason.
 *
 * `npm test` cross-checks these against vectors generated from the Rust
 * implementation, so the duplication is machine-checked.
 */

import { keccak_256 } from '@noble/hashes/sha3';

export const PPM = 1_000_000;
export const TIERS = 5;

export interface PoolEntryLike {
  weight: number;
  remaining: number;
}

/**
 * The 32 bytes everything else is drawn from.
 *
 * `keccak256(serverSeed ++ clientSeed ++ bigEndian(drawId))`. Big-endian draw
 * id matches both the Rust program and the original Solidity contract, so a
 * draw settled on Robinhood Chain and a draw settled on Solana derive
 * identically from identical inputs.
 */
export function deriveEntropy(
  serverSeed: Uint8Array,
  clientSeed: Uint8Array,
  drawId: bigint,
): Uint8Array {
  if (serverSeed.length !== 32) throw new Error('serverSeed must be 32 bytes');
  if (clientSeed.length !== 32) throw new Error('clientSeed must be 32 bytes');
  const idBe = new Uint8Array(8);
  new DataView(idBe.buffer).setBigUint64(0, drawId, false);
  const input = new Uint8Array(72);
  input.set(serverSeed, 0);
  input.set(clientSeed, 32);
  input.set(idBe, 64);
  return keccak_256(input);
}

/** Which class. First four bytes big-endian, mod a million, against the ladder. */
export function pickTier(entropy: Uint8Array, oddsPpm: number[]): number | null {
  const roll = new DataView(entropy.buffer, entropy.byteOffset, 4).getUint32(0, false) % PPM;
  let acc = 0;
  for (let t = 0; t < oddsPpm.length; t++) {
    acc += oddsPpm[t];
    if (roll < acc) return t;
  }
  return null;
}

/** Which work in that class. Bytes 4..12 big-endian, weighted across what's left. */
export function pickEntry(entropy: Uint8Array, entries: PoolEntryLike[]): number | null {
  let eligible = 0n;
  for (const e of entries) if (e.remaining > 0) eligible += BigInt(e.weight);
  if (eligible === 0n) return null;

  const view = new DataView(entropy.buffer, entropy.byteOffset, entropy.byteLength);
  let roll = view.getBigUint64(4, false) % eligible;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.remaining === 0) continue;
    const w = BigInt(e.weight);
    if (roll < w) return i;
    roll -= w;
  }
  return null;
}

/** keccak(serverSeed) must equal the published commitment. The whole trust model. */
export function verifyReveal(serverSeed: Uint8Array, commitment: Uint8Array): boolean {
  const got = keccak_256(serverSeed);
  if (got.length !== commitment.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ commitment[i];
  return diff === 0;
}

/** One link of the chain: s[i] = keccak(s[i-1]). */
export function nextLink(seed: Uint8Array): Uint8Array {
  return keccak_256(seed);
}

export function toHex(b: Uint8Array): string {
  return '0x' + Buffer.from(b).toString('hex');
}

export function fromHex(s: string): Uint8Array {
  const clean = s.startsWith('0x') ? s.slice(2) : s;
  if (clean.length !== 64) throw new Error(`expected 32 bytes of hex, got ${clean.length / 2}`);
  return Uint8Array.from(Buffer.from(clean, 'hex'));
}
