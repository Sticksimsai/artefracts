//! Artefracts — a gacha machine for fractional art, on Solana.
//!
//! Ported from the original Solidity implementation on Robinhood Chain. The
//! economics, the odds ladder and the commit–reveal fairness construction are
//! unchanged; only the execution environment differs.
//!
//! Three properties the original was built around, preserved here:
//!
//! 1. **Published odds.** `Machine.odds_ppm` must sum to exactly 1,000,000 and
//!    is readable before any box is sold. The contract uses the same numbers it
//!    publishes.
//! 2. **Commit–reveal.** A hash chain is committed on-chain before a single
//!    customer exists. Settlement reveals the preimage; the program rejects
//!    anything that does not hash to the current commitment. The operator
//!    cannot choose an outcome.
//! 3. **A refund path that does not need us.** Ten minutes after opening, the
//!    buyer — and only the buyer — can reclaim their money by calling the
//!    program directly. A dead settler cannot trap funds.

// `#[program]` expands to a call to the deprecated `AccountInfo::realloc`.
// That is Anchor's code, not ours, and there is nothing to change here — but
// without this the `-D warnings` gate in CI is permanently red and therefore
// useless. Revisit when Anchor stops emitting it.
#![allow(deprecated)]

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Token, TokenAccount, Transfer};

pub mod errors;
pub mod outcome;
pub mod state;

use errors::ArtefractsError;
use outcome::{derive_entropy, pick_entry, pick_tier, verify_reveal};
use state::*;

declare_id!("ArtF1111111111111111111111111111111111111111");

#[program]
pub mod artefracts {
    use super::*;

    // ---------------------------------------------------------------- admin

    pub fn initialize(
        ctx: Context<Initialize>,
        curator: Pubkey,
        settler: Pubkey,
        desk: Pubkey,
    ) -> Result<()> {
        let cfg = &mut ctx.accounts.config;
        cfg.admin = ctx.accounts.admin.key();
        cfg.curator = curator;
        cfg.settler = settler;
        cfg.desk = desk;
        cfg.treasury = ctx.accounts.treasury.key();
        cfg.usdc_mint = ctx.accounts.usdc_mint.key();
        cfg.cert_count = 0;
        cfg.paused = false;
        cfg.bump = ctx.bumps.config;
        Ok(())
    }

    /// Roles are separated deliberately: the settler holds no USDC, so a
    /// settler key leak lets an attacker settle draws but never profit — the
    /// outcomes are already committed.
    pub fn set_roles(
        ctx: Context<AdminOnly>,
        curator: Option<Pubkey>,
        settler: Option<Pubkey>,
        desk: Option<Pubkey>,
        treasury: Option<Pubkey>,
    ) -> Result<()> {
        let cfg = &mut ctx.accounts.config;
        if let Some(k) = curator {
            cfg.curator = k;
        }
        if let Some(k) = settler {
            cfg.settler = k;
        }
        if let Some(k) = desk {
            cfg.desk = k;
        }
        if let Some(k) = treasury {
            cfg.treasury = k;
        }
        Ok(())
    }

    pub fn set_paused(ctx: Context<AdminOnly>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        Ok(())
    }

    // -------------------------------------------------------------- machine

    pub fn configure_machine(
        ctx: Context<ConfigureMachine>,
        machine_id: u32,
        price: u64,
        odds_ppm: [u32; TIERS],
        floor_usdc: [u64; TIERS],
        cap_usdc: [u64; TIERS],
    ) -> Result<()> {
        let sum: u64 = odds_ppm.iter().map(|v| *v as u64).sum();
        require!(sum == PPM as u64, ArtefractsError::BadOdds);
        for t in 0..TIERS {
            require!(cap_usdc[t] >= floor_usdc[t], ArtefractsError::BadBands);
        }

        let m = &mut ctx.accounts.machine;
        m.machine_id = machine_id;
        m.price = price;
        m.odds_ppm = odds_ppm;
        m.floor_usdc = floor_usdc;
        m.cap_usdc = cap_usdc;
        m.version = m.version.saturating_add(1);
        m.bump = ctx.bumps.machine;

        emit!(MachineConfigured {
            machine_id,
            price,
            odds_ppm,
            version: m.version,
        });
        Ok(())
    }

