// Funds of a signed plan (contract §4.2, pass 1 block 2): what each wallet must hold before the lock, and whether the
// balances read from the connected wallet cover it. Pure logic: no React, no window, no network, importable by node --test.
// Amounts are bigint base units (USDC) or wei (ETH). Copy: copy/signed/funds.js (prefix signed.funds.).
import { ladderEscrows } from './signed-plan-ladder.js';
import { encodeAddress } from './wallet.js';

/** Gas allowance of one transaction, in wei: 0.0001 ETH, a wide margin on Sepolia. */
export const GAS_PER_TX_WEI = 100_000_000_000_000n;

const ROLE_ORDER = Object.freeze(['homeowner', 'trade', 'approver']);
const ETH_STEP_WEI = 10n ** 14n;
const ETH_STEPS_PER_UNIT = 10_000n;
const BALANCE_OF_SELECTOR = '0x70a08231';

/**
 * What each wallet needs (bigint). The Homeowner pays the whole plan in USDC and the gas of its authorisation and of
 * one lock per escrow (plus the callback fee of each escrow); the Trade only receives; Who approves pays the gas of one
 * approval per escrow.
 * @param {object} plan SignedPlan (contract §4.1)
 * @param {{ decimals: number, callbackFeeWei: bigint|number|string }} opts
 * @returns {{ escrows: number, homeowner: {usdc: bigint, eth: bigint}, trade: {usdc: bigint, eth: bigint}, approver: {usdc: bigint, eth: bigint} }}
 */
export function fundsNeeds(plan, { decimals, callbackFeeWei }) {
  const escrows = ladderEscrows(plan, decimals);
  const count = BigInt(escrows.length);
  const total = escrows.reduce((sum, e) => sum + e.amountBaseUnits, 0n);
  const fee = BigInt(callbackFeeWei);
  return Object.freeze({
    escrows: escrows.length,
    homeowner: Object.freeze({ usdc: total, eth: fee * count + GAS_PER_TX_WEI * (1n + count) }),
    trade: Object.freeze({ usdc: 0n, eth: 0n }),
    approver: Object.freeze({ usdc: 0n, eth: GAS_PER_TX_WEI * count }),
  });
}

/**
 * Whether each wallet holds what it needs. balances = { homeowner: { usdc, eth }, trade, approver }, each value a bigint
 * or null (unknown). Row state: 'none' (nothing to provide), 'missing' (a known shortfall), 'unknown' (a needed balance
 * is null, and no known shortfall), 'ok'. anyUnknown is true when a needed balance is null, whatever the other rows say.
 * @returns {{ rows: object[], allOk: boolean, anyUnknown: boolean }} frozen
 */
export function fundsReport(needs, balances, plan) {
  let anyUnknown = false;
  const rows = ROLE_ORDER.map((role, index) => {
    const need = needs[role];
    const have = balances?.[role] ?? {};
    const haveUsdc = have.usdc ?? null;
    const haveEth = have.eth ?? null;
    const missingUsdc = haveUsdc === null ? null : (need.usdc > haveUsdc ? need.usdc - haveUsdc : 0n);
    const missingEth = haveEth === null ? null : (need.eth > haveEth ? need.eth - haveEth : 0n);
    const unknownHere = (need.usdc > 0n && haveUsdc === null) || (need.eth > 0n && haveEth === null);
    if (unknownHere) anyUnknown = true;
    const shortfall = (missingUsdc ?? 0n) > 0n || (missingEth ?? 0n) > 0n;
    let state = 'ok';
    if (need.usdc === 0n && need.eth === 0n) state = 'none';
    else if (shortfall) state = 'missing';
    else if (unknownHere) state = 'unknown';
    return Object.freeze({
      role,
      n: index + 1,
      address: plan[role],
      needUsdc: need.usdc,
      needEth: need.eth,
      haveUsdc,
      haveEth,
      missingUsdc,
      missingEth,
      state,
    });
  });
  const allOk = rows.every((r) => r.state === 'ok' || r.state === 'none');
  return Object.freeze({ rows: Object.freeze(rows), allOk, anyUnknown });
}

/**
 * Ether amount in wei as a decimal text with at most 4 decimals, rounded half up, without useless zeros ('0.0035',
 * '1', '0'). Integer arithmetic only.
 */
export function formatEth(wei) {
  const n = BigInt(wei);
  const scaled = (n + ETH_STEP_WEI / 2n) / ETH_STEP_WEI;
  const whole = scaled / ETH_STEPS_PER_UNIT;
  const frac = (scaled % ETH_STEPS_PER_UNIT).toString().padStart(4, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** Calldata of balanceOf(address) on an ERC-20 token: the selector, then the address on 32 bytes. */
export function balanceOfData(address) {
  return `${BALANCE_OF_SELECTOR}${encodeAddress(address)}`;
}
