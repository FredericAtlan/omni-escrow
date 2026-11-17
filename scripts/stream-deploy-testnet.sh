#!/usr/bin/env bash
# Testnet deployment of the continuous payment module, RUN BY THE MAINTAINER ONLY.
#   1. StreamEscrow on Ethereum Sepolia, wired to the Callback Proxy and to the PREDICTED StreamReactiveRelay address;
#   2. StreamReactiveRelay on Reactive Lasna, watching StreamEscrow (StreamOpened, CheckedIn, StreamStopped + CRON).
# Addresses and transaction hashes are written to deployments/testnet.json under "streams".
#
# Usage:
#   scripts/stream-deploy-testnet.sh --dry   plan only: no network, no key read, nothing written
#   scripts/stream-deploy-testnet.sh         real deployment (asks for confirmation before each broadcast)
#
# Resume after a partial failure: the script reads deployments/testnet.json and checks the code on-chain. A contract
# already deployed with code is kept (never redeployed); only the missing steps run.
#
# Variables (by name, never written in the repository):
#   SEPOLIA_RPC_URL, LASNA_RPC_URL                       RPC endpoints
#   OMNI_ESCROW_ENV_FILE                                 file outside the repository holding DEPLOYER_PRIVATE_KEY
#   USDC_ADDRESS                                         test USDC (default: record usdc of deployments/testnet.json)
#   CALLBACK_PROXY_ADDR                                  Sepolia Callback Proxy (default: record callbackProxy)
#   STREAM_RETENTION_FALLBACK_DELAY                      optional, seconds (60..2592000)
#   REACTIVE_CRON, REACTIVE_MAX_PER_TICK, CALLBACK_GAS_LIMIT, REACTIVE_FUNDING_WEI   relay settings (DeployStream.s.sol)
#   STREAM_GAS_FUNDING_WEI                               Sepolia ETH sent to StreamEscrow for the callback gas
#                                                        (default 0.05 ETH; 0 = skip)
set -euo pipefail

DRY=0
for arg in "$@"; do
  case "$arg" in
    --dry|--dry-run) DRY=1 ;;
    *) printf 'Unknown argument: %s (expected: --dry)\n' "$arg" >&2; exit 2 ;;
  esac
done

cd "$(dirname "$0")/.."
OUT_FILE="deployments/testnet.json"
SCRIPT="packages/contracts/script/DeployStream.s.sol"
SEPOLIA_ID=11155111
LASNA_ID=5318007

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }
json_get() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const v=process.argv[1].split(".").reduce((o,k)=>o==null?o:o[k],j);console.log(v==null?"":String(v))})' "$1"; }
confirm() {
  local ans=""
  read -r -p "$1 [y/N] " ans
  [[ "$ans" =~ ^(y|Y|yes|YES)$ ]] || fail "cancelled by the operator (nothing was sent for this step)."
}

if [[ $DRY -eq 1 ]]; then
  step "Dry run (no network, no key, nothing written)"
  echo "Plan:"
  echo "  1. read $OUT_FILE: keep any streams.streamEscrow / streams.streamReactiveRelay that has code on-chain"
  echo "  2. predict the StreamReactiveRelay address from the deployer nonce on Lasna (chain $LASNA_ID)"
  echo "  3. forge script $SCRIPT:DeployStreamEscrow on Sepolia (chain $SEPOLIA_ID), STREAM_REACTIVE_CONTRACT = predicted"
  echo "  4. forge script $SCRIPT:DeployStreamRelay on Lasna, STREAM_ESCROW_ADDR = step 3"
  echo "  5. check: relay address == prediction, code on both chains, escrow.reactiveRvmId() == relay"
  echo "  6. write addresses and transaction hashes to $OUT_FILE (streams)"
  echo "  7. send STREAM_GAS_FUNDING_WEI (default 0.05 ETH) to StreamEscrow for the callback gas, if its balance is lower"
  echo "Variables read in the real run: SEPOLIA_RPC_URL LASNA_RPC_URL OMNI_ESCROW_ENV_FILE USDC_ADDRESS CALLBACK_PROXY_ADDR"
  echo "  STREAM_RETENTION_FALLBACK_DELAY REACTIVE_CRON REACTIVE_MAX_PER_TICK CALLBACK_GAS_LIMIT REACTIVE_FUNDING_WEI"
  [[ -f "$SCRIPT" ]] || fail "$SCRIPT missing."
  echo "Dry run complete."
  exit 0