    pub fn set_machine_active(
        ctx: Context<ConfigureMachine>,
        _machine_id: u32,
        active: bool,
    ) -> Result<()> {
        ctx.accounts.machine.active = active;
        Ok(())
    }

    /// Publish the tip of a keccak hash chain. `length` is the number of seeds
    /// behind it; the cursor counts down as they are revealed.
    ///
    /// Call this before the machine is ever opened. Committing a new chain
    /// while draws are pending will strand them — settle or refund first.
    pub fn commit_seed_chain(
        ctx: Context<ConfigureMachine>,
        _machine_id: u32,
        commitment: [u8; 32],
        length: u64,
    ) -> Result<()> {
        let m = &mut ctx.accounts.machine;
        m.seed_commitment = commitment;
        m.seed_cursor = length;
        emit!(SeedChainCommitted {
            machine_id: m.machine_id,
            commitment,
            length,
        });
        Ok(())
    }

    // -------------------------------------------------------------- artwork

    pub fn register_artwork(
        ctx: Context<RegisterArtwork>,
        artwork_id: u32,
        tier: u8,
        edition_cap: u32,
        mark: u64,
        nav_expires: i64,
        work_id: [u8; 16],
    ) -> Result<()> {
        require!((tier as usize) < TIERS, ArtefractsError::BadBands);
        let a = &mut ctx.accounts.artwork;
        a.artwork_id = artwork_id;
        a.tier = tier;
        a.edition_cap = edition_cap;
        a.minted = 0;
        a.mark = mark;
        a.nav_expires = nav_expires;
        a.weight = DEFAULT_WEIGHT;
        a.work_id = work_id;
        a.bump = ctx.bumps.artwork;

        emit!(ArtworkRegistered {
            artwork_id,
            tier,
            edition_cap,
            mark,
            work_id,
        });
        Ok(())
    }

    pub fn update_nav(
        ctx: Context<UpdateArtwork>,
        _artwork_id: u32,
        mark: u64,
        nav_expires: i64,
    ) -> Result<()> {
        let a = &mut ctx.accounts.artwork;
        a.mark = mark;
        a.nav_expires = nav_expires;
        emit!(NavUpdated {
            artwork_id: a.artwork_id,
            mark,
            nav_expires,
        });
        Ok(())
    }

    /// Weight 1 against a default of 100 makes a work effectively unreachable
    /// without removing it from the pool — removing it would strand any draw
    /// that had already rolled it.
    pub fn set_weight(ctx: Context<UpdateArtwork>, _artwork_id: u32, weight: u32) -> Result<()> {
        ctx.accounts.artwork.weight = weight;
        Ok(())
    }

    // ----------------------------------------------------------- tier pools

    pub fn init_tier_pool(ctx: Context<InitTierPool>, machine_id: u32, tier: u8) -> Result<()> {
        let p = &mut ctx.accounts.pool;
        p.machine_id = machine_id;
        p.tier = tier;
        p.total_weight = 0;
        p.depth = 0;
        p.entries = Vec::new();
        p.bump = ctx.bumps.pool;
        Ok(())
    }

