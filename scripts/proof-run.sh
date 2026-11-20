#!/usr/bin/env bash
# On-chain proof run: reactive loop and automatic refund (see docs/RUNBOOK.md).
#
# Run and signed by the operator only (terminal or interactive runner). Every transaction asks for a
# confirmation. Keys are read from a file outside the repository and are never printed.
#
#   scripts/proof-run.sh --dry-run   dry run: reads and simulated calls, no key, no broadcast
#   scripts/proof-run.sh             real proofs (confirmation before each transaction)
#
# Flow: approve USDC → "success" lock (long deadline) → "refund" lock (short deadline) →
# digest → signature of Who approves → submitProof → wait for RELEASED (FundsReleased, ReleaseRequested on Lasna)
# → wait for REFUNDED after the deadline (CRON tick: RefundRequested on Lasna, FundsRefunded on Sepolia).
#
# Variables (all optional):
#   TESTBED_SECRETS_FILE  key file (DEPLOYER_PRIVATE_KEY; only that name is read, into a throwaway keystore), default OMNI_ESCROW_ENV_FILE
#                         or ~/.config/omni-escrow/testnet.env
#   ROLES_ENV_FILE        role key file of scripts/role-wallets.sh (default ~/.config/omni-escrow/roles.env): its
#                         ROLE_APPROVER_KEY is "Who approves", the designated signer, who signs and submits the proof.
#                         Never the account that locks: DAOEscrow.lock refuses a signer equal to the payer
#                         (SignerIsPayer). The dry run derives its public address only (placeholder without the file).
#   SEPOLIA_RPC_URL       default https://ethereum-sepolia-rpc.publicnode.com
#   LASNA_RPC_URL         default https://lasna-rpc.rnk.dev/
#   PROOF_AMOUNT          amount of each lock, in USDC base units (6 decimals), default 5000000 (5 USDC)
#   BENEFICIARY           beneficiary, default: the one from the previous proofs, otherwise the deployer
#   REFUND_DELAY_S        deadline of the "refund" lock (on top of a 60 s margin), default 240
#   WAIT_RELEASE_S        maximum wait for the release, default 900
#   WAIT_REFUND_S         maximum wait for the refund after the deadline, default 900
#   TESTBED_PROTOCOL=1    confirmations through "::confirm::" lines (interactive runner) instead of a terminal prompt
#
# Output: "proofs" section of deployments/testnet.json (the previous one moves to "proofsHistory").
set -euo pipefail
# Receipt wait for cast: 5 min (Sepolia and Lasna sometimes exceed the default 45 s; giving up would let the
# transaction go out unrecorded, and resending it could double-send).
export ETH_TIMEOUT="${ETH_TIMEOUT:-300}"
# No silent stop: any failing command under set -e is reported with its line and exit code.
trap 'rc=$?; printf "Unexpected stop at line %s (code %s): %s\n" "$LINENO" "$rc" "$BASH_COMMAND" >&2' ERR
set +x

cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"
# Keys scoped to the signing call (keystore, never --private-key nor exported), v3 callback fee: scripts/common.sh.
# shellcheck source=scripts/common.sh
source scripts/common.sh

DRY=0
[[ "${1:-}" == "--dry-run" ]] && DRY=1

