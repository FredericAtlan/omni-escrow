// Network fee of a lock in v3 (DAOEscrow.callbackFee(), sent as the value of each lock): it pays the Reactive callback of
// the escrow. Shown before the wallet asks for it, so the amount in the wallet matches the screen. Pure module (node --test).
import { t } from '../copy/en.js';

const WEI_PER_ETH = 10n ** 18n;

/** Wei as Sepolia ETH, without trailing zeros (500000000000000n → '0.0005'). */
export function formatEth(wei) {
  if (typeof wei !== 'bigint' || wei < 0n) return null;
  const whole = wei / WEI_PER_ETH;
  const frac = (wei % WEI_PER_ETH).toString().padStart(18, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Sentence of the fee for `locks` locks, or null when there is no fee (v2: lock not payable) or it is unknown yet.
 * @param {bigint|null} feeWei callbackFee() read on the escrow
 * @param {{ locks?: number }} o
 */
export function lockFeeNote(feeWei, { locks = 1 } = {}) {
  if (typeof feeWei !== 'bigint' || feeWei <= 0n || !Number.isSafeInteger(locks) || locks < 1) return null;
  const fee = formatEth(feeWei);
  return locks === 1
    ? t('lockFee.one', { fee })
    : t('lockFee.many', { n: locks, fee, total: formatEth(feeWei * BigInt(locks)) });
}