    /// Commit `units` shares of a work to a machine's prize pool. The vault can
    /// never promise more shares than the edition holds.
    pub fn commit_to_pool(
        ctx: Context<CommitToPool>,
        _machine_id: u32,
        _tier: u8,
        units: u32,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let art = &ctx.accounts.artwork;
        require!(art.nav_expires > now, ArtefractsError::NavStale);

        let pool = &mut ctx.accounts.pool;
        require!(art.tier == pool.tier, ArtefractsError::AccountMismatch);
        require!(
            pool.entries.len() < MAX_POOL_ENTRIES,
            ArtefractsError::PoolFull
        );

        // Shares already committed to this pool for this work, plus already
        // minted, may never exceed the edition cap.
        let existing: u32 = pool
            .entries
            .iter()
            .find(|e| e.artwork_id == art.artwork_id)
            .map(|e| e.remaining)
            .unwrap_or(0);
        let total = existing
            .checked_add(units)
            .ok_or(ArtefractsError::Overflow)?
            .checked_add(art.minted)
            .ok_or(ArtefractsError::Overflow)?;
        require!(
            total <= art.edition_cap,
            ArtefractsError::InsufficientUncommitted
        );

        match pool
            .entries
            .iter_mut()
            .find(|e| e.artwork_id == art.artwork_id)
        {
            Some(entry) => {
                entry.remaining = entry
                    .remaining
                    .checked_add(units)
                    .ok_or(ArtefractsError::Overflow)?;
                entry.weight = art.weight;
            }
            None => {
                pool.entries.push(PoolEntry {
                    artwork_id: art.artwork_id,
                    weight: art.weight,
                    remaining: units,
                });
                pool.total_weight = pool
                    .total_weight
                    .checked_add(art.weight as u64)
                    .ok_or(ArtefractsError::Overflow)?;
            }
        }
        pool.depth = pool
            .depth
            .checked_add(units as u64)
            .ok_or(ArtefractsError::Overflow)?;

        emit!(CommittedToPool {
            machine_id: pool.machine_id,
            tier: pool.tier,
            artwork_id: art.artwork_id,
            units,
            depth: pool.depth,
        });
        Ok(())
    }

    // ----------------------------------------------------------------- draw

