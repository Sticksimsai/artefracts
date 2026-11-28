use anchor_lang::prelude::*;

/// Number of tier slots. Index 0 and 4 are unused in the Season I ladder but
/// kept so the shape matches the published odds array exactly.
pub const TIERS: usize = 5;

/// Parts-per-million denominator. Odds must sum to exactly this.
pub const PPM: u32 = 1_000_000;

/// How long a draw may sit unsettled before the buyer can take their money
/// back. This is the single most important constant in the program: it means a
/// dead settler cannot trap anyone's funds.
pub const SETTLE_DEADLINE_SECS: i64 = 600;

/// Default per-artwork draw weight. A work set to 1 against this is still
/// reachable but vanishingly rare — the escape hatch for retiring a work
/// without stranding draws.
pub const DEFAULT_WEIGHT: u32 = 100;

/// Upper bound on works held in one tier pool.
///
/// Season I's common tier is 500 works, so this is ample. The ceiling is set by
/// Solana rather than by us: an account created through a CPI to the system
/// program cannot exceed 10,240 bytes, and 840 entries puts `TierPool` at
/// 10,114. Raising it past ~850 would make the pool un-creatable.
pub const MAX_POOL_ENTRIES: usize = 840;

#[account]
pub struct Config {
    pub admin: Pubkey,
    pub curator: Pubkey,
    pub settler: Pubkey,
    pub desk: Pubkey,
    /// USDC token account that settled box revenue is swept into.
    pub treasury: Pubkey,
    pub usdc_mint: Pubkey,
    /// Monotonic certificate counter.
    pub cert_count: u64,
    pub paused: bool,
    pub bump: u8,
}

impl Config {
    pub const LEN: usize = 8 + 32 * 6 + 8 + 1 + 1;
}

#[account]
pub struct Machine {
    pub machine_id: u32,
    /// Box price in USDC base units (6 dp). 25_000_000 == $25.00
    pub price: u64,
    /// Probability of each tier in ppm. Must sum to PPM.
    pub odds_ppm: [u32; TIERS],
    pub floor_usdc: [u64; TIERS],
    pub cap_usdc: [u64; TIERS],
    pub active: bool,
    /// Bumped on every reconfigure so clients can detect a change.
    pub version: u32,
    /// keccak256 of the next seed to be revealed. Published before any box is
    /// sold and advanced only by a valid reveal.
    pub seed_commitment: [u8; 32],
    /// Index of the next seed in the hash chain. Counts down.
    pub seed_cursor: u64,
    pub draw_count: u64,
    pub bump: u8,
}

impl Machine {
    pub const LEN: usize =
        8 + 4 + 8 + (4 * TIERS) + (8 * TIERS) + (8 * TIERS) + 1 + 4 + 32 + 8 + 8 + 1;
}

#[account]
pub struct Artwork {
    pub artwork_id: u32,
    pub tier: u8,
    pub edition_cap: u32,
    pub minted: u32,
    /// Published valuation in USDC base units — "the mark".
    pub mark: u64,
    /// Unix seconds after which the mark is stale and the work cannot be
    /// committed to a pool.
    pub nav_expires: i64,
    pub weight: u32,
    /// Off-chain work id, e.g. "GC-022". Right-padded with zeroes.
    pub work_id: [u8; 16],
    pub bump: u8,
}

impl Artwork {
    pub const LEN: usize = 8 + 4 + 1 + 4 + 4 + 8 + 8 + 4 + 16 + 1;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default)]
pub struct PoolEntry {
    pub artwork_id: u32,
    pub weight: u32,
    /// Shares still available to mint from this work in this pool.
    pub remaining: u32,
}

#[account]
pub struct TierPool {
    pub machine_id: u32,
    pub tier: u8,
    pub total_weight: u64,
    /// Sum of `remaining` across entries — the tier's depth.
    pub depth: u64,
    pub entries: Vec<PoolEntry>,
    pub bump: u8,
}

impl TierPool {
    pub const LEN: usize = 8 + 4 + 1 + 8 + 8 + 4 + (12 * MAX_POOL_ENTRIES) + 1;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq)]
pub enum DrawStatus {
    Pending,
    Settled,
    Refunded,
}

#[account]
pub struct Draw {
    pub draw_id: u64,
    pub machine_id: u32,
    pub user: Pubkey,
    /// Contributed by the buyer's browser. The operator cannot know it before
    /// the commitment is already published.
    pub client_seed: [u8; 32],
    pub paid: u64,
    pub opened_at: i64,
    pub status: u8,
    pub won_artwork: u32,
    pub won_tier: u8,
    pub serial: u32,
    /// Revealed at settlement. Published forever so anyone can recompute.
    pub server_seed: [u8; 32],
    /// The commitment this draw was opened against.
    pub prior_commitment: [u8; 32],
    pub bump: u8,
}

impl Draw {
    pub const LEN: usize = 8 + 8 + 4 + 32 + 32 + 8 + 8 + 1 + 4 + 1 + 4 + 32 + 32 + 1;
}

#[account]
pub struct Certificate {
    pub cert_id: u64,
    pub artwork_id: u32,
    pub owner: Pubkey,
    pub shares: u32,
    /// Value of the fragment at the moment it was minted.
    pub mint_value: u64,
    /// Position within the edition. 1-indexed.
    pub serial: u32,
    pub machine_id: u32,
    pub draw_id: u64,
    pub minted_at: i64,
    /// Once true the certificate is locked to its physical card: it can never
    /// be sold to the desk or transferred again.
    pub redeemed: bool,
    pub bump: u8,
}

impl Certificate {
    pub const LEN: usize = 8 + 8 + 4 + 32 + 4 + 8 + 4 + 4 + 8 + 8 + 1 + 1;
}
