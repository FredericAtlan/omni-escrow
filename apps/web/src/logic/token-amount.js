// Token of the testnet escrows: symbol and decimals read ONLY from config/token.json (public file, checked against
// deployments/testnet.json by tests/cockpit-token-amount.test.mjs). No symbol and no decimals are written here.
// Pure module, importable by node --test (JSON import attribute, understood by Vite as well).
import TOKEN_FILE from '../../../../config/token.json' with { type: 'json' };
import { t } from '../copy/en.js';
import { amountLabel } from './live-scenarios.js';

const SYMBOL = /^[A-Za-z0-9.$_-]{1,16}$/;
const MAX_DECIMALS = 36;

/**
 * Token of the escrows: { symbol, decimals } from config/token.json (or from `source`, for tests), or null when the
 * file does not declare a valid symbol and decimals.
 */
export function readToken(source = TOKEN_FILE) {
  if (!source || typeof source !== 'object') return null;
  const { symbol, decimals } = source;
  if (typeof symbol !== 'string' || !SYMBOL.test(symbol)) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) return null;
  return Object.freeze({ symbol, decimals });
}

/** Options { symbol, decimals } for the plan amount helpers (empty when the token is unknown). */
export function tokenOptions(token = readToken()) {
  return token ? { symbol: token.symbol, decimals: token.decimals } : {};
}

/**
 * Raw amount (base units, string | bigint | safe integer) → '0.85 USDC'. BigInt arithmetic, no float, no trailing
 * zeros. Without a known token: the existing fallback label (raw units). Malformed amount: '—'.
 */
export function formatTokenAmount(raw, token = readToken()) {
  let value;
  if (typeof raw === 'bigint' && raw >= 0n) value = raw;
  else if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) value = BigInt(raw);
  else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) value = BigInt(raw.trim());
  else return t('common.none');
  const label = token ? amountLabel({ amount: value, decimals: token.decimals, symbol: token.symbol }) : null;
  return label ?? t('field.amount.raw', { amount: value.toString() });
}