    /// Take payment and record the draw. The money sits in escrow — it does not
    /// reach the treasury until the draw settles, which is what makes the
    /// refund path honest.
    pub fn open_box(ctx: Context<OpenBox>, client_seed: [u8; 32]) -> Result<()> {
        let cfg = &ctx.accounts.config;
        require!(!cfg.paused, ArtefractsError::Paused);

        let machine = &mut ctx.accounts.machine;
        require!(machine.active, ArtefractsError::MachineInactive);
        require!(machine.seed_cursor > 0, ArtefractsError::SeedChainExhausted);

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.buyer_usdc.to_account_info(),
                    to: ctx.accounts.escrow_usdc.to_account_info(),
                    authority: ctx.accounts.buyer.to_account_info(),
                },
            ),
            machine.price,
        )?;

        let draw_id = machine
            .draw_count
            .checked_add(1)
            .ok_or(ArtefractsError::Overflow)?;
        machine.draw_count = draw_id;

        let d = &mut ctx.accounts.draw;
        d.draw_id = draw_id;
        d.machine_id = machine.machine_id;
        d.user = ctx.accounts.buyer.key();
        d.client_seed = client_seed;
        d.paid = machine.price;
        d.opened_at = Clock::get()?.unix_timestamp;
        d.status = DrawStatus::Pending as u8;
        d.prior_commitment = machine.seed_commitment;
        d.bump = ctx.bumps.draw;

        emit!(BoxOpened {
            draw_id,
            machine_id: machine.machine_id,
            user: d.user,
            client_seed,
            paid: d.paid,
            prior_commitment: d.prior_commitment,
            opened_at: d.opened_at,
        });
        Ok(())
    }

    /// Reveal the next seed and resolve the draw.
    ///
    /// The program verifies `keccak(server_seed) == machine.seed_commitment`
    /// and rejects anything else, so there is no seed the operator could
    /// substitute to steer an outcome. The commitment then advances to the
    /// revealed value, which is the preimage of the next link.
    pub fn settle_draw(ctx: Context<SettleDraw>, server_seed: [u8; 32]) -> Result<()> {
        let draw = &mut ctx.accounts.draw;
        require!(
            draw.status == DrawStatus::Pending as u8,
            ArtefractsError::AlreadySettled
        );

        let machine = &mut ctx.accounts.machine;
        require!(
            verify_reveal(&server_seed, &machine.seed_commitment),
            ArtefractsError::BadSeed
        );

        // ---- outcome -------------------------------------------------------
        // Derived from the revealed seed, the buyer's seed and the draw id.
        // Neither side controls it: we committed before knowing their seed,
        // they contributed after the commitment was already published. See
        // `outcome.rs` — the whole algorithm is five lines a verifier can
        // reimplement from on-chain data alone.
        let entropy = derive_entropy(&server_seed, &draw.client_seed, draw.draw_id);
        let tier = pick_tier(&entropy, &machine.odds_ppm).ok_or(ArtefractsError::BadOdds)?;

        let pool = &mut ctx.accounts.pool;
        require!(pool.tier as usize == tier, ArtefractsError::AccountMismatch);
        require!(pool.depth > 0, ArtefractsError::TierEmpty);

        // An exhausted tier reverts rather than silently downgrading the buyer
        // to a lower class. They refund at the deadline.
        let idx = pick_entry(&entropy, &pool.entries).ok_or(ArtefractsError::TierEmpty)?;

        let artwork = &mut ctx.accounts.artwork;
        require!(
            artwork.artwork_id == pool.entries[idx].artwork_id,
            ArtefractsError::AccountMismatch
        );
        require!(
            artwork.minted < artwork.edition_cap,
            ArtefractsError::EditionExhausted
        );

        pool.entries[idx].remaining -= 1;
        pool.depth -= 1;
        artwork.minted += 1;
        let serial = artwork.minted;

        // ---- certificate ---------------------------------------------------
        let cfg = &mut ctx.accounts.config;
        cfg.cert_count = cfg
            .cert_count
            .checked_add(1)
            .ok_or(ArtefractsError::Overflow)?;

        let cert = &mut ctx.accounts.certificate;
        cert.cert_id = cfg.cert_count;
        cert.artwork_id = artwork.artwork_id;
        cert.owner = draw.user;
        cert.shares = 1;
        cert.mint_value = artwork.mark;
        cert.serial = serial;
        cert.machine_id = machine.machine_id;
        cert.draw_id = draw.draw_id;
        cert.minted_at = Clock::get()?.unix_timestamp;
        cert.redeemed = false;
        cert.bump = ctx.bumps.certificate;

        // ---- money ---------------------------------------------------------
        // Only now does the payment leave escrow.
        let machine_id_bytes = machine.machine_id.to_le_bytes();
        let escrow_seeds: &[&[u8]] = &[
            b"escrow",
            machine_id_bytes.as_ref(),
            &[ctx.bumps.escrow_authority],
        ];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.escrow_usdc.to_account_info(),
                    to: ctx.accounts.treasury_usdc.to_account_info(),
                    authority: ctx.accounts.escrow_authority.to_account_info(),
                },
                &[escrow_seeds],
            ),
            draw.paid,
        )?;

        // ---- advance the chain ---------------------------------------------
        machine.seed_commitment = server_seed;
        machine.seed_cursor = machine.seed_cursor.saturating_sub(1);

        draw.status = DrawStatus::Settled as u8;
        draw.won_artwork = artwork.artwork_id;
        draw.won_tier = tier as u8;
        draw.serial = serial;
        draw.server_seed = server_seed;

        emit!(DrawSettled {
            draw_id: draw.draw_id,
            user: draw.user,
            artwork_id: artwork.artwork_id,
            tier: tier as u8,
            serial,
            cert_id: cert.cert_id,
            mark: cert.mint_value,
            server_seed,
        });
        Ok(())
    }

    /// Reclaim payment for a draw that was never settled.
    ///
    /// Callable only by the buyer, only after the deadline. It does not require
    /// the operator to be alive, awake or cooperative — which is the point.
    pub fn refund_unsettled(ctx: Context<RefundUnsettled>) -> Result<()> {
        let draw = &mut ctx.accounts.draw;
        require!(
            draw.status == DrawStatus::Pending as u8,
            ArtefractsError::AlreadySettled
        );
        require!(
            draw.user == ctx.accounts.buyer.key(),
            ArtefractsError::NotYourDraw
        );
        let now = Clock::get()?.unix_timestamp;
        require!(
            now >= draw.opened_at + SETTLE_DEADLINE_SECS,
            ArtefractsError::TooEarly
        );

        let machine_id_bytes = draw.machine_id.to_le_bytes();
        let escrow_seeds: &[&[u8]] = &[
            b"escrow",
            machine_id_bytes.as_ref(),
            &[ctx.bumps.escrow_authority],
        ];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.escrow_usdc.to_account_info(),
                    to: ctx.accounts.buyer_usdc.to_account_info(),
                    authority: ctx.accounts.escrow_authority.to_account_info(),
                },
                &[escrow_seeds],
            ),
            draw.paid,
        )?;

        draw.status = DrawStatus::Refunded as u8;

        emit!(DrawRefunded {
            draw_id: draw.draw_id,
            user: draw.user,
            amount: draw.paid,
        });
        Ok(())
    }

    // ----------------------------------------------------------------- desk

    /// The standing bid: the desk buys any unredeemed certificate at a
    /// published fraction of its mark, paid immediately.
    ///
    /// `bid_bps` is passed by the desk rather than fixed in the program so the
    /// published rate can change without a redeploy — but it is emitted on
    /// every trade, so a change is visible on-chain.
    pub fn desk_acquire(ctx: Context<DeskAcquire>, bid_bps: u16) -> Result<()> {
        let cert = &mut ctx.accounts.certificate;
        require!(!cert.redeemed, ArtefractsError::AlreadyRedeemed);
        require!(
            cert.owner == ctx.accounts.seller.key(),
            ArtefractsError::NotYourDraw
        );

        let artwork = &ctx.accounts.artwork;
        require!(
            artwork.artwork_id == cert.artwork_id,
            ArtefractsError::AccountMismatch
        );

        let bid = (artwork.mark as u128)
            .checked_mul(cert.shares as u128)
            .ok_or(ArtefractsError::Overflow)?
            .checked_mul(bid_bps as u128)
            .ok_or(ArtefractsError::Overflow)?
            / 10_000u128;
        let bid = u64::try_from(bid).map_err(|_| ArtefractsError::Overflow)?;

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.desk_usdc.to_account_info(),
                    to: ctx.accounts.seller_usdc.to_account_info(),
                    authority: ctx.accounts.desk.to_account_info(),
                },
            ),
            bid,
        )?;

        cert.owner = ctx.accounts.desk.key();

        emit!(DeskTrade {
            cert_id: cert.cert_id,
            seller: ctx.accounts.seller.key(),
            artwork_id: cert.artwork_id,
            mark: artwork.mark,
            bid_bps,
            paid: bid,
        });
        Ok(())
    }

    /// Move a certificate between wallets. Blocked once redeemed: the record
    /// and the physical card must not be able to separate.
    pub fn transfer_certificate(ctx: Context<TransferCertificate>, to: Pubkey) -> Result<()> {
        let cert = &mut ctx.accounts.certificate;
        require!(!cert.redeemed, ArtefractsError::AlreadyRedeemed);
        require!(
            cert.owner == ctx.accounts.owner.key(),
            ArtefractsError::NotYourDraw
        );
        cert.owner = to;
        emit!(CertificateTransferred {
            cert_id: cert.cert_id,
            from: ctx.accounts.owner.key(),
            to,
        });
        Ok(())
    }

    // ------------------------------------------------------------ redeem

    /// Lock a certificate to its physical card, permanently.
    ///
    /// Provenance only means something if it cannot fork into one person
    /// holding the record and another holding the object.
    pub fn claim_redemption(ctx: Context<ClaimRedemption>) -> Result<()> {
        let cert = &mut ctx.accounts.certificate;
        require!(!cert.redeemed, ArtefractsError::AlreadyRedeemed);
        require!(
            cert.owner == ctx.accounts.owner.key(),
            ArtefractsError::NotYourDraw
        );
        cert.redeemed = true;
        emit!(Redeemed {
            cert_id: cert.cert_id,
            owner: cert.owner,
            serial: cert.serial,
            artwork_id: cert.artwork_id,
        });
        Ok(())
    }
}

