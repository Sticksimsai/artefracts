/**
 * Postgres schema.
 *
 * The database is a cache and an operational ledger, never the source of truth:
 * every row here can be rebuilt from chain state, and `scripts/reconcile-ledger.ts`
 * proves it on a schedule. That ordering matters — on day one a certificate-id /
 * artwork-id mix-up showed collectors somebody else's artwork on their own
 * certificate, which is worse than showing nothing, because nothing is obviously
 * broken and the wrong picture is not.
 */

import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  doublePrecision,
  bigint,
  jsonb,
  index,
  pgEnum,
  primaryKey,
} from 'drizzle-orm/pg-core';

export const drawStatus = pgEnum('draw_status', ['pending', 'settled', 'refunded', 'failed']);

/** The published ladder. Slots 0 and 4 are unused in Season I but the array
 *  shape on-chain has five, so the names line up with the indices. */
export const tierEnum = pgEnum('tier', ['UNUSED_0', 'COMMON', 'RARITY', 'CROWN', 'UNUSED_4']);

export const redemptionStatus = pgEnum('redemption_status', [
  'ordered',
  'printing',
  'dispatched',
  'delivered',
  'cancelled',
]);

// --------------------------------------------------------------------- vault

export const artworks = pgTable(
  'artworks',
  {
    artworkId: integer('artwork_id').primaryKey(),
    workId: text('work_id').notNull(), // 'GC-022', 'S1-141'
    title: text('title').notNull(),
    tier: integer('tier').notNull(),
    editionCap: integer('edition_cap').notNull(),
    minted: integer('minted').notNull().default(0),
    /** Base units, 6 dp. Mirrors the on-chain mark exactly — never a float. */
    markBase: bigint('mark_base', { mode: 'bigint' }).notNull(),
    navExpiresAt: timestamp('nav_expires_at', { withTimezone: true }).notNull(),
    weight: integer('weight').notNull().default(100),
    grade: text('grade'), // 'COMMON 7' | 'RARITY 10' | 'CROWN X'
    imageUrl: text('image_url'),
    slabUrl: text('slab_url'),
    acquired: boolean('acquired').notNull().default(false),
    provenance: jsonb('provenance'),
  },
  (t) => ({
    byTier: index('artworks_tier_idx').on(t.tier),
    byWorkId: index('artworks_work_id_idx').on(t.workId),
  }),
);

export const machines = pgTable('machines', {
  machineId: integer('machine_id').primaryKey(),
  name: text('name').notNull(),
  priceBase: bigint('price_base', { mode: 'bigint' }).notNull(),
  oddsPpm: jsonb('odds_ppm').notNull().$type<number[]>(),
  version: integer('version').notNull().default(1),
  active: boolean('active').notNull().default(false),
  seedCommitment: text('seed_commitment'),
  seedCursor: bigint('seed_cursor', { mode: 'number' }),
  drawCount: bigint('draw_count', { mode: 'number' }).notNull().default(0),
  /** Published EV as a fraction of price. $18.50 on $25 is 0.74. */
  publishedEvRatio: doublePrecision('published_ev_ratio').notNull().default(0.74),
});

export const poolEntries = pgTable(
  'pool_entries',
  {
    machineId: integer('machine_id').notNull(),
    tier: integer('tier').notNull(),
    artworkId: integer('artwork_id').notNull(),
    weight: integer('weight').notNull(),
    remaining: integer('remaining').notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.machineId, t.tier, t.artworkId] }),
  }),
);

// --------------------------------------------------------------------- draws

export const draws = pgTable(
  'draws',
  {
    drawId: bigint('draw_id', { mode: 'number' }).primaryKey(),
    machineId: integer('machine_id').notNull(),
    user: text('user').notNull(), // base58 pubkey, stored verbatim — case matters
    clientSeed: text('client_seed').notNull(),
    paidBase: bigint('paid_base', { mode: 'bigint' }).notNull(),
    status: drawStatus('status').notNull().default('pending'),
    seedIndex: integer('seed_index'),
    serverSeed: text('server_seed'),
    priorCommitment: text('prior_commitment'),
    wonTier: integer('won_tier'),
    wonArtworkId: integer('won_artwork_id'),
    serial: integer('serial'),
    certId: bigint('cert_id', { mode: 'number' }),
    settleSig: text('settle_sig'),
    refundSig: text('refund_sig'),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    /** Posted to X by the pull bot. Claimed before posting, not after — two
     *  overlapping polls once posted every pull twice. */
    postedAt: timestamp('posted_at', { withTimezone: true }),
    postClaimedAt: timestamp('post_claimed_at', { withTimezone: true }),
  },
  (t) => ({
    byUser: index('draws_user_idx').on(t.user, t.openedAt),
    byStatus: index('draws_status_idx').on(t.status),
    byMachine: index('draws_machine_idx').on(t.machineId, t.drawId),
  }),
);

