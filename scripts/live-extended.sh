#!/usr/bin/env bash
# Extended scenarios played on testnet (cockpit "Real run"): E1 and E4 on their dedicated stacks, E5 on the main
# stack. Complements scripts/live-scenarios.sh (S3 S4 S5 E2 E3 E6).
#
#   E1 · Reactive outage: stack deployments/testnet-outage.json, reactive contract never funded. Lock, valid proof,
#        NO reactive release; after fallbackDelay, recordVerification then claimFallback by the beneficiary.
#   E4 · reactive contract out of funds: stack deployments/testnet-dry.json. Two locks with a short deadline; the
#        contract runs dry (debt on Lasna), the deadlines pass without refund; top-up (depositTo on the system
#        contract, debt + small margin); both escrows re-announced (resyncTerms, v2 contracts: while dry, the reactive
#        contract missed their registration); the CRON catches up on both refunds.
#   E5 · deadline avalanche: main stack, 25 locks with the same deadline; the CRON refunds them in 3 ticks
#        (10, 10, 5: maxPerTick).
#
# Run and signed by the operator (or with their consent, "y" confirmations on testnet only). The key is read from
# a file outside the repository and is never printed.
#
#   scripts/live-extended.sh --dry-run         reads and simulated calls, no key, no broadcast
#   scripts/live-extended.sh E1 E4 E5          plays these scenarios (default: all three)
#
# Who approves: every lock designates ROLE_APPROVER_KEY of the role key file (ROLES_ENV_FILE, default
# ~/.config/omni-escrow/roles.env, scripts/role-wallets.sh) as signer, never the account that locks: DAOEscrow.lock
# refuses a signer equal to the payer (SignerIsPayer). That key signs the E1 proof; the account sends it.
#
# Variables (optional): TESTBED_SECRETS_FILE, OMNI_ESCROW_ENV_FILE, ROLES_ENV_FILE, SEPOLIA_RPC_URL, LASNA_RPC_URL, LIVE_AMOUNT
#   (default 500000), E5_AMOUNT (default 20000 = 0.02 USDC per escrow), E4_DELAY_S (default 900), E5_DELAY_S
#   (default 900), E4_MARGIN_WEI (top-up margin above the debt, default 0.1 lREACT), WAIT_S (max wait, default 1800).
#
# Output: config/live-scenarios.json (scenario → { escrows, until, stack? }) and the liveScenarios section of the
# played stack's record (testnet-outage.json, testnet-dry.json, testnet.json).
set -euo pipefail
# Receipt wait for cast: 5 min (Sepolia and Lasna sometimes exceed the default 45 s; giving up would let the
# transaction go out unrecorded, and resending it could double-send).
export ETH_TIMEOUT="${ETH_TIMEOUT:-300}"
trap 'rc=$?; printf "Unexpected stop at line %s (code %s): %s\n" "$LINENO" "$rc" "$BASH_COMMAND" >&2' ERR
set +x

cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
# Keys scoped to the signing call (keystore, never --private-key nor exported), v3 callback fee: scripts/common.sh.
# shellcheck source=scripts/common.sh
source scripts/common.sh

DRY=0
WANTED=()
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    E1|E4|E5) WANTED+=("$arg") ;;
    *) printf 'Unknown argument: %s (expected: --dry-run, E1, E4, E5)\n' "$arg" >&2; exit 2 ;;
  esac
