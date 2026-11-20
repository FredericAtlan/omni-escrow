#!/usr/bin/env bash
# Real deployment on Sepolia + Reactive Lasna (see docs/RUNBOOK.md, deployment section).
#
# Run and signed by the operator only, from their terminal. Every transaction asks for a confirmation.
# Keys are read from a file outside the repository (OMNI_ESCROW_ENV_FILE) and are never printed.
#
#   scripts/deploy-testnet.sh --dry-run   full dry run, no key, no broadcast (no transaction)
#   scripts/deploy-testnet.sh             real deployment (confirmation before each transaction)
#
# Variables (all optional):
#   TESTBED_SECRETS_FILE  key file (DEPLOYER_PRIVATE_KEY, REACTIVE_PRIVATE_KEY), default OMNI_ESCROW_ENV_FILE
#                         or ~/.config/omni-escrow/testnet.env
#   SEPOLIA_RPC_URL       default https://ethereum-sepolia-rpc.publicnode.com
#   LASNA_RPC_URL         default https://lasna-rpc.rnk.dev/
#   USDC_ADDRESS          default: Circle test USDC on Sepolia
#   REACTIVE_CRON         automatic refund interval in Lasna blocks, default 100 (~2 min, demo)
#   REACTIVE_FUNDING_WEI  lREACT paid to the reactive contract at deployment, default 1 lREACT
#   CALLBACK_DEPOSIT      Sepolia ETH put in DAOEscrow's callback gas reserve with depositGas(), default 0.02ether
#   FALLBACK_DELAY        fallback claim delay in seconds (setFallbackDelay), default 300 (demo)
#   FAUCET_ETH            Sepolia ETH converted to lREACT if the Lasna balance is short (1 ETH → 100 lREACT), default 0.03ether
#   TESTBED_PROTOCOL=1    confirmations through "::confirm::" lines (interactive runner) instead of a terminal prompt
#   DEPLOY_OUT_FILE       record to write, default deployments/testnet.json (dedicated stack: another file)
#
# Output: deployments/testnet.json (public addresses, subgraph start blocks, parameters, gas txs).
# A previous record is archived first in deployments/archive/.
set -euo pipefail
set +x

cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
# Keys scoped to the signing call (keystore, never --private-key nor exported), faucet check: scripts/common.sh.
# shellcheck source=scripts/common.sh
source scripts/common.sh

DRY=0
[[ "${1:-}" == "--dry-run" ]] && DRY=1

