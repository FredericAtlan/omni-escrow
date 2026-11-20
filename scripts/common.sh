# shellcheck shell=bash
# Helpers shared by the phase-2 scripts (sourced, never run). Bash 3.2 compatible (macOS /bin/bash).
#
# ——— Signing keys scoped to the call that signs (audit B13) ———
# Before: `set -a; source <key file>` exported every key to every subprocess, and `--private-key "$KEY"` put it in
# the arguments of cast / forge, where `ps` shows it. Now a key is read from the key file in a subshell, handed through
# a pipe (printf is a builtin: no process carries it in its arguments) to scripts/keys/keystore.mjs, which writes a
# throwaway encrypted keystore in a private temporary folder (mode 700, deleted on exit, INT and TERM). cast and forge
# then sign with `--keystore <file> --password-file <file>`: neither the key nor the password is ever on a command line,
# in an exported variable, in a trace (`set -x`) or on the terminal.
#
#   key_load FILE NAME ALIAS   keystore for the variable NAME of FILE, under ALIAS (e.g. deployer); stops if empty
#   key_addr ALIAS             public address of ALIAS (EIP-55)
#   key_use ALIAS              sets the array KEY_ARGS=(--keystore … --password-file …) for cast send / wallet sign
#   key_forge ALIAS            sets KEY_ARGS=(--keystore … --password-file … --sender <address>) for forge script
#   key_defined FILE NAME      0 when FILE defines a non-empty NAME (the value never reaches this shell)
#   key_new ALIAS              throwaway key (cast wallet new) straight into a keystore: never printed nor kept
#
# ——— v3 contracts ———
#   callback_fee ESCROW RPC [RECORD]   wei that lock() requires (DAOEscrow.callbackFee(), read on-chain, audit M4).
#                                      A record marked "version": "v2" (lock not payable) gives 0; otherwise an
#                                      unreadable fee stops the script.
#   check_stream_open DEPOSIT RATE CAP stops when a stream would open with rate 0 and deposit < cap (ZeroRate).
#   check_faucet ADDRESS RPC CHAIN_ID  stops unless the Reactive faucet of config/reactive-lasna.json has code on the
#                                      expected chain (audit B16).

KEYS_DIR=""
KEYS_HELPER="scripts/keys/keystore.mjs"
KEY_ARGS=()

_common_stop() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

keys_cleanup() {
  if [[ -n "$KEYS_DIR" && -d "$KEYS_DIR" ]]; then rm -rf "$KEYS_DIR"; fi
  KEYS_DIR=""
}

keys_init() {
  [[ -n "$KEYS_DIR" ]] && return 0
  [[ -f "$KEYS_HELPER" ]] || _common_stop "$KEYS_HELPER missing (run from the repository root)."
  local base="${TMPDIR:-/tmp}"
  KEYS_DIR=$(umask 077; mktemp -d "${base%/}/omni-keys.XXXXXX") || _common_stop "no private temporary folder for the keystores."
  case "$KEYS_DIR" in *[[:space:]]*) rm -rf "$KEYS_DIR"; KEYS_DIR=""; _common_stop "TMPDIR contains a space: set TMPDIR to a plain path." ;; esac
  chmod 700 "$KEYS_DIR"
  trap 'keys_cleanup' EXIT
  trap 'keys_cleanup; exit 130' INT TERM
}

# FILE NAME → the value on standard output, ONLY ever piped (never captured in this shell). The file is read in a
# subshell: nothing it defines is exported nor kept here, and tracing is off inside.
_key_value() {
  ( set +x; . "$1" >/dev/null 2>&1 </dev/null; printf '%s' "${!2-}" )
}

key_defined() {
  [[ -f "$1" ]] || return 1
  _key_value "$1" "$2" | grep -q .
}

key_load() { # FILE NAME ALIAS
  local file=$1 name=$2 alias=$3 addr
  [[ -f "$file" ]] || _common_stop "key file missing ($name)."
  [[ "$alias" =~ ^[a-z0-9_]+$ ]] || _common_stop "invalid key alias: $alias"
  keys_init
  addr=$(_key_value "$file" "$name" | node "$KEYS_HELPER" "$KEYS_DIR/$alias.json" "$KEYS_DIR/password" "$name") \
    || _common_stop "$name could not be loaded (its value is never printed)."
  [[ "$addr" =~ ^0x[0-9a-fA-F]{40}$ ]] || _common_stop "$name: no address derived."
  printf '%s\n' "$addr" > "$KEYS_DIR/$alias.addr"
}