done
[[ ${#WANTED[@]} -eq 0 ]] && WANTED=(E1 E4 E5)

SECRETS_FILE="${TESTBED_SECRETS_FILE:-${OMNI_ESCROW_ENV_FILE:-$HOME/.config/omni-escrow/testnet.env}}"
: "${SEPOLIA_RPC_URL:=https://ethereum-sepolia-rpc.publicnode.com}"
: "${LASNA_RPC_URL:=https://lasna-rpc.rnk.dev/}"
AMOUNT="${LIVE_AMOUNT:-500000}"
E5_AMOUNT="${E5_AMOUNT:-20000}"
E4_DELAY_S="${E4_DELAY_S:-900}"
E5_DELAY_S="${E5_DELAY_S:-900}"
E4_MARGIN_WEI="${E4_MARGIN_WEI:-100000000000000000}"
WAIT_S="${WAIT_S:-1800}"
SYSTEM_CONTRACT="0x8888888888888888888888888888888888888888"
MAP_FILE="config/live-scenarios.json"
ST_LOCKED=1; ST_RELEASED=2; ST_REFUNDED=3; ST_VERIFIED=4

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }
record() { printf '::record:: %s=%s\n' "$1" "$2"; }
confirm() {
  [[ $DRY -eq 1 ]] && { echo "(dry run: no broadcast) $1"; return 0; }
  local ans=""
  read -r -p "$1 [y/N] " ans || ans=""
  [[ "$ans" =~ ^(y|Y|yes|YES|o|O|oui|OUI)$ ]] || fail "cancelled (nothing was sent for this step)."
}
json_get() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const v=process.argv[1].split(".").reduce((o,k)=>o==null?o:o[k],j);console.log(v==null?"":String(v))})' "$1"; }
gte() { node -e 'process.exit(BigInt(process.argv[1])>=BigInt(process.argv[2])?0:1)' "$1" "$2"; }
num() { awk '{print $1}'; }
now() { date +%s; }
csend_raw() {
  local out err msg i rpc=""
  local args=("$@")
  err=$(mktemp)
  for i in $(seq 1 12); do
    if out=$(cast send "${args[@]}" --json 2>"$err"); then
      rm -f "$err"
      echo "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify(j&&j.schema_version!==undefined&&"data" in j?j.data:j))})'
      return 0
    fi
    msg="$(cat "$err") $out"
    if ! grep -qE 'in-flight|nonce too low|underpriced|already known|gapped-nonce|DeadlineNotReached' <<<"$msg"; then
      echo "cast send failed: $(echo "$msg" | tr '\n' ' ' | cut -c1-400)" >&2; rm -f "$err"; return 1
    fi
    echo "Node behind on the nonce, retrying in 10 s ($i/12)…" >&2
    sleep 10
  done
  rm -f "$err"; return 1
}
sync_block() {
  local want=$(( $1 )) ok=0 i
  for i in $(seq 1 40); do
    if [[ $(cast block-number --rpc-url "$SEPOLIA_RPC_URL") -ge $want ]]; then ok=$(( ok + 1 )); [[ $ok -ge 3 ]] && return 0
    else ok=0; fi
    sleep 2
  done
}
csend() { # Sepolia
  local out
  out=$(csend_raw "$@" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}") || fail "Sepolia transaction not sent."
  [[ "$(echo "$out" | json_get status)" == "0x1" ]] || { echo "$out" >&2; fail "transaction failed (status ≠ 1)."; }
  sync_block "$(echo "$out" | json_get blockNumber)"
  echo "$out"
}
lsend() { # Lasna
  local out
  out=$(csend_raw "$@" --rpc-url "$LASNA_RPC_URL" "${SIGN[@]}") || fail "Lasna transaction not sent."
  [[ "$(echo "$out" | json_get status)" == "0x1" ]] || { echo "$out" >&2; fail "Lasna transaction failed."; }
  echo "$out"
}
txh() { json_get transactionHash; }
chain_time() { cast block latest --field timestamp --rpc-url "$SEPOLIA_RPC_URL" | num; }
# A uint read that must be a positive number: a public RPC sometimes answers empty, which cast prints as 0 or nothing.
# Asked up to five times; the script stops (nothing sent) rather than act on a 0 it did not read (E1, 20/11).
read_uint() { # label contract signature [args…]
  local label=$1 v="" i; shift
  for i in 1 2 3 4 5; do
    v=$(cast call "$@" --rpc-url "$SEPOLIA_RPC_URL" 2>/dev/null | num) || v=""
    if [[ "$v" =~ ^[0-9]+$ && "$v" -gt 0 ]]; then echo "$v"; return 0; fi
    sleep 3
  done
  fail "$label: no usable answer from the RPC (read '${v:-nothing}'); nothing sent."
}
wait_chain_after() {
  local ts
  local ok=0 # three consecutive reads past the deadline (RPC nodes sometimes one block behind)
  while :; do ts=$(chain_time); if [[ $ts -gt $1 ]]; then ok=$(( ok + 1 )); [[ $ok -ge 3 ]] && return 0; sleep 4; continue; fi; ok=0; echo "deadline in $(( $1 - ts )) s (Sepolia clock)…"; sleep 20; done
}
escrow_state() { cast call "$ESCROW" "getEscrow(uint256)(address,address,uint256,uint8)" "$1" --rpc-url "$SEPOLIA_RPC_URL" | sed -n 4p | num; }
wait_state() { # id state delay label
  local end=$(( $(now) + $3 )) st=""
  while [[ $(now) -lt $end ]]; do
    st=$(escrow_state "$1"); [[ "$st" == "$2" ]] && return 0
    echo "escrow #$1: state $st, waiting for $4…"; sleep 20
  done
  fail "escrow #$1 still in state $st after $3 s (expected: $4)."
}
reserve_of() { cast call "$SYSTEM_CONTRACT" "reserves(address)(uint256)" "$1" --rpc-url "$LASNA_RPC_URL" | num; }
debt_of() { cast call "$SYSTEM_CONTRACT" "debts(address)(uint256)" "$1" --rpc-url "$LASNA_RPC_URL" | num; }
LOCKED_TOPIC=$(cast keccak "FundsLocked(uint256,address,address,uint256)")
lock_id() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);const l=r.logs.find(x=>x.address.toLowerCase()===process.argv[1].toLowerCase()&&x.topics[0]===process.argv[2]);console.log(l?BigInt(l.topics[1]).toString():"")})' "$ESCROW" "$LOCKED_TOPIC"; }

