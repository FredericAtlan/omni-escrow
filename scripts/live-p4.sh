#!/usr/bin/env bash
# Real run of P4 "I buy the kit and hire the trades", RUN BY THE MAINTAINER ONLY.
# 1 day = 1 minute. Budget 1.00 test USDC (1,000,000 units):
#   2 trades paid by the day through StreamEscrow (Excavation crew, Landscaper), 6 trades paid by the task through
#   the milestone escrow (DAOEscrow + ProofVerifier, the homeowner signs each approval), 8 direct purchases.
#   Incident: the Landscaper stops checking in on day 2; Reactive pauses the stream (no check-in); the homeowner stops
#   it (the Landscaper keeps what flowed); a second Landscaper takes over by the day with what came back, and finishes.
# The run is recorded in deployments/testnet.json under liveScenarios.P4R, then checked by scripts/p4r-validate.mjs.
#
# Usage:
#   scripts/live-p4.sh --dry    plan only: no network, no key read, nothing written
#   scripts/live-p4.sh          real run (asks for confirmation once, then sends strictly one transaction at a time)
#
# Variables (by name, never written in the repository):
#   SEPOLIA_RPC_URL, LASNA_RPC_URL     RPC endpoints
#   OMNI_ESCROW_ENV_FILE               file outside the repository holding DEPLOYER_PRIVATE_KEY (homeowner, payer and
#                                      signer), TRADE_PRIVATE_KEY (trades by the day: check-ins) and optionally
#                                      TRADE2_PRIVATE_KEY (second Landscaper; defaults to TRADE_PRIVATE_KEY)
#   SUPPLIER_ADDRESS                   receiver of the direct purchases (default: the trade account)
#   P4_DAY_S                           seconds per day (default 60)
#   P4_WARRANTY_S                      warranty of each stream (default 120)
#   P4_TASK_DEADLINE_S                 deadline of each task escrow (default 1800)
#   P4_WAIT_S                          longest wait for a Reactive callback (default 900)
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
DAY_S="${P4_DAY_S:-60}"
WARRANTY_S="${P4_WARRANTY_S:-120}"
TASK_DEADLINE_S="${P4_TASK_DEADLINE_S:-1800}"
WAIT_S="${P4_WAIT_S:-900}"
BUDGET=1000000
SEPOLIA_ID=11155111
# Rates rounded UP to whole units per second (the cap bounds pay), as in StreamP4Sim.t.sol.
RATE_EXCAVATION=834
RATE_LANDSCAPER=550
CAP_STREAM=100000
# Steps paid by the task: "step|stage|trade|amount"
TASKS=(
  "2|Floor slab & walls|Mason|70000"
  "3|Plumbing & pressure test|Plumber|70000"
  "4|Backfill & coping beam|Mason|50000"
  "5|Electrical|Electrician|60000"
  "6|Liner & filling|Liner fitter|50000"
  "7|Plant room: filtration & heat pump|Installer|50000"
)
# Direct purchases: "beforeStep|label|amount"
PURCHASES=(
  "2|Pool kit (panels) & fittings to seal|120000"
  "2|Concrete, rebar, drainage gravel|50000"
  "3|PVC pressure pipes & fittings|30000"
  "5|Buried cable, switch box, 2 lights|30000"
  "6|Liner|50000"
  "7|Pump & sand filter|50000"
  "7|Heat pump|70000"
  "8|Coping, paving, plants|50000"
)

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

