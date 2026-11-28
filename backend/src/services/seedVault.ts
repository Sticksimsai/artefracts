/**
 * SEED ROOT CUSTODY
 * =================
 * Carried over from the original unchanged, because nothing about it was
 * chain-specific and all of it was hard-won.
 *
 * The chain is s[i] = keccak(s[i-1]), so every seed in a 100,000-link chain is
 * derivable from one 32-byte root. Storing the expanded chain — as the testnet
 * dev store did — means a single file read hands an attacker every future draw.
 * So we store nothing but the root, encrypted, and derive on demand.
 *
 * Providers, in descending order of how much you should trust them:
 *
 *   aws-kms   The root is a KMS-encrypted blob. Plaintext exists only in
 *             process memory, only after a Decrypt call made with an instance
 *             role. Disk compromise alone reveals nothing.
 *
 *   file      A 0400 root-owned file, or a Render secret file. Meaningful
 *             separation on a single box, no cloud dependency. The service can
 *             read it; an attacker with the database cannot.
 *
 *   env       Development only. Refuses to run when NODE_ENV=production.
 *
 * Derivation cost: index 99,999 is ~100k keccak calls (~150ms in Node). We
 * memoise checkpoints every 1,000 links so repeated settles are near-instant.
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';

import { nextLink, toHex } from './outcome.js';

type Provider = 'aws-kms' | 'file' | 'env';

const PROVIDER = (process.env.SEED_PROVIDER ?? 'env') as Provider;
const CHECKPOINT = 1_000;

/** Season I committed 100,000 links. The lesson from the test suite stands:
 *  commit enough links for expected volume — the cursor decrements per box and
 *  an exhausted chain stops the machine. */
export const CHAIN_LENGTH = Number(process.env.SEED_CHAIN_LENGTH ?? 100_000);

let _root: Uint8Array | null = null;
const _checkpoints = new Map<number, Uint8Array>();

async function loadRoot(): Promise<Uint8Array> {
  if (_root) return _root;

  if (PROVIDER === 'aws-kms') {
    const blobPath = process.env.SEED_ROOT_BLOB;
    if (!blobPath || !fs.existsSync(blobPath)) throw new Error('SEED_ROOT_BLOB missing');
    // Optional dependency: `npm i @aws-sdk/client-kms` to use this provider.
    // Deliberately not a hard dependency — a single-box deployment using the
    // `file` provider should not have to pull in the AWS SDK.
    // @ts-ignore
    const { KMSClient, DecryptCommand } = await import('@aws-sdk/client-kms');
    const kms = new KMSClient({ region: process.env.AWS_REGION });
    const out = await kms.send(
      new DecryptCommand({
        CiphertextBlob: fs.readFileSync(blobPath),
        KeyId: process.env.KMS_KEY_ID,
      }),
    );
    _root = Uint8Array.from(out.Plaintext as Uint8Array);
  } else if (PROVIDER === 'file') {
    // On Render this is a secret file, mounted at /etc/secrets/seed-root.
    const path = process.env.SEED_ROOT_FILE ?? '/etc/secrets/seed-root';
    if (!fs.existsSync(path)) throw new Error(`SEED_ROOT_FILE ${path} not found`);
    _root = parseRoot(fs.readFileSync(path, 'utf8').trim());
  } else {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'SEED_PROVIDER=env is forbidden in production. Use aws-kms, or file with a ' +
          'Render secret file. An env var is visible in the dashboard and in every ' +
          'process listing.',
      );
    }
    const raw = process.env.SEED_ROOT;
    if (!raw) throw new Error('SEED_ROOT unset (development provider)');
    console.warn('[seedVault] DEVELOPMENT provider in use — the root is in an env var.');
    _root = parseRoot(raw.trim());
  }
  return _root!;
}

function parseRoot(raw: string): Uint8Array {
  const hex = raw.startsWith('0x') ? raw.slice(2) : raw;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('seed root must be 32 bytes of hex');
  }
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

/** s[index], derived from the root. Never logged, never persisted. */
export async function deriveSeedAt(index: number): Promise<Uint8Array> {
  if (index < 0) throw new Error(`seed index ${index} is negative — the chain is exhausted`);
  const root = await loadRoot();

  let base = root;
  let i = 0;
  const cpIdx = Math.floor(index / CHECKPOINT) * CHECKPOINT;
  const cp = _checkpoints.get(cpIdx);
  if (cp) {
    base = cp;
    i = cpIdx;
  }

  let s = base;
  for (; i < index; i++) {
    s = nextLink(s);
    if ((i + 1) % CHECKPOINT === 0) _checkpoints.set(i + 1, s);
  }
  return s;
}

/** The value published on-chain before any box is sold: s[length]. */
export async function commitmentFor(length = CHAIN_LENGTH): Promise<Uint8Array> {
  return deriveSeedAt(length);
}

/** Generate a fresh root. Print once, encrypt immediately, never store plaintext. */
export function generateRoot(): string {
  return toHex(randomBytes(32));
}

export function providerName(): Provider {
  return PROVIDER;
}

/** Drop the in-memory root and checkpoints. Called on SIGTERM so a stopped
 *  process does not leave the crown jewels in a core dump. */
export function wipe(): void {
  if (_root) _root.fill(0);
  _root = null;
  _checkpoints.clear();
}