command -v cast >/dev/null && command -v node >/dev/null || fail "cast (Foundry) and node are required."

step "Account"
if [[ $DRY -eq 1 ]]; then
  DEPLOYER=$(json_get sepoliaDeployer < deployments/testnet.json); SIGN=()
  echo "Dry run: public account $DEPLOYER, no key read."
else
  [[ -f "$SECRETS_FILE" ]] || fail "key file missing: $SECRETS_FILE"
  key_load "$SECRETS_FILE" DEPLOYER_PRIVATE_KEY deployer
  DEPLOYER=$(key_addr deployer)
  key_use deployer; SIGN=("${KEY_ARGS[@]}")
fi
# Who approves: its own wallet from the role key file (control audit: the payer never approves its own payment).
ROLES_FILE="${ROLES_ENV_FILE:-$HOME/.config/omni-escrow/roles.env}"
if [[ $DRY -eq 1 && ! -f "$ROLES_FILE" ]]; then
  APPROVER="0x000000000000000000000000000000000000A99A"
  echo "Dry run: no role key file, placeholder address for Who approves ($APPROVER)."
else
  [[ -f "$ROLES_FILE" ]] || fail "role key file missing: run scripts/role-wallets.sh --create first (Who approves needs its own wallet)."
  key_defined "$ROLES_FILE" ROLE_APPROVER_KEY || fail "ROLE_APPROVER_KEY missing in the role key file."
  key_load "$ROLES_FILE" ROLE_APPROVER_KEY approver
  APPROVER=$(key_addr approver)
fi
[[ "$(printf '%s' "$DEPLOYER" | tr 'A-F' 'a-f')" != "$(printf '%s' "$APPROVER" | tr 'A-F' 'a-f')" ]] \
  || fail "Who approves and the account that locks share an address: give ROLE_APPROVER_KEY its own key."
echo "DAO and beneficiary (E1: the fallback is claimed by the beneficiary): $DEPLOYER · Who approves: $APPROVER"

