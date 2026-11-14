#!/usr/bin/env bash
# Read-only health check of the reactive loop during judging (RUNBOOK, "During judging").
#
# No key, no transaction: only cast calls and one public GraphQL query. Can run daily
# (by hand or as a scheduled task); the exit code is 1 if an alert is raised.
#
#   scripts/watch-reactive.sh          human-readable report
#   scripts/watch-reactive.sh --json   same report as JSON (a single line on standard output)
#   scripts/watch-reactive.sh --strict "worst case" threshold: CRON assumed active until WATCH_UNTIL
#
# Reads:
#   - reserves(address) and debts(address) of the reactive contract on the Lasna system contract;
#   - openCount() and cronActive() of EscrowReactiveRelay;
#   - for each open escrow (openAt): entryOf → deadline, refund and release attempts;
#   - the subgraph (queryUrl in deployments/testnet.json): _meta.hasIndexingErrors, indexed block,
#     x-ratelimit-remaining header (Studio quota: 3,000 queries per day).
#
# Alerts: reserve below 5 lREACT or below (days left × 9.6 lREACT); non-zero debt; open escrow that reached
# MAX_ATTEMPTS without outcome ("stuck" escrow); CRON active with no open escrow, or the opposite; indexing error;
# subgraph more than 300 blocks behind Sepolia; Studio quota below 300 queries.
# "Days left": the CRON only consumes while subscribed (at least one open escrow). By default, the horizon is
# therefore the end of the last open escrow (deadline + 1 h for the 3 requests spaced 1,000 blocks apart), or
# WATCH_UNTIL if an escrow is stuck (MAX_ATTEMPTS reached); with no open escrow, only the floor counts. --strict
# always uses WATCH_UNTIL (the CRON runs non-stop). Both needs are printed.
#
# Variables (all optional):
#   SEPOLIA_RPC_URL   default https://ethereum-sepolia-rpc.publicnode.com
#   LASNA_RPC_URL     default https://lasna-rpc.rnk.dev/
#   WATCH_UNTIL       end of the period to cover (ISO 8601), default 2026-12-05T23:59:59Z (end of the buildathon)
#   BURN_PER_DAY      CRON consumption in lREACT per day, default 9.6 (Cron100, measured on 13/11)
#   MIN_RESERVE       absolute floor in lREACT, default 5
set -euo pipefail
# No silent stop: any failing command under set -e is reported with its line and exit code.
trap 'rc=$?; printf "Unexpected stop at line %s (code %s): %s\n" "$LINENO" "$rc" "$BASH_COMMAND" >&2' ERR
set +x

cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"

JSON=0
STRICT=0
for arg in "$@"; do
  case "$arg" in
    --json) JSON=1 ;;
    --strict) STRICT=1 ;;
    -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit 0 ;;
    *) printf 'Unknown argument: %s (expected: --json, --strict)\n' "$arg" >&2; exit 2 ;;
  esac
done

: "${SEPOLIA_RPC_URL:=https://ethereum-sepolia-rpc.publicnode.com}"
: "${LASNA_RPC_URL:=https://lasna-rpc.rnk.dev/}"
WATCH_UNTIL="${WATCH_UNTIL:-2026-12-05T23:59:59Z}"
BURN_PER_DAY="${BURN_PER_DAY:-9.6}"
MIN_RESERVE="${MIN_RESERVE:-5}"
SYSTEM_CONTRACT="0x8888888888888888888888888888888888888888"
OUT_FILE="deployments/testnet.json"
MAX_LAG_BLOCKS=300
MIN_QUOTA=300

fail() { printf 'Stopped: %s\n' "$*" >&2; exit 2; }
say() { [[ $JSON -eq 1 ]] || printf '%s\n' "$*"; }
json_get() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const v=process.argv[1].split(".").reduce((o,k)=>o==null?o:o[k],j);console.log(v==null?"":String(v))})' "$1"; }
num() { awk '{print $1}'; } # "19193977600000000000 [1.919e19]" → 19193977600000000000