// =========================================================== account contexts

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = Config::LEN,
        seeds = [b"config"],
        bump
    )]
    pub config: Account<'info, Config>,
    /// CHECK: treasury USDC token account, validated off-chain at setup
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: the USDC mint this deployment accepts
    pub usdc_mint: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    #[account(constraint = admin.key() == config.admin @ ArtefractsError::Unauthorized)]
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(machine_id: u32)]
pub struct ConfigureMachine<'info> {
    #[account(mut, constraint = operator.key() == config.admin @ ArtefractsError::Unauthorized)]
    pub operator: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        init_if_needed,
        payer = operator,
        space = Machine::LEN,
        seeds = [b"machine", machine_id.to_le_bytes().as_ref()],
        bump
    )]
    pub machine: Account<'info, Machine>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(artwork_id: u32)]
pub struct RegisterArtwork<'info> {
    #[account(mut, constraint = curator.key() == config.curator @ ArtefractsError::Unauthorized)]
    pub curator: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = curator,
        space = Artwork::LEN,
        seeds = [b"artwork", artwork_id.to_le_bytes().as_ref()],
        bump
    )]
    pub artwork: Account<'info, Artwork>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(artwork_id: u32)]
pub struct UpdateArtwork<'info> {
    #[account(constraint = curator.key() == config.curator @ ArtefractsError::Unauthorized)]
    pub curator: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [b"artwork", artwork_id.to_le_bytes().as_ref()],
        bump = artwork.bump
    )]
    pub artwork: Account<'info, Artwork>,
}

