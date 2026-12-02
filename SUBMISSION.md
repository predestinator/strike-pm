# Strike: price markets that settle themselves

**Track:** Main track (prediction markets: resolution and oracles, tools for creating markets). Also entering "Best use of the pm-AMM by PREDICT".

**Team:** Sahil Bhalerao (solo)

**Links:** repo https://github.com/predestinator/strike-pm (private until published) · live demo `<GitHub Pages link once the repo is public and the program is on devnet>` · video `demo/strike-demo.mp4`

## One line

Strike lets anyone open a "Will SOL be above $X at time T?" market on the pm-AMM and lets anyone settle it from Pyth, so no one ever holds a resolution key.

## The problem

Short-dated price markets are the most traded prediction markets there are, and they are also the easiest to settle honestly, because the answer is a number already published on chain. Yet on the pm-AMM, which is the best open AMM for binary markets on Solana, every market is resolved by its creator's wallet. A trader in a creator's market is trusting that person to call it right and on time. That trust requirement is what keeps a market between friends from becoming a market strangers will put money into.

## What Strike does

1. A creator picks an asset (SOL, BTC or ETH for now), a strike price, a close time and starting liquidity, and signs one transaction.
2. The Strike program creates the pm-AMM market through CPI and makes a program-derived address its authority. The creator never holds the key that resolves it.
3. Traders buy YES or NO on the pm-AMM as usual. The creator earns the 1% creator share of the swap fee, which Strike collects in the PDA's USDC account and the creator can claim at any time.
4. After close, anyone can press "Settle with Pyth". The program checks that the Pyth update is for the right feed, fully verified, has the right exponent, and was published between close and close plus 120 seconds. It then resolves the pm-AMM market from the price and records the price, confidence, publish time and settler.
5. Winners claim 1 USDC per winning token from the pm-AMM, and LPs claim their residuals.

The frontend is a static page with a burner wallet funded by the pm-AMM devnet faucet, so a judge can trade without installing anything.

## Why it belongs on Solana

Pyth keeps push feeds on Solana refreshed on chain, and any program can read them in the same transaction that settles a market. Settlement costs a fraction of a cent, which makes 15-minute and 1-hour markets practical, and the pm-AMM itself is already live on Solana devnet and mainnet. Nothing here needs an off-chain server: the program, the oracle and the AMM are all on chain, and the UI is a static site.

## Why the pm-AMM

Strike's markets are exactly the case the pm-AMM paper was written for. The paper assumes an outcome decided by a score that moves like a random walk and settles on its sign at expiry. "SOL price minus strike at 14:30" is that score. A constant-product pool or LMSR spreads liquidity evenly and leaves LPs to lose almost everything as expiry nears, when a price market swings hardest. The dynamic pm-AMM pulls liquidity back as the square root of time to expiry, so LPs lose value at a steady rate and keep about half their deposit in expectation. That is what makes it reasonable for a creator to seed a short-dated market and come back for the next one.

Strike uses the pm-AMM for everything except resolution: market creation (by CPI), pricing, swaps, LP accounting and payouts. Strike adds the piece the pm-AMM docs list as missing: "Resolution is manual ... There is no oracle. Building one is a great hackathon project."

## What was built during the hackathon

All of it is new:

- `programs/strike`: Anchor program with `create_market`, `settle` and `claim_fees`, plus a small Pyth `PriceUpdateV2` parser
- `client/strike.ts`: instruction builders for Strike and the pm-AMM calls it needs, account decoders, the pm-AMM YES price from reserves
- tests running on LiteSVM against the real pm-AMM and Metaplex programs dumped from devnet, including a settle against a real devnet Pyth SOL/USD account (7 integration tests and 3 unit tests, all passing)
- a static frontend: live Pyth ticker, market creation, YES/NO buying, settlement, payouts and fee claims
- scripts for a local validator that mirrors devnet, devnet deploy and market seeding, and the demo recording

Open-source parts used as-is: pm-AMM by PREDICT (MIT), Pyth feeds, Anchor, LiteSVM, web3.js.

## Try it

- Devnet program: `5AkioypH1XZz2vCGaVHraCZiTSdcGoL2eedtzJARKC7E`
- Open the live page, press "Get test funds", buy a side in any open market. When a market closes, press "Settle with Pyth", then "Claim payout".
- From source: `npm install && anchor build -- --arch v0 && npm test`

## Honest limits and what's next

- With push feeds the settler can choose among the updates inside the 120 second window. The fix is a strict "first update after close" rule using posted Hermes updates (checking `prev_publish_time < close <= publish_time`), which needs a Hermes API key.
- If no update arrives in the window, the market can't be settled by Strike, and pm-AMM has no cancel path for a single market. A void-and-refund option would need an upstream change.
- Next: more feeds (any Pyth id works on chain already), recurring markets that roll every hour, a keeper bot that settles the moment a market is ready, and a Telegram mini app front end.