use_stack() { # record
  OUT_FILE=$1
  ESCROW=$(json_get daoEscrow < "$OUT_FILE"); VERIFIER=$(json_get proofVerifier < "$OUT_FILE")
  REACTIVE=$(json_get reactiveContract < "$OUT_FILE"); USDC=$(json_get usdc < "$OUT_FILE")
  # v3 (audit M4): lock() sends callbackFee(), read on-chain; a v2 stack (E1, E4: "version": "v2") takes no value.
  FEE=$(callback_fee "$ESCROW" "$SEPOLIA_RPC_URL" "$OUT_FILE")
  echo "Stack $OUT_FILE: DAOEscrow $ESCROW · ProofVerifier $VERIFIER · reactive $REACTIVE · lock fee $FEE wei"
}
ensure_allowance() { # amount
  local allow
  allow=$(cast call "$USDC" "allowance(address,address)(uint256)" "$DEPLOYER" "$ESCROW" --rpc-url "$SEPOLIA_RPC_URL" | num)
  gte "$allow" "$1" && { echo "Allowance sufficient ($allow)."; return 0; }
  confirm "Allow $ESCROW to pull $1 USDC units (approve)?"
  [[ $DRY -eq 1 ]] && return 0
  echo "approve: $(csend "$USDC" "approve(address,uint256)" "$ESCROW" "$1" | txh)"
}
do_lock() { # label amount deadline(absolute) → LOCK_ID LOCK_TX
  confirm "$1: lock $2 USDC units (deadline $3)?"
  if [[ $DRY -eq 1 ]]; then LOCK_ID=0; LOCK_TX="(dry run)"; return 0; fi
  FEE=$(callback_fee "$ESCROW" "$SEPOLIA_RPC_URL" "$OUT_FILE")  # re-read before each lock: the owner may change it
  local r; r=$(csend "$ESCROW" "lock(address,uint256,address,uint64)" "$DEPLOYER" "$2" "$APPROVER" "$3" --value "$FEE")
  LOCK_ID=$(echo "$r" | lock_id); LOCK_TX=$(echo "$r" | txh)
  [[ -n "$LOCK_ID" ]] || fail "escrow id not found in receipt $LOCK_TX."
  echo "Escrow #$LOCK_ID: $LOCK_TX"
}
save_run() { # scenario escrows(json) stack run(json)
  local until; until=$(chain_time)
  [[ $DRY -eq 1 ]] && { echo "Dry run: $1 → $2 (nothing written)."; return 0; }
  node -e '
    const fs = require("fs");
    const [mapFile, outFile, id, escrows, stack, until, run] = process.argv.slice(1);
    const map = JSON.parse(fs.readFileSync(mapFile, "utf8"));
    map[id] = { escrows: JSON.parse(escrows), until: Number(until), ...(stack ? { stack } : {}) };
    fs.writeFileSync(mapFile, JSON.stringify(map, null, 2) + "\n");
    const j = JSON.parse(fs.readFileSync(outFile, "utf8"));
    j.liveScenarios = j.liveScenarios || {};
    j.liveScenarios[id] = { date: new Date().toISOString().slice(0, 10), until: Number(until), ...JSON.parse(run) };
    fs.writeFileSync(outFile, JSON.stringify(j, null, 2) + "\n");' \
    "$MAP_FILE" "$OUT_FILE" "$1" "$2" "$3" "$until" "$4"
  echo "$1 recorded: $MAP_FILE and $OUT_FILE."
}

play_E1() {
  step "E1 · Reactive outage: the proof is verified, nobody releases, the beneficiary claims the fallback"
  use_stack deployments/testnet-outage.json
  local delay; delay=$(read_uint fallbackDelay "$ESCROW" "fallbackDelay()(uint64)")
  echo "fallbackDelay: $delay s · reactive reserve: $(reserve_of "$REACTIVE") (must stay empty)"
  ensure_allowance "$AMOUNT"
  do_lock E1 "$AMOUNT" $(( $(now) + 7200 )); local id=$LOCK_ID lock=$LOCK_TX
  local ph sig digest proof="(dry run)" rec="(dry run)" claim="(dry run)"
  ph=$(cast keccak "live E1 $(date -u +%Y-%m-%dT%H:%M:%SZ) escrow $id")
  confirm "E1: submit the proof signed by the designated signer (escrow #$id)?"
  if [[ $DRY -eq 0 ]]; then
    digest=$(proof_digest "$VERIFIER" "$id" "$ph" "$SEPOLIA_RPC_URL" 11155111) || fail "digest check failed: nothing signed."
    key_use approver; sig=$(cast wallet sign --no-hash "$digest" "${KEY_ARGS[@]}")
    proof=$(csend "$VERIFIER" "submitProof(uint256,bytes32,bytes)" "$id" "$ph" "$sig" | txh)
    echo "submitProof: $proof"
    local verified_at; verified_at=$(chain_time)
    # On the main stack, Reactive releases within 1 to 3 min: 4 min without a release demonstrate the outage.
    echo "Reactive is down: no release expected. Observing for 4 min…"
    wait_chain_after $(( verified_at + 240 ))
    local st; st=$(escrow_state "$id")
    [[ "$st" == "$ST_LOCKED" || "$st" == "$ST_VERIFIED" ]] || fail "escrow #$id in state $st: did Reactive release it?"
    echo "Still not released after 4 min: outage confirmed. The fallback delay ($delay s) starts at recordVerification."
    confirm "E1: record the verification (recordVerification, escrow #$id)?"
    rec=$(csend "$ESCROW" "recordVerification(uint256)" "$id" | txh); echo "recordVerification: $rec"
    local at; at=$(read_uint claimableAt "$ESCROW" "claimableAt(uint256)(uint64)" "$id")
    (( at >= verified_at + delay )) || fail "claimableAt $at is earlier than the proof plus the fallback delay: nothing sent."
    echo "Fallback claimable at $at."
    wait_chain_after "$at"
    confirm "E1: claim the funds through the fallback (claimFallback, escrow #$id)?"
    claim=$(csend "$ESCROW" "claimFallback(uint256)" "$id" | txh); echo "claimFallback: $claim"
    wait_state "$id" "$ST_RELEASED" 300 "RELEASED (fallback)"
  fi
  save_run E1 "[$id]" e1 "{\"escrowId\":$id,\"lockTx\":\"$lock\",\"proofHash\":\"$ph\",\"submitProofTx\":\"$proof\",\"recordVerificationTx\":\"$rec\",\"claimFallbackTx\":\"$claim\"}"
}