if [[ $DRY -eq 1 ]]; then
  step "Dry run (no network, no key, nothing written) — 1 day = $DAY_S s"
  echo "1 Setting out & excavation · Excavation crew · by the day · rate $RATE_EXCAVATION/s, cap $CAP_STREAM"
  for t in "${TASKS[@]}"; do IFS='|' read -r n stage trade amount <<<"$t"; echo "$n $stage · $trade · by the task · $amount"; done
  echo "8 Coping, paving & garden · Landscaper · by the day · rate $RATE_LANDSCAPER/s, cap $CAP_STREAM"
  echo "   incident: no check-in on day 2 -> Reactive pauseForAbsence -> homeowner stop -> second Landscaper finishes"
  total=0
  for p in "${PURCHASES[@]}"; do IFS='|' read -r b label amount <<<"$p"; echo "purchase before step $b · $label · $amount"; total=$(( total + amount )); done
  echo "Materials $total + labour $(( BUDGET - total )) = $BUDGET"
  echo "Variables read in the real run: SEPOLIA_RPC_URL LASNA_RPC_URL OMNI_ESCROW_ENV_FILE SUPPLIER_ADDRESS P4_DAY_S"
  echo "  P4_WARRANTY_S P4_TASK_DEADLINE_S P4_WAIT_S"
  echo "Dry run complete."
  exit 0
fi

export PATH="$HOME/.foundry/bin:$PATH"
: "${SEPOLIA_RPC_URL:?SEPOLIA_RPC_URL is required}"
: "${LASNA_RPC_URL:?LASNA_RPC_URL is required}"
: "${OMNI_ESCROW_ENV_FILE:?OMNI_ESCROW_ENV_FILE is required (file outside the repository)}"
[[ -f "$OMNI_ESCROW_ENV_FILE" ]] || fail "key file missing (OMNI_ESCROW_ENV_FILE)."
set -a
# shellcheck disable=SC1090
source "$OMNI_ESCROW_ENV_FILE"
set +a
[[ -n "${DEPLOYER_PRIVATE_KEY:-}" ]] || fail "DEPLOYER_PRIVATE_KEY empty (its value is never printed)."
[[ -n "${TRADE_PRIVATE_KEY:-}" ]] || fail "TRADE_PRIVATE_KEY empty (its value is never printed)."
: "${TRADE2_PRIVATE_KEY:=$TRADE_PRIVATE_KEY}"

json_get() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const v=process.argv[1].split(".").reduce((o,k)=>o==null?o:o[k],j);console.log(v==null?"":String(v))})' "$1"; }
num() { awk '{print $1}'; }
dep() { json_get "$1" < "$OUT_FILE"; }

