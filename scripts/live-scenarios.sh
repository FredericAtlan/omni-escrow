#!/usr/bin/env bash
# Plays the cockpit's "Run live" scenarios on testnet: S3, S4, S5, E2 (+ E2b), E3, E6, and P1 (pool project) on request.
# S1 and S2 are the proofs from scripts/proof-run.sh; E1, E4 and E5 are played by scripts/live-extended.sh.
#
# Run and signed by the operator only. Every transaction asks for a confirmation. The key is read from a file
# outside the repository and is never printed. The "third party" of the forged proofs (S3, E6) is a throwaway key
# created straight into a temporary keystore (deleted on exit): never kept in a variable, never printed, unfunded.
#
#   scripts/live-scenarios.sh --dry-run            dry run: reads and simulated calls, no key, no broadcast
#   scripts/live-scenarios.sh                      plays S3 S4 S5 E2 E3 E6
#   scripts/live-scenarios.sh S5 E3                plays only these scenarios
#   scripts/live-scenarios.sh P1                   plays the pool project (never part of the default list)
#   scripts/live-scenarios.sh P1R                  pool project where the refunded heating is re-locked to a new trade
#
# P1, the pool project: the homeowner locks five escrows at once, one per stage of the build (Deposit 30 %,
# Excavation 20 %, Pool shell & liner 25 %, Filtration, pump & heating 15 %, Handover 10 % of POOL_BUDGET). Deposit,
# Excavation, Pool shell and Handover are approved (proof from Who approves, released by the reactive loop); the
# heating stage is never approved and the Reactive CRON refunds it after its deadline.
# P1R, the same project finished by another trade: once the CRON has refunded the heating, the homeowner locks the
# same amount again for the New heating installer, approves it and the reactive loop pays it. Recorded under
# liveScenarios.P1R of deployments/testnet.json only (config/live-scenarios.json is left as it is).
#
# Rejected attempts (S3, E6: InvalidSignature; E2b: ProofAfterDeadline) are first simulated (cast call, the
# script checks the expected error), then sent with an explicit gas limit: the transaction is mined as
# failed and its hash, visible on Etherscan, serves as evidence. The subgraph does not index them (no event).
#
# Variables (all optional):
#   TESTBED_SECRETS_FILE  key file (DEPLOYER_PRIVATE_KEY, read alone into a throwaway keystore), default OMNI_ESCROW_ENV_FILE or ~/.config/omni-escrow/testnet.env
#   ROLES_ENV_FILE        role key file of scripts/role-wallets.sh (default ~/.config/omni-escrow/roles.env). Its
#                         ROLE_APPROVER_KEY is ALWAYS read: "Who approves" (designated signer, submits the proofs) is
#                         never the account that locks, since DAOEscrow.lock refuses a signer equal to the payer
#                         (SignerIsPayer). The run stops before any send if both give the same address.
#   SEPOLIA_RPC_URL       default https://ethereum-sepolia-rpc.publicnode.com
#   LASNA_RPC_URL         default https://lasna-rpc.rnk.dev/
#   LIVE_AMOUNT           amount of each lock, in USDC base units (6 decimals), default 500000 (0.5 USDC)
#   SHORT_DELAY_S         short deadline (S5, E2b; old deadline of S4), default 180
#   WAIT_RELEASE_S        maximum wait for a release by the reactive loop, default 900
#   WAIT_REFUND_S         maximum wait for the CRON refund after the deadline, default 900
#   POOL_BUDGET           P1 total budget, in USDC base units, default 1000000 (1 USDC)
#   POOL_HEATING_DELAY_S  P1 deadline of the heating stage (refunded by the CRON), default 600
#   TRADE_EXCAVATION, TRADE_POOL, TRADE_HEATING   P1 trade addresses, default the beneficiary
#   TRADE_HEATING_NEW     P1R address of the New heating installer, default the beneficiary
#   TESTBED_PROTOCOL=1    confirmations through "::confirm::" lines (interactive runner) instead of a terminal prompt
#   ROLE_WALLETS=1        P1 / P1R only: one wallet per role (scripts/role-wallets.sh, keys in ROLES_ENV_FILE, default
#                         ~/.config/omni-escrow/roles.env, never printed). The Homeowner locks (and pays the gas of the
#                         locks); "Who approves" is the designated signer of every stage and submits its own proofs;
#                         each trade has its own address. The record then lists the wallets of the run.
#
# Output, written after each successful scenario (a resume only replays the requested scenarios):
#   config/live-scenarios.json  scenario → { escrows, until } read by the cockpit (until: end of the played scenario;
#                               later events, such as the CRON refund of an escrow left LOCKED, are not
#                               part of it)
#   deployments/testnet.json    "liveScenarios" section: escrows, hashes, rejected attempts (public hashes)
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
    S3|S4|S5|E2|E3|E6|P1|P1R) WANTED+=("$arg") ;;
    *) printf 'Unknown argument: %s (expected: --dry-run, S3, S4, S5, E2, E3, E6, P1, P1R)\n' "$arg" >&2; exit 2 ;;
  esac
