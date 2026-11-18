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
# on the Lasna system contract.
#
# Variables (all optional):
#   TESTBED_SECRETS_FILE  key file (DEPLOYER_PRIVATE_KEY for Sepolia, REACTIVE_PRIVATE_KEY for Lasna),
#                         default OMNI_ESCROW_ENV_FILE or ~/.config/omni-escrow/testnet.env
#   SEPOLIA_RPC_URL       default https://ethereum-sepolia-rpc.publicnode.com
#   LASNA_RPC_URL         default https://lasna-rpc.rnk.dev/
#   DEPOSIT_LREACT        lREACT deposited for the reactive contract, default 20
#   TOPUP_TARGET          record key of the reactive contract to fund: reactiveContract (milestone relay, default)
#                         or streams.streamReactiveRelay (relay of the continuous payment module)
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

DRY=0
[[ "${1:-}" == "--dry-run" ]] && DRY=1

SECRETS_FILE="${TESTBED_SECRETS_FILE:-${OMNI_ESCROW_ENV_FILE:-$HOME/.config/omni-escrow/testnet.env}}"
: "${SEPOLIA_RPC_URL:=https://ethereum-sepolia-rpc.publicnode.com}"
: "${LASNA_RPC_URL:=https://lasna-rpc.rnk.dev/}"
DEPOSIT_LREACT="${DEPOSIT_LREACT:-20}"
REACTIVE_FAUCET="0x9b9BB25f1A81078C544C829c5EB7822d747Cf434"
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
case "$TOPUP_TARGET" in reactiveContract|streams.streamReactiveRelay) ;; *) fail "TOPUP_TARGET must be reactiveContract or streams.streamReactiveRelay." ;; esac
REACTIVE=$(dep "$TOPUP_TARGET")
[[ "$REACTIVE" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "$TOPUP_TARGET missing in $OUT_FILE."

step "1. Accounts"
if [[ $DRY -eq 1 ]]; then
  SDEP=$(dep sepoliaDeployer); RDEP=$(dep lasnaDeployer)
  SIGN_SEPOLIA=(); SIGN_LASNA=()
  echo "Dry run: public accounts from the record, no key read."
else
  [[ -f "$SECRETS_FILE" ]] || fail "key file missing: $SECRETS_FILE"
  set -a; # shellcheck disable=SC1090
  source "$SECRETS_FILE"; set +a
  [[ -n "${DEPLOYER_PRIVATE_KEY:-}" && -n "${REACTIVE_PRIVATE_KEY:-}" ]] || fail "DEPLOYER_PRIVATE_KEY or REACTIVE_PRIVATE_KEY empty."
  SDEP=$(cast wallet address --private-key "$DEPLOYER_PRIVATE_KEY")
  RDEP=$(cast wallet address --private-key "$REACTIVE_PRIVATE_KEY")
  SIGN_SEPOLIA=(--private-key "$DEPLOYER_PRIVATE_KEY"); SIGN_LASNA=(--private-key "$REACTIVE_PRIVATE_KEY")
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
  confirm "Send $(cast from-wei "$FAUCET_WEI") Sepolia ETH to the Reactive faucet (≈ $(cast from-wei "$(node -p 'String(BigInt(process.argv[1]) * 100n)' "$FAUCET_WEI")") lREACT for $RDEP)?"
  if [[ $DRY -eq 1 ]]; then
    cast call "$REACTIVE_FAUCET" "request(address)" "$RDEP" --value "$FAUCET_WEI" --from "$SDEP" --rpc-url "$SEPOLIA_RPC_URL" >/dev/null \
      && echo "faucet simulated: OK"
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