fi

export PATH="$HOME/.foundry/bin:$PATH"
: "${SEPOLIA_RPC_URL:?SEPOLIA_RPC_URL is required}"
: "${LASNA_RPC_URL:?LASNA_RPC_URL is required}"
: "${OMNI_ESCROW_ENV_FILE:?OMNI_ESCROW_ENV_FILE is required (file outside the repository)}"
[[ -f "$OUT_FILE" ]] || fail "$OUT_FILE missing: deploy the milestone escrow first (scripts/deploy-testnet.sh)."
[[ -f "$OMNI_ESCROW_ENV_FILE" ]] || fail "key file missing (OMNI_ESCROW_ENV_FILE)."
set -a
# shellcheck disable=SC1090
source "$OMNI_ESCROW_ENV_FILE"
set +a
[[ -n "${DEPLOYER_PRIVATE_KEY:-}" ]] || fail "DEPLOYER_PRIVATE_KEY empty in OMNI_ESCROW_ENV_FILE (its value is never printed)."
DEPLOYER=$(cast wallet address --private-key "$DEPLOYER_PRIVATE_KEY")
echo "Deployer (public address): $DEPLOYER"

[[ "$(cast chain-id --rpc-url "$SEPOLIA_RPC_URL")" == "$SEPOLIA_ID" ]] || fail "SEPOLIA_RPC_URL is not Sepolia."
[[ "$(cast chain-id --rpc-url "$LASNA_RPC_URL")" == "$LASNA_ID" ]] || fail "LASNA_RPC_URL is not Lasna."

