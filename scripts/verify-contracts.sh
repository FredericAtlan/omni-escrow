#!/usr/bin/env bash
# Publishes the sources of the deployed contracts (deployments/testnet.json) to the block explorers.
#
#   - ProofVerifier, DAOEscrow and StreamEscrow on Etherscan Sepolia (forge verify-contract, ETHERSCAN_API_KEY),
#     and on Sourcify Sepolia too (no key): the cockpit's help links each contract to its Sourcify page;
#   - EscrowReactiveRelay and StreamReactiveRelay on Reactive Lasna through Sourcify (no key): Reactscan then shows
#     the contract as "VERIFIED" (Reactive docs, "Reactive Contracts": forge verify-contract --verifier sourcify
#     --chain 5318007; Sourcify lists chain 5318007 "Reactive Network Lasna").
#   The two stream contracts (streams.streamEscrow, streams.streamReactiveRelay) only when the record has them.
#   SKIP_SOURCIFY_SEPOLIA=1 leaves out the Sourcify copies of the Sepolia contracts.
#
# Run by the operator. No transaction: only the sources are sent to the explorers.
#
#   scripts/verify-contracts.sh --dry-run   prints the commands (public reads only, no key read)
#   scripts/verify-contracts.sh             real verification (waits for each explorer's verdict)
#
# Constructor arguments: read back from broadcast/<script>/<chain>/run-latest.json (forge script output, not in
# git) if the addresses there match deployments/testnet.json; otherwise rebuilt with cast abi-encode from the
# record and the public immutables read on-chain. Both sources are compared when they exist.
# Compiler and options: foundry.toml (solc 0.8.29, optimizer on with 200 runs since v3, evm osaka), read by forge itself.
#
# Variables (all optional):
#   ETHERSCAN_API_KEY     Etherscan key (API v2); otherwise read from TESTBED_SECRETS_FILE. Never printed.
#   TESTBED_SECRETS_FILE  default OMNI_ESCROW_ENV_FILE or ~/.config/omni-escrow/testnet.env
#   BROADCAST_DIR         default broadcast (repository root)
#   SEPOLIA_RPC_URL       default https://ethereum-sepolia-rpc.publicnode.com
#   LASNA_RPC_URL         default https://lasna-rpc.rnk.dev/
#   SKIP_SOURCIFY_SEPOLIA 1 = Etherscan only for the Sepolia contracts
set -euo pipefail
# No silent stop: any failing command under set -e is reported with its line and exit code.
trap 'rc=$?; printf "Unexpected stop at line %s (code %s): %s\n" "$LINENO" "$rc" "$BASH_COMMAND" >&2' ERR
set +x

cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"

DRY=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    *) printf 'Unknown argument: %s (expected: --dry-run)\n' "$arg" >&2; exit 2 ;;
  esac
done

SECRETS_FILE="${TESTBED_SECRETS_FILE:-${OMNI_ESCROW_ENV_FILE:-$HOME/.config/omni-escrow/testnet.env}}"
BROADCAST_DIR="${BROADCAST_DIR:-broadcast}"
: "${SEPOLIA_RPC_URL:=https://ethereum-sepolia-rpc.publicnode.com}"
: "${LASNA_RPC_URL:=https://lasna-rpc.rnk.dev/}"
OUT_FILE="deployments/testnet.json"
SEPOLIA_ID=11155111
LASNA_ID=5318007
SOLC="0.8.29"

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }
json_get() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const v=process.argv[1].split(".").reduce((o,k)=>o==null?o:o[k],j);console.log(v==null?"":String(v))})' "$1"; }
num() { awk '{print $1}'; }
lower() { tr '[:upper:]' '[:lower:]'; }

