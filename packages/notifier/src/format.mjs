// Amount formatting and explorer link. Pure module, no hard-coded URL:
// the explorer base is injected (EXPLORER_BASE_URL on the notifier side, explorers.js on the cockpit side).

/**
 * Integer amount (token base units) → decimal string, without thousands separators,
 * trailing zeros removed. formatAmount('50000000000', 6) === '50000'.
 */
export function formatAmount(raw, decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) {
    throw new TypeError(`invalid decimals: ${decimals}`);
  }
  let value;
  try {
    value = BigInt(typeof raw === 'bigint' ? raw : String(raw ?? '').trim());
  } catch {
    throw new TypeError(`invalid amount: ${raw}`);
  }
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const unit = 10n ** BigInt(decimals);
  const whole = abs / unit;
  const fraction = decimals === 0 ? '' : (abs % unit).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Amount displayed with its symbol: '50000 USDC'. */
export function formatTokenAmount(raw, decimals, symbol) {
  const amount = formatAmount(raw, decimals);
  return symbol ? `${amount} ${symbol}` : amount;
}

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/** `${base}/tx/${txHash}`, or null if the base is missing or the hash is malformed. */
export function explorerTxUrl(baseUrl, txHash) {
  if (typeof baseUrl !== 'string' || baseUrl.trim() === '') return null;
  if (typeof txHash !== 'string' || !TX_HASH.test(txHash)) return null;
  return `${baseUrl.trim().replace(/\/+$/, '')}/tx/${txHash}`;
}

/** Unix timestamp (seconds) → 'YYYY-MM-DD HH:MM UTC' (independent of the local time zone). */
export function formatTimestamp(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return String(seconds ?? '?');
  return `${new Date(n * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Shortened address for the message body (0x1234…abcd). */
export function shortAddress(value) {
  if (typeof value !== 'string' || value.length < 14) return value ?? '';
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}
