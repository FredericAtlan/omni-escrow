#!/usr/bin/env bash
# lREACT top-up of the reactive contract (every CRON tick is billed: Cron100 ≈ 9.6 lREACT/day).
#
# Run and signed by the operator only (terminal or interactive runner). Every transaction asks for a
# confirmation. Keys are read from a file outside the repository and are never printed.
#
#   scripts/reactive-topup.sh --dry-run   dry run: reads and simulated calls, no key, no broadcast
#   scripts/reactive-topup.sh             real top-up
#
# Flow: if the Lasna deployer does not have enough lREACT, Reactive faucet on Sepolia (request(address),
# 1 ETH → 100 lREACT, never more than 5 ETH per transaction), wait for the credit; then depositTo(reactive contract)
# on the Lasna system contract. The faucet address is the public constant of config/reactive-lasna.json (faucet.address,
# faucet.chainId): before any ETH is sent, the script checks the chain, that the address has code, and simulates the
# request (audit B16).
#
# Escrow gas reserve (v3, audit M9): TOPUP_TARGET=daoEscrow or streams.streamEscrow tops up the Sepolia ETH that pays
# the callbacks, through depositGas() (never a plain transfer): it covers a Callback Proxy debt first and emits
# EscrowGasToppedUp / GasToppedUp, so the relay watches again the entries whose attempts ran out.
#
# Variables (all optional):
#   TESTBED_SECRETS_FILE  key file (DEPLOYER_PRIVATE_KEY for Sepolia, REACTIVE_PRIVATE_KEY for Lasna; each read alone into
#                         a throwaway keystore, never exported nor passed as --private-key),
#                         default OMNI_ESCROW_ENV_FILE or ~/.config/omni-escrow/testnet.env
#   SEPOLIA_RPC_URL       default https://ethereum-sepolia-rpc.publicnode.com
#   LASNA_RPC_URL         default https://lasna-rpc.rnk.dev/
#   DEPOSIT_LREACT        lREACT deposited for the reactive contract, default 20
#   TOPUP_TARGET          record key of the contract to fund: reactiveContract (milestone relay, default) or
#                         streams.streamReactiveRelay (relay of the continuous payment module), in lREACT; daoEscrow or
#                         streams.streamEscrow (callback gas of the escrow, Sepolia ETH, depositGas)
#   DEPOSIT_GAS_ETH       Sepolia ETH deposited with depositGas() on an escrow target, default 0.02
#   TOPUP_RECORD          deployment record read and appended to, default deployments/testnet.json
#                         (deployments/testnet-outage.json: relay of the E1 stack)
#   TESTBED_PROTOCOL=1    confirmations through "::confirm::" lines (interactive runner) instead of a terminal prompt
#
# Output: entry appended to "reactiveTopUps" in the record (TOPUP_RECORD).
set -euo pipefail
# Receipt wait for cast: 5 min (Sepolia and Lasna sometimes exceed the default 45 s; giving up would let the
# transaction go out unrecorded, and resending it could double-send).
export ETH_TIMEOUT="${ETH_TIMEOUT:-300}"
set +x

cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
# Keys scoped to the signing call (keystore), faucet check: scripts/common.sh.
# shellcheck source=scripts/common.sh
source scripts/common.sh

DRY=0
[[ "${1:-}" == "--dry-run" ]] && DRY=1