HOME_ADDR=$(cast wallet address --private-key "$DEPLOYER_PRIVATE_KEY")
TRADE_ADDR=$(cast wallet address --private-key "$TRADE_PRIVATE_KEY")
TRADE2_ADDR=$(cast wallet address --private-key "$TRADE2_PRIVATE_KEY")
: "${SUPPLIER_ADDRESS:=$TRADE_ADDR}"
USDC=$(dep usdc); ESCROW=$(dep daoEscrow); VERIFIER=$(dep proofVerifier); STREAM=$(dep streams.streamEscrow)
for a in "$USDC" "$ESCROW" "$VERIFIER" "$STREAM"; do
  [[ "$a" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "address missing in $OUT_FILE (run scripts/stream-deploy-testnet.sh first)."
done
[[ "$(cast chain-id --rpc-url "$SEPOLIA_RPC_URL")" == "$SEPOLIA_ID" ]] || fail "SEPOLIA_RPC_URL is not Sepolia."
[[ "$(cast codesize "$STREAM" --rpc-url "$SEPOLIA_RPC_URL")" -gt 0 ]] || fail "StreamEscrow has no code on Sepolia."

# Strictly sequential sends (EIP-7702 delegated account: one transaction in flight). Safe retries only on
# "nonce too low", "in-flight", "replacement transaction underpriced" and "gapped-nonce": no transaction was accepted.
csend() { # target signature args… --private-key K  → JSON receipt
  local out err i h from n rc
  from=$(cast wallet address --private-key "${@: -1}")
  for i in $(seq 1 12); do
    err=$(mktemp)
    n=$(cast nonce "$from" --block latest --rpc-url "$SEPOLIA_RPC_URL")
    # --async: the hash comes back at once and is kept, so a slow block never loses track of a sent transaction.
    if out=$(cast send "$@" --rpc-url "$SEPOLIA_RPC_URL" --async 2>"$err"); then
      rm -f "$err"
      h=$(printf '%s\n' "$out" | grep -oE '0x[0-9a-fA-F]{64}' | tail -1)
      [[ -n "$h" ]] || fail "cast send returned no transaction hash."
      rc=0; out=$(wait_receipt "$h" "$from" "$n") || rc=$?
      if [[ $rc -eq 2 ]]; then
        echo "Transaction $h dropped by the network (unknown, nonce $n unused): sending it again ($i/12)…" >&2
        continue
      fi
      [[ $rc -eq 0 ]] || exit 1
      [[ "$(echo "$out" | json_get status)" == "0x1" ]] || fail "transaction $h failed (status is not 1)."
      sync_block "$(echo "$out" | json_get blockNumber)"
      echo "$out"; return 0
    fi
    # cast >= 1.9 may report errors on stdout: keep them with stderr for the checks below.
    printf '%s\n' "$out" >> "$err"
    if ! grep -qE 'nonce too low|in-flight|replacement transaction underpriced|gapped-nonce' "$err"; then
      sed '/^[[:space:]]*$/d' "$err" >&2; rm -f "$err"; fail "cast send failed."
    fi
    rm -f "$err"
    echo "Previous transaction not yet seen by the node, retrying in 10 s ($i/12)…" >&2
    sleep 10
  done
  fail "the account stayed busy: rerun later."
}
# hash sender nonce → JSON receipt. Polls every 10 s up to RECEIPT_WAIT_S (default 15 minutes).
# Returns 2 when the transaction is dropped: unknown to the node after DROP_AFTER_S (default 3 minutes) while the
# sender's nonce is still unused, so sending again (same nonce) is safe: only one of the two can ever be mined.
wait_receipt() {
  local h=$1 from=$2 n=$3 r t=0
  while :; do
    r=$(cast rpc eth_getTransactionReceipt "$h" --rpc-url "$SEPOLIA_RPC_URL" 2>/dev/null || true)
    [[ -n "$r" && "$r" != "null" ]] && { echo "$r"; return 0; }
    if (( t >= ${DROP_AFTER_S:-180} )) \
      && [[ "$(cast rpc eth_getTransactionByHash "$h" --rpc-url "$SEPOLIA_RPC_URL" 2>/dev/null || echo x)" == "null" ]] \
      && [[ "$(cast nonce "$from" --block pending --rpc-url "$SEPOLIA_RPC_URL")" == "$n" ]]; then
      return 2
    fi
    if (( t >= ${RECEIPT_WAIT_S:-900} )); then
      printf 'Stopped: transaction %s not mined within %s s: check it on Etherscan before rerunning.\n' "$h" "${RECEIPT_WAIT_S:-900}" >&2
      return 1
    fi
    sleep 10; t=$(( t + 10 ))
  done
}
# The public RPC balances requests over several nodes, some a block behind: wait until three reads in a row see
# the block of the receipt, so the next call (a proof on a fresh escrow, a state read) never hits a node without it.
sync_block() {
  local want=$(( $1 )) ok=0 i
  for i in $(seq 1 40); do
    if [[ $(cast block-number --rpc-url "$SEPOLIA_RPC_URL") -ge $want ]]; then ok=$(( ok + 1 )); [[ $ok -ge 3 ]] && return 0
    else ok=0; fi
    sleep 2
  done
}
txh() { json_get transactionHash; }
as_home() { csend "$@" --private-key "$DEPLOYER_PRIVATE_KEY"; }
topic1() { # receipt-json emitter event-signature → uint of topic 1
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);const l=r.logs.find(x=>x.address.toLowerCase()===process.argv[1].toLowerCase()&&x.topics[0]===process.argv[2]);console.log(l?BigInt(l.topics[1]).toString():"")})' \
    "$1" "$(cast keccak "$2")"
}
stream_state() { cast call "$STREAM" "state(uint256)(uint8)" "$1" --rpc-url "$SEPOLIA_RPC_URL" | num; }
escrow_status() { cast call "$ESCROW" "getEscrow(uint256)(address,address,uint256,uint8)" "$1" --rpc-url "$SEPOLIA_RPC_URL" | sed -n 4p | num; }
# Re-read on every poll of wait_until (never a value expanded once before the loop).
escrow_released() { [[ "$(escrow_status "$1")" == 2 ]]; }
log_tx() { # address event-signature id from-block → first matching transaction hash (never empty)
  # cast 1.9 ignores the indexed-argument filter given after a signature: topic 1 (the id) is matched here.
  # A node may see the new state before it serves the log: read again for up to 2 minutes, then stop the run.
  local h="" i
  for i in $(seq 1 12); do
    h=$(cast logs --from-block "$4" --address "$1" "$2" --rpc-url "$SEPOLIA_RPC_URL" --json 2>/dev/null \
      | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const id=BigInt(process.argv[1]);const l=JSON.parse(s).find(x=>x.topics[1]&&BigInt(x.topics[1])===id);console.log(l?l.transactionHash:"")}catch{console.log("")}})' "$3")
    [[ -n "$h" ]] && { echo "$h"; return 0; }
    sleep 10
  done
  fail "no $2 log for id $3 after 2 minutes: the proof transaction is missing, nothing recorded."
}
wait_until() { # description command… (polls every 10 s up to WAIT_S)
  local what=$1 t=0; shift
  until "$@"; do
    (( t >= WAIT_S )) && fail "$what did not happen within $WAIT_S s: check the relay reserve and the CRON, then rerun."
    sleep 10; t=$(( t + 10 ))
  done
}

