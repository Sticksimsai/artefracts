# Deploying

Order matters. The original mainnet migration followed this sequence and the
failures it hit are why each step has a verification after it.

> **Straight to mainnet-beta.** No devnet rehearsal was asked for, so these
> steps are written for mainnet. If you want a rehearsal anyway, every command
> takes `--url devnet` and the only other change is the USDC mint.

---

## 0. Prerequisites

On your own machine, not in CI:

```bash
sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
cargo install --git https://github.com/coral-xyz/anchor avm --locked
avm install latest && avm use latest
solana --version && anchor --version
```

You need five keypairs. Separate them — the roles are split so that a leaked
key is survivable:

| Key | Holds | If it leaks |
|---|---|---|
| `admin` | upgrade authority, machine config | everything — keep it offline, hardware wallet |
| `curator` | registers works, commits shares | can pollute the pools; recoverable |
| `settler` | reveals seeds | can settle draws, cannot profit — outcomes are already committed |
| `desk` | the buyback float | can drain the float only |
| `treasury` | receives settled revenue | a token account, not a signer |

```bash
for role in admin curator settler desk; do
  solana-keygen new --no-bip39-passphrase -o keys/$role.json
done
```

The settler key is the one that lives on a server, and it is deliberately the
least dangerous one. It holds no USDC.

---

## 1. Build and deploy the program

```bash
anchor build
solana address -k target/deploy/artefracts-keypair.json   # the real program id
```

Put that id in three places and nowhere else: `declare_id!` in
`programs/artefracts/src/lib.rs`, `[programs.mainnet]` in `Anchor.toml`, and
the `PROGRAM_ID` / `VITE_PROGRAM_ID` environment variables. Then rebuild — the
id is compiled in — and deploy:

```bash
anchor build
anchor deploy --provider.cluster mainnet --provider.wallet keys/admin.json
```

Budget roughly 3–5 SOL for the program account's rent.

**Verify before going on.** A deploy that half-landed is worse than one that
failed:

```bash
solana program show <PROGRAM_ID> --url mainnet-beta
```

Check the upgrade authority is the admin key and nothing else.

---

## 2. Initialise

```bash
cd backend
export SOLANA_RPC_URL=...          # a paid endpoint, not api.mainnet-beta
export PROGRAM_ID=...
export ADMIN_SECRET_KEY=$(cat ../keys/admin.json)
npx tsx src/scripts/initialize.ts \
  --curator $(solana address -k ../keys/curator.json) \
  --settler $(solana address -k ../keys/settler.json) \
  --desk    $(solana address -k ../keys/desk.json) \
  --treasury <TREASURY_USDC_TOKEN_ACCOUNT>
```

The original granted `OPERATOR_ROLE` to the curator address by mistake, so the
deployer could not commit the seed chain — and the same class of error then
recurred twice more for the desk and redemption roles. Read the config back and
check each address against the table above before continuing.

Create the escrow token account — an ATA owned by the escrow PDA, one per
machine:

```bash
npx tsx src/scripts/create-escrow.ts --machine 1
```

---

## 3. The seed chain

This is the step to be careful about. Run it on a machine you trust, once.

```bash
npx tsx src/scripts/seed-root-setup.ts 100000
```

It prints the root exactly once. Put it in Render under **Settings → Secret
Files**, path `/etc/secrets/seed-root`, contents the hex with no `0x` prefix
and no trailing newline. Do not paste it into a chat, a ticket, or a shared
password manager. Anyone holding the root ahead of the cursor can predict every
pending draw.

Then record the chain in Postgres and publish the commitment, using the SQL and
command the script prints. Verify:

```bash
npx tsx src/scripts/commit-chain.ts <commitment> 100000
```

It reads the account back and fails loudly if the on-chain commitment is not
what it sent. It also refuses to run while draws are pending, because
committing a new chain strands them.

**Commit enough links for expected volume.** The cursor decrements per box, and
an exhausted chain stops the machine dead. 100,000 at launch volume is years.

---

## 4. Configure the machine

```bash
npm run solve:odds            # re-derive the ladder; fails if EV has drifted
npx tsx src/scripts/configure-machine.ts --machine 1 --price 25
```

The program rejects any ladder that does not sum to 1,000,000 ppm, so a
mistake here is a failed transaction rather than a wrong machine.

Leave the machine **inactive**. It is turned on at the end.

---

## 5. Induct in tranches

Not all at once. A bad row in a batch of five hundred is a long evening.

```bash
npm run induct -- data/season1-tranche-1.csv --dry-run
npm run induct -- data/season1-tranche-1.csv --commit
```

After each tranche, check the depth the script prints. A tier that drains
mid-sale stops draws dead and sends buyers to the refund path.

---

## 6. Render

```bash
# from the Render dashboard: New → Blueprint → point at this repo
```

`render.yaml` creates everything. Set the `sync: false` variables once:

| Variable | Where | Notes |
|---|---|---|
| `SOLANA_RPC_URL` | api, settler, watchdog | paid endpoint |
| `VITE_SOLANA_RPC_URL` | web | **a different, origin-restricted key** — this one is public |
| `PROGRAM_ID` / `VITE_PROGRAM_ID` | all | |
| `SETTLER_SECRET_KEY` | settler | base58 or JSON array |
| `DESK_SECRET_KEY` | api | |
| `TREASURY_USDC_ACCOUNT` | api, settler | |
| `DESK_USDC_ACCOUNT` | api, watchdog | |
| `ACTIVE_SEED_CHAIN_ID` | settler | from step 3 |
| `CORS_ORIGINS` | api | your web origin |
| `PUBLIC_BASE_URL` | api | for metadata and chip links |
| `ALERT_WEBHOOK` | watchdog | Slack or equivalent |

`ADMIN_TOKEN` is generated by Render and never needs to be seen. Read it from
the dashboard when you use the fulfilment page.

Upload the seed root as a secret file on the **settler** service only.

Then:

```bash
npm --prefix backend run db:push
```

**Check for duplicate keys.** Three separate production outages came from
this — dotenv takes the first occurrence, so an empty value above a populated
one breaks everything with no error:

```bash
awk -F= '/^[A-Z_]+=/{if (seen[$1]++) print "DUPLICATE: "$1" line "NR}' .env
```

---

## 7. Fund and open

```bash
# fee headroom for the settler — day one ran out and five customers waited
solana transfer <SETTLER_PUBKEY> 1 --url mainnet-beta

# the desk float. The bid is published on every certificate page; an
# unfunded desk makes it a lie.
spl-token transfer <USDC> 2000 <DESK_USDC_ACCOUNT>
```

Confirm the watchdog is green:

```bash
npm --prefix backend run watchdog
```

Then, and only then:

```bash
npx tsx src/scripts/set-active.ts --machine 1 --active true
```

Open one box yourself and watch it settle end to end before telling anyone.

---

## Rolling back

- **A bad ladder:** `configure_machine` again. It bumps `version`, which the
  interface displays, so the change is visible rather than silent.
- **A bad work:** you cannot remove it from a pool without stranding draws that
  already rolled it. Set its weight to 1 against a default of 100 instead —
  about 0.07% of picks, reachable but vanishingly rare. This is the workaround
  the original used on testnet and it is still the right one.
- **A compromised settler key:** `set_roles` to a fresh key. Pending draws
  settle under the new key; nothing is lost, because outcomes were already
  committed.
- **Anything worse:** `set_paused true`. Opening stops; settling and refunding
  do not, so nobody is trapped.
