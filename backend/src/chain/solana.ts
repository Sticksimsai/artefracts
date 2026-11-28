/**
 * The chain layer. Replaces `chain/robinhood.ts` (viem + Arbitrum Orbit).
 *
 * Two things from the original carry over as hard requirements, both learned
 * the expensive way:
 *
 *  1. **A dedicated RPC is a prerequisite, not an optimisation.** On Robinhood
 *     Chain the public endpoint sat behind Cloudflare and refused server-side
 *     polling outright; the free tier then capped `eth_getLogs` at 10 blocks
 *     and broke the settler's catch-up scan. The Solana equivalents are
 *     `getSignaturesForAddress` rate limits and dropped websocket
 *     subscriptions. Set `SOLANA_RPC_URL` to a paid endpoint before launch.
 *
 *  2. **Fee headroom is not optional.** On day one the settler ran out of gas
 *     and every settle failed for want of a fraction of a cent — five
 *     customers waited, one for 87 minutes. Solana's version of that failure is
 *     a transaction that never lands because its priority fee is below the
 *     going rate. So every write carries an explicit compute budget and a
 *     priority fee with a floor, and `scripts/gas-check.ts` alerts on the
 *     settler's SOL balance the same way it used to on ETH.
 */

import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  type Commitment,
  type TransactionSignature,
} from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';
import bs58 from 'bs58';

import { Writer, ixDiscriminator, padString } from './codec.js';

// ------------------------------------------------------------------- config

export const PROGRAM_ID = new PublicKey(
  process.env.PROGRAM_ID ?? 'ArtF1111111111111111111111111111111111111111',
);

/** Mainnet USDC. Six decimals — the same scale as USDG, so no price rework. */
export const USDC_MINT = new PublicKey(
  process.env.USDC_MINT ?? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
);

export const COMMITMENT: Commitment = (process.env.SOLANA_COMMITMENT as Commitment) ?? 'confirmed';

/** Microlamports per compute unit. The floor exists so a quiet market doesn't
 *  lull us into a fee that fails the moment the network gets busy. */
export const PRIORITY_FEE_FLOOR = Number(process.env.PRIORITY_FEE_MICROLAMPORTS ?? 20_000);

export const COMPUTE_UNIT_LIMIT = Number(process.env.COMPUTE_UNIT_LIMIT ?? 400_000);

let _connection: Connection | null = null;

export function connection(): Connection {
  if (_connection) return _connection;
  const url = process.env.SOLANA_RPC_URL;
  if (!url) {
    throw new Error(
      'SOLANA_RPC_URL is unset. A dedicated RPC endpoint is required — the public ' +
        'endpoints rate-limit server-side polling and the settler will stall.',
    );
  }
  if (process.env.NODE_ENV === 'production' && /api\.mainnet-beta\.solana\.com/.test(url)) {
    throw new Error(
      'SOLANA_RPC_URL points at the public mainnet endpoint. It will rate-limit the ' +
        'settler. Use a paid provider.',
    );
  }
  _connection = new Connection(url, { commitment: COMMITMENT });
  return _connection;
}

/** Load a signer from a base58 secret key or a JSON byte array. */
export function signer(envVar: string): Keypair {
  const raw = process.env[envVar];
  if (!raw) throw new Error(`${envVar} is unset`);
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(trimmed)));
  }
  return Keypair.fromSecretKey(bs58.decode(trimmed));
}

// ---------------------------------------------------------------------- PDAs
//
// Seeds mirror the `seeds = [...]` constraints in the program exactly. u32 and
// u64 are little-endian, matching Rust's `to_le_bytes()`.

const enc = (s: string) => Buffer.from(s, 'utf8');

function u32le(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v);
  return b;
}

function u64le(v: bigint | number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v));
  return b;
}

function pda(seeds: Buffer[]): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID);
}

export const pdas = {
  config: () => pda([enc('config')]),
  machine: (machineId: number) => pda([enc('machine'), u32le(machineId)]),
  artwork: (artworkId: number) => pda([enc('artwork'), u32le(artworkId)]),
  pool: (machineId: number, tier: number) =>
    pda([enc('pool'), u32le(machineId), Buffer.from([tier])]),
  draw: (machineId: number, drawId: bigint | number) =>
    pda([enc('draw'), u32le(machineId), u64le(drawId)]),
  certificate: (certId: bigint | number) => pda([enc('cert'), u64le(certId)]),
  escrow: (machineId: number) => pda([enc('escrow'), u32le(machineId)]),
};