SECRETS_FILE="${TESTBED_SECRETS_FILE:-${OMNI_ESCROW_ENV_FILE:-$HOME/.config/omni-escrow/testnet.env}}"
: "${SEPOLIA_RPC_URL:=https://ethereum-sepolia-rpc.publicnode.com}"
: "${LASNA_RPC_URL:=https://lasna-rpc.rnk.dev/}"
PROOF_AMOUNT="${PROOF_AMOUNT:-5000000}"
REFUND_DELAY_S="${REFUND_DELAY_S:-240}"
WAIT_RELEASE_S="${WAIT_RELEASE_S:-900}"
WAIT_REFUND_S="${WAIT_REFUND_S:-900}"
SYSTEM_CONTRACT="0x8888888888888888888888888888888888888888"
SEPOLIA_ID=11155111
LASNA_ID=5318007
OUT_FILE="deployments/testnet.json"
# DAOEscrow states (EscrowTypes.sol): 0 Locked, 1 ProofSubmitted, 2 Released, 3 Refunded.
ST_RELEASED=2
ST_REFUNDED=3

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
# EIP-7702 delegated account: a single pending transaction; retry on "in-flight" and "nonce too low".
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
    # the nonce ("nonce too low": cast recomputes the nonce on the next attempt).
    if ! grep -qE 'in-flight|nonce too low' <<<"$msg"; then
      msg=$(echo "$msg" | sed '/^[[:space:]]*$/d')
      echo "cast send failed: ${msg:-no message}" >&2; rm -f "$err"; return 1
    fi
    echo "Previous transaction not yet seen by the node, retrying in 10 s ($i/12)…" >&2
    sleep 10
  done
  echo "$msg" >&2; rm -f "$err"; return 1
}
# The public RPC is load-balanced over several nodes, sometimes one block behind: after each transaction, wait until
# three consecutive reads see its block ($1), so that the next estimate starts from the right state.
sync_block() {
  local want=$(( $1 )) ok=0 i
  for i in $(seq 1 40); do
    if [[ $(cast block-number --rpc-url "$SEPOLIA_RPC_URL") -ge $want ]]; then ok=$(( ok + 1 )); [[ $ok -ge 3 ]] && return 0
    else ok=0; fi
    sleep 2
  done
}
# Output: JSON receipt (stdout). Fails if the receipt status is not 1.
csend() {
  local out
  out=$(csend_raw "$@") || return 1
  [[ "$(echo "$out" | json_get status)" == "0x1" ]] || { echo "$out" >&2; fail "transaction failed (status ≠ 1)."; }
  sync_block "$(echo "$out" | json_get blockNumber)"
  echo "$out"
}
# Hash of the first transaction of a filtered event (topic0 = signature, topic1 = escrow id), from a given block.
log_tx() { # rpc address signature id fromBlock — read-only, retried: an RPC node may see the state before the log
  local topic0 id32 h="" i
  topic0=$(cast keccak "$3")
  id32=$(cast to-uint256 "$4")
  for i in 1 2 3 4 5 6; do
    h=$(cast logs --json --from-block "$5" --address "$2" "$topic0" "$id32" --rpc-url "$1" 2>/dev/null \
      | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const a=JSON.parse(s);console.log(a.length?a[0].transactionHash:"")}catch{console.log("")}})')
    [[ -n "$h" ]] && break
    sleep 10
  done
  echo "$h"
}
escrow_state() { cast call "$ESCROW" "getEscrow(uint256)(address,address,uint256,uint8)" "$1" --rpc-url "$SEPOLIA_RPC_URL" | sed -n 4p | awk '{print $1}'; }

command -v cast >/dev/null && command -v node >/dev/null || fail "cast (Foundry) and node are required."
[[ -f "$OUT_FILE" ]] || fail "$OUT_FILE missing: deploy first (scripts/deploy-testnet.sh)."