WORK=$(mktemp)
echo '{"date":"","budget":"1000000","stages":[],"streams":[],"purchases":[]}' > "$WORK"
rec() { # js-expression applied to r (the record)
  node -e 'const fs=require("fs");const f=process.argv[1];const r=JSON.parse(fs.readFileSync(f,"utf8"));const a=process.argv.slice(3);eval(process.argv[2]);fs.writeFileSync(f,JSON.stringify(r))' "$WORK" "$@"
}

START_BLOCK=$(cast block-number --rpc-url "$SEPOLIA_RPC_URL")
read -r -p "Run P4 on Sepolia now (about 30 minutes, about 1.00 test USDC)? [y/N] " ans
[[ "$ans" =~ ^(y|Y|yes|YES)$ ]] || fail "cancelled by the operator (nothing was sent)."
rec 'r.date=a[0]' "$(date -u +%Y-%m-%d)"

step "Allowances"
as_home "$USDC" "approve(address,uint256)" "$ESCROW" 350000 >/dev/null
as_home "$USDC" "approve(address,uint256)" "$STREAM" 300000 >/dev/null

buy() { # beforeStep (locals: the caller's task "amount" must survive the purchases)
  local p b label amount
  for p in "${PURCHASES[@]}"; do
    IFS='|' read -r b label amount <<<"$p"
    [[ "$b" == "$1" ]] || continue
    local tx; tx=$(as_home "$USDC" "transfer(address,uint256)" "$SUPPLIER_ADDRESS" "$amount" | txh)
    echo "purchase · $label · $amount · $tx"
    rec 'r.purchases.push({label:a[0],amount:a[1],beforeStep:Number(a[2]),tx:a[3]})' "$label" "$amount" "$b" "$tx"
  done
}