: "${USDC_ADDRESS:=$(json_get usdc < "$OUT_FILE")}"
: "${CALLBACK_PROXY_ADDR:=$(json_get callbackProxy < "$OUT_FILE")}"
[[ "$USDC_ADDRESS" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "USDC_ADDRESS missing."
[[ "$CALLBACK_PROXY_ADDR" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "CALLBACK_PROXY_ADDR missing."
export USDC_ADDRESS CALLBACK_PROXY_ADDR

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
has_code() { [[ "$1" =~ ^0x[0-9a-fA-F]{40}$ ]] && [[ "$(cast codesize "$1" --rpc-url "$2")" -gt 0 ]]; }
# After a broadcast the RPC may not serve the new code yet: retry for up to 2 minutes.
wait_code() { local i; for i in $(seq 1 24); do has_code "$1" "$2" && return 0; sleep 5; done; return 1; }
latest() { # script-contract chain → "address hash" of the first CREATE in the broadcast record
  node -e 'const j=require(process.argv[1]);const t=j.transactions.find(x=>x.transactionType==="CREATE");console.log(t.contractAddress+" "+t.hash)' \
    "$PWD/broadcast/DeployStream.s.sol/$2/run-latest.json"
}
write_record() { # key value
  node -e 'const fs=require("fs");const f=process.argv[1];const j=JSON.parse(fs.readFileSync(f,"utf8"));j.streams=j.streams||{};j.streams[process.argv[2]]=process.argv[3];fs.writeFileSync(f,JSON.stringify(j,null,2)+"\n")' \
    "$OUT_FILE" "$1" "$2"
}

ESCROW=$(json_get streams.streamEscrow < "$OUT_FILE")
RELAY=$(json_get streams.streamReactiveRelay < "$OUT_FILE")

step "1. Existing state on-chain"
if has_code "$ESCROW" "$SEPOLIA_RPC_URL"; then echo "StreamEscrow already deployed with code: kept."; else ESCROW=""; fi
if has_code "$RELAY" "$LASNA_RPC_URL"; then echo "StreamReactiveRelay already deployed with code: kept."; else RELAY=""; fi

if [[ -z "$ESCROW" ]]; then
  step "2. Predict the relay address on Lasna"
  NONCE=$(cast nonce "$DEPLOYER" --rpc-url "$LASNA_RPC_URL")
  PREDICTED=$(cast compute-address "$DEPLOYER" --nonce "$NONCE" | awk '{print $NF}')
  echo "Predicted StreamReactiveRelay: $PREDICTED (nonce $NONCE). Send nothing else from this account on Lasna until step 4."
  step "3. StreamEscrow on Sepolia"
  confirm "Deploy StreamEscrow on Sepolia?"
  STREAM_REACTIVE_CONTRACT="$PREDICTED" forge script "$SCRIPT:DeployStreamEscrow" --rpc-url "$SEPOLIA_RPC_URL" \
    --broadcast --slow --private-key "$DEPLOYER_PRIVATE_KEY"
  read -r ESCROW ESCROW_TX < <(latest DeployStreamEscrow "$SEPOLIA_ID")
  wait_code "$ESCROW" "$SEPOLIA_RPC_URL" || fail "StreamEscrow has no code yet: rerun this script to resume."
  write_record streamEscrow "$ESCROW"; write_record streamEscrowTx "$ESCROW_TX"; write_record predictedRelay "$PREDICTED"
fi

if [[ -z "$RELAY" ]]; then
  step "4. StreamReactiveRelay on Lasna"
  PREDICTED=$(json_get streams.predictedRelay < "$OUT_FILE")
  confirm "Deploy StreamReactiveRelay on Lasna?"
  STREAM_ESCROW_ADDR="$ESCROW" forge script "$SCRIPT:DeployStreamRelay" --rpc-url "$LASNA_RPC_URL" \
    --broadcast --slow --legacy --private-key "$DEPLOYER_PRIVATE_KEY"
  read -r RELAY RELAY_TX < <(latest DeployStreamRelay "$LASNA_ID")
  wait_code "$RELAY" "$LASNA_RPC_URL" || fail "StreamReactiveRelay has no code yet: rerun this script to resume."
  write_record streamReactiveRelay "$RELAY"; write_record streamReactiveRelayTx "$RELAY_TX"
  [[ "$(lower "$RELAY")" == "$(lower "$PREDICTED")" ]] || fail "relay address differs from the prediction: StreamEscrow trusts $PREDICTED."
fi

step "5. Checks"
RVM=$(cast call "$ESCROW" "reactiveRvmId()(address)" --rpc-url "$SEPOLIA_RPC_URL")
[[ "$(lower "$RVM")" == "$(lower "$RELAY")" ]] || fail "StreamEscrow.reactiveRvmId() is not the relay."
echo "StreamEscrow: $ESCROW · StreamReactiveRelay: $RELAY · record: $OUT_FILE (streams)"

step "6. Callback gas of StreamEscrow (Sepolia ETH)"
GAS_WEI="${STREAM_GAS_FUNDING_WEI:-50000000000000000}"
BAL=$(cast balance "$ESCROW" --rpc-url "$SEPOLIA_RPC_URL")
if [[ "$GAS_WEI" == "0" ]] || node -e 'process.exit(BigInt(process.argv[1])>=BigInt(process.argv[2])?0:1)' "$BAL" "$GAS_WEI"; then
  echo "Balance $(cast from-wei "$BAL") ETH: nothing to send."
else
  confirm "Send $(cast from-wei "$GAS_WEI") Sepolia ETH to StreamEscrow for the callback gas?"
  cast send "$ESCROW" --value "$GAS_WEI" --rpc-url "$SEPOLIA_RPC_URL" --private-key "$DEPLOYER_PRIVATE_KEY" >/dev/null
  echo "StreamEscrow balance: $(cast from-wei "$(cast balance "$ESCROW" --rpc-url "$SEPOLIA_RPC_URL")") ETH"
fi
echo "Next: fund the relay reserve (TOPUP_TARGET=streams.streamReactiveRelay scripts/reactive-topup.sh),"
echo "then scripts/live-p4.sh --dry, then scripts/live-p4.sh."
