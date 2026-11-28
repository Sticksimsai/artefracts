/**
 * The chain layer — plain transfers, no custom program.
 *
 * A box is opened by sending the box price in USDC to the treasury account,
 * with the buyer's seed in a memo. Everything else (the draw, certificates,
 * the desk) is bookkeeping in Postgres, and payouts are ordinary USDC
 * transfers from the desk wallet.
 *
 * What that means for trust, stated plainly: the draw is still *verifiable* —
 * the seed chain's commitment is published on-chain in a memo before any box
 * is sold, and every revealed seed can be checked against it — but it is not
 * *enforced*. Refunds and buybacks are sent by us rather than claimable from a
 * contract. `programs/artefracts` holds the enforced version if that is ever
 * wanted.
 *
 * Two operational rules carried over from the original:
 *  - a dedicated RPC is a prerequisite; public endpoints rate-limit polling
 *  - every send carries a priority fee, and the desk wallet's SOL is watched
 */

import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  type Commitment,
} from '@solana/web3.js';
import bs58 from 'bs58';

/** Mainnet USDC. Six decimals. */
export const USDC_MINT = new PublicKey(
  process.env.USDC_MINT ?? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
);
export const USDC_DECIMALS = 6;

export const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

export const COMMITMENT: Commitment = (process.env.SOLANA_COMMITMENT as Commitment) ?? 'confirmed';
export const PRIORITY_FEE = Number(process.env.PRIORITY_FEE_MICROLAMPORTS ?? 20_000);

export const MACHINE_ID = Number(process.env.MACHINE_ID ?? 1);

let _connection: Connection | null = null;

export function connection(): Connection {
  if (_connection) return _connection;
  const url = process.env.SOLANA_RPC_URL;
  if (!url) throw new Error('SOLANA_RPC_URL is unset. A dedicated RPC endpoint is required.');
  if (process.env.NODE_ENV === 'production' && /api\.mainnet-beta\.solana\.com/.test(url)) {
    throw new Error('SOLANA_RPC_URL points at the public mainnet endpoint. Use a paid provider.');
  }
  _connection = new Connection(url, { commitment: COMMITMENT });
  return _connection;
}

/** Load a signer from a base58 secret key or a JSON byte array. */
export function signer(envVar: string): Keypair {
  const raw = process.env[envVar]?.trim();
  if (!raw) throw new Error(`${envVar} is unset`);
  if (raw.startsWith('[')) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
  return Keypair.fromSecretKey(bs58.decode(raw));
}

/** The USDC token account boxes are paid into. An address only — its key can stay cold. */
export function treasuryAccount(): PublicKey {
  const raw = process.env.TREASURY_USDC_ACCOUNT;
  if (!raw) throw new Error('TREASURY_USDC_ACCOUNT is unset');
  return new PublicKey(raw);
}

export function memoFor(machineId: number, clientSeedHex: string): string {
  return `artefracts:${machineId}:${clientSeedHex.replace(/^0x/, '')}`;
}

// ------------------------------------------------------------------ reading

export interface Payment {
  signature: string;
  payer: string;
  amount: bigint;
  machineId: number;
  clientSeed: string; // 0x-prefixed, 32 bytes
  blockTime: number;
}

/**
 * Read a transaction and decide whether it is a box payment: a USDC transfer
 * into the treasury account, with a well-formed memo. Returns a reason string
 * when it is not, so the caller can log why something was ignored.
 */
export async function readPayment(signature: string): Promise<Payment | { ignored: string }> {
  const tx = await connection().getParsedTransaction(signature, {
    commitment: 'confirmed',
    maxSupportedTransactionVersion: 0,
  });
  if (!tx) return { ignored: 'transaction not found (not confirmed yet?)' };
  if (tx.meta?.err) return { ignored: 'transaction failed on-chain' };

  const treasury = treasuryAccount().toBase58();
  let amount = 0n;
  let payer: string | null = null;
  let memo: string | null = null;

  for (const ix of tx.transaction.message.instructions) {
    if (!('parsed' in ix)) continue;
    if (ix.program === 'spl-memo' && typeof ix.parsed === 'string') memo = ix.parsed;
    if (ix.program === 'spl-token' && ix.parsed?.info?.destination === treasury) {
      const info = ix.parsed.info;
      if (ix.parsed.type === 'transferChecked') {
        if (info.mint !== USDC_MINT.toBase58()) continue;
        amount += BigInt(info.tokenAmount.amount);
      } else if (ix.parsed.type === 'transfer') {
        amount += BigInt(info.amount);
      } else continue;
      payer = info.authority ?? info.multisigAuthority ?? null;
    }
  }

  if (amount === 0n || !payer) return { ignored: 'no USDC transfer into the treasury account' };
  const m = memo?.match(/^artefracts:(\d+):([0-9a-fA-F]{64})$/);
  if (!m) return { ignored: 'payment has no valid artefracts memo' };

  return {
    signature,
    payer,
    amount,
    machineId: Number(m[1]),
    clientSeed: '0x' + m[2].toLowerCase(),
    blockTime: tx.blockTime ?? Math.floor(Date.now() / 1000),
  };
}

/** Recent signatures touching the treasury account, oldest first. */
export async function recentTreasurySignatures(limit = 50): Promise<string[]> {
  const sigs = await connection().getSignaturesForAddress(treasuryAccount(), { limit }, 'confirmed');
  return sigs.filter((s) => !s.err).map((s) => s.signature).reverse();
}

// ------------------------------------------------------------------ sending

async function send(ixs: TransactionInstruction[], payer: Keypair): Promise<string> {
  const conn = connection();
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_FEE }),
    ...ixs,
  );
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash(COMMITMENT);
  tx.recentBlockhash = blockhash;
  tx.feePayer = payer.publicKey;
  tx.sign(payer);

  const sim = await conn.simulateTransaction(tx);
  if (sim.value.err) {
    throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)}`);
  }

  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, COMMITMENT);
  if (res.value.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

/** Send USDC from a hot wallet to a wallet address, creating their token account if needed. */
export async function sendUsdc(from: Keypair, toOwner: PublicKey, amount: bigint, memo?: string): Promise<string> {
  const source = getAssociatedTokenAddressSync(USDC_MINT, from.publicKey);
  const dest = getAssociatedTokenAddressSync(USDC_MINT, toOwner, true);
  const ixs = [
    createAssociatedTokenAccountIdempotentInstruction(from.publicKey, dest, toOwner, USDC_MINT),
    createTransferCheckedInstruction(source, USDC_MINT, dest, from.publicKey, amount, USDC_DECIMALS),
  ];
  if (memo) ixs.push(memoIx(memo, from.publicKey));
  return send(ixs, from);
}

function memoIx(text: string, signerKey: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [{ pubkey: signerKey, isSigner: true, isWritable: false }],
    data: Buffer.from(text, 'utf8'),
  });
}

/** Publish a memo on-chain — used to timestamp the seed-chain commitment. */
export async function sendMemo(from: Keypair, text: string): Promise<string> {
  return send([memoIx(text, from.publicKey)], from);
}

export async function usdcBalanceOf(owner: PublicKey): Promise<bigint> {
  try {
    const ata = getAssociatedTokenAddressSync(USDC_MINT, owner, true);
    const bal = await connection().getTokenAccountBalance(ata);
    return BigInt(bal.value.amount);
  } catch {
    return 0n;
  }
}
