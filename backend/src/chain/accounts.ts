/**
 * Account layouts, mirroring `programs/artefracts/src/state.rs` field for field.
 *
 * Order matters and is not checked by the compiler, so each decoder below is
 * written in the same order as the Rust struct and nothing else. If you add a
 * field to a Rust account, add it here in the same position.
 */

import { PublicKey } from '@solana/web3.js';
import { Reader, unpadString } from './codec.js';

export const TIERS = 5;
export const PPM = 1_000_000;
export const SETTLE_DEADLINE_SECS = 600;
export const DEFAULT_WEIGHT = 100;

export enum DrawStatus {
  Pending = 0,
  Settled = 1,
  Refunded = 2,
}

export interface Config {
  admin: PublicKey;
  curator: PublicKey;
  settler: PublicKey;
  desk: PublicKey;
  treasury: PublicKey;
  usdcMint: PublicKey;
  certCount: bigint;
  paused: boolean;
  bump: number;
}

export function decodeConfig(data: Buffer): Config {
  const r = new Reader(data).expectAccount('Config');
  return {
    admin: r.pubkey(),
    curator: r.pubkey(),
    settler: r.pubkey(),
    desk: r.pubkey(),
    treasury: r.pubkey(),
    usdcMint: r.pubkey(),
    certCount: r.u64(),
    paused: r.bool(),
    bump: r.u8(),
  };
}

export interface Machine {
  machineId: number;
  price: bigint;
  oddsPpm: number[];
  floorUsdc: bigint[];
  capUsdc: bigint[];
  active: boolean;
  version: number;
  seedCommitment: Buffer;
  seedCursor: bigint;
  drawCount: bigint;
  bump: number;
}

export function decodeMachine(data: Buffer): Machine {
  const r = new Reader(data).expectAccount('Machine');
  return {
    machineId: r.u32(),
    price: r.u64(),
    oddsPpm: r.array(TIERS, (x) => x.u32()),
    floorUsdc: r.array(TIERS, (x) => x.u64()),
    capUsdc: r.array(TIERS, (x) => x.u64()),
    active: r.bool(),
    version: r.u32(),
    seedCommitment: r.bytes(32),
    seedCursor: r.u64(),
    drawCount: r.u64(),
    bump: r.u8(),
  };
}

export interface Artwork {
  artworkId: number;
  tier: number;
  editionCap: number;
  minted: number;
  mark: bigint;
  navExpires: bigint;
  weight: number;
  workId: string;
  bump: number;
}

export function decodeArtwork(data: Buffer): Artwork {
  const r = new Reader(data).expectAccount('Artwork');
  return {
    artworkId: r.u32(),
    tier: r.u8(),
    editionCap: r.u32(),
    minted: r.u32(),
    mark: r.u64(),
    navExpires: r.i64(),
    weight: r.u32(),
    workId: unpadString(r.bytes(16)),
    bump: r.u8(),
  };
}

export interface PoolEntry {
  artworkId: number;
  weight: number;
  remaining: number;
}

export interface TierPool {
  machineId: number;
  tier: number;
  totalWeight: bigint;
  depth: bigint;
  entries: PoolEntry[];
  bump: number;
}

export function decodeTierPool(data: Buffer): TierPool {
  const r = new Reader(data).expectAccount('TierPool');
  return {
    machineId: r.u32(),
    tier: r.u8(),
    totalWeight: r.u64(),
    depth: r.u64(),
    entries: r.vec((x) => ({
      artworkId: x.u32(),
      weight: x.u32(),
      remaining: x.u32(),
    })),
    bump: r.u8(),
  };
}

export interface Draw {
  drawId: bigint;
  machineId: number;
  user: PublicKey;
  clientSeed: Buffer;
  paid: bigint;
  openedAt: bigint;
  status: DrawStatus;
  wonArtwork: number;
  wonTier: number;
  serial: number;
  serverSeed: Buffer;
  priorCommitment: Buffer;
  bump: number;
}

export function decodeDraw(data: Buffer): Draw {
  const r = new Reader(data).expectAccount('Draw');
  return {
    drawId: r.u64(),
    machineId: r.u32(),
    user: r.pubkey(),
    clientSeed: r.bytes(32),
    paid: r.u64(),
    openedAt: r.i64(),
    status: r.u8() as DrawStatus,
    wonArtwork: r.u32(),
    wonTier: r.u8(),
    serial: r.u32(),
    serverSeed: r.bytes(32),
    priorCommitment: r.bytes(32),
    bump: r.u8(),
  };
}

export interface Certificate {
  certId: bigint;
  artworkId: number;
  owner: PublicKey;
  shares: number;
  mintValue: bigint;
  serial: number;
  machineId: number;
  drawId: bigint;
  mintedAt: bigint;
  redeemed: boolean;
  bump: number;
}

export function decodeCertificate(data: Buffer): Certificate {
  const r = new Reader(data).expectAccount('Certificate');
  return {
    certId: r.u64(),
    artworkId: r.u32(),
    owner: r.pubkey(),
    shares: r.u32(),
    mintValue: r.u64(),
    serial: r.u32(),
    machineId: r.u32(),
    drawId: r.u64(),
    mintedAt: r.i64(),
    redeemed: r.bool(),
    bump: r.u8(),
  };
}

/** Base units (6 dp) to a display string. USDC and USDG share this scale, so
 *  every price in the original system carries over unchanged. */
export function usd(base: bigint | number): string {
  const n = typeof base === 'bigint' ? base : BigInt(Math.round(base));
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, '0').slice(0, 2);
  return `${whole}.${frac}`;
}

/** Display dollars to base units. `25` -> `25000000n`. */
export function toBase(dollars: number): bigint {
  return BigInt(Math.round(dollars * 1_000_000));
}
