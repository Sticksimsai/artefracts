//! Outcome derivation, as pure functions.
//!
//! This is the part of the program that decides what a box contains, so it is
//! deliberately kept free of accounts, clocks and CPI: it takes bytes in and
//! returns a tier and an index. That makes it testable off-chain, which matters
//! because it is also the part anyone verifying a draw has to reimplement.
//!
//! A verifier reproducing a settled draw needs exactly three things, all of
//! which are published on-chain forever: the revealed `server_seed`, the
//! buyer's `client_seed`, and the `draw_id`. The functions below are the whole
//! algorithm.

use anchor_lang::solana_program::keccak;

use crate::state::{PoolEntry, PPM, TIERS};

/// The 32 bytes every other decision is drawn from.
///
/// Big-endian draw id so the byte layout matches the original Solidity
/// implementation's `abi.encodePacked(seed, clientSeed, drawId)` — a draw
/// settled on Robinhood Chain and a draw settled here derive identically from
/// the same inputs.
pub fn derive_entropy(server_seed: &[u8; 32], client_seed: &[u8; 32], draw_id: u64) -> [u8; 32] {
    keccak::hashv(&[server_seed, client_seed, &draw_id.to_be_bytes()]).0
}

/// Which class the box landed in.
///
/// First four bytes, big-endian, modulo one million, walked against the
/// cumulative published odds. `odds_ppm` is validated to sum to exactly `PPM`
/// when the machine is configured, so this always resolves.
pub fn pick_tier(entropy: &[u8; 32], odds_ppm: &[u32; TIERS]) -> Option<usize> {
    let roll = u32::from_be_bytes([entropy[0], entropy[1], entropy[2], entropy[3]]) % PPM;
    let mut acc: u32 = 0;
    for (t, ppm) in odds_ppm.iter().enumerate() {
        acc = acc.saturating_add(*ppm);
        if roll < acc {
            return Some(t);
        }
    }
    None
}

/// Which work within that class.
///
/// Weighted across entries that still have shares left. Bytes 4..12,
/// big-endian. Works with `remaining == 0` are skipped rather than silently
/// downgrading the buyer to a lower class — an exhausted tier reverts, and the
/// buyer refunds.
pub fn pick_entry(entropy: &[u8; 32], entries: &[PoolEntry]) -> Option<usize> {
    let eligible: u64 = entries
        .iter()
        .filter(|e| e.remaining > 0)
        .map(|e| e.weight as u64)
        .sum();
    if eligible == 0 {
        return None;
    }

    let mut roll = u64::from_be_bytes([
        entropy[4],
        entropy[5],
        entropy[6],
        entropy[7],
        entropy[8],
        entropy[9],
        entropy[10],
        entropy[11],
    ]) % eligible;

    for (i, e) in entries.iter().enumerate() {
        if e.remaining == 0 {
            continue;
        }
        let w = e.weight as u64;
        if roll < w {
            return Some(i);
        }
        roll -= w;
    }
    None
}