# ——— 1. Deployment record ———
step "1. Deployed contracts (record $OUT_FILE)"
dep() { json_get "$1" < "$OUT_FILE"; }
ESCROW=$(dep daoEscrow); VERIFIER=$(dep proofVerifier); REACTIVE=$(dep reactiveContract); USDC=$(dep usdc)
for a in "$ESCROW" "$VERIFIER" "$REACTIVE" "$USDC"; do [[ "$a" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "address missing in $OUT_FILE."; done
echo "DAOEscrow           : $ESCROW"
echo "ProofVerifier       : $VERIFIER"
echo "EscrowReactiveRelay : $REACTIVE (Lasna)"
echo "USDC                : $USDC"

# ——— 2. Accounts ———
step "2. Accounts (DAO who locks; Who approves, designated signer and submitter)"
if [[ $DRY -eq 1 ]]; then
  DEPLOYER=$(dep sepoliaDeployer)
  [[ "$DEPLOYER" =~ ^0x[0-9a-fA-F]{40}$ ]] || DEPLOYER="0x00000000000000000000000000000000DeaDBeef"
  SIGN=()
  echo "Dry run: public account from the record ($DEPLOYER), no key read."
else
  [[ -f "$SECRETS_FILE" ]] || fail "key file missing: $SECRETS_FILE"
  key_load "$SECRETS_FILE" DEPLOYER_PRIVATE_KEY deployer
  DEPLOYER=$(key_addr deployer)
  key_use deployer; SIGN=("${KEY_ARGS[@]}")
fi
BENEFICIARY="${BENEFICIARY:-$(dep proofs.beneficiary)}"
[[ "$BENEFICIARY" =~ ^0x[0-9a-fA-F]{40}$ ]] || BENEFICIARY="$DEPLOYER"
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
  || fail "Who approves and the DAO share an address: give ROLE_APPROVER_KEY its own key (scripts/role-wallets.sh --create)."
echo "DAO          : $DEPLOYER"
echo "Who approves : $APPROVER"
echo "Beneficiary  : $BENEFICIARY"

# ——— 3. Networks, funds, gas ———
step "3. Networks, funds and gas"
[[ "$(cast chain-id --rpc-url "$SEPOLIA_RPC_URL")" == "$SEPOLIA_ID" ]] || fail "SEPOLIA_RPC_URL is not Sepolia."
[[ "$(cast chain-id --rpc-url "$LASNA_RPC_URL")" == "$LASNA_ID" ]] || fail "LASNA_RPC_URL is not Lasna."
for a in "$ESCROW" "$VERIFIER" "$USDC"; do
  [[ "$(cast codesize "$a" --rpc-url "$SEPOLIA_RPC_URL")" -gt 0 ]] || fail "$a has no code on Sepolia."
done
[[ "$(cast codesize "$REACTIVE" --rpc-url "$LASNA_RPC_URL")" -gt 0 ]] || fail "$REACTIVE has no code on Lasna."
NEED=$(( PROOF_AMOUNT * 2 ))
[[ -n "${RESUME_OK_ID:-}" ]] && NEED=0  # resume: the locks are already done
USDC_BAL=$(cast call "$USDC" "balanceOf(address)(uint256)" "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL" | awk '{print $1}')
ALLOW=$(cast call "$USDC" "allowance(address,address)(uint256)" "$DEPLOYER" "$ESCROW" --rpc-url "$SEPOLIA_RPC_URL" | awk '{print $1}')
RESERVE=$(cast call "$SYSTEM_CONTRACT" "reserves(address)(uint256)" "$REACTIVE" --rpc-url "$LASNA_RPC_URL" | awk '{print $1}')
echo "Account USDC       : $USDC_BAL (need $NEED, two locks of $PROOF_AMOUNT)"
echo "Escrow allowance   : $ALLOW"
echo "Reactive reserve   : $(cast from-wei "$RESERVE") lREACT"
gte "$USDC_BAL" "$NEED" || fail "not enough USDC (Circle faucet, Ethereum Sepolia network)."
gte "$RESERVE" 1 || fail "reactive contract reserve is empty: top it up (depositTo on the system contract) before the proof."
# v3 (audit M4): lock() requires msg.value == callbackFee(), read on-chain (0 on a v2 record, whose lock is not payable).
FEE=$(callback_fee "$ESCROW" "$SEPOLIA_RPC_URL" "$OUT_FILE")
echo "Callback fee       : $FEE wei per lock (DAOEscrow.callbackFee())"

# ——— 4. Allowance ———
step "4. Sepolia: approve USDC → DAOEscrow"
if gte "$ALLOW" "$NEED"; then
  echo "Allowance already sufficient: no approve."
else
  confirm "Allow DAOEscrow to pull $NEED USDC units (approve)?"
  if [[ $DRY -eq 1 ]]; then
    cast call "$USDC" "approve(address,uint256)(bool)" "$ESCROW" "$NEED" --from "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL" >/dev/null \
      && echo "approve simulated: OK"
  else
    R=$(csend "$USDC" "approve(address,uint256)" "$ESCROW" "$NEED" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}")
    echo "approve: $(echo "$R" | json_get transactionHash)"
  fi
fi

DEADLINE_OK=$(( $(date +%s) + 3600 ))
DEADLINE_REFUND=$(( $(date +%s) + REFUND_DELAY_S + 60 ))
LOCKED_TOPIC=$(cast keccak "FundsLocked(uint256,address,address,uint256)")
lock_id() { # JSON receipt → escrow id (topic1 of FundsLocked)
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);const l=r.logs.find(x=>x.address.toLowerCase()===process.argv[1].toLowerCase()&&x.topics[0]===process.argv[2]);console.log(l?BigInt(l.topics[1]).toString():"")})' "$ESCROW" "$LOCKED_TOPIC"
}