play_E4() {
  step "E4 · reactive contract out of funds: missed deadlines, top-up, re-announce (resyncTerms), CRON catch-up"
  use_stack deployments/testnet-dry.json
  echo "Reactive: own balance $(cast from-wei "$(cast balance "$REACTIVE" --rpc-url "$LASNA_RPC_URL")") lREACT, reserve $(reserve_of "$REACTIVE"), debt $(debt_of "$REACTIVE")"
  # The contract must be dry BEFORE the locks (a debt, or not enough to pay one tick ≈ 0.07 lREACT): otherwise its own
  # balance pays the refunds and E4 shows nothing (first attempt, 14/11).
  # Draining: the contract only subscribes to the CRON while it tracks at least one escrow (_syncCron). With no tracked
  # escrow, no tick is billed and it never runs dry (observed on 14/11 with v2: 0.2 lREACT untouched). A long-deadline
  # "drain" escrow turns the CRON back on; we wait for the debt (or less than one tick) before the scenario's locks.
  local drain="" drainTx=""
  if [[ $DRY -eq 0 ]]; then
    local d0 r0 b0
    d0=$(debt_of "$REACTIVE"); r0=$(reserve_of "$REACTIVE"); b0=$(cast balance "$REACTIVE" --rpc-url "$LASNA_RPC_URL")
    if [[ "$d0" == "0" ]] && gte "$(( r0 + b0 ))" 70000000000000000; then
      echo "Not dry: draining with a \"drain\" escrow (deadline +2 h) that turns the CRON back on."
      ensure_allowance "$AMOUNT"
      do_lock "E4 (drain)" "$AMOUNT" $(( $(now) + 7200 )); drain=$LOCK_ID; drainTx=$LOCK_TX
      local end=$(( $(now) + WAIT_S ))
      while :; do
        d0=$(debt_of "$REACTIVE"); r0=$(reserve_of "$REACTIVE"); b0=$(cast balance "$REACTIVE" --rpc-url "$LASNA_RPC_URL")
        { [[ "$d0" != "0" ]] || ! gte "$(( r0 + b0 ))" 70000000000000000; } && break
        [[ $(now) -lt $end ]] || fail "still not dry after $WAIT_S s (balance $(cast from-wei "$b0"), reserve $(cast from-wei "$r0"))."
        echo "draining: balance $(cast from-wei "$b0") · reserve $(cast from-wei "$r0") · debt $(cast from-wei "$d0") lREACT…"
        sleep 30
      done
      echo "Dry: debt $(cast from-wei "$d0") lREACT (drain escrow #$drain)."
    fi
  fi
  ensure_allowance $(( AMOUNT * 2 ))
  local deadline=$(( $(now) + E4_DELAY_S ))
  do_lock E4 "$AMOUNT" "$deadline"; local a=$LOCK_ID lockA=$LOCK_TX
  do_lock E4 "$AMOUNT" "$deadline"; local b=$LOCK_ID lockB=$LOCK_TX
  local topup="(dry run)" debt="0" resyncA="(dry run)" resyncB="(dry run)"
  if [[ $DRY -eq 0 ]]; then
    echo "The contract is running dry (every reaction and every CRON tick is billed)…"
    wait_chain_after $(( deadline + 300 ))
    debt=$(debt_of "$REACTIVE")
    echo "Deadline passed 5 min ago: escrows #$a and #$b in state $(escrow_state "$a") / $(escrow_state "$b"), debt $(cast from-wei "$debt") lREACT."
    [[ "$(escrow_state "$a")" == "$ST_LOCKED" && "$(escrow_state "$b")" == "$ST_LOCKED" ]] || fail "an escrow was refunded: the contract was not dry."
    gte "$debt" 1 || fail "no debt on Lasna: the contract is not dry (increase E4_DELAY_S or lower its funding)."
    local amount=$(( debt + E4_MARGIN_WEI ))
    confirm "E4: top up the reactive contract with $(cast from-wei "$amount") lREACT (depositTo, debt + margin)?"
    topup=$(lsend "$SYSTEM_CONTRACT" "depositTo(address)" "$REACTIVE" --value "$amount" | txh); echo "depositTo: $topup"
    echo "Debt after top-up: $(debt_of "$REACTIVE") · reserve: $(reserve_of "$REACTIVE")"
    # v2 contracts: while dry, the reactive contract missed the EscrowTermsSet of #$a and #$b (observed on 14/11 with v1:
    # never refunded after the top-up). The DAO re-announces them (resyncTerms), the CRON tracks them again.
    confirm "E4: re-announce escrows #$a and #$b to the reactive contract (resyncTerms, no funds moved)?"
    resyncA=$(csend "$ESCROW" "resyncTerms(uint256)" "$a" | txh); echo "resyncTerms #$a: $resyncA"
    resyncB=$(csend "$ESCROW" "resyncTerms(uint256)" "$b" | txh); echo "resyncTerms #$b: $resyncB"
    wait_state "$a" "$ST_REFUNDED" "$WAIT_S" "REFUNDED (CRON catch-up after re-announce)"
    wait_state "$b" "$ST_REFUNDED" "$WAIT_S" "REFUNDED (CRON catch-up after re-announce)"
  fi
  save_run E4 "[$a,$b]" e4 "{\"escrowIds\":[$a,$b],\"lockTxs\":[\"$lockA\",\"$lockB\"],\"deadline\":$deadline,\"debtWei\":\"$debt\",\"topUpTx\":\"$topup\",\"resyncTxs\":[\"${resyncA:-}\",\"${resyncB:-}\"]${drain:+,\"drainEscrowId\":$drain,\"drainLockTx\":\"$drainTx\"}}"
}