/// Verify a hash-chain link. The program accepts a revealed seed only if this
/// holds against the currently published commitment.
pub fn verify_reveal(server_seed: &[u8; 32], commitment: &[u8; 32]) -> bool {
    keccak::hashv(&[server_seed]).0 == *commitment
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The published Season I ladder: Crown 1-in-500, Rarity 1-in-51, Common
    /// the rest. Slots 0 and 4 are unused but kept so the array shape matches
    /// what the site publishes.
    const SEASON_I: [u32; TIERS] = [0, 978_392, 19_608, 2_000, 0];

    fn seed(n: u64) -> [u8; 32] {
        let mut s = [0u8; 32];
        s[24..].copy_from_slice(&n.to_be_bytes());
        s
    }

    #[test]
    fn published_odds_sum_to_one_million() {
        assert_eq!(SEASON_I.iter().map(|v| *v as u64).sum::<u64>(), PPM as u64);
    }

    #[test]
    fn hash_chain_walks_backwards() {
        // A chain is built by hashing forwards from a root and revealed in
        // reverse. Link N's commitment is keccak(link N), and revealing link N
        // publishes the commitment for link N-1.
        let root = seed(999);
        let link1 = keccak::hashv(&[&root]).0;
        let link2 = keccak::hashv(&[&link1]).0;

        // Published commitment is link2. Revealing link1 satisfies it.
        assert!(verify_reveal(&link1, &link2));
        // And the commitment then advances to link1, which root satisfies.
        assert!(verify_reveal(&root, &link1));
        // Anything else does not.
        assert!(!verify_reveal(&seed(1), &link2));
    }

    #[test]
    fn a_tier_is_always_picked() {
        for i in 0..2_000u64 {
            let e = derive_entropy(&seed(i), &seed(i + 1), i);
            assert!(
                pick_tier(&e, &SEASON_I).is_some(),
                "draw {i} resolved to nothing"
            );
        }
    }

    /// The Solidity suite ran 400 real draws and checked observed frequencies
    /// against the ladder. The same check, 200,000 draws deep because it costs
    /// nothing here.
    #[test]
    fn observed_frequencies_track_published_odds() {
        const N: u64 = 200_000;
        let mut counts = [0u64; TIERS];
        for i in 0..N {
            let e = derive_entropy(&seed(i), &seed(i ^ 0xdead_beef), i);
            counts[pick_tier(&e, &SEASON_I).unwrap()] += 1;
        }

        for t in 0..TIERS {
            let expected = (SEASON_I[t] as f64 / PPM as f64) * N as f64;
            let observed = counts[t] as f64;
            if SEASON_I[t] == 0 {
                assert_eq!(counts[t], 0, "tier {t} has zero odds but drew {observed}");
                continue;
            }
            // Three standard deviations of a binomial, which is the honest
            // tolerance for a sample this size.
            let sd = (N as f64
                * (SEASON_I[t] as f64 / PPM as f64)
                * (1.0 - SEASON_I[t] as f64 / PPM as f64))
                .sqrt();
            assert!(
                (observed - expected).abs() <= 4.0 * sd.max(1.0),
                "tier {t}: expected ~{expected:.0}, observed {observed:.0} (sd {sd:.1})"
            );
        }

        // Sanity on the shape, not just the margins.
        assert!(counts[1] > counts[2], "commons must outnumber rarities");
        assert!(counts[2] > counts[3], "rarities must outnumber crowns");
    }

    #[test]
    fn weighting_is_proportional() {
        let entries = vec![
            PoolEntry {
                artwork_id: 1,
                weight: 100,
                remaining: 1_000_000,
            },
            PoolEntry {
                artwork_id: 2,
                weight: 100,
                remaining: 1_000_000,
            },
            PoolEntry {
                artwork_id: 3,
                weight: 1,
                remaining: 1_000_000,
            },
        ];
        let mut hits = [0u64; 3];
        const N: u64 = 100_000;
        for i in 0..N {
            let e = derive_entropy(&seed(i), &seed(i + 7), i);
            hits[pick_entry(&e, &entries).unwrap()] += 1;
        }
        // Two works at weight 100 should land within a few percent of each
        // other, and the retired work at weight 1 should be ~0.5%.
        let ratio = hits[0] as f64 / hits[1] as f64;
        assert!(
            (0.95..1.05).contains(&ratio),
            "equal weights skewed: {ratio}"
        );
        let retired = hits[2] as f64 / N as f64;
        assert!(retired < 0.01, "retired work drew too often: {retired}");
        assert!(retired > 0.0, "retired work must stay reachable");
    }

    #[test]
    fn exhausted_works_are_skipped() {
        let entries = vec![
            PoolEntry {
                artwork_id: 1,
                weight: 100,
                remaining: 0,
            },
            PoolEntry {
                artwork_id: 2,
                weight: 100,
                remaining: 5,
            },
        ];
        for i in 0..1_000u64 {
            let e = derive_entropy(&seed(i), &seed(i + 3), i);
            assert_eq!(pick_entry(&e, &entries), Some(1));
        }
    }

    #[test]
    fn an_empty_pool_resolves_to_nothing() {
        let entries = vec![PoolEntry {
            artwork_id: 1,
            weight: 100,
            remaining: 0,
        }];
        let e = derive_entropy(&seed(1), &seed(2), 1);
        assert_eq!(pick_entry(&e, &entries), None);
        assert_eq!(pick_entry(&e, &[]), None);
    }

    #[test]
    fn the_buyer_seed_changes_the_outcome() {
        // If the client seed did nothing, the operator could pick outcomes by
        // choosing when to settle. It has to matter.
        let a = derive_entropy(&seed(1), &seed(100), 1);
        let b = derive_entropy(&seed(1), &seed(101), 1);
        assert_ne!(a, b);
    }

    #[test]
    fn the_draw_id_changes_the_outcome() {
        // Two boxes opened against the same commitment with the same client
        // seed must not resolve identically.
        let a = derive_entropy(&seed(1), &seed(100), 1);
        let b = derive_entropy(&seed(1), &seed(100), 2);
        assert_ne!(a, b);
    }

    #[test]
    fn derivation_is_deterministic() {
        // The whole verifiability claim rests on this.
        let a = derive_entropy(&seed(42), &seed(7), 1234);
        let b = derive_entropy(&seed(42), &seed(7), 1234);
        assert_eq!(a, b);
    }
}

