/**
 * What a collector does with their wallet.
 *
 *   payForBox    — an ordinary USDC transfer to the treasury account, with the
 *                  buyer's seed in a memo. That is the whole "open" step.
 *   signAction   — a signed plain-text message proving the wallet holds a
 *                  certificate, used to sell it to the desk or claim the card.
 *                  It moves nothing and costs nothing.
 *
 * There is no custom program. The payment is a transfer anyone can read on an
 * explorer, and the memo is public proof of the seed the buyer contributed.
 */

import {
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';

export const MACHINE_ID = Number(import.meta.env.VITE_MACHINE_ID ?? 1);

const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

/** 32 bytes of real browser randomness — the buyer's half of the draw. */
export function freshClientSeed(): Uint8Array {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return b;
}

export function toHex(b: Uint8Array): string {
  return '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function readUsdcBalance(
  conn: Connection,
  owner: PublicKey,
  mint: PublicKey,
): Promise<bigint | null> {
  try {
    const info = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner), 'confirmed');
    return BigInt(info.value.amount);
  } catch {
    // No token account yet, which is not an error — it means zero.
    return null;
  }
}

/** The payment: exactly the box price in USDC to the treasury, plus the memo. */
export async function buildBoxPayment(args: {
  conn: Connection;
  buyer: PublicKey;
  payTo: PublicKey;
  mint: PublicKey;
  priceBase: bigint;
  clientSeed: Uint8Array;
}): Promise<Transaction> {
  const source = getAssociatedTokenAddressSync(args.mint, args.buyer);
  const memo = `artefracts:${MACHINE_ID}:${toHex(args.clientSeed).slice(2)}`;

  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }),
    createTransferCheckedInstruction(source, args.mint, args.payTo, args.buyer, args.priceBase, 6),
    new TransactionInstruction({
      programId: MEMO_PROGRAM_ID,
      keys: [{ pubkey: args.buyer, isSigner: true, isWritable: false }],
      data: Buffer.from(memo, 'utf8'),
    }),
  );
  const { blockhash } = await args.conn.getLatestBlockhash('confirmed');
  tx.recentBlockhash = blockhash;
  tx.feePayer = args.buyer;
  return tx;
}

/** Must match `actionMessage` in backend/src/services/auth.ts exactly. */
export async function signAction(
  signMessage: (message: Uint8Array) => Promise<Uint8Array>,
  action: 'sell' | 'claim',
  certId: number,
): Promise<{ issuedAt: number; signature: string }> {
  const issuedAt = Date.now();
  const text = `Artefracts\nAction: ${action} certificate ${certId}\nIssued: ${issuedAt}`;
  const sig = await signMessage(new TextEncoder().encode(text));
  return { issuedAt, signature: btoa(String.fromCharCode(...sig)) };
}
