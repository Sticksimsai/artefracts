# Artefracts — Solana

A gacha machine for fractional art. Open a box for $25 in USDC, get a
certificate for one share of one artwork, with a published mark. The desk buys
it back at 80% of mark at any time. You can claim it as a physical card with an
NFC chip, which locks the certificate to the object permanently.

This is the Solana port of the original, which ran in Solidity on Robinhood
Chain and settled in USDG. The economics, the fairness construction and the
interface are unchanged. USDC and USDG are both six decimals, so no price
arithmetic was reworked.

```
programs/artefracts   Anchor program — the whole mechanism
backend               API, settler, operational scripts
web                   React frontend
render.yaml           Render blueprint: web, api, settler, watchdog, pg, redis
docs/                 deployment and operations
```

## The three properties everything else rests on

**Published odds.** `Machine.odds_ppm` must sum to exactly 1,000,000 and is
readable before anyone pays. The program rejects any other configuration, so
the published ladder and the one in use cannot diverge. The expected value is
published too — **$18.50 on a $25 box, 74%** — because conceding the house edge
on day one is what made every later honesty claim believable.

**Commit–reveal.** A 100,000-link keccak chain is committed on-chain before a
single box is sold. Settlement reveals the preimage, and the program refuses
anything that does not hash to the current commitment. The buyer's browser
contributes a seed we cannot know in advance. Neither side controls the result.

**A refund path that does not need us.** Ten minutes after opening, the buyer —
and only the buyer — can reclaim their payment by calling `refund_unsettled`
directly. A dead settler cannot trap funds. This is the single most important
line in the program.

## The ladder

| Class | Edition | Mark | Desk pays | Odds | ppm |
|---|---|---|---|---|---|
| COMMON | 300 | $17.50 | $14.00 | 97.8392% | 978,392 |
| RARITY | 25 | $52.50 | $42.00 | 1 in 51 | 19,608 |
| CROWN | 5 | $175.00 | $140.00 | 1 in 500 | 2,000 |

`npm --prefix backend run solve:odds` re-derives this and fails if the computed
EV has drifted from the published figure.

## What changed in the port, and what didn't

Unchanged: the economics, the commit–reveal construction (keccak is available
to Solana programs, so the fairness logic transferred exactly), the ten-minute
player-callable refund, soulbound-on-redemption, the desk at 80%, the art
pipeline, the collection data, the API shape, the design system.

Rewritten: the program (Solidity → Anchor), the chain layer (viem →
`@solana/web3.js`), the certificate record (ERC-721 → a PDA), the payment token
(USDG → USDC), wallet integration (RainbowKit → Solana wallet-adapter).

Three things are genuinely better on Solana:

- **No log scanning.** Draw accounts live at deterministic PDAs, so catching up
  after an outage means walking `drawId` to `machine.draw_count` and reading
  accounts. The missed-event class of bug is structurally impossible rather
  than merely handled.
- **A wrong prediction cannot mispay.** Every account a transaction touches has
  to be named up front, so the settler computes the outcome locally to choose
  them. The program recomputes and rejects a mismatch, so a settler bug
  produces a reverted transaction rather than a wrong prize.
- **Draws stay verifiable forever.** Draw accounts are deliberately never
  closed. It costs about 0.0019 SOL of rent each, and it means anyone can
  reproduce any draw from the chain alone, indefinitely.

One thing is worse and worth stating: `TierPool` holds a bounded `Vec`, capped
at 840 entries because an account created through a CPI cannot exceed 10,240
bytes. Season I's common tier is 500 works, so there is headroom, but a future
season larger than that needs the pool split across several accounts.

## Verifying a draw

Every input is on-chain forever. The formula, in full:

```
entropy = keccak256(serverSeed ++ clientSeed ++ bigEndianUint64(drawId))
tier    = first 4 bytes, big-endian, mod 1,000,000, against the published ladder
work    = bytes 4..12, big-endian, weighted across works with shares remaining
```

`/verify` runs this in the browser and ships the function as a copyable
snippet. `GET /verify/:drawId` returns the same thing as JSON.

The algorithm exists in three places — `outcome.rs`, `backend/.../outcome.ts`,
and the snippet — because the program needs it, the settler needs it to pick
accounts, and a verifier should not depend on either. Duplicated
consensus-critical code is a liability unless something checks the copies
against each other, so the Rust and TypeScript implementations both assert
against one committed file of golden vectors:

```bash
# regenerate the vectors from the Rust side
WRITE_VECTORS=1 cargo test -p artefracts --lib vectors
# both sides then check against them
cargo test -p artefracts && npm --prefix backend test
```

## Running it

```bash
cargo test -p artefracts          # 12 tests, including 200k draws against the ladder
cd backend && npm ci && npm test  # cross-language vector check
cd web && npm ci && npm run dev
```

Building and deploying the program needs the Solana toolchain and Anchor, which
are not required for anything above. See `docs/DEPLOY.md`.

## Operational notes carried over

These are in the code as comments too, but they are the ones that cost real
customers real time:

- **The settler is a singleton.** Concurrency 1, one instance. Seeds are
  consumed in strict order; two instances would reveal the same seed twice,
  which lets anyone who saw one outcome predict the other. `render.yaml` pins
  `numInstances: 1`. Do not scale it.
- **A dedicated RPC is a prerequisite, not an optimisation.** The code refuses
  to start in production against the public mainnet endpoint.
- **Fee headroom is not optional.** Day one, every settle failed for want of a
  fraction of a cent; five customers waited, one for 87 minutes. The watchdog
  alarms below 0.02 SOL.
- **Config is the most dangerous surface.** More outages came from duplicate
  `.env` keys than from contract bugs and logic errors combined — dotenv takes
  the first occurrence, so an empty key above a populated one fails silently.
  Check after every change:
  ```bash
  awk -F= '/^[A-Z_]+=/{if (seen[$1]++) print "DUPLICATE: "$1" line "NR}' .env
  ```
- **The admin token is server-side only.** Never `VITE_`-prefixed — a
  build-time prefix inlines it into the client bundle.
- **The seed root never lives in an environment variable in production.** The
  code refuses to start if it does. Use a Render secret file or KMS.
- **Silence is not health.** The settler heartbeats every 60 seconds and the
  watchdog runs every 10 minutes, because three services drained or stalled
  silently before either existed.