# ——— 5. Two locks ———
step "5. Sepolia: \"success\" lock (deadline +1 h) and \"refund\" lock (deadline +$(( REFUND_DELAY_S + 60 )) s)"
if [[ $DRY -eq 1 ]]; then
  COUNT=$(cast call "$ESCROW" "escrowCount()(uint256)" --rpc-url "$SEPOLIA_RPC_URL" | awk '{print $1}')
  OK_ID=$(( COUNT + 1 )); REFUND_ID=$(( COUNT + 2 ))
  if gte "$ALLOW" "$PROOF_AMOUNT"; then
    cast call "$ESCROW" "lock(address,uint256,address,uint64)(uint256)" "$BENEFICIARY" "$PROOF_AMOUNT" "$APPROVER" "$DEADLINE_OK" \
      --value "$FEE" --from "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL" >/dev/null && echo "lock simulated: OK (value $FEE wei)"
  else
    echo "lock cannot be simulated before the approve (current allowance $ALLOW): checked in the real run."
  fi
  echo "Planned escrows: #$OK_ID (success), #$REFUND_ID (refund)"
elif [[ -n "${RESUME_OK_ID:-}" ]]; then
  # Resume: both escrows are already locked (RESUME_OK_ID, RESUME_REFUND_ID, RESUME_OK_LOCK_TX,
  # RESUME_REFUND_LOCK_TX); no new lock, resume at the proof.
  OK_ID="$RESUME_OK_ID"; REFUND_ID="${RESUME_REFUND_ID:?RESUME_REFUND_ID required}"
  OK_LOCK_TX="${RESUME_OK_LOCK_TX:?RESUME_OK_LOCK_TX required}"; REFUND_LOCK_TX="${RESUME_REFUND_LOCK_TX:?RESUME_REFUND_LOCK_TX required}"
  REFUND_LOCK_BLOCK=$(( $(cast receipt "$REFUND_LOCK_TX" blockNumber --rpc-url "$SEPOLIA_RPC_URL") ))
  DEADLINE_REFUND=$(cast call "$ESCROW" "getEscrowTerms(uint256)(address,uint64)" "$REFUND_ID" --rpc-url "$SEPOLIA_RPC_URL" | sed -n 2p | awk '{print $1}')
  OK_DEADLINE=$(cast call "$ESCROW" "getEscrowTerms(uint256)(address,uint64)" "$OK_ID" --rpc-url "$SEPOLIA_RPC_URL" | sed -n 2p | awk '{print $1}')
  [[ $(date +%s) -lt $OK_DEADLINE ]] || fail "deadline of escrow #$OK_ID has passed: the proof would be rejected (ProofAfterDeadline)."
  echo "Resume: escrow #$OK_ID (proof due within $(( OK_DEADLINE - $(date +%s) )) s), escrow #$REFUND_ID (CRON refund)"
else
  confirm "Lock $PROOF_AMOUNT USDC units for $BENEFICIARY, deadline +1 h (\"success\" escrow)?"
  FEE=$(callback_fee "$ESCROW" "$SEPOLIA_RPC_URL" "$OUT_FILE")  # re-read before each lock: the owner may change it
  R=$(csend "$ESCROW" "lock(address,uint256,address,uint64)" "$BENEFICIARY" "$PROOF_AMOUNT" "$APPROVER" "$DEADLINE_OK" \
    --value "$FEE" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}")
  OK_ID=$(echo "$R" | lock_id); OK_LOCK_TX=$(echo "$R" | json_get transactionHash)
  [[ -n "$OK_ID" ]] || fail "escrow id not found (no FundsLocked in receipt $OK_LOCK_TX)."
  echo "Escrow #$OK_ID locked: $OK_LOCK_TX"; record successLockTx "$OK_LOCK_TX"
  confirm "Lock $PROOF_AMOUNT USDC units, deadline +$(( REFUND_DELAY_S + 60 )) s, WITHOUT proof (CRON \"refund\" escrow)?"
  DEADLINE_REFUND=$(( $(date +%s) + REFUND_DELAY_S + 60 ))
  FEE=$(callback_fee "$ESCROW" "$SEPOLIA_RPC_URL" "$OUT_FILE")  # re-read before each lock: the owner may change it
  R=$(csend "$ESCROW" "lock(address,uint256,address,uint64)" "$BENEFICIARY" "$PROOF_AMOUNT" "$APPROVER" "$DEADLINE_REFUND" \
    --value "$FEE" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN[@]}")
  REFUND_ID=$(echo "$R" | lock_id); REFUND_LOCK_TX=$(echo "$R" | json_get transactionHash)
  REFUND_LOCK_BLOCK=$(( $(echo "$R" | json_get blockNumber) ))
  [[ -n "$REFUND_ID" ]] || fail "escrow id not found (no FundsLocked in receipt $REFUND_LOCK_TX)."
  echo "Escrow #$REFUND_ID locked: $REFUND_LOCK_TX (deadline in $(( DEADLINE_REFUND - $(date +%s) )) s)"
  record refundLockTx "$REFUND_LOCK_TX"