play_E5() {
  step "E5 · avalanche: 25 escrows with the same deadline, refunded by the CRON in 3 ticks"
  use_stack deployments/testnet.json
  echo "Main reactive reserve: $(cast from-wei "$(reserve_of "$REACTIVE")") lREACT"
  ensure_allowance $(( E5_AMOUNT * 25 ))
  local deadline=$(( $(now) + E5_DELAY_S )) ids=() txs=() i
  confirm "E5: lock 25 escrows of $E5_AMOUNT USDC units, shared deadline $deadline?"
  for i in $(seq 1 25); do
    if [[ $DRY -eq 1 ]]; then ids+=(0); continue; fi
    FEE=$(callback_fee "$ESCROW" "$SEPOLIA_RPC_URL" "$OUT_FILE")
    local r; r=$(csend "$ESCROW" "lock(address,uint256,address,uint64)" "$DEPLOYER" "$E5_AMOUNT" "$APPROVER" "$deadline" --value "$FEE")
    ids+=("$(echo "$r" | lock_id)"); txs+=("$(echo "$r" | txh)")
    echo "lock $i/25: escrow #${ids[${#ids[@]}-1]}"
  done
  if [[ $DRY -eq 0 ]]; then
    wait_chain_after "$deadline"
    for i in "${ids[@]}"; do wait_state "$i" "$ST_REFUNDED" "$WAIT_S" "REFUNDED (CRON ticks)"; done
  fi
  local j_ids j_txs
  j_ids=$(IFS=,; echo "${ids[*]}"); j_txs=$(printf '"%s",' "${txs[@]:-}"); j_txs="[${j_txs%,}]"
  save_run E5 "[$j_ids]" "" "{\"escrowIds\":[$j_ids],\"deadline\":$deadline,\"lockTxs\":$j_txs}"
}

for s in "${WANTED[@]}"; do "play_$s"; done
step "Done: ${WANTED[*]}"