// -------------------------------------------------------------- instructions

type Meta = { pubkey: PublicKey; isSigner: boolean; isWritable: boolean };
const ro = (pubkey: PublicKey): Meta => ({ pubkey, isSigner: false, isWritable: false });
const rw = (pubkey: PublicKey): Meta => ({ pubkey, isSigner: false, isWritable: true });
const signerRo = (pubkey: PublicKey): Meta => ({ pubkey, isSigner: true, isWritable: false });
const signerRw = (pubkey: PublicKey): Meta => ({ pubkey, isSigner: true, isWritable: true });

function ix(name: string, keys: Meta[], data: Buffer): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys,
    data: Buffer.concat([ixDiscriminator(name), data]),
  });
}

export const instructions = {
  initialize(args: {
    admin: PublicKey;
    curator: PublicKey;
    settler: PublicKey;
    desk: PublicKey;
    treasury: PublicKey;
  }): TransactionInstruction {
    const [config] = pdas.config();
    return ix(
      'initialize',
      [
        signerRw(args.admin),
        rw(config),
        ro(args.treasury),
        ro(USDC_MINT),
        ro(SystemProgram.programId),
      ],
      new Writer()
        .pubkey(args.curator)
        .pubkey(args.settler)
        .pubkey(args.desk)
        .done(),
    );
  },

  configureMachine(args: {
    operator: PublicKey;
    machineId: number;
    price: bigint;
    oddsPpm: number[];
    floorUsdc: bigint[];
    capUsdc: bigint[];
  }): TransactionInstruction {
    const sum = args.oddsPpm.reduce((a, b) => a + b, 0);
    if (sum !== 1_000_000) {
      // The program enforces this too, but failing here saves a signature and
      // a confusing on-chain error.
      throw new Error(`odds must sum to 1,000,000 ppm; got ${sum}`);
    }
    const [config] = pdas.config();
    const [machine] = pdas.machine(args.machineId);
    const w = new Writer().u32(args.machineId).u64(args.price);
    w.array(args.oddsPpm, (x, v) => x.u32(v));
    w.array(args.floorUsdc, (x, v) => x.u64(v));
    w.array(args.capUsdc, (x, v) => x.u64(v));
    return ix(
      'configure_machine',
      [signerRw(args.operator), ro(config), rw(machine), ro(SystemProgram.programId)],
      w.done(),
    );
  },

  commitSeedChain(args: {
    operator: PublicKey;
    machineId: number;
    commitment: Buffer;
    length: bigint | number;
  }): TransactionInstruction {
    const [config] = pdas.config();
    const [machine] = pdas.machine(args.machineId);
    return ix(
      'commit_seed_chain',
      [signerRw(args.operator), ro(config), rw(machine), ro(SystemProgram.programId)],
      new Writer()
        .u32(args.machineId)
        .bytes(args.commitment, 32)
        .u64(args.length)
        .done(),
    );
  },

  setMachineActive(args: {
    operator: PublicKey;
    machineId: number;
    active: boolean;
  }): TransactionInstruction {
    const [config] = pdas.config();
    const [machine] = pdas.machine(args.machineId);
    return ix(
      'set_machine_active',
      [signerRw(args.operator), ro(config), rw(machine), ro(SystemProgram.programId)],
      new Writer().u32(args.machineId).bool(args.active).done(),
    );
  },

  registerArtwork(args: {
    curator: PublicKey;
    artworkId: number;
    tier: number;
    editionCap: number;
    mark: bigint;
    navExpires: bigint | number;
    workId: string;
  }): TransactionInstruction {
    const [config] = pdas.config();
    const [artwork] = pdas.artwork(args.artworkId);
    return ix(
      'register_artwork',
      [signerRw(args.curator), ro(config), rw(artwork), ro(SystemProgram.programId)],
      new Writer()
        .u32(args.artworkId)
        .u8(args.tier)
        .u32(args.editionCap)
        .u64(args.mark)
        .i64(args.navExpires)
        .bytes(padString(args.workId, 16), 16)
        .done(),
    );
  },

  updateNav(args: {
    curator: PublicKey;
    artworkId: number;
    mark: bigint;
    navExpires: bigint | number;
  }): TransactionInstruction {
    const [config] = pdas.config();
    const [artwork] = pdas.artwork(args.artworkId);
    return ix(
      'update_nav',
      [signerRo(args.curator), ro(config), rw(artwork)],
      new Writer().u32(args.artworkId).u64(args.mark).i64(args.navExpires).done(),
    );
  },

  setWeight(args: { curator: PublicKey; artworkId: number; weight: number }): TransactionInstruction {
    const [config] = pdas.config();
    const [artwork] = pdas.artwork(args.artworkId);
    return ix(
      'set_weight',
      [signerRo(args.curator), ro(config), rw(artwork)],
      new Writer().u32(args.artworkId).u32(args.weight).done(),
    );
  },

  initTierPool(args: { curator: PublicKey; machineId: number; tier: number }): TransactionInstruction {
    const [config] = pdas.config();
    const [pool] = pdas.pool(args.machineId, args.tier);
    return ix(
      'init_tier_pool',
      [signerRw(args.curator), ro(config), rw(pool), ro(SystemProgram.programId)],
      new Writer().u32(args.machineId).u8(args.tier).done(),
    );
  },

  commitToPool(args: {
    curator: PublicKey;
    machineId: number;
    tier: number;
    artworkId: number;
    units: number;
  }): TransactionInstruction {
    const [config] = pdas.config();
    const [pool] = pdas.pool(args.machineId, args.tier);
    const [artwork] = pdas.artwork(args.artworkId);
    return ix(
      'commit_to_pool',
      [signerRo(args.curator), ro(config), rw(pool), rw(artwork)],
      new Writer().u32(args.machineId).u8(args.tier).u32(args.units).done(),
    );
  },

  /** Built by the browser, signed by the buyer. Included here so the settler's
   *  tests can open boxes without a frontend. */
  openBox(args: {
    buyer: PublicKey;
    machineId: number;
    nextDrawId: bigint;
    clientSeed: Buffer;
    buyerUsdc: PublicKey;
  }): TransactionInstruction {
    const [config] = pdas.config();
    const [machine] = pdas.machine(args.machineId);
    const [draw] = pdas.draw(args.machineId, args.nextDrawId);
    const [escrowAuthority] = pdas.escrow(args.machineId);
    return ix(
      'open_box',
      [
        signerRw(args.buyer),
        ro(config),
        rw(machine),
        rw(draw),
        rw(args.buyerUsdc),
        ro(escrowAuthority),
        rw(escrowUsdcFor(args.machineId)),
        ro(TOKEN_PROGRAM_ID),
        ro(SystemProgram.programId),
      ],
      new Writer().bytes(args.clientSeed, 32).done(),
    );
  },

  /**
   * The settler's instruction.
   *
   * Note the pool and artwork accounts: on Solana every account a transaction
   * touches has to be named up front, so the settler computes the outcome
   * locally — with the same function the program uses — in order to know which
   * ones to pass. The program then recomputes and rejects a mismatch, so a
   * settler bug produces a reverted transaction rather than a wrong prize.
   * That is a better failure mode than the EVM version had.
   */
  settleDraw(args: {
    settler: PublicKey;
    machineId: number;
    drawId: bigint;
    tier: number;
    artworkId: number;
    nextCertId: bigint;
    treasuryUsdc: PublicKey;
    serverSeed: Buffer;
  }): TransactionInstruction {
    const [config] = pdas.config();
    const [machine] = pdas.machine(args.machineId);
    const [draw] = pdas.draw(args.machineId, args.drawId);
    const [pool] = pdas.pool(args.machineId, args.tier);
    const [artwork] = pdas.artwork(args.artworkId);
    const [certificate] = pdas.certificate(args.nextCertId);
    const [escrowAuthority] = pdas.escrow(args.machineId);
    return ix(
      'settle_draw',
      [
        signerRw(args.settler),
        rw(config),
        rw(machine),
        rw(draw),
        rw(pool),
        rw(artwork),
        rw(certificate),
        ro(escrowAuthority),
        rw(escrowUsdcFor(args.machineId)),
        rw(args.treasuryUsdc),
        ro(TOKEN_PROGRAM_ID),
        ro(SystemProgram.programId),
      ],
      new Writer().bytes(args.serverSeed, 32).done(),
    );
  },

  /** Signed by the buyer. Never by us — that is the whole point. */
  refundUnsettled(args: {
    buyer: PublicKey;
    machineId: number;
    drawId: bigint;
    buyerUsdc: PublicKey;
  }): TransactionInstruction {
    const [draw] = pdas.draw(args.machineId, args.drawId);
    const [escrowAuthority] = pdas.escrow(args.machineId);
    return ix(
      'refund_unsettled',
      [
        signerRw(args.buyer),
        rw(draw),
        rw(args.buyerUsdc),
        ro(escrowAuthority),
        rw(escrowUsdcFor(args.machineId)),
        ro(TOKEN_PROGRAM_ID),
      ],
      Buffer.alloc(0),
    );
  },

  deskAcquire(args: {
    desk: PublicKey;
    seller: PublicKey;
    certId: bigint;
    artworkId: number;
    deskUsdc: PublicKey;
    sellerUsdc: PublicKey;
    bidBps: number;
  }): TransactionInstruction {
    const [config] = pdas.config();
    const [certificate] = pdas.certificate(args.certId);
    const [artwork] = pdas.artwork(args.artworkId);
    return ix(
      'desk_acquire',
      [
        signerRw(args.desk),
        ro(config),
        ro(args.seller),
        rw(certificate),
        ro(artwork),
        rw(args.deskUsdc),
        rw(args.sellerUsdc),
        ro(TOKEN_PROGRAM_ID),
      ],
      new Writer().u16(args.bidBps).done(),
    );
  },

  transferCertificate(args: {
    owner: PublicKey;
    certId: bigint;
    to: PublicKey;
  }): TransactionInstruction {
    const [certificate] = pdas.certificate(args.certId);
    return ix(
      'transfer_certificate',
      [signerRo(args.owner), rw(certificate)],
      new Writer().pubkey(args.to).done(),
    );
  },

  /** Signed by the holder. Locks the certificate to its card, permanently. */
  claimRedemption(args: { owner: PublicKey; certId: bigint }): TransactionInstruction {
    const [certificate] = pdas.certificate(args.certId);
    return ix('claim_redemption', [signerRo(args.owner), rw(certificate)], Buffer.alloc(0));
  },
};

