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

// Token of the simulated amounts (P4): symbol and decimals of config/token.json only. The file is part of the app; a
// file without a valid token stops the simulated amounts rather than guessing a scale.
const SIM_TOKEN = readToken();
if (!SIM_TOKEN) throw new Error('token-amount: config/token.json declares no valid symbol and decimals');
const DECIMALS = SIM_TOKEN.decimals;
const SCALE = 10 ** DECIMALS;
const DECIMAL_TEXT = /^\d+(\.\d+)?$/;

/** Unit shown beside every simulated amount: 'test USDC' (symbol of config/token.json). */
export const TEST_UNIT = `test ${SIM_TOKEN.symbol}`;

/**
 * Decimal string of the token ('0.05') → integer micro-units (50000 for 6 decimals). Integer arithmetic on the digits,
 * no float. Throws on a malformed string or on more decimals than the token has.
 */
export function toMicro(text) {
  const s = String(text ?? '').trim();
  if (!DECIMAL_TEXT.test(s)) throw new Error(`token-amount: bad decimal amount ${text}`);
  const [int, frac = ''] = s.split('.');
  if (frac.length > DECIMALS) throw new Error(`token-amount: more than ${DECIMALS} decimals in ${text}`);
  return Number(int) * SCALE + Number(frac.padEnd(DECIMALS, '0'));
}

/**
 * Integer micro-units → decimal string with a fixed number of places, rounded down (a counter never shows more than
 * what was paid): 73700 → '0.0737' (4 places), 100000 → '0.10' (2 places).
 */
export function fromMicro(micro, places = 2) {
  const m = Math.max(0, Math.floor(Number(micro) || 0));
  const p = Math.max(0, Math.min(DECIMALS, places));
  const unit = 10 ** (DECIMALS - p);
  const scaled = Math.floor(m / unit);
  if (p === 0) return String(scaled);
  const s = String(scaled).padStart(p + 1, '0');
  return `${s.slice(0, -p)}.${s.slice(-p)}`;
}

/** '0.07 test USDC' from micro-units. */
export function testAmount(micro, places = 2) {
  return `${fromMicro(micro, places)} ${TEST_UNIT}`;
}

/** Counter of a stream: '0.0737 / 0.10 test USDC' (paid with 4 decimals, cap with 2). */
export function streamCounter(paidMicro, capMicro) {
  return `${fromMicro(Math.min(paidMicro, capMicro), 4)} / ${fromMicro(capMicro, 2)} ${TEST_UNIT}`;
}

/** Balance of the vault: 'Vault 0.63 of 1.00 left'. */
export function vaultText(leftMicro, budgetMicro) {
  return `Vault ${fromMicro(leftMicro, 2)} of ${fromMicro(budgetMicro, 2)} left`;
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