SECRETS_FILE="${TESTBED_SECRETS_FILE:-${OMNI_ESCROW_ENV_FILE:-$HOME/.config/omni-escrow/testnet.env}}"
: "${SEPOLIA_RPC_URL:=https://ethereum-sepolia-rpc.publicnode.com}"
: "${LASNA_RPC_URL:=https://lasna-rpc.rnk.dev/}"
DEPOSIT_LREACT="${DEPOSIT_LREACT:-20}"
# Public constants of config/reactive-lasna.json (B16: never an address written in the script).
REACTIVE_FAUCET=$(lasna_config faucet.address)
FAUCET_CHAIN_ID=$(lasna_config faucet.chainId)
DEPOSIT_GAS_ETH="${DEPOSIT_GAS_ETH:-0.02}"
SYSTEM_CONTRACT="0x8888888888888888888888888888888888888888"
SEPOLIA_ID=11155111
LASNA_ID=5318007
OUT_FILE="${TOPUP_RECORD:-deployments/testnet.json}"
GAS_MARGIN_WEI=500000000000000000 # 0.5 lREACT left to the Lasna deployer for gas

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }
record() { printf '::record:: %s=%s\n' "$1" "$2"; }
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
json_get() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const v=process.argv[1].split(".").reduce((o,k)=>o==null?o:o[k],j);console.log(v==null?"":String(v))})' "$1"; }
gte() { node -e 'process.exit(BigInt(process.argv[1])>=BigInt(process.argv[2])?0:1)' "$1" "$2"; }
# EIP-7702 delegated account: a single pending transaction; retry while the node answers "in-flight".
csend() {
  local out err i
  err=$(mktemp)
  for i in $(seq 1 12); do
    if out=$(cast send "$@" --json 2>"$err"); then
      rm -f "$err"
      [[ "$(echo "$out" | json_get status)" == "0x1" ]] || { echo "$out" >&2; fail "transaction failed (status ≠ 1)."; }
      echo "$out"; return 0
    fi
    grep -q 'in-flight' "$err" || { cat "$err" >&2; rm -f "$err"; return 1; }
    echo "Delegated account: previous transaction still pending, retrying in 10 s ($i/12)…" >&2
    sleep 10
  done
  cat "$err" >&2; rm -f "$err"; return 1
}

command -v cast >/dev/null && command -v node >/dev/null || fail "cast (Foundry) and node are required."
[[ -f "$OUT_FILE" ]] || fail "$OUT_FILE missing: deploy first (scripts/deploy-testnet.sh)."
dep() { json_get "$1" < "$OUT_FILE"; }
TOPUP_TARGET="${TOPUP_TARGET:-reactiveContract}"
case "$TOPUP_TARGET" in
  reactiveContract|streams.streamReactiveRelay) ;;
  daoEscrow|streams.streamEscrow) ;;
  *) fail "TOPUP_TARGET must be reactiveContract, streams.streamReactiveRelay, daoEscrow or streams.streamEscrow." ;;