command -v cast >/dev/null && command -v node >/dev/null && command -v curl >/dev/null || fail "cast (Foundry), node and curl are required."
[[ -f "$OUT_FILE" ]] || fail "$OUT_FILE missing."
dep() { json_get "$1" < "$OUT_FILE"; }
REACTIVE=$(dep reactiveContract)
QUERY_URL=$(dep subgraph.queryUrl)
[[ "$REACTIVE" =~ ^0x[0-9a-fA-F]{40}$ ]] || fail "reactiveContract missing in $OUT_FILE."

ALERTS=()
alert() { ALERTS+=("$1"); }

# ——— Lasna: reserve, debt, relay registry ———
RESERVE_WEI=$(cast call "$SYSTEM_CONTRACT" "reserves(address)(uint256)" "$REACTIVE" --rpc-url "$LASNA_RPC_URL" | num)
DEBT_WEI=$(cast call "$SYSTEM_CONTRACT" "debts(address)(uint256)" "$REACTIVE" --rpc-url "$LASNA_RPC_URL" | num)
OPEN=$(cast call "$REACTIVE" "openCount()(uint256)" --rpc-url "$LASNA_RPC_URL" | num)
CRON=$(cast call "$REACTIVE" "cronActive()(bool)" --rpc-url "$LASNA_RPC_URL" | num)
MAX_ATTEMPTS=$(cast call "$REACTIVE" "MAX_ATTEMPTS()(uint8)" --rpc-url "$LASNA_RPC_URL" 2>/dev/null | num || true)
[[ -n "$MAX_ATTEMPTS" ]] || MAX_ATTEMPTS=3
NOW=$(date +%s)

[[ "$DEBT_WEI" == "0" ]] || alert "reactive contract debt: $(cast from-wei "$DEBT_WEI") lREACT (the contract is blocked until it is covered)"
if [[ "$OPEN" -gt 0 && "$CRON" != "true" ]]; then
  alert "$OPEN open escrow(s) but CRON inactive: call syncCron() on the relay (RUNBOOK, CRON section)"
elif [[ "$OPEN" -eq 0 && "$CRON" == "true" ]]; then
  alert "CRON active with no open escrow: it will be switched off at the next tick, otherwise call syncCron()"
fi

