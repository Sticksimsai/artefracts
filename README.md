# Artefracts — Solana

A gacha machine for fractional art. Send $25 in USDC, get a certificate for one
share of one artwork, with a published mark. The desk buys it back at 80% of
mark at any time. You can claim it as a physical card with an NFC chip, which
locks the certificate to the object permanently.

This is the Solana version of the original, which ran on Robinhood Chain and
settled in USDG. Same interface, same economics, USDC instead of USDG.

```
web        React frontend
backend    API, settler, operational scripts
render.yaml  Render blueprint: web, api, settler, watchdog, Postgres
programs   an Anchor program for the same mechanism — NOT deployed, see below
docs       deployment
```

## How it works: plain transfers, no custom program

- **Opening a box** is an ordinary USDC transfer to the treasury account, with
  the buyer's seed in the transaction memo (`artefracts:1:<seed>`).
- **The draw** is done by the settler: it reveals the next seed in the chain,
  derives the outcome, and records the certificate in Postgres.
- **The desk and refunds** are ordinary USDC transfers from the desk wallet.
- **Selling and claiming** are authorised by the holder signing a plain-text
  message with their wallet. No transaction, no fee.

One hot key (the desk wallet), one address (the treasury), nothing to deploy
on-chain.

### What a buyer can check, and what they are trusting

Checkable by anyone:

- The seed chain's commitment is published on-chain in a memo before any box is
  sold. Every revealed seed hashes back to it (`GET /verify/chain`).
- The buyer's payment and seed are in their own transaction.
- Every draw recomputes from its published inputs. `/verify` does it in the
  browser and ships the function as a copyable snippet.
- The desk wallet's balance.

Trusted:

- Certificates, ownership and remaining inventory are rows in our database, not
  on-chain state. **The database is the ledger — back it up.**
- Refunds and buybacks are sent by us. A draw that cannot settle within ten
  minutes is refunded automatically, but it is our system that sends it.
- Draw order. Draw ids are assigned as payments are seen, so an operator could
  in principle reorder two simultaneous payments.

`programs/artefracts` is an Anchor program that enforces all of the above
on-chain (escrow, buyer-callable refund, odds checked by the program). It is
type-checked and unit-tested but has never been built for or deployed to a
cluster. It is there if the trust model ever needs upgrading.

## The ladder

| Class | Edition | Mark | Desk pays | Odds | ppm |
|---|---|---|---|---|---|
| COMMON | 300 | $17.50 | $14.00 | 97.8392% | 978,392 |
| RARITY | 25 | $52.50 | $42.00 | 1 in 51 | 19,608 |
| CROWN | 5 | $175.00 | $140.00 | 1 in 500 | 2,000 |

Expected value **$18.50 on a $25 box (74%)**, published on the cabinet.
`npm --prefix backend run solve:odds` re-derives it and fails on drift.

## The draw

```
entropy = keccak256(serverSeed ++ clientSeed ++ bigEndianUint64(drawId))
tier    = first 4 bytes, big-endian, mod 1,000,000, against the ladder
work    = bytes 4..12, big-endian, weighted across works with shares left,
          in artwork-id order
```

## Tests

```bash
cd backend && npm ci
npm test                       # outcome vectors, wallet-signature checks
DATABASE_URL=postgres://... ALLOW_DESTRUCTIVE_TESTS=1 npm test
                               # + settlement against a real Postgres (wipes tables)
cargo test -p artefracts       # the undeployed program; shares the outcome vectors
```

The settlement tests cover: every reveal chaining back to the root commitment,
unique serials, inventory matching certificates, an empty class refunding
without consuming a seed, two settlers racing without reusing a seed, and a
commitment mismatch halting rather than revealing.

Not covered by any test here: the on-chain parts — reading a real payment,
sending a real refund or buyback. Do one real box end to end before announcing.

## Operating notes

- **The desk wallet is the only hot key.** Keep a working float in it, not the
  treasury. Whatever it holds is what a leak costs.
- **The seed root is a secret file, never an environment variable.** The code
  refuses to start in production otherwise. Anyone holding it can predict
  every future draw.
- **A dedicated RPC is required.** The backend refuses the public endpoint in
  production.
- **Silence is not health.** The settler logs a heartbeat every minute; the
  watchdog checks stuck draws, the desk wallet, inventory and seed runway every
  ten minutes and exits red when something is wrong.
- **The admin token is server-side only.** Never `VITE_`-prefixed; CI rejects it.
- **Check `.env` for duplicate keys** after any edit — dotenv takes the first:
  `awk -F= '/^[A-Z_]+=/{if (seen[$1]++) print "DUPLICATE: "$1" line "NR}' .env`
