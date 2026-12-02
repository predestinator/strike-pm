# Strike

Price markets on Solana that settle themselves. Anyone can open a market like "Will SOL be above $72 at 14:30?", trading runs on the pm-AMM, and once the market closes anyone can settle it with the Pyth price published right after close. Nobody holds a resolution key.

## Why this exists

The pm-AMM (Paradigm's prediction market AMM, implemented on Solana by PREDICT) is a good curve for binary markets, but today every market on it is resolved by hand: the creator's wallet is the market authority and calls `resolve_market` when it feels like it. That is fine between friends and a problem for anything with real money, because traders have to trust the creator.

Price questions don't need a human. The answer is already on chain in a Pyth feed. Strike makes a program-derived address the pm-AMM authority for each market and gives the program exactly one way to use it: read a Pyth price update for the right feed, published in the settlement window, and resolve YES if the price is above the strike, NO otherwise.

This is also the case the pm-AMM was designed for. The paper models an outcome decided by a score that drifts like a random walk and settles on its sign at expiry. "Price minus strike at time T" is that score, so the dynamic pm-AMM's liquidity schedule fits these markets better than it fits most event questions.

## How it works

```
creator ──create_market──▶ Strike ──CPI initialize_market (authority = PDA)──▶ pm-AMM
traders ───────────────── swap / deposit / claim directly ──────────────────▶ pm-AMM
anyone ───settle(price_update)──▶ Strike ──checks Pyth──CPI resolve_market──▶ pm-AMM
creator ──claim_fees──▶ Strike (moves the 1% creator fee out of the PDA's USDC account)
```

Program `strike` (Anchor 1.0, `programs/strike`) has three instructions.

`create_market` stores the question (Pyth feed id, strike price and exponent, close time, settle window) in a `StrikeMarket` account and creates the pm-AMM market through CPI with the PDA `["auth", market]` as authority. The PDA borrows 0.1 SOL from the creator to pay rent for the pm-AMM accounts and hands back whatever is left in the same instruction. It also opens a USDC account for that PDA, because pm-AMM pays half the 2% swap fee to the market authority.

`settle` is permissionless. It accepts a Pyth `PriceUpdateV2` account owned by the Pyth receiver program and checks:

- the account owner and discriminator, and that it is fully Wormhole-verified
- the feed id and exponent match the market
- `publish_time` is at or after close and no later than close plus the settle window (default 120 s, allowed 30 s to 1 h)

Then it resolves the pm-AMM market YES when `price > strike` and NO otherwise (a tie is NO, since the question is "above"). The settle price, confidence, publish time and settler are written to the `StrikeMarket` account so anyone can audit the result.

`claim_fees` lets the creator sweep the creator half of the swap fees.

Trading, LP deposits, LP residual claims and winner payouts go straight to the pm-AMM program. Strike doesn't wrap them.

Settlement works with Pyth push feeds, which Pyth keeps updated on devnet and mainnet (SOL/USD, BTC/USD and ETH/USD are wired in), or with any price update a settler posts through the Pyth receiver for that window.

### Known limits

- With push feeds the settler can choose which update inside the window to submit. The window is short (120 s by default) and the keeper-style "settle as soon as it's ready" flow keeps this small, but a strict "first price after close" rule needs posted updates from Hermes, which now requires an API key. That is the next step.
- If no update lands in the window the market can't be settled by Strike. pm-AMM has no cancel path for single markets, so a refund flow would need a change upstream.
- Pyth confidence is recorded but not used to void close calls.

## Layout

```
programs/strike/      Anchor program (src/lib.rs, src/pyth.rs)
client/strike.ts      PDAs, instruction builders, account decoders, pm-AMM price
tests/                LiteSVM tests against the real pm-AMM and Metaplex binaries
web/                  static frontend (Vite, no framework), burner wallet
scripts/              localnet, devnet deploy, seeding, demo recording
fixtures/             pm-AMM and Metaplex programs dumped from devnet, a real Pyth account
demo/                 demo video
```

## Run it

Requirements: Rust, Solana CLI 4.x, Anchor CLI 1.0.1, Node 22+.

```bash
npm install
anchor build -- --arch v0          # builds target/deploy/strike.so
cargo test -p strike --lib         # Pyth parser unit tests
npm test                           # LiteSVM integration tests
```

The integration tests load the pm-AMM and Metaplex programs dumped from devnet, so they exercise the real CPI path. They cover market creation, the PDA taking over authority, every settle check (too early, too late, wrong feed, wrong exponent, partial verification, wrong owner, double settle, mismatched market), YES and NO outcomes including a tie, winner and LP payouts, creator fees, and a settle against a real devnet SOL/USD Pyth account.

Local end to end with the frontend:

```bash
scripts/localnet.sh                 # validator with pm-AMM, Metaplex, Strike and Pyth feeds
node --import tsx scripts/seed.ts   # local mint, burner, three markets -> /tmp/strike-demo.json
npm run build && npm run preview    # open the URL with ?rpc=http://127.0.0.1:8899&mint=<mint>&burner=<key>
```

Devnet:

```bash
scripts/deploy-devnet.sh            # needs ~1.3 devnet SOL on keys/deployer.json
npm run build                       # site/ is a static bundle for GitHub Pages (workflow in deploy/github-pages.yml, copy it to .github/workflows/)
```

On devnet the frontend uses the pm-AMM test USDC (`3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`) and the "Get test funds" button calls the pm-AMM faucet for the burner wallet. Burner keys live in localStorage and are for devnet only.

## Addresses

| | |
|---|---|
| Strike program | `5AkioypH1XZz2vCGaVHraCZiTSdcGoL2eedtzJARKC7E` |
| pm-AMM | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| Pyth receiver | `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` |
| SOL/USD push feed | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |
| BTC/USD push feed | `4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo` |
| ETH/USD push feed | `42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC` |

## Credits

Built for the Solana Perps and Prediction Markets hackathon (Dec 2026). Uses the open-source pm-AMM by PREDICT (MIT), Pyth price feeds, Anchor and LiteSVM. The `fixtures/` binaries are unmodified dumps of the deployed devnet programs.

MIT licensed.