# ——— Open escrows: attempts (entryOf view) ———
ESCROWS_JSON="[]"
ENTRY_VIEW=1
for ((i = 0; i < OPEN; i++)); do
  id=$(cast call "$REACTIVE" "openAt(uint256)(uint256)" "$i" --rpc-url "$LASNA_RPC_URL" | num)
  if ! raw=$(cast call "$REACTIVE" "entryOf(uint256)(uint64,bool,bool,uint8,uint8,uint64)" "$id" --rpc-url "$LASNA_RPC_URL" 2>/dev/null); then
    ENTRY_VIEW=0
    ESCROWS_JSON=$(node -e 'const a=JSON.parse(process.argv[1]);a.push({escrowId:Number(process.argv[2])});console.log(JSON.stringify(a))' "$ESCROWS_JSON" "$id")
    continue
  fi
  read -r deadline verified terminal refundAttempts releaseAttempts lastRequestBlock < <(echo "$raw" | awk '{print $1}' | paste -sd' ' -)
  ESCROWS_JSON=$(node -e '
    const [a, id, dl, v, t, ra, la, lb] = process.argv.slice(1);
    const arr = JSON.parse(a);
    arr.push({ escrowId: Number(id), deadline: Number(dl), deadlinePassed: Number(dl) < Date.now() / 1000,
      verified: v === "true", terminal: t === "true", refundAttempts: Number(ra), releaseAttempts: Number(la),
      lastRequestBlock: Number(lb) });
    console.log(JSON.stringify(arr));' \
    "$ESCROWS_JSON" "$id" "$deadline" "$verified" "$terminal" "$refundAttempts" "$releaseAttempts" "$lastRequestBlock")
  if [[ "$verified" != "true" && "$refundAttempts" -ge "$MAX_ATTEMPTS" ]]; then
    alert "escrow #$id stuck: $refundAttempts refund requests without callback; the DAO must call refund($id) on DAOEscrow (RUNBOOK, \"During judging\")"
  elif [[ "$verified" == "true" && "$releaseAttempts" -ge "$MAX_ATTEMPTS" ]]; then
    alert "escrow #$id stuck: $releaseAttempts release requests without callback; safety net recordVerification then claimFallback (RUNBOOK, fallback section)"
  fi
done

# ——— Reserve threshold ———
# Realistic horizon: deadline of the last open escrow (or now if it has passed) + 1 h; WATCH_UNTIL if one
# is stuck (MAX_ATTEMPTS reached) or unreadable.
read -r RESERVE DEBT DAYS_LEFT NEEDED DAYS_WORST NEEDED_WORST < <(node -e '
  const [rw, dw, until, burn, min, now, esc, strict, maxA] = process.argv.slice(1);
  const untilS = Date.parse(until) / 1000, nowS = Number(now), M = Number(maxA);
  const open = JSON.parse(esc);
  let end = nowS;
  for (const e of open) {
    const stuck = e.deadline === undefined || (e.verified ? e.releaseAttempts >= M : e.refundAttempts >= M);
    if (stuck) { end = untilS; break; }
    end = Math.max(end, Math.min(untilS, Math.max(e.deadline, nowS) + 3600));
  }
  if (strict === "1") end = untilS;
  const days = Math.max(0, (end - nowS) / 86400), worst = Math.max(0, (untilS - nowS) / 86400);
  const need = (d) => Math.max(Number(min), d * Number(burn)).toFixed(1);
  const lr = (w) => (Number(BigInt(w) / 10n ** 12n) / 1e6).toFixed(3);
  console.log(lr(rw), lr(dw), days.toFixed(2), need(days), worst.toFixed(1), need(worst));' \
  "$RESERVE_WEI" "$DEBT_WEI" "$WATCH_UNTIL" "$BURN_PER_DAY" "$MIN_RESERVE" "$NOW" "$ESCROWS_JSON" "$STRICT" "$MAX_ATTEMPTS")

if node -e 'process.exit(Number(process.argv[1]) < Number(process.argv[2]) ? 0 : 1)' "$RESERVE" "$MIN_RESERVE"; then
  alert "reserve $RESERVE lREACT below the $MIN_RESERVE lREACT floor: top up (scripts/reactive-topup.sh)"
elif node -e 'process.exit(Number(process.argv[1]) < Number(process.argv[2]) ? 0 : 1)' "$RESERVE" "$NEEDED"; then
  alert "reserve $RESERVE lREACT below $NEEDED lREACT ($DAYS_LEFT d of CRON × $BURN_PER_DAY): top up (scripts/reactive-topup.sh)"
fi

# ——— Subgraph: _meta and Studio quota ———
SG_ERRORS=""; SG_BLOCK=""; SG_QUOTA=""; SG_LAG=""
SEPOLIA_HEAD=$(cast block-number --rpc-url "$SEPOLIA_RPC_URL" | num)
if [[ -n "$QUERY_URL" ]]; then
  HDR=$(mktemp); BODY=$(mktemp)
  if curl -sS --max-time 30 -D "$HDR" -o "$BODY" -H 'content-type: application/json' \
       --data '{"query":"{ _meta { hasIndexingErrors block { number } } }"}' "$QUERY_URL"; then
    SG_QUOTA=$(tr -d '\r' < "$HDR" | awk -F': ' 'tolower($1)=="x-ratelimit-remaining"{print $2}' | tail -1)
    SG_ERRORS=$(json_get data._meta.hasIndexingErrors < "$BODY" 2>/dev/null || true)
    SG_BLOCK=$(json_get data._meta.block.number < "$BODY" 2>/dev/null || true)
  fi
  rm -f "$HDR" "$BODY"
  if [[ -z "$SG_BLOCK" ]]; then
    alert "subgraph unreadable ($QUERY_URL): archived version, quota exhausted or Studio unavailable"
  else
    SG_LAG=$(( SEPOLIA_HEAD - SG_BLOCK ))
    [[ "$SG_ERRORS" == "false" ]] || alert "subgraph: hasIndexingErrors = $SG_ERRORS"
    [[ "$SG_LAG" -le "$MAX_LAG_BLOCKS" ]] || alert "subgraph $SG_LAG blocks behind Sepolia"
  fi
  if [[ -n "$SG_QUOTA" && "$SG_QUOTA" -lt "$MIN_QUOTA" ]]; then
    alert "Studio quota almost exhausted: $SG_QUOTA queries left today"
  fi
else
  alert "subgraph.queryUrl missing from $OUT_FILE"
fi

# ——— Output ———
if [[ $JSON -eq 1 ]]; then
  ALERTS_JSON=$(node -e 'console.log(JSON.stringify(process.argv.slice(1)))' ${ALERTS[@]+"${ALERTS[@]}"})
  node -e '
    const [t, rc, res, debt, days, need, worstDays, worstNeed, strict, burn, open, cron, maxA, view, esc, url, err, blk, head, lag, quota, alerts] = process.argv.slice(1);
    const n = (v) => (v === "" ? null : Number(v));
    console.log(JSON.stringify({
      checkedAt: new Date(Number(t) * 1000).toISOString(),
      reactiveContract: rc,
      reserveLreact: Number(res), debtLreact: Number(debt),
      cronDaysLeft: Number(days), neededLreact: Number(need), burnPerDay: Number(burn), strict: strict === "1",
      worstCase: { daysLeft: Number(worstDays), neededLreact: Number(worstNeed) },
      openCount: Number(open), cronActive: cron === "true", maxAttempts: Number(maxA),
      entryOfView: view === "1", openEscrows: JSON.parse(esc),
      subgraph: { queryUrl: url, hasIndexingErrors: err === "" ? null : err === "true", block: n(blk),
        sepoliaHead: n(head), lagBlocks: n(lag), rateLimitRemaining: n(quota) },
      alerts: JSON.parse(alerts), ok: JSON.parse(alerts).length === 0,
    }));' \
    "$NOW" "$REACTIVE" "$RESERVE" "$DEBT" "$DAYS_LEFT" "$NEEDED" "$DAYS_WORST" "$NEEDED_WORST" "$STRICT" "$BURN_PER_DAY" "$OPEN" "$CRON" "$MAX_ATTEMPTS" \
    "$ENTRY_VIEW" "$ESCROWS_JSON" "$QUERY_URL" "$SG_ERRORS" "$SG_BLOCK" "$SEPOLIA_HEAD" "$SG_LAG" "$SG_QUOTA" "$ALERTS_JSON"
else
  say "== Reactive watch — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  say "Reactive contract (Lasna): $REACTIVE"
  say "Reserve: $RESERVE lREACT · debt: $DEBT lREACT"
  say "Need: $NEEDED lREACT ($DAYS_LEFT d of CRON × $BURN_PER_DAY, floor $MIN_RESERVE)$([[ $STRICT -eq 1 ]] && echo ' [--strict]') · worst case until $WATCH_UNTIL: $NEEDED_WORST lREACT ($DAYS_WORST d)"
  say "Relay: openCount = $OPEN · cronActive = $CRON · MAX_ATTEMPTS = $MAX_ATTEMPTS"
  if [[ "$OPEN" -gt 0 ]]; then
    node -e '
      for (const e of JSON.parse(process.argv[1])) {
        if (e.deadline === undefined) { console.log(`  escrow #${e.escrowId}: entryOf view unavailable`); continue; }
        const d = new Date(e.deadline * 1000).toISOString().replace(".000", "");
        console.log(`  escrow #${e.escrowId}: deadline ${d}${e.deadlinePassed ? " (passed)" : ""} · verified ${e.verified ? "yes" : "no"} · refund attempts ${e.refundAttempts}/${process.argv[2]} · release ${e.releaseAttempts}/${process.argv[2]}`);
      }' "$ESCROWS_JSON" "$MAX_ATTEMPTS"
  fi
  say "Subgraph: hasIndexingErrors = ${SG_ERRORS:-?} · block ${SG_BLOCK:-?} (Sepolia head $SEPOLIA_HEAD, lag ${SG_LAG:-?}) · x-ratelimit-remaining = ${SG_QUOTA:-?}"
  if [[ ${#ALERTS[@]} -eq 0 ]]; then
    say "OK: no alert."
  else
    for a in "${ALERTS[@]}"; do say "ALERT: $a"; done
  fi
fi
[[ ${#ALERTS[@]} -eq 0 ]] || exit 1