fi

# ——— 6. Signed proof ———
step "6. Proof: digest → signature → submitProof (escrow #$OK_ID)"
PROOF_HASH=$(cast keccak "proof-run $(date -u +%Y-%m-%dT%H:%M:%SZ) escrow $OK_ID")
# M15: digest recomputed locally and checked against the chain before anything is signed (scripts/common.sh).
DIGEST=$(proof_digest "$VERIFIER" "$OK_ID" "$PROOF_HASH" "$SEPOLIA_RPC_URL" "$SEPOLIA_ID") || fail "digest check failed: nothing signed."
echo "proofHash : $PROOF_HASH"
echo "digest    : $DIGEST"
LASNA_FROM=$(cast block-number --rpc-url "$LASNA_RPC_URL")
# On resume, the Lasna reaction to the first lock may be older: also search recent blocks.
[[ -n "${RESUME_OK_ID:-}" ]] && LASNA_FROM=$(( LASNA_FROM > 20000 ? LASNA_FROM - 20000 : 0 ))
if [[ $DRY -eq 1 ]]; then
  echo "Signature and submitProof: signing requires the key (real run only)."
  step "Dry run complete"
  echo "All reads pass; in a real run: approve (if needed), 2 locks, submitProof, then wait for the loop."
  echo "No transaction sent, no file written."
  exit 0
fi
key_use approver; SIGN_APPROVER=("${KEY_ARGS[@]}")
SIG=$(cast wallet sign --no-hash "$DIGEST" "${SIGN_APPROVER[@]}")
confirm "Submit the proof signed by Who approves for escrow #$OK_ID (submitProof, sent by Who approves)?"
R=$(csend "$VERIFIER" "submitProof(uint256,bytes32,bytes)" "$OK_ID" "$PROOF_HASH" "$SIG" --rpc-url "$SEPOLIA_RPC_URL" "${SIGN_APPROVER[@]}")
SUBMIT_TX=$(echo "$R" | json_get transactionHash); SUBMIT_BLOCK=$(( $(echo "$R" | json_get blockNumber) ))
echo "submitProof: $SUBMIT_TX (block $SUBMIT_BLOCK)"; record originSubmitProofTx "$SUBMIT_TX"

# ——— 7. Reactive loop ———
step "7. Waiting for the release (Lasna → Sepolia callback, ≤ ${WAIT_RELEASE_S} s)"
END=$(( $(date +%s) + WAIT_RELEASE_S ))
ST=""
while [[ $(date +%s) -lt $END ]]; do
  ST=$(escrow_state "$OK_ID")
  [[ "$ST" == "$ST_RELEASED" ]] && break
  echo "escrow #$OK_ID: state $ST, retrying in 15 s…"; sleep 15
done
[[ "$ST" == "$ST_RELEASED" ]] || fail "escrow #$OK_ID not RELEASED yet after ${WAIT_RELEASE_S} s (submitProof is on-chain: $SUBMIT_TX)."
RELEASED_TX=$(log_tx "$SEPOLIA_RPC_URL" "$ESCROW" "FundsReleased(uint256,address,uint256,bytes32)" "$OK_ID" "$SUBMIT_BLOCK")
REACT_RELEASE_TX=$(log_tx "$LASNA_RPC_URL" "$REACTIVE" "ReleaseRequested(uint256,bytes32,uint256,address)" "$OK_ID" "$LASNA_FROM")
echo "RELEASED. Lasna reaction: ${REACT_RELEASE_TX:-not found}; Sepolia callback: ${RELEASED_TX:-not found}"
record reactiveReleaseRequestedTx "$REACT_RELEASE_TX"; record callbackFundsReleasedTx "$RELEASED_TX"