open_stream() { # artisan rate cap → "id tx"
  local r id
  r=$(as_home "$STREAM" "open(address,uint256,uint256,uint256,uint16,uint64,uint64)" "$1" 0 "$2" "$3" 0 "$WARRANTY_S" "$DAY_S")
  id=$(echo "$r" | topic1 "$STREAM" "StreamOpened(uint256,address,address,uint256,uint256,uint256,uint256,uint64,uint64)")
  echo "$id $(echo "$r" | txh)"
}
check_in() { csend "$STREAM" "checkIn(uint256)" "$1" --private-key "$2" | txh; }
state_is() { [[ "$(stream_state "$1")" == "$2" ]]; }
# A refused check-in is retried once after 15 s (a lagging node may still report Active at the cap boundary).
retry_check_in() { sleep 15; ! state_is "$1" 0 || ( check_in "$1" "$2" >/dev/null ); }
finish_stream() { # id key → events json of accept and settle (relay first, artisan fallback otherwise)
  local id=$1 key=$2 acc set
  # Check in only while Active (0). Time alone may reach the cap (CapReached, 5) between the state read and the
  # check-in: a refused check-in is then tolerated (subshell), and fails the run only if the stream is still Active.
  while state_is "$id" 0; do
    sleep $(( DAY_S - 10 ))
    if state_is "$id" 0; then
      ( check_in "$id" "$key" >/dev/null ) || retry_check_in "$id" "$key" || ! state_is "$id" 0 || fail "check-in of stream $id refused twice while Active."
    fi
  done
  acc=$(as_home "$STREAM" "accept(uint256)" "$id" | txh)
  wait_until "settlement of stream $id" state_is "$id" 4
  set=$(log_tx "$STREAM" "RetentionSettled(uint256,address,uint256)" "$id" "$START_BLOCK")
  echo "$acc $set"
}

step "1 Setting out & excavation · Excavation crew (by the day)"
read -r G1 G1_TX < <(open_stream "$TRADE_ADDR" "$RATE_EXCAVATION" "$CAP_STREAM")
read -r G1_ACC G1_SET < <(finish_stream "$G1" "$TRADE_PRIVATE_KEY")
rec 'r.stages.push({step:1,stage:"Setting out & excavation",trade:"Excavation crew",mode:"stream",streamId:Number(a[0]),amount:"100000",outcome:"SETTLED"});r.streams.push({role:"Excavation crew",beneficiaryLabel:"Excavation crew",step:1,streamId:Number(a[0]),ratePerDay:"50000",cap:"100000",retention:"0",paidToArtisan:"100000",refundedToPayer:"0",events:[{kind:"opened",tx:a[1]},{kind:"accepted",tx:a[2]}],callbacks:[{kind:"settleRetention",tx:a[3]}]})' \
  "$G1" "$G1_TX" "$G1_ACC" "$G1_SET"

PROOF_HASH=$(cast keccak "P4 approved by the homeowner")
for t in "${TASKS[@]}"; do
  IFS='|' read -r n stage trade amount <<<"$t"
  buy "$n"
  step "$n $stage · $trade (by the task)"
  deadline=$(( $(date +%s) + TASK_DEADLINE_S ))
  r=$(as_home "$ESCROW" "lock(address,uint256,address,uint64)" "$TRADE_ADDR" "$amount" "$HOME_ADDR" "$deadline")
  id=$(echo "$r" | topic1 "$ESCROW" "FundsLocked(uint256,address,address,uint256)"); lock_tx=$(echo "$r" | txh)
  digest=$(cast call "$VERIFIER" "digest(uint256,bytes32)(bytes32)" "$id" "$PROOF_HASH" --rpc-url "$SEPOLIA_RPC_URL")
  sig=$(cast wallet sign --no-hash "$digest" --private-key "$DEPLOYER_PRIVATE_KEY")
  proof_tx=$(as_home "$VERIFIER" "submitProof(uint256,bytes32,bytes)" "$id" "$PROOF_HASH" "$sig" | txh)
  wait_until "release of escrow $id" escrow_released "$id"
  rel_tx=$(log_tx "$ESCROW" "FundsReleased(uint256,address,uint256,bytes32)" "$id" "$START_BLOCK")
  echo "escrow $id released · $rel_tx"
  rec 'r.stages.push({step:Number(a[0]),stage:a[1],trade:a[2],mode:"task",escrowId:Number(a[3]),amount:a[4],lockTx:a[5],outcome:"RELEASED",proofHash:a[6],submitProofTx:a[7],reactiveTx:a[8]})' \
    "$n" "$stage" "$trade" "$id" "$amount" "$lock_tx" "$PROOF_HASH" "$proof_tx" "$rel_tx"
