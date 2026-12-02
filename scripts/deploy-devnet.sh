#!/usr/bin/env bash
# Deploys Strike to devnet and seeds three markets with the deployer's mUSDC.
# Needs about 1.3 SOL on keys/deployer.json (program rent is ~0.56 SOL, the
# temporary buffer needs the same again until it is closed).
set -euo pipefail
cd "$(dirname "$0")/.."
KEY=keys/deployer.json
ADDR=$(solana-keygen pubkey $KEY)
BAL=$(solana balance -u devnet "$ADDR" | awk '{print $1}')
echo "deployer $ADDR has $BAL SOL"
awk -v b="$BAL" 'BEGIN { exit !(b >= 1.3) }' || { echo "fund $ADDR with ~2 devnet SOL at https://faucet.solana.com first"; exit 1; }
mkdir -p target/deploy && cp keys/strike-program.json target/deploy/strike-keypair.json
solana program deploy -u devnet --keypair $KEY --program-id keys/strike-program.json target/deploy/strike.so
curl -s -X POST https://pm-amm-devnet.vercel.app/api/faucet -H 'content-type: application/json' -d "{\"wallet\":\"$ADDR\"}" || true
echo
RPC=https://api.devnet.solana.com CREATOR=$KEY node --import tsx scripts/seed.ts
