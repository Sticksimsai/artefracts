/**
 * The three instructions a collector signs for themselves.
 *
 *   open_box          — pay and commit
 *   refund_unsettled  — take your money back if we failed to settle
 *   claim_redemption  — lock the certificate to its physical card
 *
 * Everything else is ours to sign. `refund_unsettled` in particular is signed
 * by the buyer and nobody else, which is the single most important property in
 * the system: a dead settler cannot trap anyone's funds.
 *
 * Anchor's wire format is reproduced here rather than imported from the IDL, so
 * the frontend has no build-time dependency on the program's artifacts. It is
 * cross-checked against `backend/src/chain/codec.ts` by shape; both mirror
 * `programs/artefracts/src/lib.rs`.
 */

import { sha256 } from '@noble/hashes/sha256';
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';

export const PROGRAM_ID = new PublicKey(
  import.meta.env.VITE_PROGRAM_ID ?? 'ArtF1111111111111111111111111111111111111111',
);

export const USDC_MINT = new PublicKey(
  import.meta.env.VITE_USDC_MINT ?? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
);

export const MACHINE_ID = Number(import.meta.env.VITE_MACHINE_ID ?? 1);

const enc = (s: string) => new TextEncoder().encode(s);

function discriminator(name: string): Uint8Array {
  return sha256(enc(`global:${name}`)).slice(0, 8);
}

function u32le(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
}

function u64le(v: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
}

function concat(...parts: Uint8Array[]): Buffer {
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return Buffer.from(out);
}

function pda(seeds: Uint8Array[]): PublicKey {
  return PublicKey.findProgramAddressSync(
    seeds.map((s) => Buffer.from(s)),
    PROGRAM_ID,
  )[0];
}

export const pdas = {
  config: () => pda([enc('config')]),
  machine: (id: number) => pda([enc('machine'), u32le(id)]),
  draw: (machineId: number, drawId: bigint) =>
    pda([enc('draw'), u32le(machineId), u64le(drawId)]),
  certificate: (certId: bigint) => pda([enc('cert'), u64le(certId)]),
  escrow: (machineId: number) => pda([enc('escrow'), u32le(machineId)]),
};

export function escrowUsdc(machineId: number): PublicKey {
  return getAssociatedTokenAddressSync(USDC_MINT, pdas.escrow(machineId), true);
}

export function buyerUsdc(owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(USDC_MINT, owner);
}

/** 32 bytes of real browser randomness. The operator cannot know this before
 *  the commitment is already published, which is half of why the draw is fair. */
export function freshClientSeed(): Uint8Array {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return b;
}

export function toHex(b: Uint8Array): string {
  return '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

// ------------------------------------------------------------- instructions

export function openBoxIx(args: {
  buyer: PublicKey;
  machineId: number;
  nextDrawId: bigint;
  clientSeed: Uint8Array;
}): TransactionInstruction {
  const machine = pdas.machine(args.machineId);
  const escrowAuthority = pdas.escrow(args.machineId);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: args.buyer, isSigner: true, isWritable: true },
      { pubkey: pdas.config(), isSigner: false, isWritable: false },
      { pubkey: machine, isSigner: false, isWritable: true },
      { pubkey: pdas.draw(args.machineId, args.nextDrawId), isSigner: false, isWritable: true },
      { pubkey: buyerUsdc(args.buyer), isSigner: false, isWritable: true },
      { pubkey: escrowAuthority, isSigner: false, isWritable: false },
      { pubkey: escrowUsdc(args.machineId), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: concat(discriminator('open_box'), args.clientSeed),
  });
}

export function refundIx(args: {
  buyer: PublicKey;
  machineId: number;
  drawId: bigint;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: args.buyer, isSigner: true, isWritable: true },
      { pubkey: pdas.draw(args.machineId, args.drawId), isSigner: false, isWritable: true },
      { pubkey: buyerUsdc(args.buyer), isSigner: false, isWritable: true },
      { pubkey: pdas.escrow(args.machineId), isSigner: false, isWritable: false },
      { pubkey: escrowUsdc(args.machineId), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: concat(discriminator('refund_unsettled')),
  });
}

export function claimRedemptionIx(args: {
  owner: PublicKey;
  certId: bigint;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: args.owner, isSigner: true, isWritable: false },
      { pubkey: pdas.certificate(args.certId), isSigner: false, isWritable: true },
    ],
    data: concat(discriminator('claim_redemption')),
  });
}

// ------------------------------------------------------------------ reading

/** `draw_count` from the machine account, so we can derive the next draw PDA. */
export async function readDrawCount(conn: Connection, machineId: number): Promise<bigint> {
  const info = await conn.getAccountInfo(pdas.machine(machineId), 'confirmed');
  if (!info) throw new Error('the machine is not configured on this cluster');
  // Layout: 8 discriminator, 4 machine_id, 8 price, 5*4 odds, 5*8 floor,
  // 5*8 cap, 1 active, 4 version, 32 commitment, 8 cursor, 8 draw_count.
  const offset = 8 + 4 + 8 + 20 + 40 + 40 + 1 + 4 + 32 + 8;
  return info.data.readBigUInt64LE(offset);
}

export async function readUsdcBalance(conn: Connection, owner: PublicKey): Promise<bigint | null> {
  try {
    const info = await conn.getTokenAccountBalance(buyerUsdc(owner), 'confirmed');
    return BigInt(info.value.amount);
  } catch {
    // No token account yet, which is not an error — it means zero.
    return null;
  }
}

// ------------------------------------------------------------------ sending

export async function buildTx(
  conn: Connection,
  payer: PublicKey,
  ixs: TransactionInstruction[],
  priorityFee = 20_000,
): Promise<Transaction> {
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityFee }),
    ...ixs,
  );
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  tx.recentBlockhash = blockhash;
  tx.feePayer = payer;
  return tx;
}