#[derive(Accounts)]
#[instruction(machine_id: u32, tier: u8)]
pub struct InitTierPool<'info> {
    #[account(mut, constraint = curator.key() == config.curator @ ArtefractsError::Unauthorized)]
    pub curator: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = curator,
        space = TierPool::LEN,
        seeds = [b"pool", machine_id.to_le_bytes().as_ref(), &[tier]],
        bump
    )]
    pub pool: Account<'info, TierPool>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(machine_id: u32, tier: u8)]
pub struct CommitToPool<'info> {
    #[account(constraint = curator.key() == config.curator @ ArtefractsError::Unauthorized)]
    pub curator: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [b"pool", machine_id.to_le_bytes().as_ref(), &[tier]],
        bump = pool.bump
    )]
    pub pool: Account<'info, TierPool>,
    #[account(mut)]
    pub artwork: Account<'info, Artwork>,
}

#[derive(Accounts)]
pub struct OpenBox<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [b"machine", machine.machine_id.to_le_bytes().as_ref()],
        bump = machine.bump
    )]
    pub machine: Account<'info, Machine>,
    #[account(
        init,
        payer = buyer,
        space = Draw::LEN,
        seeds = [
            b"draw",
            machine.machine_id.to_le_bytes().as_ref(),
            (machine.draw_count + 1).to_le_bytes().as_ref()
        ],
        bump
    )]
    pub draw: Account<'info, Draw>,
    #[account(mut, constraint = buyer_usdc.owner == buyer.key())]
    pub buyer_usdc: Account<'info, TokenAccount>,
    /// CHECK: PDA that owns the escrow token account
    #[account(seeds = [b"escrow", machine.machine_id.to_le_bytes().as_ref()], bump)]
    pub escrow_authority: UncheckedAccount<'info>,
    #[account(mut, constraint = escrow_usdc.owner == escrow_authority.key())]
    pub escrow_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SettleDraw<'info> {
    #[account(mut, constraint = settler.key() == config.settler @ ArtefractsError::Unauthorized)]
    pub settler: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [b"machine", machine.machine_id.to_le_bytes().as_ref()],
        bump = machine.bump
    )]
    pub machine: Account<'info, Machine>,
    #[account(
        mut,
        seeds = [
            b"draw",
            draw.machine_id.to_le_bytes().as_ref(),
            draw.draw_id.to_le_bytes().as_ref()
        ],
        bump = draw.bump
    )]
    pub draw: Account<'info, Draw>,
    /// The tier pool the entropy selected. The settler supplies it, but the
    /// program checks it matches the rolled tier, so a wrong pool reverts.
    #[account(mut)]
    pub pool: Account<'info, TierPool>,
    #[account(mut)]
    pub artwork: Account<'info, Artwork>,
    #[account(
        init,
        payer = settler,
        space = Certificate::LEN,
        seeds = [b"cert", (config.cert_count + 1).to_le_bytes().as_ref()],
        bump
    )]
    pub certificate: Account<'info, Certificate>,
    /// CHECK: escrow PDA authority
    #[account(seeds = [b"escrow", draw.machine_id.to_le_bytes().as_ref()], bump)]
    pub escrow_authority: UncheckedAccount<'info>,
    #[account(mut, constraint = escrow_usdc.owner == escrow_authority.key())]
    pub escrow_usdc: Account<'info, TokenAccount>,
    #[account(mut, constraint = treasury_usdc.key() == config.treasury @ ArtefractsError::AccountMismatch)]
    pub treasury_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RefundUnsettled<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(
        mut,
        seeds = [
            b"draw",
            draw.machine_id.to_le_bytes().as_ref(),
            draw.draw_id.to_le_bytes().as_ref()
        ],
        bump = draw.bump
    )]
    pub draw: Account<'info, Draw>,
    #[account(mut, constraint = buyer_usdc.owner == buyer.key())]
    pub buyer_usdc: Account<'info, TokenAccount>,
    /// CHECK: escrow PDA authority
    #[account(seeds = [b"escrow", draw.machine_id.to_le_bytes().as_ref()], bump)]
    pub escrow_authority: UncheckedAccount<'info>,
    #[account(mut, constraint = escrow_usdc.owner == escrow_authority.key())]
    pub escrow_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct DeskAcquire<'info> {
    #[account(mut, constraint = desk.key() == config.desk @ ArtefractsError::Unauthorized)]
    pub desk: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: the wallet selling the certificate; paid, does not sign
    pub seller: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [b"cert", certificate.cert_id.to_le_bytes().as_ref()],
        bump = certificate.bump
    )]
    pub certificate: Account<'info, Certificate>,
    pub artwork: Account<'info, Artwork>,
    #[account(mut, constraint = desk_usdc.owner == desk.key())]
    pub desk_usdc: Account<'info, TokenAccount>,
    #[account(mut, constraint = seller_usdc.owner == seller.key())]
    pub seller_usdc: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct TransferCertificate<'info> {
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [b"cert", certificate.cert_id.to_le_bytes().as_ref()],
        bump = certificate.bump
    )]
    pub certificate: Account<'info, Certificate>,
}

