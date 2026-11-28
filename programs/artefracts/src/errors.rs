use anchor_lang::prelude::*;

#[error_code]
pub enum ArtefractsError {
    #[msg("Odds must sum to exactly 1,000,000 ppm")]
    BadOdds,
    #[msg("Tier cap is below its floor")]
    BadBands,
    #[msg("Machine is not accepting boxes")]
    MachineInactive,
    #[msg("Protocol is paused")]
    Paused,
    #[msg("The rolled tier has no inventory")]
    TierEmpty,
    #[msg("Draw is already settled or refunded")]
    AlreadySettled,
    #[msg("Revealed seed does not hash to the published commitment")]
    BadSeed,
    #[msg("Not the owner of this draw")]
    NotYourDraw,
    #[msg("The settle deadline has not passed yet")]
    TooEarly,
    #[msg("Valuation has expired and must be refreshed before committing")]
    NavStale,
    #[msg("Not enough uncommitted shares")]
    InsufficientUncommitted,
    #[msg("Tier pool is full")]
    PoolFull,
    #[msg("Artwork is already in this pool")]
    AlreadyInPool,
    #[msg("Edition is exhausted")]
    EditionExhausted,
    #[msg("Certificate has been redeemed and is locked to its card")]
    AlreadyRedeemed,
    #[msg("Caller does not hold the required role")]
    Unauthorized,
    #[msg("Seed chain is exhausted")]
    SeedChainExhausted,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Account does not match the expected record")]
    AccountMismatch,
}