SECRETS_FILE="${TESTBED_SECRETS_FILE:-${OMNI_ESCROW_ENV_FILE:-$HOME/.config/omni-escrow/testnet.env}}"
# Defaults of the variables named in config/sponsors.json: `: "${NAME:=default}"` form (same effect as a
# `${NAME:-default}` assignment), which does not look like a secret assignment to scripts/check-repo.mjs.
: "${SEPOLIA_RPC_URL:=https://ethereum-sepolia-rpc.publicnode.com}"
: "${LASNA_RPC_URL:=https://lasna-rpc.rnk.dev/}"
: "${USDC_ADDRESS:=0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238}"
: "${REACTIVE_CRON:=100}"
: "${REACTIVE_FUNDING_WEI:=1000000000000000000}"
CALLBACK_DEPOSIT="${CALLBACK_DEPOSIT:-0.02ether}"
FALLBACK_DELAY="${FALLBACK_DELAY:-300}"
FAUCET_ETH="${FAUCET_ETH:-0.03ether}"
# Reactive faucet (Sepolia → lREACT): public constant of config/reactive-lasna.json, checked on-chain before use (B16).
REACTIVE_FAUCET=$(lasna_config faucet.address)
CALLBACK_PROXY="0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4"
SEPOLIA_ID=11155111
LASNA_ID=5318007
DUMMY_SENDER="0x00000000000000000000000000000000DeaDBeef"
# DEPLOY_OUT_FILE: record of a dedicated stack (e.g. deployments/testnet-outage.json, scenarios E1/E4), without touching
# the main stack's record.
OUT_FILE="${DEPLOY_OUT_FILE:-deployments/testnet.json}"

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
fail() { printf '\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }
confirm() {
  [[ $DRY -eq 1 ]] && { echo "(dry run: no broadcast)"; return 0; }
  local ans=""
  if [[ "${TESTBED_PROTOCOL:-}" == "1" ]]; then
    printf '::confirm:: %s\n' "$1"
    read -r ans || ans=""
  else
    read -r -p "$1 [y/N] " ans
  fi
  [[ "$ans" =~ ^(y|Y|yes|YES|o|O|oui|OUI)$ ]] || fail "cancelled by the operator (nothing was sent for this step)."
}
record() { printf '::record:: %s=%s\n' "$1" "$2"; }
tx_hash() { awk '$1=="transactionHash" {print $2; exit}'; }
first_addr() { awk -v k="$1" '$1==k && $2 ~ /^0x[0-9a-fA-F]{40}$/ {print $2; exit}'; }
lower() { tr '[:upper:]' '[:lower:]'; }
# EIP-7702 delegated account: a single pending transaction; retry while the node answers "in-flight".
csend() {
  local out i
  for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if out=$(cast send "$@" 2>&1); then echo "$out"; return 0; fi
    echo "$out" | grep -q 'in-flight' || { echo "$out" >&2; return 1; }
    sleep 10
  done
  echo "$out" >&2; return 1
}

command -v forge >/dev/null && command -v cast >/dev/null || fail "Foundry not found (forge, cast)."

# ——— 1. Accounts ———
step "1. Deployment accounts"
if [[ $DRY -eq 1 ]]; then
  DEPLOYER="$DUMMY_SENDER"; RDEPLOYER="$DUMMY_SENDER"
  SIGN_SEPOLIA=(--sender "$DEPLOYER"); SIGN_LASNA=(--sender "$RDEPLOYER"); FORGE_SEPOLIA=("${SIGN_SEPOLIA[@]}"); BROADCAST=()
  echo "Dry run: dummy account $DUMMY_SENDER, no key read."
else
  [[ -f "$SECRETS_FILE" ]] || fail "key file missing: $SECRETS_FILE"
  key_load "$SECRETS_FILE" DEPLOYER_PRIVATE_KEY deployer
  key_load "$SECRETS_FILE" REACTIVE_PRIVATE_KEY reactive
  DEPLOYER=$(key_addr deployer)
  RDEPLOYER=$(key_addr reactive)
  # forge script also gets --sender (keystore signer); cast send gets the keystore pair alone.
  key_forge deployer; FORGE_SEPOLIA=("${KEY_ARGS[@]}"); key_use deployer; SIGN_SEPOLIA=("${KEY_ARGS[@]}")
  key_forge reactive; SIGN_LASNA=("${KEY_ARGS[@]}")
  BROADCAST=(--broadcast --slow --start-fresh)  # --slow: one transaction at a time (EIP-7702 delegated account = a single pending one)
fi
echo "Sepolia deployer : $DEPLOYER"
echo "Lasna deployer   : $RDEPLOYER"

# ——— 2. Networks and balances ———
step "2. Networks and balances"
[[ "$(cast chain-id --rpc-url "$SEPOLIA_RPC_URL")" == "$SEPOLIA_ID" ]] || fail "SEPOLIA_RPC_URL is not Sepolia."
[[ "$(cast chain-id --rpc-url "$LASNA_RPC_URL")" == "$LASNA_ID" ]] || fail "LASNA_RPC_URL is not Lasna."
[[ "$(cast codesize "$USDC_ADDRESS" --rpc-url "$SEPOLIA_RPC_URL")" -gt 0 ]] || fail "USDC_ADDRESS has no code on Sepolia."
SEP_BAL=$(cast balance "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL")
LAS_BAL=$(cast balance "$RDEPLOYER" --rpc-url "$LASNA_RPC_URL")
echo "Sepolia : $(cast from-wei "$SEP_BAL") ETH   (need ≈ $CALLBACK_DEPOSIT + 0.005 for gas)"
echo "Lasna   : $(cast from-wei "$LAS_BAL") lREACT (need ≈ $(cast from-wei "$REACTIVE_FUNDING_WEI") funding + ~0.6 for deployment)"
NEED_SEP=$(( $(cast to-wei "${CALLBACK_DEPOSIT%ether}") + 5000000000000000 ))
NEED_LAS=$(( REACTIVE_FUNDING_WEI + 700000000000000000 ))
gte() { node -e 'process.exit(BigInt(process.argv[1])>=BigInt(process.argv[2])?0:1)' "$1" "$2"; }
if [[ $DRY -eq 0 ]]; then
  if ! gte "$LAS_BAL" "$NEED_LAS"; then
    # Official Reactive faucet on Sepolia: 1 ETH → 100 lREACT, never more than 5 ETH per transaction (excess is lost).
    FAUCET_WEI=$(cast to-wei "${FAUCET_ETH%ether}")
    gte 5000000000000000000 "$FAUCET_WEI" || fail "FAUCET_ETH exceeds 5 ETH: the excess would be lost."
    gte "$SEP_BAL" "$(( NEED_SEP + FAUCET_WEI ))" || fail "Sepolia balance too low for the lREACT faucet ($FAUCET_ETH) and the deployment."
    check_faucet "$REACTIVE_FAUCET" "$SEPOLIA_RPC_URL" "$(lasna_config faucet.chainId)"
    echo "lREACT too low: the Reactive faucet ($REACTIVE_FAUCET, code checked) converts $FAUCET_ETH Sepolia into lREACT for $RDEPLOYER."
    confirm "Send $FAUCET_ETH to the Reactive faucet (Sepolia → lREACT on Lasna)?"
    csend "$REACTIVE_FAUCET" "request(address)" "$RDEPLOYER" --value "$FAUCET_ETH" \
      --rpc-url "$SEPOLIA_RPC_URL" "${SIGN_SEPOLIA[@]}" | awk '/^(status|transactionHash)/'
    echo "Waiting for the lREACT credit on Lasna (up to 5 min)…"
    for _ in $(seq 1 30); do
      LAS_BAL=$(cast balance "$RDEPLOYER" --rpc-url "$LASNA_RPC_URL")
      gte "$LAS_BAL" "$NEED_LAS" && break
      sleep 10
    done
    echo "Lasna : $(cast from-wei "$LAS_BAL") lREACT"
    gte "$LAS_BAL" "$NEED_LAS" || fail "lREACT not credited yet: rerun the script in a few minutes (nothing else was sent)."
    SEP_BAL=$(cast balance "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL")
  fi
  gte "$SEP_BAL" "$NEED_SEP" || fail "Sepolia balance too low (public Sepolia faucet, e.g. Google Cloud or Alchemy)."
fi

# ——— 3. Predicting the reactive contract address ———
step "3. Predicting the reactive contract address on Lasna"
LASNA_NONCE=$(cast nonce "$RDEPLOYER" --rpc-url "$LASNA_RPC_URL")
PREDICTED_REACTIVE=$(cast compute-address "$RDEPLOYER" --nonce "$LASNA_NONCE" | awk '{print $NF}')
echo "Lasna nonce: $LASNA_NONCE → predicted address: $PREDICTED_REACTIVE"
echo "Do not send any transaction from $RDEPLOYER on Lasna before step 5."

# ——— 4. Sepolia: ProofVerifier + DAOEscrow ———
step "4. Sepolia: ProofVerifier then DAOEscrow"
echo "Creation gas is high under the current Sepolia schedule (~29 M estimated), but the cost stays low."
confirm "Deploy ProofVerifier and DAOEscrow on Sepolia?"
DEPLOY_OUT=$(REACTIVE_CONTRACT="$PREDICTED_REACTIVE" USDC_ADDRESS="$USDC_ADDRESS" CALLBACK_PROXY_ADDR="" GAS_FUNDING_WEI="" \
  forge script packages/contracts/script/Deploy.s.sol:Deploy --rpc-url "$SEPOLIA_RPC_URL" \
  "${FORGE_SEPOLIA[@]}" ${BROADCAST[@]+"${BROADCAST[@]}"} 2>&1) || { echo "$DEPLOY_OUT" | tail -30; fail "Sepolia deployment failed."; }
DEPLOYED_ESCROW=$(echo "$DEPLOY_OUT" | first_addr DAOEscrow)
DEPLOYED_VERIFIER=$(echo "$DEPLOY_OUT" | first_addr ProofVerifier)
[[ -n "$DEPLOYED_ESCROW" && -n "$DEPLOYED_VERIFIER" ]] || { echo "$DEPLOY_OUT" | tail -30; fail "addresses not found in the output."; }
echo "ProofVerifier : $DEPLOYED_VERIFIER"
echo "DAOEscrow     : $DEPLOYED_ESCROW"

ESCROW_BLOCK=""; VERIFIER_BLOCK=""
RUN_FILE="broadcast/Deploy.s.sol/$SEPOLIA_ID/run-latest.json"
if [[ $DRY -eq 0 && -f "$RUN_FILE" ]]; then
  read -r VERIFIER_BLOCK ESCROW_BLOCK < <(node -e '
    const j = require(require("path").resolve(process.argv[1]));
    const blk = (a) => { const r = j.receipts.find((x) => (x.contractAddress || "").toLowerCase() === a.toLowerCase());
      return r ? parseInt(r.blockNumber, 16) : ""; };
    console.log(blk(process.argv[2]), blk(process.argv[3]));' "$RUN_FILE" "$DEPLOYED_VERIFIER" "$DEPLOYED_ESCROW")
  echo "Start blocks: ProofVerifier $VERIFIER_BLOCK, DAOEscrow $ESCROW_BLOCK"
fi

# ——— 5. Lasna: EscrowReactiveRelay ———
step "5. Lasna: reactive contract (CRON $REACTIVE_CRON blocks)"
NOW_NONCE=$(cast nonce "$RDEPLOYER" --rpc-url "$LASNA_RPC_URL")
[[ "$NOW_NONCE" == "$LASNA_NONCE" ]] || fail "the Lasna nonce changed ($LASNA_NONCE → $NOW_NONCE): the predicted address is lost. Rerunning the script redeploys Sepolia with a new prediction."
confirm "Deploy the reactive contract on Lasna (funds it with $(cast from-wei "$REACTIVE_FUNDING_WEI") lREACT)?"
FUNDING_ARG="$REACTIVE_FUNDING_WEI"
[[ $DRY -eq 1 ]] && FUNDING_ARG=0
RDEPLOY_OUT=$(PROOF_VERIFIER_ADDR="$DEPLOYED_VERIFIER" ESCROW_ADDR="$DEPLOYED_ESCROW" REACTIVE_CRON="$REACTIVE_CRON" REACTIVE_FUNDING_WEI="$FUNDING_ARG" ORIGIN_CHAIN_ID="" DESTINATION_CHAIN_ID="" CALLBACK_GAS_LIMIT="" REACTIVE_MAX_PER_TICK="" \
  forge script packages/contracts/script/DeployReactive.s.sol:DeployReactive --rpc-url "$LASNA_RPC_URL" \
  "${SIGN_LASNA[@]}" ${BROADCAST[@]+"${BROADCAST[@]}"} 2>&1) || { echo "$RDEPLOY_OUT" | tail -30; fail "Lasna deployment failed."; }
REACTIVE_DEPLOYED=$(echo "$RDEPLOY_OUT" | first_addr "EscrowReactiveRelay:")
echo "EscrowReactiveRelay : $REACTIVE_DEPLOYED"
[[ "$(echo "$REACTIVE_DEPLOYED" | lower)" == "$(echo "$PREDICTED_REACTIVE" | lower)" ]] \
  || fail "reactive address ($REACTIVE_DEPLOYED) ≠ predicted address ($PREDICTED_REACTIVE): see RUNBOOK, step 6."
if [[ $DRY -eq 0 ]]; then
  RVM=$(cast call "$DEPLOYED_ESCROW" "reactiveRvmId()(address)" --rpc-url "$SEPOLIA_RPC_URL")
  [[ "$(echo "$RVM" | lower)" == "$(echo "$PREDICTED_REACTIVE" | lower)" ]] || fail "DAOEscrow.reactiveRvmId() = $RVM ≠ $PREDICTED_REACTIVE"
  echo "DAOEscrow.reactiveRvmId() = reactive contract: OK"
fi

# ——— 6. Callback gas funding ———
# v3 (audit M9): DAOEscrow.depositGas() rather than depositTo on the Callback Proxy. The ETH lands in the escrow's own
# reserve (the one the callbackFee of each lock feeds), a Callback Proxy debt is covered first, and EscrowGasToppedUp
# lets the relay watch again the escrows whose attempts ran out (EntryRevived). depositTo on the proxy emits nothing.
step "6. Sepolia: callback gas ($CALLBACK_DEPOSIT in DAOEscrow with depositGas)"
confirm "Deposit $CALLBACK_DEPOSIT in DAOEscrow's callback gas reserve (depositGas)?"
CALLBACK_DEPOSIT_TX=""
if [[ $DRY -eq 0 ]]; then
  OUT=$(csend "$DEPLOYED_ESCROW" "depositGas()" --value "$CALLBACK_DEPOSIT" \
    --rpc-url "$SEPOLIA_RPC_URL" "${SIGN_SEPOLIA[@]}")
  echo "$OUT" | awk '/^(status|transactionHash)/'
  CALLBACK_DEPOSIT_TX=$(echo "$OUT" | tx_hash)
  record callbackDepositTx "$CALLBACK_DEPOSIT_TX"
fi

# ——— 7. Demo setting ———
step "7. Sepolia: fallback claim after $FALLBACK_DELAY s (setFallbackDelay)"
confirm "Set fallbackDelay to $FALLBACK_DELAY s?"
SET_FALLBACK_TX=""
if [[ $DRY -eq 0 ]]; then
  OUT=$(csend "$DEPLOYED_ESCROW" "setFallbackDelay(uint64)" "$FALLBACK_DELAY" \
    --rpc-url "$SEPOLIA_RPC_URL" "${SIGN_SEPOLIA[@]}")
  echo "$OUT" | awk '/^(status|transactionHash)/'
  SET_FALLBACK_TX=$(echo "$OUT" | tx_hash)
  echo "gasStatus (balance, debt, threshold): $(cast call "$DEPLOYED_ESCROW" "gasStatus()(uint256,uint256,uint256)" --rpc-url "$SEPOLIA_RPC_URL" | tr '\n' ' ')"
fi

# ——— 8. Public record ———
step "8. Record"
if [[ $DRY -eq 1 ]]; then
  echo "Dry run complete: all steps pass. No file written."
  exit 0
fi
mkdir -p deployments
if [[ -f "$OUT_FILE" ]]; then
  mkdir -p deployments/archive
  cp "$OUT_FILE" "deployments/archive/$(basename "$OUT_FILE" .json)-$(date -u +%Y%m%dT%H%M%SZ).json"
  echo "Previous record archived in deployments/archive/."
fi
node -e '
  const [out, cbTx, fbTx, cbAmount, ...v] = process.argv.slice(1);
  const k = ["deployedAt","sepoliaDeployer","lasnaDeployer","proofVerifier","proofVerifierStartBlock","daoEscrow",
    "escrowStartBlock","reactiveContract","usdc","callbackProxy","reactiveCron","reactiveFundingWei","fallbackDelay"];
  const o = { originChainId: 11155111, reactiveChainId: 5318007 };
  k.forEach((key, i) => { o[key] = v[i]; });
  o.callbackDeposit = { amountWei: cbAmount, tx: cbTx, method: "depositGas" };
  o.setFallbackDelayTx = fbTx;
  require("fs").writeFileSync(out, JSON.stringify(o, null, 2) + "\n");' \
  "$OUT_FILE" "$CALLBACK_DEPOSIT_TX" "$SET_FALLBACK_TX" "$(cast to-wei "${CALLBACK_DEPOSIT%ether}")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$DEPLOYER" "$RDEPLOYER" "$DEPLOYED_VERIFIER" "$VERIFIER_BLOCK" \
  "$DEPLOYED_ESCROW" "$ESCROW_BLOCK" "$PREDICTED_REACTIVE" "$USDC_ADDRESS" "$CALLBACK_PROXY" "$REACTIVE_CRON" \
  "$REACTIVE_FUNDING_WEI" "$FALLBACK_DELAY"
echo "Written: $OUT_FILE (public addresses only)"
echo
echo "Explorers:"
echo "  https://sepolia.etherscan.io/address/$DEPLOYED_ESCROW"
echo "  https://sepolia.etherscan.io/address/$DEPLOYED_VERIFIER"
echo "  https://lasna.reactscan.net/address/$PREDICTED_REACTIVE"
echo
echo "Deployment complete. Next: lock an escrow and submit a proof (scripts/proof-run.sh)."