#[derive(Accounts)]
pub struct ClaimRedemption<'info> {
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [b"cert", certificate.cert_id.to_le_bytes().as_ref()],
        bump = certificate.bump
    )]
    pub certificate: Account<'info, Certificate>,
}

// ==================================================================== events

#[event]
pub struct MachineConfigured {
    pub machine_id: u32,
    pub price: u64,
    pub odds_ppm: [u32; TIERS],
    pub version: u32,
}

#[event]
pub struct SeedChainCommitted {
    pub machine_id: u32,
    pub commitment: [u8; 32],
    pub length: u64,
}

#[event]
pub struct ArtworkRegistered {
    pub artwork_id: u32,
    pub tier: u8,
    pub edition_cap: u32,
    pub mark: u64,
    pub work_id: [u8; 16],
}

#[event]
pub struct NavUpdated {
    pub artwork_id: u32,
    pub mark: u64,
    pub nav_expires: i64,
}

#[event]
pub struct CommittedToPool {
    pub machine_id: u32,
    pub tier: u8,
    pub artwork_id: u32,
    pub units: u32,
    pub depth: u64,
}

#[event]
pub struct BoxOpened {
    pub draw_id: u64,
    pub machine_id: u32,
    pub user: Pubkey,
    pub client_seed: [u8; 32],
    pub paid: u64,
    pub prior_commitment: [u8; 32],
    pub opened_at: i64,
}

#[event]
pub struct DrawSettled {
    pub draw_id: u64,
    pub user: Pubkey,
    pub artwork_id: u32,
    pub tier: u8,
    pub serial: u32,
    pub cert_id: u64,
    pub mark: u64,
    pub server_seed: [u8; 32],
}

#[event]
pub struct DrawRefunded {
    pub draw_id: u64,
    pub user: Pubkey,
    pub amount: u64,
}

#[event]
pub struct DeskTrade {
    pub cert_id: u64,
    pub seller: Pubkey,
    pub artwork_id: u32,
    pub mark: u64,
    pub bid_bps: u16,
    pub paid: u64,
}

#[event]
pub struct CertificateTransferred {
    pub cert_id: u64,
    pub from: Pubkey,
    pub to: Pubkey,
}

#[event]
pub struct Redeemed {
    pub cert_id: u64,
    pub owner: Pubkey,
    pub serial: u32,
    pub artwork_id: u32,
}