/// Golden vectors shared with the TypeScript implementation.
///
/// `outcome.ts` in the backend reimplements this module, because the settler
/// needs it to choose accounts and the public verifier needs it to stand alone.
/// Two implementations of a consensus-critical function is a liability unless
/// something checks them against each other, so both assert against one
/// committed file: `backend/src/services/outcome.vectors.json`.
///
/// Regenerate with `WRITE_VECTORS=1 cargo test -p artefracts --lib vectors`,
/// and expect the TypeScript test to fail until it agrees.
#[cfg(test)]
mod vectors {
    use super::*;
    use std::path::PathBuf;

    const SEASON_I: [u32; TIERS] = [0, 978_392, 19_608, 2_000, 0];

    fn path() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../backend/src/services/outcome.vectors.json")
    }

    fn seed(n: u64) -> [u8; 32] {
        let mut s = [0u8; 32];
        s[24..].copy_from_slice(&n.to_be_bytes());
        s
    }

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn vectors_agree_across_implementations() {
        let entries = vec![
            PoolEntry {
                artwork_id: 11,
                weight: 100,
                remaining: 7,
            },
            PoolEntry {
                artwork_id: 22,
                weight: 100,
                remaining: 0,
            },
            PoolEntry {
                artwork_id: 33,
                weight: 1,
                remaining: 3,
            },
            PoolEntry {
                artwork_id: 44,
                weight: 250,
                remaining: 9,
            },
        ];

        let mut rows = Vec::new();
        for i in 0..64u64 {
            let ss = seed(i * 7 + 1);
            let cs = seed(i * 13 + 2);
            let draw_id = i * 3 + 1;
            let e = derive_entropy(&ss, &cs, draw_id);
            rows.push(format!(
                concat!(
                    "    {{\"serverSeed\":\"0x{}\",\"clientSeed\":\"0x{}\",\"drawId\":{},",
                    "\"entropy\":\"0x{}\",\"tier\":{},\"entryIndex\":{},\"commitment\":\"0x{}\"}}"
                ),
                hex(&ss),
                hex(&cs),
                draw_id,
                hex(&e),
                pick_tier(&e, &SEASON_I).unwrap(),
                pick_entry(&e, &entries).unwrap(),
                hex(&keccak::hashv(&[&ss]).0),
            ));
        }

        let json = format!(
            concat!(
                "{{\n  \"_\": \"Generated by programs/artefracts/src/outcome.rs. Both the Rust ",
                "program and backend/src/services/outcome.ts assert against this file.\",\n",
                "  \"oddsPpm\": [0, 978392, 19608, 2000, 0],\n",
                "  \"entries\": [{{\"artworkId\":11,\"weight\":100,\"remaining\":7}},",
                "{{\"artworkId\":22,\"weight\":100,\"remaining\":0}},",
                "{{\"artworkId\":33,\"weight\":1,\"remaining\":3}},",
                "{{\"artworkId\":44,\"weight\":250,\"remaining\":9}}],\n",
                "  \"cases\": [\n{}\n  ]\n}}\n"
            ),
            rows.join(",\n")
        );

        if std::env::var("WRITE_VECTORS").is_ok() {
            std::fs::create_dir_all(path().parent().unwrap()).unwrap();
            std::fs::write(path(), &json).unwrap();
            eprintln!("wrote {} vectors to {}", rows.len(), path().display());
            return;
        }

        let on_disk = std::fs::read_to_string(path()).expect(
            "backend/src/services/outcome.vectors.json is missing — regenerate with WRITE_VECTORS=1",
        );
        assert_eq!(
            on_disk.trim(),
            json.trim(),
            "Rust outcome derivation no longer matches the committed vectors. Either this is a \
             regression, or the change is intended and both outcome.rs and outcome.ts must be \
             updated together before regenerating."
        );
    }
}