done

buy 8
step "8 Coping, paving & garden · Landscaper (by the day) — incident"
read -r G2 G2_TX < <(open_stream "$TRADE_ADDR" "$RATE_LANDSCAPER" "$CAP_STREAM")
sleep $(( DAY_S - 10 )); C1_TX=$(check_in "$G2" "$TRADE_PRIVATE_KEY")
echo "day 1 check-in · $C1_TX — day 2: no check-in, waiting for Reactive"
wait_until "Reactive pause for absence of stream $G2" state_is "$G2" 1
PAUSE_TX=$(log_tx "$STREAM" "StreamPaused(uint256,uint8,uint64)" "$G2" "$START_BLOCK")
echo "Paused by Reactive · no check-in · $PAUSE_TX"
r=$(as_home "$STREAM" "stop(uint256)" "$G2"); STOP_TX=$(echo "$r" | txh)
KEPT=$(cast call "$STREAM" "owedNow(uint256)(uint256)" "$G2" --rpc-url "$SEPOLIA_RPC_URL" | num)
BACK=$(( CAP_STREAM - KEPT ))
echo "stopped · Landscaper keeps $KEPT · $BACK back to the homeowner · $STOP_TX"
rec 'r.streams.push({role:"Landscaper",beneficiaryLabel:"Landscaper",step:8,streamId:Number(a[0]),ratePerDay:"33000",cap:"100000",retention:"0",paidToArtisan:a[1],refundedToPayer:a[2],events:[{kind:"opened",tx:a[3]},{kind:"checked-in",tx:a[4]},{kind:"paused",tx:a[5]},{kind:"stopped",tx:a[6]}],paused:{by:"reactive",reason:"no-check-in"},stoppedTx:a[6],callbacks:[{kind:"pauseForAbsence",tx:a[5]}]})' \
  "$G2" "$KEPT" "$BACK" "$G2_TX" "$C1_TX" "$PAUSE_TX" "$STOP_TX"

read -r G3 G3_TX < <(open_stream "$TRADE2_ADDR" "$RATE_LANDSCAPER" "$BACK")
read -r G3_ACC G3_SET < <(finish_stream "$G3" "$TRADE2_PRIVATE_KEY")
rec 'r.streams.push({role:"Landscaper",beneficiaryLabel:"Second landscaper",step:8,streamId:Number(a[0]),ratePerDay:"33000",cap:a[1],retention:"0",relocked:a[1],paidToArtisan:a[1],refundedToPayer:"0",events:[{kind:"opened",tx:a[2]},{kind:"accepted",tx:a[3]}],callbacks:[{kind:"settleRetention",tx:a[4]}]});r.stages.push({step:8,stage:"Coping, paving & garden",trade:"Landscaper",mode:"stream",streamId:Number(a[0]),amount:"100000",outcome:"SETTLED"})' \
  "$G3" "$BACK" "$G3_TX" "$G3_ACC" "$G3_SET"

step "Record liveScenarios.P4R"
node --input-type=module -e '
import fs from "node:fs";
import { validateP4R } from "./scripts/p4r-validate.mjs";
const rec = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
rec.stages.sort((x, y) => x.step - y.step);
const v = validateP4R(rec);
if (!v.ok) { console.error(v.errors.join("\n")); process.exit(1); }
const f = process.argv[2];
const j = JSON.parse(fs.readFileSync(f, "utf8"));
j.liveScenarios = j.liveScenarios || {};
j.liveScenarios.P4R = rec;
fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");
console.log("P4R recorded and valid: paid " + v.totals.paid + " + returned " + v.totals.returned + " = " + v.totals.budget);
' "$WORK" "$OUT_FILE"
rm -f "$WORK"
