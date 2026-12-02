#!/usr/bin/env bash
# Local validator with the real pm-AMM and Metaplex binaries, the Strike program,
# and Pyth push-feed accounts copied from devnet. SOL/USD gets a publish time
# SOL_AT seconds from now so a market can be settled during a demo.
set -euo pipefail
cd "$(dirname "$0")/.."
SOL_AT=${SOL_AT:-360}
T0=$(date +%s)
LEDGER=${LEDGER:-/tmp/strike-ledger}
node --import tsx scripts/make-feeds.ts /tmp/strike-feeds $((T0 + SOL_AT))
args=()
for f in /tmp/strike-feeds/*.json; do
  args+=(--account "$(node -e "console.log(require('$f').pubkey)")" "$f")
done
echo "$T0" > /tmp/strike-t0
exec solana-test-validator --reset --quiet --ledger "$LEDGER" \
  --bpf-program GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y fixtures/pm_amm.so \
  --bpf-program metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s fixtures/mpl_token_metadata.so \
  --bpf-program 5AkioypH1XZz2vCGaVHraCZiTSdcGoL2eedtzJARKC7E target/deploy/strike.so \
  "${args[@]}"
