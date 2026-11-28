# Deploying

No Solana toolchain and no program deploy. You need two wallets, an RPC
provider, and Render.

## 1. Wallets

| Wallet | What it is | Key lives |
|---|---|---|
| **Treasury** | receives box payments | wherever you like — only its USDC token account *address* is configured, so it can be a hardware wallet |
| **Desk** | pays buybacks and refunds, publishes the seed commitment | on Render, as `DESK_SECRET_KEY` — the one hot key |

Fund the desk wallet with about 0.2 SOL for fees and a USDC float for buybacks
and refunds. Keep only a working float there.

`TREASURY_USDC_ACCOUNT` is the treasury's **USDC token account** (its
associated token account), not the wallet address. The treasury wallet must
already hold some USDC so that account exists.

## 2. RPC

Two keys from a paid provider (Helius, Triton, QuickNode…):

- one for the backend (`SOLANA_RPC_URL`)
- a separate, origin-restricted one for the frontend (`VITE_SOLANA_RPC_URL`) —
  that one is public

## 3. Render

The blueprint is `render.yaml`. Approve it with these values:

| Variable | Service | Value |
|---|---|---|
| `SOLANA_RPC_URL` | api, settler, watchdog | backend RPC URL |
| `VITE_SOLANA_RPC_URL` | web | frontend RPC URL |
| `VITE_API_URL` | web | the API's public URL, e.g. `https://artefracts-api.onrender.com` |
| `TREASURY_USDC_ACCOUNT` | api, settler | treasury USDC token account |
| `DESK_SECRET_KEY` | api, settler | **secret** — set in the dashboard |
| `DESK_USDC_ACCOUNT` | api | desk USDC token account (shown on /funds) |
| `DESK_PUBKEY` | watchdog | desk wallet address |
| `CORS_ORIGINS` | api | the web URL |
| `PUBLIC_BASE_URL` | api | the web URL |
| `ALERT_WEBHOOK` | watchdog | Slack-style webhook, optional |

The API applies the database schema itself before each deploy.

## 4. Set up the machine

In the Render dashboard open a **Shell** on the api service:

```bash
npm run setup:machine                       # creates machine 1 at $25, inactive
npm run induct -- data/season1.csv --dry-run
npm run induct -- data/season1.csv --commit # 541 works into the pools
```

## 5. The seed chain

On your own machine, once:

```bash
cd backend && npm ci
npm run seed:root
```

It prints a secret root and a public commitment. Then:

1. Render → settler service → Environment → **Secret Files** → filename
   `seed-root`, contents the root with no `0x` and no trailing newline.
2. In the api service Shell: `npm run commit:chain -- <commitment> 100000`.
   This publishes the commitment on-chain in a memo and activates the chain.

Never paste the root into a chat or a ticket.

## 6. Slab images

Per-work slab images are not in this repo, so works show an empty slab until
they are added. Put `<work_id>.webp` files in `web/public/slabs/` (or host them
elsewhere and set `VITE_ASSET_BASE`), then re-run the induct command with
`--slabs` to record them.

## 7. Open

```bash
npm run watchdog                         # should be all clear
npm run setup:machine -- --active true   # refuses if a class is empty or no chain
```

Open one box yourself. Watch it settle, sell it to the desk, and check the
refund path by paying while the machine is inactive — before telling anyone.

## If something goes wrong

- **Draws stuck pending:** check the settler's logs. Anything pending past ten
  minutes is refunded automatically when the settler is running.
- **`HALTED: SEED DESYNC`:** the settler will not reveal a seed that does not
  match the commitment. The secret file or the database is wrong; do not edit
  the cursor by hand to make it pass.
- **A bad work in the pool:** set its `remaining` to 0 in `pool_entries`.
- **Stop sales:** `npm run setup:machine -- --active false`. Payments that land
  while inactive are refunded.