command -v forge >/dev/null && command -v cast >/dev/null && command -v node >/dev/null || fail "forge, cast (Foundry) and node are required."
[[ -f "$OUT_FILE" ]] || fail "$OUT_FILE missing."
dep() { json_get "$1" < "$OUT_FILE"; }
VERIFIER=$(dep proofVerifier); ESCROW=$(dep daoEscrow); REACTIVE=$(dep reactiveContract)
USDC=$(dep usdc); PROXY=$(dep callbackProxy); ORIGIN_ID=$(dep originChainId)
for a in "$VERIFIER" "$ESCROW" "$REACTIVE" "$USDC" "$PROXY"; do
  [[ "$a" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "missing or invalid address in $OUT_FILE."
done
# Stream contracts (P4): optional, both or none.
S_ESCROW=$(dep streams.streamEscrow); S_RELAY=$(dep streams.streamReactiveRelay)
HAS_STREAMS=0
if [[ -n "$S_ESCROW" || -n "$S_RELAY" ]]; then
  [[ "$S_ESCROW" =~ ^0x[0-9a-fA-F]{40}$ && "$S_RELAY" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "streams: invalid address in $OUT_FILE."
  HAS_STREAMS=1
fi
grep -q "^solc_version = \"$SOLC\"" foundry.toml || fail "foundry.toml no longer pins solc $SOLC: update this script."

step "1. Rebuilt constructor arguments (deployments/testnet.json + immutables read on-chain)"
[[ "$(cast chain-id --rpc-url "$SEPOLIA_RPC_URL")" == "$SEPOLIA_ID" ]] || fail "SEPOLIA_RPC_URL is not Sepolia."
[[ "$(cast chain-id --rpc-url "$LASNA_RPC_URL")" == "$LASNA_ID" ]] || fail "LASNA_RPC_URL is not Lasna."
# Consistency of the record with the public immutables of the deployed contracts.
[[ "$(cast call "$VERIFIER" "escrow()(address)" --rpc-url "$SEPOLIA_RPC_URL" | lower)" == "$(echo "$ESCROW" | lower)" ]] \
  || fail "ProofVerifier.escrow() ≠ daoEscrow in the record."
DEST_ID=$(cast call "$REACTIVE" "destinationChainId()(uint256)" --rpc-url "$LASNA_RPC_URL" | num)
GAS_LIMIT=$(cast call "$REACTIVE" "callbackGasLimit()(uint64)" --rpc-url "$LASNA_RPC_URL" | num)
CRON_TOPIC=$(cast call "$REACTIVE" "cronTopic()(uint256)" --rpc-url "$LASNA_RPC_URL" | num)
MAX_PER_TICK=$(cast call "$REACTIVE" "maxPerTick()(uint16)" --rpc-url "$LASNA_RPC_URL" | num)
R_ORIGIN=$(cast call "$REACTIVE" "originChainId()(uint256)" --rpc-url "$LASNA_RPC_URL" | num)
R_VERIFIER=$(cast call "$REACTIVE" "verifier()(address)" --rpc-url "$LASNA_RPC_URL")
R_ESCROW=$(cast call "$REACTIVE" "escrow()(address)" --rpc-url "$LASNA_RPC_URL")
[[ "$R_ORIGIN" == "$ORIGIN_ID" && "$(echo "$R_VERIFIER" | lower)" == "$(echo "$VERIFIER" | lower)" \
   && "$(echo "$R_ESCROW" | lower)" == "$(echo "$ESCROW" | lower)" ]] || fail "relay immutables ≠ record."

ARGS_VERIFIER=$(cast abi-encode "constructor(address)" "$ESCROW")
ARGS_ESCROW=$(cast abi-encode "constructor(address,address,address,address)" "$VERIFIER" "$USDC" "$PROXY" "$REACTIVE")
ARGS_RELAY=$(cast abi-encode "constructor(uint256,address,uint256,address,uint64,uint256,uint16)" \
  "$ORIGIN_ID" "$VERIFIER" "$DEST_ID" "$ESCROW" "$GAS_LIMIT" "$CRON_TOPIC" "$MAX_PER_TICK")
echo "ProofVerifier(escrow)                          : rebuilt"
echo "DAOEscrow(verifier, usdc, callbackProxy, relay) : rebuilt"
echo "EscrowReactiveRelay(origin $ORIGIN_ID, verifier, destination $DEST_ID, escrow, gas $GAS_LIMIT, cronTopic, maxPerTick $MAX_PER_TICK) : rebuilt"
if [[ $HAS_STREAMS -eq 1 ]]; then
  # StreamEscrow(token, callbackProxy, relay): token read on-chain; the relay must point back to this escrow.
  S_TOKEN=$(cast call "$S_ESCROW" "token()(address)" --rpc-url "$SEPOLIA_RPC_URL")
  [[ "$(cast call "$S_RELAY" "streamEscrow()(address)" --rpc-url "$LASNA_RPC_URL" | lower)" == "$(echo "$S_ESCROW" | lower)" ]] \
    || fail "StreamReactiveRelay.streamEscrow() ≠ streams.streamEscrow in the record."
  S_CHAIN=$(cast call "$S_RELAY" "streamChainId()(uint256)" --rpc-url "$LASNA_RPC_URL" | num)
  S_GAS=$(cast call "$S_RELAY" "callbackGasLimit()(uint64)" --rpc-url "$LASNA_RPC_URL" | num)
  S_CRON=$(cast call "$S_RELAY" "cronTopic()(uint256)" --rpc-url "$LASNA_RPC_URL" | num)
  S_MAX=$(cast call "$S_RELAY" "maxPerTick()(uint16)" --rpc-url "$LASNA_RPC_URL" | num)
  [[ "$S_CHAIN" == "$SEPOLIA_ID" ]] || fail "StreamReactiveRelay.streamChainId() ≠ Sepolia."
  ARGS_S_ESCROW=$(cast abi-encode "constructor(address,address,address)" "$S_TOKEN" "$PROXY" "$S_RELAY")
  ARGS_S_RELAY=$(cast abi-encode "constructor(uint256,address,uint64,uint256,uint16)" "$S_CHAIN" "$S_ESCROW" "$S_GAS" "$S_CRON" "$S_MAX")
  echo "StreamEscrow(token, callbackProxy, relay)       : rebuilt"
  echo "StreamReactiveRelay(stream chain $S_CHAIN, escrow, gas $S_GAS, cronTopic, maxPerTick $S_MAX) : rebuilt"
fi

step "2. Comparison with broadcast/ (forge script output, if present)"
# run-latest.json: arguments of each CREATE; kept only if the created address is the one in the record.
from_broadcast() { # file contract-name address → JSON arguments (empty if missing or another address)
  [[ -f "$1" ]] || return 0
  node -e '
    const j = require(require("path").resolve(process.argv[1]));
    const t = (j.transactions || []).find((x) => x.transactionType === "CREATE" && x.contractName === process.argv[2]
      && String(x.contractAddress).toLowerCase() === process.argv[3].toLowerCase());
    if (t) console.log(JSON.stringify(t.arguments));' "$1" "$2" "$3"
}
check_broadcast() { # file contract address signature rebuilt-arguments
  local args enc
  args=$(from_broadcast "$1" "$2" "$3")
  if [[ -z "$args" ]]; then echo "$2: no run-latest.json for this address ($1); rebuilt arguments kept."; return 0; fi
  # shellcheck disable=SC2046
  enc=$(cast abi-encode "$4" $(node -e 'for (const a of JSON.parse(process.argv[1])) console.log(a)' "$args"))
  [[ "$enc" == "$5" ]] || fail "$2: arguments in $1 ≠ rebuilt arguments."
  echo "$2: run-latest.json matches the rebuilt arguments."
}
check_broadcast "$BROADCAST_DIR/Deploy.s.sol/$SEPOLIA_ID/run-latest.json" ProofVerifier "$VERIFIER" "constructor(address)" "$ARGS_VERIFIER"
check_broadcast "$BROADCAST_DIR/Deploy.s.sol/$SEPOLIA_ID/run-latest.json" DAOEscrow "$ESCROW" "constructor(address,address,address,address)" "$ARGS_ESCROW"
check_broadcast "$BROADCAST_DIR/DeployReactive.s.sol/$LASNA_ID/run-latest.json" EscrowReactiveRelay "$REACTIVE" \
  "constructor(uint256,address,uint256,address,uint64,uint256,uint16)" "$ARGS_RELAY"
if [[ $HAS_STREAMS -eq 1 ]]; then
  check_broadcast "$BROADCAST_DIR/DeployStream.s.sol/$SEPOLIA_ID/run-latest.json" StreamEscrow "$S_ESCROW" \
    "constructor(address,address,address)" "$ARGS_S_ESCROW"
  check_broadcast "$BROADCAST_DIR/DeployStream.s.sol/$LASNA_ID/run-latest.json" StreamReactiveRelay "$S_RELAY" \
    "constructor(uint256,address,uint64,uint256,uint16)" "$ARGS_S_RELAY"
fi

# Commands: the Etherscan key goes through the environment (ETHERSCAN_API_KEY, read by forge), never as an argument.
CMD_VERIFIER=(forge verify-contract "$VERIFIER" packages/contracts/src/ProofVerifier.sol:ProofVerifier
  --chain "$SEPOLIA_ID" --verifier etherscan --compiler-version "$SOLC" --constructor-args "$ARGS_VERIFIER" --watch)
CMD_ESCROW=(forge verify-contract "$ESCROW" packages/contracts/src/DAOEscrow.sol:DAOEscrow
  --chain "$SEPOLIA_ID" --verifier etherscan --compiler-version "$SOLC" --constructor-args "$ARGS_ESCROW" --watch)
CMD_RELAY=(forge verify-contract "$REACTIVE" packages/contracts/src/reactive/EscrowReactiveRelay.sol:EscrowReactiveRelay
  --chain "$LASNA_ID" --verifier sourcify --compiler-version "$SOLC" --constructor-args "$ARGS_RELAY")
# Every command as one line in COMMANDS (label|chain-explorer|argv…), run in order; the label names the step.
COMMANDS=()
add() { local IFS=$'\x1f'; COMMANDS+=("$*"); }
add "Etherscan Sepolia: ProofVerifier" "${CMD_VERIFIER[@]}"
add "Etherscan Sepolia: DAOEscrow" "${CMD_ESCROW[@]}"
add "Sourcify (Reactive Lasna): EscrowReactiveRelay" "${CMD_RELAY[@]}"
if [[ $HAS_STREAMS -eq 1 ]]; then
  add "Etherscan Sepolia: StreamEscrow" forge verify-contract "$S_ESCROW" packages/contracts/src/StreamEscrow.sol:StreamEscrow \
    --chain "$SEPOLIA_ID" --verifier etherscan --compiler-version "$SOLC" --constructor-args "$ARGS_S_ESCROW" --watch
  add "Sourcify (Reactive Lasna): StreamReactiveRelay" forge verify-contract "$S_RELAY" \
    packages/contracts/src/reactive/StreamReactiveRelay.sol:StreamReactiveRelay \
    --chain "$LASNA_ID" --verifier sourcify --compiler-version "$SOLC" --constructor-args "$ARGS_S_RELAY"
fi
if [[ "${SKIP_SOURCIFY_SEPOLIA:-0}" != "1" ]]; then
  add "Sourcify Sepolia: ProofVerifier" forge verify-contract "$VERIFIER" packages/contracts/src/ProofVerifier.sol:ProofVerifier \
    --chain "$SEPOLIA_ID" --verifier sourcify --compiler-version "$SOLC" --constructor-args "$ARGS_VERIFIER"
  add "Sourcify Sepolia: DAOEscrow" forge verify-contract "$ESCROW" packages/contracts/src/DAOEscrow.sol:DAOEscrow \
    --chain "$SEPOLIA_ID" --verifier sourcify --compiler-version "$SOLC" --constructor-args "$ARGS_ESCROW"
  if [[ $HAS_STREAMS -eq 1 ]]; then
    add "Sourcify Sepolia: StreamEscrow" forge verify-contract "$S_ESCROW" packages/contracts/src/StreamEscrow.sol:StreamEscrow \
      --chain "$SEPOLIA_ID" --verifier sourcify --compiler-version "$SOLC" --constructor-args "$ARGS_S_ESCROW"
  fi
fi

step "3. Commands"
for c in "${COMMANDS[@]}"; do
  IFS=$'\x1f' read -r -a parts <<< "$c"
  printf '  [%s]\n ' "${parts[0]}"; printf ' %q' "${parts[@]:1}"; echo
done
echo "  (Etherscan: ETHERSCAN_API_KEY passed through the environment, never printed.)"

if [[ $DRY -eq 1 ]]; then
  step "Dry run complete"
  echo "No key read, nothing sent to the explorers."
  exit 0
fi

step "4. Etherscan key"
if [[ -z "${ETHERSCAN_API_KEY:-}" ]]; then
  [[ -f "$SECRETS_FILE" ]] || fail "ETHERSCAN_API_KEY not in the environment and key file missing: $SECRETS_FILE"
  ETHERSCAN_API_KEY=$(set +x; grep -E '^(export +)?ETHERSCAN_API_KEY=' "$SECRETS_FILE" | tail -1 | sed -E 's/^(export +)?ETHERSCAN_API_KEY=//; s/^["'\'']//; s/["'\'']$//')
fi
[[ -n "$ETHERSCAN_API_KEY" ]] || fail "ETHERSCAN_API_KEY empty."
export ETHERSCAN_API_KEY
echo "Etherscan key loaded (not printed)."

n=5
for c in "${COMMANDS[@]}"; do
  IFS=$'\x1f' read -r -a parts <<< "$c"
  step "$n. ${parts[0]}"
  "${parts[@]:1}"
  n=$((n + 1))
done

step "Done"
echo "  https://sepolia.etherscan.io/address/$VERIFIER#code"
echo "  https://sepolia.etherscan.io/address/$ESCROW#code"
echo "  https://lasna.reactscan.net/address/$REACTIVE (Contracts: \"VERIFIED\")"
echo "  https://repo.sourcify.dev/$LASNA_ID/$REACTIVE"
if [[ $HAS_STREAMS -eq 1 ]]; then
  echo "  https://sepolia.etherscan.io/address/$S_ESCROW#code"
  echo "  https://lasna.reactscan.net/address/$S_RELAY (Contracts: \"VERIFIED\")"
fi
[[ "${SKIP_SOURCIFY_SEPOLIA:-0}" == "1" ]] || echo "  https://repo.sourcify.dev/$SEPOLIA_ID/<address> for the Sepolia contracts"