export const certificates = pgTable(
  'certificates',
  {
    certId: bigint('cert_id', { mode: 'number' }).primaryKey(),
    artworkId: integer('artwork_id').notNull(),
    owner: text('owner').notNull(),
    shares: integer('shares').notNull().default(1),
    mintValueBase: bigint('mint_value_base', { mode: 'bigint' }).notNull(),
    serial: integer('serial').notNull(),
    machineId: integer('machine_id').notNull(),
    drawId: bigint('draw_id', { mode: 'number' }).notNull(),
    redeemed: boolean('redeemed').notNull().default(false),
    mintedAt: timestamp('minted_at', { withTimezone: true }).notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byOwner: index('certs_owner_idx').on(t.owner),
    byArtwork: index('certs_artwork_idx').on(t.artworkId),
  }),
);

export const deskTrades = pgTable('desk_trades', {
  id: text('id').primaryKey(),
  certId: bigint('cert_id', { mode: 'number' }).notNull(),
  seller: text('seller').notNull(),
  artworkId: integer('artwork_id').notNull(),
  markBase: bigint('mark_base', { mode: 'bigint' }).notNull(),
  bidBps: integer('bid_bps').notNull(),
  paidBase: bigint('paid_base', { mode: 'bigint' }).notNull(),
  sig: text('sig').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------- redemption

export const redemptions = pgTable(
  'redemptions',
  {
    orderNo: integer('order_no').primaryKey().generatedAlwaysAsIdentity(),
    certId: bigint('cert_id', { mode: 'number' }).notNull(),
    owner: text('owner').notNull(),
    status: redemptionStatus('status').notNull().default('ordered'),
    /** The lock lands at order time, not at shipping: otherwise a holder could
     *  order a card and sell the certificate to the desk while it was being
     *  printed, and we would ship a card for a certificate they no longer own. */
    lockSig: text('lock_sig'),
    name: text('name').notNull(),
    line1: text('line1').notNull(),
    line2: text('line2'),
    city: text('city').notNull(),
    region: text('region'),
    postcode: text('postcode').notNull(),
    country: text('country').notNull(),
    email: text('email'),
    chipUid: text('chip_uid'),
    trackingRef: text('tracking_ref'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  },
  (t) => ({
    byStatus: index('redemptions_status_idx').on(t.status),
    byCert: index('redemptions_cert_idx').on(t.certId),
  }),
);

// ----------------------------------------------------------------- operations

export const seedChains = pgTable('seed_chains', {
  chainId: text('chain_id').primaryKey(),
  machineId: integer('machine_id').notNull(),
  commitment: text('commitment').notNull(),
  startIndex: integer('start_index').notNull(),
  cursor: integer('cursor').notNull(),
  committedSig: text('committed_sig'),
  provider: text('provider').notNull(),
  active: boolean('active').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Every reconciliation run, including the clean ones. A ledger nobody watched
 *  being kept is worth less than one with discrepancies in it. */
export const reconciliations = pgTable('reconciliations', {
  id: text('id').primaryKey(),
  ranAt: timestamp('ran_at', { withTimezone: true }).notNull().defaultNow(),
  certsOnChain: integer('certs_on_chain').notNull(),
  certsInDb: integer('certs_in_db').notNull(),
  drawsOnChain: integer('draws_on_chain').notNull(),
  drawsInDb: integer('draws_in_db').notNull(),
  discrepancies: jsonb('discrepancies'),
  clean: boolean('clean').notNull(),
});

export const cursors = pgTable('cursors', {
  name: text('name').primaryKey(),
  value: bigint('value', { mode: 'number' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