done
[[ ${#WANTED[@]} -eq 0 ]] && WANTED=(S3 S4 S5 E2 E3 E6)

SECRETS_FILE="${TESTBED_SECRETS_FILE:-${OMNI_ESCROW_ENV_FILE:-$HOME/.config/omni-escrow/testnet.env}}"
: "${SEPOLIA_RPC_URL:=https://ethereum-sepolia-rpc.publicnode.com}"
: "${LASNA_RPC_URL:=https://lasna-rpc.rnk.dev/}"
AMOUNT="${LIVE_AMOUNT:-500000}"
SHORT_DELAY_S="${SHORT_DELAY_S:-180}"
WAIT_RELEASE_S="${WAIT_RELEASE_S:-900}"
WAIT_REFUND_S="${WAIT_REFUND_S:-900}"
POOL_BUDGET="${POOL_BUDGET:-1000000}"
POOL_HEATING_DELAY_S="${POOL_HEATING_DELAY_S:-600}"
SYSTEM_CONTRACT="0x8888888888888888888888888888888888888888"
SEPOLIA_ID=11155111
LASNA_ID=5318007
OUT_FILE="deployments/testnet.json"
MAP_FILE="config/live-scenarios.json"
REVERT_GAS=300000
# DAOEscrow states (DAOEscrow.sol): 1 LOCKED, 2 RELEASED, 3 REFUNDED, 4 VERIFIED.
ST_LOCKED=1
ST_RELEASED=2
ST_REFUNDED=3

step() { printf '\n== %s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }
record() { printf '::record:: %s=%s\n' "$1" "$2"; }
confirm() {
  [[ $DRY -eq 1 ]] && { echo "(dry run: no broadcast) $1"; return 0; }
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
now() { date +%s; }
# EIP-7702 delegated account: a single pending transaction; retry while the node answers "in-flight".
# csend: JSON receipt (stdout), fails if the status is not 1. csend_revert: the transaction must be mined as FAILED.
# cast 1.9 with --json: a failure is an object { success:false, errors:[…] } written to STANDARD OUTPUT (stderr empty);
# a success may also be wrapped ({ success:true, data:receipt }). Both outputs are read and the receipt is unwrapped.
csend_raw() {
  local out err msg i
  err=$(mktemp)
  for i in $(seq 1 12); do
    if out=$(cast send "$@" --json 2>"$err"); then
      rm -f "$err"
      echo "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify(j&&j.schema_version!==undefined&&"data" in j?j.data:j))})'
      return 0
    fi
    msg="$(cat "$err")
$(echo "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log((j.errors||[]).map(e=>e.message).join("\n"))}catch{console.log(s)}})' 2>/dev/null)"
    # Safe retries (the transaction was not accepted): delegated account busy, or RPC node one block behind on
    # the nonce ("nonce too low": cast recomputes the nonce on the next attempt), on the clock (estimate rejected
    # with DeadlineNotReached right after the deadline: no transaction went out), or on the USDC allowance
    # (lock estimate rejected with TokenTransferFailed right after the approve: only the ESTIMATE is retried).
    if ! grep -qE 'in-flight|nonce too low|replacement transaction underpriced|gapped-nonce|DeadlineNotReached|estimate gas.*TokenTransferFailed' <<<"$msg"; then
      msg=$(echo "$msg" | sed '/^[[:space:]]*$/d')
      echo "cast send failed: ${msg:-no message}" >&2; rm -f "$err"; return 1
    fi
    echo "Previous transaction not yet seen by the node, retrying in 10 s ($i/12)…" >&2
    sleep 10
  done
  echo "$msg" >&2; rm -f "$err"; return 1
}
# The public RPC is load-balanced over several nodes, sometimes one block behind: after each transaction, wait until
# three consecutive reads see its block, so that the next estimate starts from the right state.
sync_block() {
  local want=$(( $1 )) ok=0 i
  for i in $(seq 1 40); do
    if [[ $(cast block-number --rpc-url "$SEPOLIA_RPC_URL") -ge $want ]]; then ok=$(( ok + 1 )); [[ $ok -ge 3 ]] && return 0
    else ok=0; fi
    sleep 2
  done
}
csend() {
  local out
  out=$(csend_raw "$@") || return 1
  [[ "$(echo "$out" | json_get status)" == "0x1" ]] || { echo "$out" >&2; fail "transaction failed (status ≠ 1)."; }
  sync_block "$(echo "$out" | json_get blockNumber)"
  echo "$out"
}
csend_revert() {
  local out
  out=$(csend_raw "$@" --gas-limit "$REVERT_GAS") || return 1
  [[ "$(echo "$out" | json_get status)" == "0x0" ]] || { echo "$out" >&2; fail "the attempt was expected to fail but succeeded."; }
  echo "$out"
}
# Checks, without sending anything, that a call fails with the expected error (error selector in the response).
expect_revert() { # error-signature address function-signature args…
  local sel out
  ERR_NAME=$1; sel=$(cast sig "$1"); shift
  if out=$(cast call "$@" --from "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL" 2>&1); then
    fail "the call was expected to fail ($sel) but it passes."
  fi
  echo "$out" | grep -qiE "${sel#0x}|${ERR_NAME%%(*}" || { echo "$out" >&2; fail "unexpected failure: the returned error is not the expected one ($sel)."; }
}
escrow_state() { cast call "$ESCROW" "getEscrow(uint256)(address,address,uint256,uint8)" "$1" --rpc-url "$SEPOLIA_RPC_URL" | sed -n 4p | awk '{print $1}'; }
chain_time() { cast block latest --field timestamp --rpc-url "$SEPOLIA_RPC_URL" | awk '{print $1}'; }
wait_chain_after() { # waits until the latest Sepolia block timestamp exceeds $1, seen by three consecutive reads
  # (the public RPC is load-balanced over nodes sometimes one block behind: the next estimate must see the deadline)
  # Near the deadline, reads are more frequent: S5 must send its refund before the CRON tick following the deadline.
  local ts ok=0 r
  while :; do
    ts=$(chain_time)
    if [[ $ts -gt $1 ]]; then ok=$(( ok + 1 )); [[ $ok -ge 3 ]] && return 0; sleep 4; continue; fi
    ok=0; r=$(( $1 - ts ))
    echo "deadline in $r s (Sepolia clock)…"; sleep $(( r > 15 ? 15 : (r < 2 ? 2 : r) ))
  done
}
wait_state() { # id wanted-state max-delay label
  local end=$(( $(now) + $3 )) st=""
  while [[ $(now) -lt $end ]]; do
    st=$(escrow_state "$1")
    [[ "$st" == "$2" ]] && return 0
    echo "escrow #$1: state $st, waiting for $4…"; sleep 15
  done
  fail "escrow #$1 still in state $st after $3 s (expected: $4)."
}
LOCKED_TOPIC=$(cast keccak "FundsLocked(uint256,address,address,uint256)")
lock_id() {
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);const l=r.logs.find(x=>x.address.toLowerCase()===process.argv[1].toLowerCase()&&x.topics[0]===process.argv[2]);console.log(l?BigInt(l.topics[1]).toString():"")})' "$ESCROW" "$LOCKED_TOPIC"
}
txh() { json_get transactionHash; }

command -v cast >/dev/null && command -v node >/dev/null || fail "cast (Foundry) and node are required."
[[ -f "$OUT_FILE" ]] || fail "$OUT_FILE missing: deploy first (scripts/deploy-testnet.sh)."

# ——— Contracts, account, networks ———
step "Deployed contracts (record $OUT_FILE)"
dep() { json_get "$1" < "$OUT_FILE"; }
ESCROW=$(dep daoEscrow); VERIFIER=$(dep proofVerifier); REACTIVE=$(dep reactiveContract); USDC=$(dep usdc)
for a in "$ESCROW" "$VERIFIER" "$REACTIVE" "$USDC"; do [[ "$a" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "address missing in $OUT_FILE."; done
echo "DAOEscrow: $ESCROW · ProofVerifier: $VERIFIER · Reactive (Lasna): $REACTIVE · USDC: $USDC"

step "Accounts (Homeowner who locks, Who approves who signs and submits)"
if [[ $DRY -eq 1 ]]; then
  DEPLOYER=$(dep sepoliaDeployer)
  [[ "$DEPLOYER" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "sepoliaDeployer missing from $OUT_FILE."
  SIGN=()
  echo "Dry run: public account from the record ($DEPLOYER), deployer key not read (Who approves: derived from the role key file below)."
else
  [[ -f "$SECRETS_FILE" ]] || fail "key file missing: $SECRETS_FILE"
  key_load "$SECRETS_FILE" DEPLOYER_PRIVATE_KEY deployer
  DEPLOYER=$(key_addr deployer)
  key_use deployer; SIGN=("${KEY_ARGS[@]}")
fi
# Designated signer of the proofs (keystore alias) and its sender: always Who approves, from the role key file (control
# audit: the payer never approves its own payment, DAOEscrow.lock reverts with SignerIsPayer).
ROLE_MODE=0
ROLES_FILE="${ROLES_ENV_FILE:-$HOME/.config/omni-escrow/roles.env}"
[[ -f "$ROLES_FILE" ]] || fail "role key file missing: run scripts/role-wallets.sh --create first (Who approves needs its own wallet)."
# Each role key goes into a throwaway keystore (the dry run also derives the public addresses from them); none is
# printed, exported or put on a command line.
role_addr() { # NAME → its address; the keystore stays under the alias role_<name>
  local v="ROLE_${1}_KEY" a; a="role_$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  key_defined "$ROLES_FILE" "$v" || fail "$v missing in the role key file."
  [[ -f "${KEYS_DIR:-/nonexistent}/$a.addr" ]] || key_load "$ROLES_FILE" "$v" "$a"
  ROLE_ADDR=$(key_addr "$a")
}
role_addr APPROVER; SIGNER_ADDR=$ROLE_ADDR; SIGNER_KEY=role_approver; SIGN_PROOF=()
if [[ $DRY -eq 0 ]]; then key_use role_approver; SIGN_PROOF=("${KEY_ARGS[@]}"); fi
if [[ "${ROLE_WALLETS:-}" == "1" ]]; then
  for s in "${WANTED[@]}"; do [[ "$s" == P1 || "$s" == P1R ]] || fail "ROLE_WALLETS=1 applies to P1 and P1R only (not $s)."; done
  role_addr HOMEOWNER; DEPLOYER=$ROLE_ADDR
  role_addr POOL_BUILDER; TRADE_POOL=$ROLE_ADDR; role_addr EXCAVATION_CREW; TRADE_EXCAVATION=$ROLE_ADDR
  role_addr HEATING_INSTALLER; TRADE_HEATING=$ROLE_ADDR; role_addr NEW_HEATING_INSTALLER; TRADE_HEATING_NEW=$ROLE_ADDR
  if [[ $DRY -eq 0 ]]; then
    key_use role_homeowner; SIGN=("${KEY_ARGS[@]}")
  fi
  ROLE_MODE=1
  echo "One wallet per role: Homeowner $DEPLOYER · Who approves $SIGNER_ADDR"
fi
[[ "$(printf '%s' "$DEPLOYER" | tr 'A-F' 'a-f')" != "$(printf '%s' "$SIGNER_ADDR" | tr 'A-F' 'a-f')" ]] \
  || fail "Who approves and the account that locks share an address: give ROLE_APPROVER_KEY its own key (scripts/role-wallets.sh --create)."
BENEFICIARY="${BENEFICIARY:-$(dep proofs.beneficiary)}"
[[ "$BENEFICIARY" =~ ^0x[0-9a-fA-F]{40}$ ]] || BENEFICIARY="$DEPLOYER"
for v in TRADE_EXCAVATION TRADE_POOL TRADE_HEATING TRADE_HEATING_NEW; do
  [[ -z "${!v:-}" ]] && printf -v "$v" '%s' "$BENEFICIARY"
  [[ "${!v}" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "$v is not an address."
done
echo "DAO: $DEPLOYER · signer: $SIGNER_ADDR · beneficiary: $BENEFICIARY"
echo "Scenarios: ${WANTED[*]} · amount of each lock: $AMOUNT USDC units"

step "Networks, funds and gas"
[[ "$(cast chain-id --rpc-url "$SEPOLIA_RPC_URL")" == "$SEPOLIA_ID" ]] || fail "SEPOLIA_RPC_URL is not Sepolia."
[[ "$(cast chain-id --rpc-url "$LASNA_RPC_URL")" == "$LASNA_ID" ]] || fail "LASNA_RPC_URL is not Lasna."
for a in "$ESCROW" "$VERIFIER" "$USDC"; do
  [[ "$(cast codesize "$a" --rpc-url "$SEPOLIA_RPC_URL")" -gt 0 ]] || fail "$a has no code on Sepolia."
done
[[ "$(cast codesize "$REACTIVE" --rpc-url "$LASNA_RPC_URL")" -gt 0 ]] || fail "$REACTIVE has no code on Lasna."
LOCKS=0; EXTRA=0
for s in "${WANTED[@]}"; do case "$s" in E2) LOCKS=$(( LOCKS + 2 )) ;; P1) EXTRA=$(( EXTRA + POOL_BUDGET )) ;; P1R) EXTRA=$(( EXTRA + POOL_BUDGET + POOL_BUDGET * 15 / 100 )) ;; *) LOCKS=$(( LOCKS + 1 )) ;; esac; done
NEED=$(( AMOUNT * LOCKS + EXTRA ))
USDC_BAL=$(cast call "$USDC" "balanceOf(address)(uint256)" "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL" | awk '{print $1}')
ALLOW=$(cast call "$USDC" "allowance(address,address)(uint256)" "$DEPLOYER" "$ESCROW" --rpc-url "$SEPOLIA_RPC_URL" | awk '{print $1}')
RESERVE=$(cast call "$SYSTEM_CONTRACT" "reserves(address)(uint256)" "$REACTIVE" --rpc-url "$LASNA_RPC_URL" | awk '{print $1}')
ETH_BAL=$(cast balance "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL")
echo "Account USDC      : $USDC_BAL (need at most $NEED: $LOCKS locks of $AMOUNT + $EXTRA for P1/P1R)"
echo "Escrow allowance  : $ALLOW"
echo "ETH Sepolia       : $(cast from-wei "$ETH_BAL")"
echo "Reactive reserve  : $(cast from-wei "$RESERVE") lREACT"
gte "$USDC_BAL" "$NEED" || fail "not enough USDC (Circle faucet, Ethereum Sepolia network), or lower LIVE_AMOUNT."
gte "$RESERVE" 1 || fail "reactive contract reserve is empty: run scripts/reactive-topup.sh first."
# v3 (audit M4): every lock() sends msg.value == callbackFee(), read on-chain (0 on a v2 record: lock not payable).
FEE=$(callback_fee "$ESCROW" "$SEPOLIA_RPC_URL" "$OUT_FILE")
echo "Callback fee      : $FEE wei per lock (DAOEscrow.callbackFee())"

if gte "$ALLOW" "$NEED"; then
  echo "Allowance already sufficient: no approve."
else
  confirm "Allow DAOEscrow to pull $NEED USDC units (approve)?"
  if [[ $DRY -eq 0 ]]; then
    R=$(csend "$USDC" "approve(address,uint256)" "$ESCROW" "$NEED" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}")
    echo "approve: $(echo "$R" | txh)"
  fi
fi

# ——— Building blocks ———
# Each scenario fills RUN (record JSON) then calls save_run. In a dry run, the building blocks send nothing and
# stop after the first useful read: the rest depends on real transactions.
DRY_NEXT_ID=$(( $(cast call "$ESCROW" "escrowCount()(uint256)" --rpc-url "$SEPOLIA_RPC_URL" | awk '{print $1}') + 1 ))
do_lock() { # label delay(s) [amount] [beneficiary] → LOCK_ID, LOCK_TX, LOCK_DEADLINE (computed after the confirmation)
  local AMOUNT="${3:-$AMOUNT}" BENEFICIARY="${4:-$BENEFICIARY}"
  confirm "$1: lock $AMOUNT USDC units for $BENEFICIARY, signer $SIGNER_ADDR, deadline in $2 s?"
  LOCK_DEADLINE=$(( $(now) + $2 ))
  if [[ $DRY -eq 1 ]]; then
    if gte "$ALLOW" "$AMOUNT"; then
      cast call "$ESCROW" "lock(address,uint256,address,uint64)(uint256)" "$BENEFICIARY" "$AMOUNT" "$SIGNER_ADDR" "$LOCK_DEADLINE" \
        --value "$FEE" --from "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL" >/dev/null && echo "lock simulated: OK (value $FEE wei)"
    else
      echo "lock cannot be simulated before the approve: checked in the real run."
    fi
    LOCK_ID=$DRY_NEXT_ID; DRY_NEXT_ID=$(( DRY_NEXT_ID + 1 )); LOCK_TX="(dry run)"
    return 0
  fi
  local r
  FEE=$(callback_fee "$ESCROW" "$SEPOLIA_RPC_URL" "$OUT_FILE")  # re-read before each lock: the owner may change it
  r=$(csend "$ESCROW" "lock(address,uint256,address,uint64)" "$BENEFICIARY" "$AMOUNT" "$SIGNER_ADDR" "$LOCK_DEADLINE" --value "$FEE" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}")
  LOCK_ID=$(echo "$r" | lock_id); LOCK_TX=$(echo "$r" | txh)
  [[ -n "$LOCK_ID" ]] || fail "escrow id not found (no FundsLocked in receipt $LOCK_TX)."
  echo "Escrow #$LOCK_ID locked: $LOCK_TX"; record "$1.lockTx" "$LOCK_TX"
}
proof_hash() { cast keccak "live $1 $(date -u +%Y-%m-%dT%H:%M:%SZ) escrow $2"; }
sign_digest() { # id proofHash key-alias → signature (keystore of scripts/common.sh, no key on the command line)
  local digest
  digest=$(proof_digest "$VERIFIER" "$1" "$2" "$SEPOLIA_RPC_URL" "$SEPOLIA_ID") || fail "digest check failed: nothing signed."
  key_use "$3"
  cast wallet sign --no-hash "$digest" "${KEY_ARGS[@]}"
}
do_proof() { # label id → PROOF_HASH, PROOF_TX; valid proof from the designated signer, then wait for RELEASED
  PROOF_HASH=$(proof_hash "$1" "$2")
  confirm "$1: submit the proof signed by the designated signer (submitProof, escrow #$2)?"
  [[ $DRY -eq 1 ]] && { PROOF_TX="(dry run)"; return 0; }
  local sig r
  sig=$(sign_digest "$2" "$PROOF_HASH" "$SIGNER_KEY") || fail "proof of escrow #$2 not signed."
  local k
  for k in $(seq 1 20); do
    cast call "$VERIFIER" "submitProof(uint256,bytes32,bytes)" "$2" "$PROOF_HASH" "$sig" --from "$SIGNER_ADDR" --rpc-url "$SEPOLIA_RPC_URL" >/dev/null 2>&1 && break
    echo "The node does not yet see escrow #$2 ready for the proof, retrying in 5 s ($k/20)…"; sleep 5
  done
  r=$(csend "$VERIFIER" "submitProof(uint256,bytes32,bytes)" "$2" "$PROOF_HASH" "$sig" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN_PROOF[@]}")
  PROOF_TX=$(echo "$r" | txh); echo "submitProof: $PROOF_TX"; record "$1.submitProofTx" "$PROOF_TX"
  echo "Waiting for the release by the reactive loop (Lasna → Sepolia callback)…"
  wait_state "$2" "$ST_RELEASED" "$WAIT_RELEASE_S" "RELEASED"
  echo "Escrow #$2 RELEASED."
}
do_forged() { # label id → FORGED_TX; proof signed by a throwaway key (third party), rejected with InvalidSignature
  local ph sig r
  ph=$(proof_hash "$1-forged" "$2")
  if [[ $DRY -eq 1 ]]; then
    confirm "$1: send the proof signed by a third party (must fail: InvalidSignature)?"
    FORGED_TX="(dry run)"; return 0
  fi
  # The node answering the simulation must see the milestone registered by the lock (otherwise UnknownMilestone instead
  # of InvalidSignature): wait until signerOf returns it on three consecutive reads.
  local k ok=0 who
  for k in $(seq 1 40); do
    who=$(cast call "$VERIFIER" "signerOf(uint256)(address)" "$2" --rpc-url "$SEPOLIA_RPC_URL" 2>/dev/null || true)
    if [[ "$who" =~ ^0x[0-9a-fA-F]{40}$ && ! "$who" =~ ^0x0{40}$ ]]; then
      ok=$(( ok + 1 )); [[ $ok -ge 3 ]] && break
    else
      ok=0; echo "The node does not yet see the milestone of escrow #$2, retrying in 3 s ($k/40)…"
    fi
    sleep 3
  done
  [[ $ok -ge 3 ]] || fail "milestone of escrow #$2 still not visible on the RPC after 2 min."
  # Third party's throwaway key: straight into a temporary keystore, never printed; it signs, it pays nothing.
  key_new third_party
  sig=$(sign_digest "$2" "$ph" third_party) || fail "forged proof of escrow #$2 not signed."
  expect_revert "InvalidSignature()" "$VERIFIER" "submitProof(uint256,bytes32,bytes)" "$2" "$ph" "$sig"
  echo "Simulation: InvalidSignature rejection confirmed."
  confirm "$1: send this third-party proof (transaction mined as failed, evidence of the rejection)?"
  r=$(csend_revert "$VERIFIER" "submitProof(uint256,bytes32,bytes)" "$2" "$ph" "$sig" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}")
  FORGED_TX=$(echo "$r" | txh); echo "Rejected attempt: $FORGED_TX"; record "$1.forgedTx" "$FORGED_TX"
  [[ "$(escrow_state "$2")" == "$ST_LOCKED" ]] || fail "escrow #$2 is no longer LOCKED after the attempt."
}
SCENARIO_START=0
begin() { step "$1"; SCENARIO_START=$(now); }
save_run() { # scenario escrows(json) record(json)
  local until
  until=$(chain_time)
  if [[ $DRY -eq 1 ]]; then echo "Dry run: $1 → escrows $2 (nothing written)."; return 0; fi
  node -e '
    const fs = require("fs");
    const [mapFile, outFile, id, escrows, until, run] = process.argv.slice(1);
    const map = JSON.parse(fs.readFileSync(mapFile, "utf8"));
    map[id] = { escrows: JSON.parse(escrows), until: Number(until) };
    fs.writeFileSync(mapFile, JSON.stringify(map, null, 2) + "\n");
    const j = JSON.parse(fs.readFileSync(outFile, "utf8"));
    j.liveScenarios = j.liveScenarios || {};
    j.liveScenarios[id] = { date: new Date().toISOString().slice(0, 10), until: Number(until), ...JSON.parse(run) };
    fs.writeFileSync(outFile, JSON.stringify(j, null, 2) + "\n");' \
    "$MAP_FILE" "$OUT_FILE" "$1" "$2" "$until" "$3"
  echo "$1 recorded: $MAP_FILE and $OUT_FILE (end of scenario: block at $until)."
}

save_record() { # scenario record(json): deployments/testnet.json only (liveScenarios.<scenario>), never the cockpit map
  local until
  until=$(chain_time)
  if [[ $DRY -eq 1 ]]; then echo "Dry run: $1 (nothing written)."; return 0; fi
  node -e '
    const fs = require("fs");
    const [outFile, id, until, run] = process.argv.slice(1);
    const j = JSON.parse(fs.readFileSync(outFile, "utf8"));
    j.liveScenarios = j.liveScenarios || {};
    j.liveScenarios[id] = { date: new Date().toISOString().slice(0, 10), until: Number(until), ...JSON.parse(run) };
    fs.writeFileSync(outFile, JSON.stringify(j, null, 2) + "\n");' "$OUT_FILE" "$1" "$until" "$2"
  echo "$1 recorded: $OUT_FILE (end of scenario: block at $until)."
}

# ——— Scenarios ———
play_S3() {
  begin "S3 · forged proof rejected, funds stay locked"
  # Short deadline: the CRON refunds later, outside the scenario (until bound).
  do_lock S3 600; local id=$LOCK_ID lock=$LOCK_TX
  do_forged S3 "$id"
  save_run S3 "[$id]" "{\"escrowId\":$id,\"lockTx\":\"$lock\",\"rejected\":{\"step\":\"S3.forged\",\"reason\":\"InvalidSignature\",\"tx\":\"$FORGED_TX\"}}"
}
play_S4() {
  begin "S4 · deadline extended: the old one passes, the CRON ignores it"
  do_lock S4 $(( SHORT_DELAY_S + 60 )); local id=$LOCK_ID lock=$LOCK_TX old=$LOCK_DEADLINE new
  new=$(( $(now) + SHORT_DELAY_S + 900 ))
  confirm "S4: extend the deadline of escrow #$id by $(( new - old )) s (extendDeadline)?"
  local ext="(dry run)"
  if [[ $DRY -eq 0 ]]; then
    ext=$(csend "$ESCROW" "extendDeadline(uint256,uint64)" "$id" "$new" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}" | txh)
    echo "extendDeadline: $ext"; record S4.extendTx "$ext"
    echo "Waiting for the old deadline, plus two minutes (CRON ticks): the escrow must stay LOCKED."
    wait_chain_after $(( old + 120 ))
    [[ "$(escrow_state "$id")" == "$ST_LOCKED" ]] || fail "escrow #$id is no longer LOCKED after the old deadline."
    echo "Old deadline passed: escrow #$id still LOCKED."
  fi
  save_run S4 "[$id]" "{\"escrowId\":$id,\"lockTx\":\"$lock\",\"extendTx\":\"$ext\",\"oldDeadline\":$old,\"newDeadline\":$new}"
}
play_S5() {
  begin "S5 · the DAO refunds itself after the deadline"
  do_lock S5 "$SHORT_DELAY_S"; local id=$LOCK_ID lock=$LOCK_TX deadline=$LOCK_DEADLINE
  # Confirmation BEFORE the deadline: the refund goes out as soon as it has passed, before the CRON tick.
  confirm "S5: call refund (escrow #$id) as soon as the deadline has passed?"
  local tx="(dry run)" by="dao"
  if [[ $DRY -eq 0 ]]; then
    wait_chain_after "$deadline"
    if [[ "$(escrow_state "$id")" == "$ST_REFUNDED" ]]; then
      by="cron"
    elif ! tx=$(csend "$ESCROW" "refund(uint256)" "$id" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}" | txh); then
      # Refund lost to the CRON in the same block (AlreadyRefunded): the node may not see REFUNDED yet.
      local k; for k in 1 2 3 4 5; do [[ "$(escrow_state "$id")" == "$ST_REFUNDED" ]] && break; sleep 3; done
      [[ "$(escrow_state "$id")" == "$ST_REFUNDED" ]] || fail "refund of escrow #$id failed."
      by="cron"; tx=""
    fi
    if [[ "$by" == "cron" ]]; then
      echo "The CRON refunded before the DAO: escrow #$id is REFUNDED, but S5 (\"the DAO refunds itself\") was not played."
      fail "rerun S5 alone (scripts/live-scenarios.sh S5); nothing is recorded for S5."
    fi
    echo "refund: $tx"; record S5.refundTx "$tx"
  fi
  save_run S5 "[$id]" "{\"escrowId\":$id,\"lockTx\":\"$lock\",\"refundTx\":\"$tx\"}"
}
play_E2() {
  begin "E2 · chapter 1: proof, tick, release"
  do_lock E2 3600; local a=$LOCK_ID lockA=$LOCK_TX
  do_proof E2 "$a"; local phA=$PROOF_HASH proofA=$PROOF_TX
  step "E2 · chapter 2 (E2b): short deadline, CRON refund, late proof rejected"
  do_lock E2b "$SHORT_DELAY_S"; local b=$LOCK_ID lockB=$LOCK_TX deadline=$LOCK_DEADLINE
  local late="(dry run)"
  if [[ $DRY -eq 0 ]]; then
    wait_chain_after "$deadline"
    echo "Deadline passed: waiting for the CRON refund…"
    wait_state "$b" "$ST_REFUNDED" "$WAIT_REFUND_S" "REFUNDED (CRON tick)"
    local ph sig
    ph=$(proof_hash E2b "$b"); sig=$(sign_digest "$b" "$ph" "$SIGNER_KEY") || fail "late proof of escrow #$b not signed."
    expect_revert "ProofAfterDeadline(uint256,uint64)" "$VERIFIER" "submitProof(uint256,bytes32,bytes)" "$b" "$ph" "$sig"
    echo "Simulation: ProofAfterDeadline rejection confirmed."
    confirm "E2b: send the late, yet correctly signed, proof (transaction mined as failed)?"
    late=$(csend_revert "$VERIFIER" "submitProof(uint256,bytes32,bytes)" "$b" "$ph" "$sig" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}" | txh)
    echo "Late proof rejected: $late"; record E2b.lateProofTx "$late"
  else
    confirm "E2b: after the CRON refund, send the late proof (must fail: ProofAfterDeadline)?"
  fi
  save_run E2 "[$a,$b]" "{\"escrowIds\":[$a,$b],\"lockTx\":\"$lockA\",\"proofHash\":\"${phA:-}\",\"submitProofTx\":\"$proofA\",\"e2b\":{\"escrowId\":$b,\"lockTx\":\"$lockB\",\"rejected\":{\"step\":\"E2b.proof\",\"reason\":\"ProofAfterDeadline\",\"tx\":\"$late\"}}}"
}
play_E3() {
  begin "E3 · deadline alert, extension, proof, release"
  do_lock E3 $(( SHORT_DELAY_S + 300 )); local id=$LOCK_ID lock=$LOCK_TX
  local new=$(( $(now) + 3600 ))
  confirm "E3: extend the deadline of escrow #$id by about one hour (extendDeadline)?"
  local ext="(dry run)"
  if [[ $DRY -eq 0 ]]; then
    ext=$(csend "$ESCROW" "extendDeadline(uint256,uint64)" "$id" "$new" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}" | txh)
    echo "extendDeadline: $ext"; record E3.extendTx "$ext"
  fi
  do_proof E3 "$id"
  save_run E3 "[$id]" "{\"escrowId\":$id,\"lockTx\":\"$lock\",\"extendTx\":\"$ext\",\"proofHash\":\"${PROOF_HASH:-}\",\"submitProofTx\":\"$PROOF_TX\"}"
}
play_E6() {
  begin "E6 · third-party proof rejected, then proof from the designated signer"
  do_lock E6 3600; local id=$LOCK_ID lock=$LOCK_TX
  do_forged E6 "$id"; local forged=$FORGED_TX
  do_proof E6 "$id"
  save_run E6 "[$id]" "{\"escrowId\":$id,\"lockTx\":\"$lock\",\"rejected\":{\"step\":\"E6.forged\",\"reason\":\"InvalidSignature\",\"tx\":\"$forged\"},\"proofHash\":\"${PROOF_HASH:-}\",\"submitProofTx\":\"$PROOF_TX\"}"
}
# One wallet per role: the record names every wallet of the run (public addresses), so the audit lists them.
with_wallets() {
  [[ $ROLE_MODE -eq 1 ]] || { echo "$1"; return 0; }
  node -e '
    const [run, home, approver, pool, exc, heat, heatNew] = process.argv.slice(1);
    const r = JSON.parse(run);
    r.wallets = { homeowner: home, approver, trades: [pool, exc, heat, heatNew],
      roles: { "Homeowner": home, "Who approves": approver, "Pool builder": pool, "Excavation crew": exc,
        "Heating installer": heat, "New heating installer": heatNew },
      source: "Sepolia: one test wallet per role, all controlled by us. The Homeowner sends every lock; Who approves is the designated signer of every stage and sends its proofs; each trade receives on its own address." };
    console.log(JSON.stringify(r));' "$1" "$DEPLOYER" "$SIGNER_ADDR" "$TRADE_POOL" "$TRADE_EXCAVATION" "$TRADE_HEATING" "$TRADE_HEATING_NEW"
}
play_P1() {
  begin "P1 · pool project: five stages locked at once, four approved, the heating refunded by the CRON"
  # Shares of POOL_BUDGET (the rest of the integer division goes to the deposit).
  local exc=$(( POOL_BUDGET * 20 / 100 )) shell=$(( POOL_BUDGET * 25 / 100 )) heat=$(( POOL_BUDGET * 15 / 100 ))
  local hand=$(( POOL_BUDGET * 10 / 100 )) dep
  dep=$(( POOL_BUDGET - exc - shell - heat - hand ))
  local ids=() locks=()
  do_lock P1.deposit 3600 "$dep" "$TRADE_POOL"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  do_lock P1.excavation 3600 "$exc" "$TRADE_EXCAVATION"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  do_lock P1.shell 3600 "$shell" "$TRADE_POOL"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  do_lock P1.heating "$POOL_HEATING_DELAY_S" "$heat" "$TRADE_HEATING"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  local heatDeadline=$LOCK_DEADLINE
  do_lock P1.handover 3600 "$hand" "$TRADE_POOL"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  local proofs=() hashes=() k
  for k in 0 1 2; do
    do_proof "P1.$(echo deposit excavation shell | cut -d' ' -f$(( k + 1 )))" "${ids[$k]}"
    proofs+=("$PROOF_TX"); hashes+=("${PROOF_HASH:-}")
  done
  local refundBy="(dry run)"
  if [[ $DRY -eq 0 ]]; then
    echo "Heating never approved: waiting for its deadline, then for the CRON refund (escrow #${ids[3]})…"
    wait_chain_after "$heatDeadline"
    wait_state "${ids[3]}" "$ST_REFUNDED" "$WAIT_REFUND_S" "REFUNDED (CRON tick)"
    refundBy="cron"; echo "Escrow #${ids[3]} REFUNDED by the CRON."
  fi
  do_proof P1.handover "${ids[4]}"; proofs+=("$PROOF_TX"); hashes+=("${PROOF_HASH:-}")
  local stage run
  run=$(node -e '
    const [ids, locks, proofs, hashes, amounts, trades, refundBy] = process.argv.slice(1).map((a) => a.split("|"));
    const names = ["Deposit", "Excavation", "Pool shell & liner", "Filtration, pump & heating", "Handover"];
    const roles = ["Pool builder", "Excavation crew", "Pool builder", "Heating installer", "Pool builder"];
    let p = 0;
    const stages = names.map((name, i) => {
      const s = { stage: name, trade: roles[i], beneficiary: trades[i], escrowId: Number(ids[i]), amount: amounts[i], lockTx: locks[i] };
      if (i === 3) return { ...s, outcome: "REFUNDED", refundedBy: refundBy[0] };
      const r = { ...s, outcome: "RELEASED", proofHash: hashes[p], submitProofTx: proofs[p] }; p += 1; return r;
    });
    console.log(JSON.stringify({ escrowIds: ids.map(Number), budget: amounts.reduce((a, b) => a + BigInt(b), 0n).toString(), stages }));' \
    "$(IFS='|'; echo "${ids[*]}")" "$(IFS='|'; echo "${locks[*]}")" "$(IFS='|'; echo "${proofs[*]}")" \
    "$(IFS='|'; echo "${hashes[*]}")" "$dep|$exc|$shell|$heat|$hand" \
    "$TRADE_POOL|$TRADE_EXCAVATION|$TRADE_POOL|$TRADE_HEATING|$TRADE_POOL" "$refundBy")
  run=$(with_wallets "$run")
  save_run P1 "[$(IFS=,; echo "${ids[*]}")]" "$run"
}

play_P1R() {
  begin "P1R · pool project finished by another trade: the heating is refunded by the CRON, then re-locked and paid"
  local exc=$(( POOL_BUDGET * 20 / 100 )) shell=$(( POOL_BUDGET * 25 / 100 )) heat=$(( POOL_BUDGET * 15 / 100 ))
  local hand=$(( POOL_BUDGET * 10 / 100 )) dep
  dep=$(( POOL_BUDGET - exc - shell - heat - hand ))
  local ids=() locks=()
  do_lock P1R.deposit 3600 "$dep" "$TRADE_POOL"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  do_lock P1R.excavation 3600 "$exc" "$TRADE_EXCAVATION"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  do_lock P1R.shell 3600 "$shell" "$TRADE_POOL"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  do_lock P1R.heating "$POOL_HEATING_DELAY_S" "$heat" "$TRADE_HEATING"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  local heatDeadline=$LOCK_DEADLINE
  do_lock P1R.handover 3600 "$hand" "$TRADE_POOL"; ids+=("$LOCK_ID"); locks+=("$LOCK_TX")
  local proofs=() hashes=() k
  for k in 0 1 2; do
    do_proof "P1R.$(echo deposit excavation shell | cut -d' ' -f$(( k + 1 )))" "${ids[$k]}"
    proofs+=("$PROOF_TX"); hashes+=("${PROOF_HASH:-}")
  done
  local refundBy="(dry run)"
  if [[ $DRY -eq 0 ]]; then
    echo "Heating never delivered: waiting for its deadline, then for the CRON refund (escrow #${ids[3]})…"
    wait_chain_after "$heatDeadline"
    wait_state "${ids[3]}" "$ST_REFUNDED" "$WAIT_REFUND_S" "REFUNDED (CRON tick)"
    refundBy="cron"; echo "Escrow #${ids[3]} REFUNDED by the CRON."
  fi
  # The homeowner hires the New heating installer: the refunded amount is locked again, then approved and paid.
  do_lock P1R.heatingNew 3600 "$heat" "$TRADE_HEATING_NEW"; local newId=$LOCK_ID newLock=$LOCK_TX
  do_proof P1R.heatingNew "$newId"; local newProof=$PROOF_TX newHash=${PROOF_HASH:-}
  do_proof P1R.handover "${ids[4]}"; proofs+=("$PROOF_TX"); hashes+=("${PROOF_HASH:-}")
  local run
  run=$(node -e '
    const [ids, locks, proofs, hashes, amounts, trades, extra] = process.argv.slice(1).map((a) => a.split("|"));
    const [refundBy, newId, newLock, newProof, newHash, newTrade] = extra;
    const names = ["Deposit", "Excavation", "Pool shell & liner", "Filtration, pump & heating", "Handover"];
    const roles = ["Pool builder", "Excavation crew", "Pool builder", "Heating installer", "Pool builder"];
    let p = 0;
    const stages = [];
    names.forEach((name, i) => {
      const s = { stage: name, trade: roles[i], beneficiary: trades[i], escrowId: Number(ids[i]), amount: amounts[i], lockTx: locks[i] };
      if (i === 3) {
        stages.push({ ...s, outcome: "REFUNDED", refundedBy: refundBy });
        stages.push({ stage: name, trade: "New heating installer", beneficiary: newTrade, escrowId: Number(newId),
          amount: amounts[i], lockTx: newLock, outcome: "RELEASED", proofHash: newHash, submitProofTx: newProof,
          replaces: Number(ids[i]) });
        return;
      }
      stages.push({ ...s, outcome: "RELEASED", proofHash: hashes[p], submitProofTx: proofs[p] }); p += 1;
    });
    const escrowIds = stages.map((s) => s.escrowId);
    console.log(JSON.stringify({ escrowIds, budget: amounts.reduce((a, b) => a + BigInt(b), 0n).toString(), stages }));' \
    "$(IFS='|'; echo "${ids[*]}")" "$(IFS='|'; echo "${locks[*]}")" "$(IFS='|'; echo "${proofs[*]}")" \
    "$(IFS='|'; echo "${hashes[*]}")" "$dep|$exc|$shell|$heat|$hand" \
    "$TRADE_POOL|$TRADE_EXCAVATION|$TRADE_POOL|$TRADE_HEATING|$TRADE_POOL" \
    "$refundBy|$newId|$newLock|$newProof|$newHash|$TRADE_HEATING_NEW")
  run=$(with_wallets "$run")
  save_record P1R "$run"
}

for s in "${WANTED[@]}"; do "play_$s"; done

step "Done"
if [[ $DRY -eq 1 ]]; then
  echo "Dry run: all reads pass. No transaction sent, no file written."
else
  echo "Scenarios played: ${WANTED[*]}. Records: $MAP_FILE, $OUT_FILE (liveScenarios section)."
  echo "The subgraph indexes within a few minutes; the cockpit then reads these escrows in Run live."
fi