esac
REACTIVE=$(dep "$TOPUP_TARGET")
[[ "$REACTIVE" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "$TOPUP_TARGET missing in $OUT_FILE."

# ——— Escrow gas reserve (Sepolia ETH, depositGas) ———
if [[ "$TOPUP_TARGET" == daoEscrow || "$TOPUP_TARGET" == streams.streamEscrow ]]; then
  ESCROW_T="$REACTIVE"
  step "1. Account (Sepolia)"
  if [[ $DRY -eq 1 ]]; then
    SDEP=$(dep sepoliaDeployer); SIGN_SEPOLIA=()
    echo "Dry run: public account from the record, no key read."
  else
    [[ -f "$SECRETS_FILE" ]] || fail "key file missing: $SECRETS_FILE"
    key_load "$SECRETS_FILE" DEPLOYER_PRIVATE_KEY deployer
    SDEP=$(key_addr deployer); key_use deployer; SIGN_SEPOLIA=("${KEY_ARGS[@]}")
  fi
  echo "Sepolia: $SDEP · $TOPUP_TARGET: $ESCROW_T"
  step "2. Gas reserve of the escrow"
  [[ "$(cast chain-id --rpc-url "$SEPOLIA_RPC_URL")" == "$SEPOLIA_ID" ]] || fail "SEPOLIA_RPC_URL is not Sepolia."
  [[ "$(cast codesize "$ESCROW_T" --rpc-url "$SEPOLIA_RPC_URL")" -gt 0 ]] || fail "$ESCROW_T has no code on Sepolia."
  GAS_WEI=$(cast to-wei "$DEPOSIT_GAS_ETH")
  gte "$GAS_WEI" 1 || fail "DEPOSIT_GAS_ETH must be > 0 (depositGas refuses 0)."
  BAL_BEFORE=$(cast balance "$ESCROW_T" --rpc-url "$SEPOLIA_RPC_URL")
  DEBT=$(cast call "$(dep callbackProxy)" "debt(address)(uint256)" "$ESCROW_T" --rpc-url "$SEPOLIA_RPC_URL" 2>/dev/null | awk '{print $1}' || true)
  echo "Escrow balance: $(cast from-wei "$BAL_BEFORE") ETH · Callback Proxy debt: $(cast from-wei "${DEBT:-0}") ETH · planned: $DEPOSIT_GAS_ETH ETH"
  step "3. Sepolia: depositGas() on $TOPUP_TARGET"
  confirm "Deposit $DEPOSIT_GAS_ETH Sepolia ETH on $ESCROW_T with depositGas()?"
  if [[ $DRY -eq 1 ]]; then
    if cast call "$ESCROW_T" "depositGas()" --value "$GAS_WEI" --from "$SDEP" --rpc-url "$SEPOLIA_RPC_URL" >/dev/null 2>&1; then
      echo "depositGas simulated: OK"
    else
      echo "depositGas cannot be simulated: v2 contract (no depositGas) or account balance too low; checked in the real run."
    fi
    step "Dry run complete"
    echo "No transaction sent, no file written."
    exit 0
  fi
  R=$(csend "$ESCROW_T" "depositGas()" --value "$GAS_WEI" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN_SEPOLIA[@]}")
  GAS_TX=$(echo "$R" | json_get transactionHash)
  echo "depositGas: $GAS_TX"; record depositGasTx "$GAS_TX"
  echo "Escrow balance: $(cast from-wei "$BAL_BEFORE") → $(cast from-wei "$(cast balance "$ESCROW_T" --rpc-url "$SEPOLIA_RPC_URL")") ETH"
  node -e '
    const fs = require("fs");
    const [out, date, target, tx, eth] = process.argv.slice(1);
    const j = JSON.parse(fs.readFileSync(out, "utf8"));
    j.reactiveTopUps = [...(j.reactiveTopUps || []), { date, target, depositGasTx: tx, depositedEth: eth }];
    fs.writeFileSync(out, JSON.stringify(j, null, 2) + "\n");' \
    "$OUT_FILE" "$(date -u +%Y-%m-%d)" "$TOPUP_TARGET" "$GAS_TX" "$DEPOSIT_GAS_ETH"
  echo "Written: $OUT_FILE (reactiveTopUps)"
  echo "  https://sepolia.etherscan.io/tx/$GAS_TX"
  exit 0
fi

step "1. Accounts"
if [[ $DRY -eq 1 ]]; then
  SDEP=$(dep sepoliaDeployer); RDEP=$(dep lasnaDeployer)
  SIGN_SEPOLIA=(); SIGN_LASNA=()
  echo "Dry run: public accounts from the record, no key read."
else
  [[ -f "$SECRETS_FILE" ]] || fail "key file missing: $SECRETS_FILE"
  key_load "$SECRETS_FILE" DEPLOYER_PRIVATE_KEY deployer
  key_load "$SECRETS_FILE" REACTIVE_PRIVATE_KEY reactive
  SDEP=$(key_addr deployer); RDEP=$(key_addr reactive)
  key_use deployer; SIGN_SEPOLIA=("${KEY_ARGS[@]}"); key_use reactive; SIGN_LASNA=("${KEY_ARGS[@]}")
fi
echo "Sepolia (faucet) : $SDEP"
echo "Lasna (deposit)  : $RDEP"
echo "Reactive contract: $REACTIVE"

step "2. Balances"
[[ "$(cast chain-id --rpc-url "$SEPOLIA_RPC_URL")" == "$SEPOLIA_ID" ]] || fail "SEPOLIA_RPC_URL is not Sepolia."
[[ "$(cast chain-id --rpc-url "$LASNA_RPC_URL")" == "$LASNA_ID" ]] || fail "LASNA_RPC_URL is not Lasna."
DEPOSIT_WEI=$(cast to-wei "$DEPOSIT_LREACT")
RESERVE=$(cast call "$SYSTEM_CONTRACT" "reserves(address)(uint256)" "$REACTIVE" --rpc-url "$LASNA_RPC_URL" | awk '{print $1}')
LAS_BAL=$(cast balance "$RDEP" --rpc-url "$LASNA_RPC_URL")
SEP_BAL=$(cast balance "$SDEP" --rpc-url "$SEPOLIA_RPC_URL")
echo "Current reactive contract reserve: $(cast from-wei "$RESERVE") lREACT"
echo "Lasna deployer: $(cast from-wei "$LAS_BAL") lREACT; Sepolia deployer: $(cast from-wei "$SEP_BAL") ETH"
echo "Planned deposit: $DEPOSIT_LREACT lREACT"
NEED_LAS=$(node -e 'console.log((BigInt(process.argv[1])+BigInt(process.argv[2])).toString())' "$DEPOSIT_WEI" "$GAS_MARGIN_WEI")

FAUCET_TX=""; FAUCET_WEI=0; RECEIVED_WEI=0
step "3. Lasna deployer lREACT"
if gte "$LAS_BAL" "$NEED_LAS"; then
  echo "Balance sufficient: no faucet."
else
  # 1 ETH → 100 lREACT: ETH needed = shortfall / 100, rounded up to the thousandth; 5 ETH cap (excess is lost).
  FAUCET_WEI=$(node -e '
    const miss = BigInt(process.argv[1]) - BigInt(process.argv[2]);
    let w = (miss + 99n) / 100n; const step = 10n ** 15n; w = ((w + step - 1n) / step) * step;
    console.log(w.toString());' "$NEED_LAS" "$LAS_BAL")
  gte 5000000000000000000 "$FAUCET_WEI" || fail "the faucet would need more than 5 ETH at once: lower DEPOSIT_LREACT."
  gte "$SEP_BAL" "$(node -e 'console.log((BigInt(process.argv[1])+3000000000000000n).toString())' "$FAUCET_WEI")" \
    || fail "not enough Sepolia ETH for the faucet ($(cast from-wei "$FAUCET_WEI") ETH + gas)."
  # B16: the faucet of config/reactive-lasna.json must be on the expected chain with code, and accept the request.
  [[ "$FAUCET_CHAIN_ID" == "$SEPOLIA_ID" ]] || fail "faucet.chainId of config/reactive-lasna.json is not Sepolia ($FAUCET_CHAIN_ID)."
  check_faucet "$REACTIVE_FAUCET" "$SEPOLIA_RPC_URL" "$FAUCET_CHAIN_ID"
  cast call "$REACTIVE_FAUCET" "request(address)" "$RDEP" --value "$FAUCET_WEI" --from "$SDEP" --rpc-url "$SEPOLIA_RPC_URL" >/dev/null \
    || fail "the faucet $REACTIVE_FAUCET refuses the simulated request: nothing sent."
  echo "Faucet $REACTIVE_FAUCET (config/reactive-lasna.json): code present on Sepolia, request simulated: OK"
  confirm "Send $(cast from-wei "$FAUCET_WEI") Sepolia ETH to the Reactive faucet (≈ $(cast from-wei "$(node -p 'String(BigInt(process.argv[1]) * 100n)' "$FAUCET_WEI")") lREACT for $RDEP)?"
  if [[ $DRY -eq 1 ]]; then
    echo "faucet simulated above: nothing sent."
  else
    R=$(csend "$REACTIVE_FAUCET" "request(address)" "$RDEP" --value "$FAUCET_WEI" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN_SEPOLIA[@]}")
    FAUCET_TX=$(echo "$R" | json_get transactionHash)
    echo "faucet: $FAUCET_TX"; record faucetTx "$FAUCET_TX"
    echo "Waiting for the lREACT credit on Lasna (up to 5 min)…"
    BEFORE="$LAS_BAL"
    for _ in $(seq 1 30); do
      LAS_BAL=$(cast balance "$RDEP" --rpc-url "$LASNA_RPC_URL")
      gte "$LAS_BAL" "$NEED_LAS" && break
      sleep 10
    done
    RECEIVED_WEI=$(node -e 'console.log((BigInt(process.argv[1])-BigInt(process.argv[2])).toString())' "$LAS_BAL" "$BEFORE")
    echo "Lasna : $(cast from-wei "$LAS_BAL") lREACT"
    gte "$LAS_BAL" "$NEED_LAS" || fail "lREACT not credited yet: rerun in a few minutes (the faucet is already paid)."
  fi
fi

step "4. Lasna: depositTo(reactive contract) on the system contract"
confirm "Deposit $DEPOSIT_LREACT lREACT for the reactive contract (depositTo on $SYSTEM_CONTRACT)?"
if [[ $DRY -eq 1 ]]; then
  if gte "$LAS_BAL" "$DEPOSIT_WEI"; then
    cast call "$SYSTEM_CONTRACT" "depositTo(address)" "$REACTIVE" --value "$DEPOSIT_WEI" --from "$RDEP" --rpc-url "$LASNA_RPC_URL" >/dev/null \
      && echo "depositTo simulated: OK"
  else
    echo "depositTo cannot be simulated before the faucet credit: checked in the real run."
  fi
  step "Dry run complete"
  echo "No transaction sent, no file written."
  exit 0
fi
R=$(csend "$SYSTEM_CONTRACT" "depositTo(address)" "$REACTIVE" --value "$DEPOSIT_WEI" --rpc-url "$LASNA_RPC_URL" "${SIGN_LASNA[@]}")
DEPOSIT_TX=$(echo "$R" | json_get transactionHash)
echo "depositTo: $DEPOSIT_TX"; record depositToTx "$DEPOSIT_TX"
AFTER=$(cast call "$SYSTEM_CONTRACT" "reserves(address)(uint256)" "$REACTIVE" --rpc-url "$LASNA_RPC_URL" | awk '{print $1}')
echo "Reserve: $(cast from-wei "$RESERVE") → $(cast from-wei "$AFTER") lREACT"

step "5. Record"
node -e '
  const fs = require("fs");
  const [out, date, faucetTx, faucetWei, receivedWei, depositTx, deposit] = process.argv.slice(1);
  const j = JSON.parse(fs.readFileSync(out, "utf8"));
  const eth = (w) => (Number(BigInt(w)) / 1e18).toString();
  const e = { date, target: process.argv[8], depositToTx: depositTx, depositedLreact: deposit };
  if (faucetTx) Object.assign(e, { faucetTx, faucetEth: eth(faucetWei), lreactReceived: eth(receivedWei) });
  j.reactiveTopUps = [...(j.reactiveTopUps || []), e];
  fs.writeFileSync(out, JSON.stringify(j, null, 2) + "\n");' \
  "$OUT_FILE" "$(date -u +%Y-%m-%d)" "$FAUCET_TX" "$FAUCET_WEI" "$RECEIVED_WEI" "$DEPOSIT_TX" "$DEPOSIT_LREACT" "$TOPUP_TARGET"
echo "Written: $OUT_FILE (reactiveTopUps)"
echo "  https://lasna.reactscan.net/tx/$DEPOSIT_TX"