# ——— 8. CRON refund ———
step "8. Waiting for the automatic refund of escrow #$REFUND_ID (deadline + CRON tick, ≤ ${WAIT_REFUND_S} s after the deadline)"
END=$(( DEADLINE_REFUND + WAIT_REFUND_S ))
while [[ $(date +%s) -lt $END ]]; do
  ST=$(escrow_state "$REFUND_ID")
  [[ "$ST" == "$ST_REFUNDED" ]] && break
  LEFT=$(( DEADLINE_REFUND - $(date +%s) ))
  if [[ $LEFT -gt 0 ]]; then echo "escrow #$REFUND_ID: state $ST, deadline in $LEFT s…"; else echo "escrow #$REFUND_ID: state $ST, waiting for the CRON tick…"; fi
  sleep 20
done
[[ "$ST" == "$ST_REFUNDED" ]] || fail "escrow #$REFUND_ID not REFUNDED yet: check the reactive contract's lREACT reserve."
REFUNDED_TX=$(log_tx "$SEPOLIA_RPC_URL" "$ESCROW" "FundsRefunded(uint256,address,uint256)" "$REFUND_ID" "$REFUND_LOCK_BLOCK")
REACT_REFUND_TX=$(log_tx "$LASNA_RPC_URL" "$REACTIVE" "RefundRequested(uint256,uint8)" "$REFUND_ID" "$LASNA_FROM")
echo "REFUNDED. Lasna reaction: ${REACT_REFUND_TX:-not found}; Sepolia callback: ${REFUNDED_TX:-not found}"
record reactiveRefundRequestedTx "$REACT_REFUND_TX"; record callbackFundsRefundedTx "$REFUNDED_TX"

# ——— 9. Public record ———
step "9. Record"
node -e '
  const fs = require("fs");
  const [out, date, ben, okId, amount, ph, okLock, submit, react, released, refId, refLock, reactRef, refunded] = process.argv.slice(1);
  const j = JSON.parse(fs.readFileSync(out, "utf8"));
  if (j.proofs) j.proofsHistory = [...(j.proofsHistory || []), j.proofs];
  const usdc = (x) => (Number(x) / 1e6).toString();
  j.proofs = {
    date, beneficiary: ben,
    success: { escrowId: Number(okId), amountUsdc: usdc(amount), proofHash: ph, lockTx: okLock,
      originSubmitProofTx: submit, reactiveReleaseRequestedTx: react, callbackFundsReleasedTx: released },
    cronRefund: { escrowId: Number(refId), amountUsdc: usdc(amount), lockTx: refLock,
      reactiveRefundRequestedTx: reactRef, callbackFundsRefundedTx: refunded },
  };
  fs.writeFileSync(out, JSON.stringify(j, null, 2) + "\n");' \
  "$OUT_FILE" "$(date -u +%Y-%m-%d)" "$BENEFICIARY" "$OK_ID" "$PROOF_AMOUNT" "$PROOF_HASH" "$OK_LOCK_TX" "$SUBMIT_TX" \
  "$REACT_RELEASE_TX" "$RELEASED_TX" "$REFUND_ID" "$REFUND_LOCK_TX" "$REACT_REFUND_TX" "$REFUNDED_TX"
echo "Written: $OUT_FILE (proofs section; public hashes only)"
# The cockpit reads S1 and S2 from the scenario map: it follows the new proof, otherwise the links stay on the
# previous run (proofsHistory).
if [[ "$OUT_FILE" == "deployments/testnet.json" && -f config/live-scenarios.json ]]; then
  node -e '
    const fs = require("fs");
    const [map, okId, refId] = process.argv.slice(1);
    const m = JSON.parse(fs.readFileSync(map, "utf8"));
    m.S1 = Number(okId); m.S2 = Number(refId);
    fs.writeFileSync(map, JSON.stringify(m, null, 2) + "\n");' config/live-scenarios.json "$OK_ID" "$REFUND_ID"
  echo "Written: config/live-scenarios.json (S1 → $OK_ID, S2 → $REFUND_ID)"
fi
echo
echo "Explorers:"
echo "  https://sepolia.etherscan.io/tx/$SUBMIT_TX"
[[ -n "$REACT_RELEASE_TX" ]] && echo "  https://lasna.reactscan.net/tx/$REACT_RELEASE_TX"
[[ -n "$RELEASED_TX" ]] && echo "  https://sepolia.etherscan.io/tx/$RELEASED_TX"
[[ -n "$REFUNDED_TX" ]] && echo "  https://sepolia.etherscan.io/tx/$REFUNDED_TX"
echo
echo "Proofs recorded. Remaining manual step: the demo video URL (checklist key demo_video)."
