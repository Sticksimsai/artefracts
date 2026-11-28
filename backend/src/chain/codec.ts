/**
 * Anchor wire format, by hand.
 * ============================
 *
 * The obvious thing is to load `target/idl/artefracts.json` and let
 * `@coral-xyz/anchor` do this. We don't, for one reason: the IDL is a build
 * artifact, so the API, the indexer and the settler would all stop working
 * whenever it was missing or stale — and a stale IDL fails by silently
 * misreading accounts rather than by erroring.
 *
 * Anchor's format is small enough to write out:
 *
 *   instruction data = sha256("global:<snake_case_name>")[0..8] ++ borsh(args)
 *   account data     = sha256("account:<PascalCaseName>")[0..8] ++ borsh(fields)
 *
 * Writing it here means the layouts live next to the Rust structs they mirror,
 * and a mismatch is a diff in this file rather than a mystery at runtime.
 * `npm run verify:layout` checks these against the generated IDL when one
 * exists, so the duplication is machine-checked rather than hoped about.
 */

import { sha256 } from '@noble/hashes/sha256';
import { PublicKey } from '@solana/web3.js';

export function ixDiscriminator(name: string): Buffer {
  return Buffer.from(sha256(new TextEncoder().encode(`global:${name}`)).slice(0, 8));
}

export function accountDiscriminator(name: string): Buffer {
  return Buffer.from(sha256(new TextEncoder().encode(`account:${name}`)).slice(0, 8));
}

// ----------------------------------------------------------------- writing

export class Writer {
  private chunks: Buffer[] = [];

  u8(v: number): this {
    const b = Buffer.alloc(1);
    b.writeUInt8(v);
    this.chunks.push(b);
    return this;
  }

  u16(v: number): this {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v);
    this.chunks.push(b);
    return this;
  }

  u32(v: number): this {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v);
    this.chunks.push(b);
    return this;
  }

  u64(v: bigint | number): this {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(v));
    this.chunks.push(b);
    return this;
  }

  i64(v: bigint | number): this {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt(v));
    this.chunks.push(b);
    return this;
  }

  bool(v: boolean): this {
    return this.u8(v ? 1 : 0);
  }

  /** Fixed-size byte array — no length prefix, matching Rust `[u8; N]`. */
  bytes(v: Uint8Array | Buffer, expect?: number): this {
    if (expect !== undefined && v.length !== expect) {
      throw new Error(`expected ${expect} bytes, got ${v.length}`);
    }
    this.chunks.push(Buffer.from(v));
    return this;
  }

  pubkey(v: PublicKey): this {
    this.chunks.push(v.toBuffer());
    return this;
  }

  /** Rust `Option<T>`: a presence byte, then the value. */
  option<T>(v: T | null | undefined, write: (w: Writer, value: T) => void): this {
    if (v === null || v === undefined) return this.u8(0);
    this.u8(1);
    write(this, v);
    return this;
  }

  array<T>(items: T[], write: (w: Writer, item: T) => void): this {
    for (const it of items) write(this, it);
    return this;
  }

  done(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

// ----------------------------------------------------------------- reading

export class Reader {
  private off = 0;

  constructor(private readonly buf: Buffer) {}

  /** Consume and check the 8-byte account discriminator. */
  expectAccount(name: string): this {
    const want = accountDiscriminator(name);
    const got = this.buf.subarray(0, 8);
    if (!got.equals(want)) {
      throw new Error(
        `not a ${name} account: discriminator ${got.toString('hex')} != ${want.toString('hex')}`,
      );
    }
    this.off = 8;
    return this;
  }

  u8(): number {
    return this.buf.readUInt8(this.bump(1));
  }

  u16(): number {
    return this.buf.readUInt16LE(this.bump(2));
  }

  u32(): number {
    return this.buf.readUInt32LE(this.bump(4));
  }

  u64(): bigint {
    return this.buf.readBigUInt64LE(this.bump(8));
  }

  i64(): bigint {
    return this.buf.readBigInt64LE(this.bump(8));
  }

  bool(): boolean {
    return this.u8() === 1;
  }

  bytes(n: number): Buffer {
    return Buffer.from(this.buf.subarray(this.bump(n), this.off));
  }

  pubkey(): PublicKey {
    return new PublicKey(this.bytes(32));
  }

  /** Rust `Vec<T>`: a u32 length prefix, then that many items. */
  vec<T>(read: (r: Reader) => T): T[] {
    const n = this.u32();
    const out: T[] = new Array(n);
    for (let i = 0; i < n; i++) out[i] = read(this);
    return out;
  }

  array<T>(n: number, read: (r: Reader) => T): T[] {
    const out: T[] = new Array(n);
    for (let i = 0; i < n; i++) out[i] = read(this);
    return out;
  }

  private bump(n: number): number {
    const at = this.off;
    if (at + n > this.buf.length) {
      throw new Error(`read past end: wanted ${n} at ${at} of ${this.buf.length}`);
    }
    this.off = at + n;
    return at;
  }
}

/** Decode a right-padded fixed-width Rust `[u8; N]` back into a string. */
export function unpadString(b: Buffer): string {
  const end = b.indexOf(0);
  return b.subarray(0, end === -1 ? b.length : end).toString('utf8');
}

/** Encode a string into a right-padded fixed-width `[u8; N]`. */
export function padString(s: string, n: number): Buffer {
  const b = Buffer.alloc(n);
  const src = Buffer.from(s, 'utf8');
  if (src.length > n) throw new Error(`"${s}" does not fit in ${n} bytes`);
  src.copy(b);
  return b;
}