/** The escrow's USDC account: an ATA owned by the escrow PDA. One per machine,
 *  not one per draw — a per-draw token account would cost rent on every box. */
export function escrowUsdcFor(machineId: number): PublicKey {
  const [authority] = pdas.escrow(machineId);
  return PublicKey.findProgramAddressSync(
    [
      authority.toBuffer(),
      TOKEN_PROGRAM_ID.toBuffer(),
      USDC_MINT.toBuffer(),
    ],
    new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
  )[0];
}

// ----------------------------------------------------------------- sending

/**
 * Send and confirm, with the compute budget and priority fee prepended.
 *
 * `simulate` first by default: a reverted settle costs a fee and a slot, and
 * the error from simulation is far more legible than the one from a landed
 * failure. Set `simulate: false` only where latency genuinely matters.
 */
export async function send(
  ixs: TransactionInstruction[],
  signers: Keypair[],
  opts: { simulate?: boolean; priorityFee?: number; computeUnits?: number } = {},
): Promise<TransactionSignature> {
  const conn = connection();
  const tx = new Transaction();
  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: opts.computeUnits ?? COMPUTE_UNIT_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({
      microLamports: Math.max(opts.priorityFee ?? 0, PRIORITY_FEE_FLOOR),
    }),
    ...ixs,
  );

  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash(COMMITMENT);
  tx.recentBlockhash = blockhash;
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);

  if (opts.simulate !== false) {
    const sim = await conn.simulateTransaction(tx);
    if (sim.value.err) {
      throw new Error(
        `simulation failed: ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).join('\n')}`,
      );
    }
  }

  const sig = await conn.sendRawTransaction(tx.serialize(), {
    skipPreflight: true, // already simulated
    maxRetries: 5,
  });
  const result = await conn.confirmTransaction(
    { signature: sig, blockhash, lastValidBlockHeight },
    COMMITMENT,
  );
  if (result.value.err) {
    throw new Error(`transaction ${sig} failed: ${JSON.stringify(result.value.err)}`);
  }
  return sig;
}

/** Fetch and decode one account, or null if it does not exist yet. */
export async function fetchAccount<T>(
  address: PublicKey,
  decode: (data: Buffer) => T,
): Promise<T | null> {
  const info = await connection().getAccountInfo(address, COMMITMENT);
  if (!info) return null;
  return decode(info.data);
}