key_new() { # ALIAS
  local alias=$1 addr
  [[ "$alias" =~ ^[a-z0-9_]+$ ]] || _common_stop "invalid key alias: $alias"
  keys_init
  addr=$(cast wallet new --json \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let j=JSON.parse(s);if(j&&j.data)j=j.data;process.stdout.write(String((Array.isArray(j)?j[0]:j).private_key||""))})' \
    | node "$KEYS_HELPER" "$KEYS_DIR/$alias.json" "$KEYS_DIR/password" "$alias") || _common_stop "throwaway key $alias not created."
  printf '%s\n' "$addr" > "$KEYS_DIR/$alias.addr"
}

key_addr() {
  [[ -n "$KEYS_DIR" && -f "$KEYS_DIR/$1.addr" ]] || _common_stop "key $1 not loaded."
  cat "$KEYS_DIR/$1.addr"
}

key_use() {
  [[ -n "$KEYS_DIR" && -f "$KEYS_DIR/$1.json" ]] || _common_stop "key $1 not loaded."
  KEY_ARGS=(--keystore "$KEYS_DIR/$1.json" --password-file "$KEYS_DIR/password")
}

key_forge() {
  key_use "$1"
  KEY_ARGS+=(--sender "$(key_addr "$1")")
}

callback_fee() { # escrow rpc [record] → wei
  local fee version
  fee=$(cast call "$1" "callbackFee()(uint256)" --rpc-url "$2" 2>/dev/null | awk '{print $1}') || fee=""
  if [[ "$fee" =~ ^[0-9]+$ ]]; then printf '%s\n' "$fee"; return 0; fi
  version=""
  if [[ -n "${3:-}" && -f "$3" ]]; then
    version=$(node -e 'try{const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(j.version||"")}catch{console.log("")}' "$3")
  fi
  if [[ "$version" == "v2" ]]; then printf '0\n'; return 0; fi
  _common_stop "callbackFee() unreadable on $1: a v3 lock() must send exactly that value (record version: ${version:-none})."
}

# Audit M15: the EIP-712 digest a proof signs is computed LOCALLY (domain OmniEscrowProofVerifier v1, chain id expected
# by the script, verifier address of the record; type Milestone(uint256 escrowId,bytes32 proofHash), as
# scripts/paid-on-merge/proof.mjs), then compared with ProofVerifier.digest() read on-chain. A different value (wrong
# chain, wrong verifier, or an RPC returning another hash to sign) stops before any signature: `cast wallet sign
# --no-hash` would sign whatever 32 bytes it is given. Prints the local digest. Callers add `|| fail`: a command
# substitution does not inherit `set -e`.
proof_digest() { # verifier escrowId proofHash rpc chainId → digest (bytes32)
  local local_digest onchain
  local_digest=$(node --input-type=module -e '
    const [root, chainId, verifyingContract, escrowId, proofHash] = process.argv.slice(1);
    const { buildDigest } = await import(root + "/scripts/paid-on-merge/proof.mjs");
    console.log(buildDigest({ chainId, verifyingContract, escrowId, proofHash }));' "$PWD" "$5" "$1" "$2" "$3") \
    || _common_stop "local EIP-712 digest not computed for escrow #$2 (nothing signed)."
  onchain=$(cast call "$1" "digest(uint256,bytes32)(bytes32)" "$2" "$3" --rpc-url "$4") \
    || _common_stop "ProofVerifier.digest unreadable for escrow #$2 (nothing signed)."
  [[ "$(printf '%s' "$onchain" | tr '[:upper:]' '[:lower:]')" == "$(printf '%s' "$local_digest" | tr '[:upper:]' '[:lower:]')" ]] \
    || _common_stop "on-chain digest of escrow #$2 differs from the local EIP-712 digest (chain $5, verifier $1): nothing signed."
  printf '%s\n' "$local_digest"
}

check_stream_open() { # deposit rate cap
  node -e 'const [d,r,c]=process.argv.slice(1).map(BigInt);process.exit(r===0n&&d!==c?1:0)' "$1" "$2" "$3" \
    || _common_stop "stream with rate 0 must have deposit == cap (deposit $1, cap $3): StreamEscrow.open would revert ZeroRate."
}

check_faucet() { # address rpc chain-id
  [[ "$1" =~ ^0x[0-9a-fA-F]{40}$ ]] || _common_stop "Reactive faucet address missing in config/reactive-lasna.json (faucet.address)."
  [[ "$(cast chain-id --rpc-url "$2")" == "$3" ]] || _common_stop "the faucet RPC is not chain $3 (faucet.chainId)."
  [[ "$(cast codesize "$1" --rpc-url "$2")" -gt 0 ]] || _common_stop "the Reactive faucet $1 has no code on chain $3: nothing sent."
}

# Public value of config/reactive-lasna.json (dotted path), e.g. lasna_config faucet.address
lasna_config() {
  node -e 'const j=require(require("path").resolve("config/reactive-lasna.json"));const v=process.argv[1].split(".").reduce((o,k)=>o==null?o:o[k],j);console.log(v==null?"":String(v))' "$1"
}
