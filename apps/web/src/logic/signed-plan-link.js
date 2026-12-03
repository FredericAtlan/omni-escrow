// Compact link format of a signed plan agreement (pure logic). The text is a list of dot-separated fields where
// addresses and signatures are bytes in base64url, so a large plan still fits in a messaging link (< 2,000 chars).
// Only the shape and the size are checked here; the business rules live in logic/signed-plan.js.

/** Maximum length of the encoded text, in characters. */
export const MAX_AGREEMENT_CHARS = 2000;

const FORMAT = '1';
const MAX_LINK_STEPS = 4;
const ROLE_KEYS = Object.freeze(['homeowner', 'trade', 'approver']);
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/;
const INT_RE = /^\d{1,9}$/;
const AMOUNT_RE = /^\d+(\.\d+)?$/;
const ALPHABET_RE = /^[A-Za-z0-9_.*-]*$/;
const B64URL_RE = /^[A-Za-z0-9_-]*$/;

function hexToBytes(hex) {
  const body = hex.slice(2);
  const out = new Uint8Array(body.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(body.slice(2 * i, 2 * i + 2), 16);
  return out;
}

function bytesToHex(bytes) {
  let s = '0x';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

function bytesToB64u(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uToBytes(text) {
  if (!B64URL_RE.test(text) || text.length % 4 === 1) return null;
  try {
    const std = text.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(std + '='.repeat((4 - (std.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function intField(value, what) {
  const text = typeof value === 'number' && Number.isInteger(value) && value >= 0 ? String(value) : null;
  if (text === null || !INT_RE.test(text)) throw new Error(`Agreement link: ${what} is not a valid integer.`);
  return text;
}

function hexField(value, re, what) {
  if (typeof value !== 'string' || !re.test(value)) throw new Error(`Agreement link: ${what} is malformed.`);
  return bytesToB64u(hexToBytes(value));
}

function textField(value, what) {
  if (typeof value !== 'string') throw new Error(`Agreement link: ${what} must be text.`);
  return value === '' ? '' : bytesToB64u(new TextEncoder().encode(value));
}

/**
 * Compact text of { plan, signatures }. Throws an Error on a malformed plan (bad address, non-integer number, amount
 * with other characters than digits and a dot, 0 or more than 4 steps) or when the text exceeds MAX_AGREEMENT_CHARS.
 */
export function encodeAgreement(agreement) {
  const plan = agreement?.plan;
  const signatures = agreement?.signatures ?? {};
  if (!plan || typeof plan !== 'object') throw new Error('Agreement link: missing plan.');
  const steps = plan.steps;
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_LINK_STEPS) {
    throw new Error('Agreement link: a plan has 1 to 4 steps.');
  }
  const penalty = plan.penalty ?? {};
  const fields = [
    FORMAT,
    intField(plan.chainId, 'chainId'),
    hexField(plan.escrow, ADDRESS_RE, 'escrow'),
    hexField(plan.homeowner, ADDRESS_RE, 'homeowner'),
    hexField(plan.trade, ADDRESS_RE, 'trade'),
    hexField(plan.approver, ADDRESS_RE, 'approver'),
    intField(plan.revision, 'revision'),
    plan.previous === null || plan.previous === undefined ? '' : hexField(plan.previous, HASH_RE, 'previous'),
    intField(penalty.tranches, 'tranches'),
    intField(penalty.percent, 'percent'),
    intField(penalty.everyMinutes, 'everyMinutes'),
    textField(plan.name, 'name'),
    String(steps.length),
  ];
  for (const s of steps) {
    if (typeof s?.amount !== 'string' || !AMOUNT_RE.test(s.amount)) throw new Error('Agreement link: bad amount.');
    fields.push(
      textField(s.label, 'label'),
      s.amount.replace('.', '*'),
      intField(s.plannedMinutes, 'plannedMinutes'),
      intField(s.finalMinutes, 'finalMinutes'),
    );
  }
  for (const role of ROLE_KEYS) {
    const sig = signatures[role];
    fields.push(sig === undefined || sig === null || sig === '' ? '' : hexField(sig, SIGNATURE_RE, `${role} signature`));
  }
  const text = fields.join('.');
  if (text.length > MAX_AGREEMENT_CHARS) throw new Error('Agreement link: too long.');
  return text;
}

function decodeInt(f) {
  return INT_RE.test(f) ? Number(f) : null;
}

function decodeBytesHex(f, size, allowEmpty) {
  if (f === '') return allowEmpty ? '' : null;
  const bytes = b64uToBytes(f);
  return bytes && bytes.length === size ? bytesToHex(bytes) : null;
}

function decodeText(f) {
  if (f === '') return '';
  const bytes = b64uToBytes(f);
  if (!bytes) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Inverse of encodeAgreement: frozen { plan, signatures } (contract 4.1 shape), or null for any malformed input.
 * Never throws.
 */
export function decodeAgreement(text) {
  try {
    if (typeof text !== 'string' || text.length > MAX_AGREEMENT_CHARS || !ALPHABET_RE.test(text)) return null;
    const f = text.split('.');
    if (f[0] !== FORMAT || f.length < 20) return null;
    const n = decodeInt(f[12]);
    if (n === null || n < 1 || n > MAX_LINK_STEPS || f.length !== 16 + 4 * n) return null;
    const nums = [1, 6, 8, 9, 10].map((i) => decodeInt(f[i]));
    if (nums.includes(null)) return null;
    const addrs = [2, 3, 4, 5].map((i) => decodeBytesHex(f[i], 20, false));
    if (addrs.includes(null)) return null;
    const previous = decodeBytesHex(f[7], 32, true);
    if (previous === null) return null;
    const name = decodeText(f[11]);
    if (name === null) return null;
    const steps = [];
    for (let i = 0; i < n; i += 1) {
      const [rawLabel, rawAmount, rawPlanned, rawFinal] = f.slice(13 + 4 * i, 17 + 4 * i);
      const label = decodeText(rawLabel);
      const plannedMinutes = decodeInt(rawPlanned);
      const finalMinutes = decodeInt(rawFinal);
      if (label === null || plannedMinutes === null || finalMinutes === null || !/^\d+(\*\d+)?$/.test(rawAmount)) {
        return null;
      }
      steps.push(Object.freeze({ label, amount: rawAmount.replace('*', '.'), plannedMinutes, finalMinutes }));
    }
    const signatures = {};
    for (let r = 0; r < ROLE_KEYS.length; r += 1) {
      const sig = decodeBytesHex(f[13 + 4 * n + r], 65, true);
      if (sig === null) return null;
      if (sig !== '') signatures[ROLE_KEYS[r]] = sig;
    }
    const plan = Object.freeze({
      v: 1,
      chainId: nums[0],
      escrow: addrs[0],
      name,
      homeowner: addrs[1],
      trade: addrs[2],
      approver: addrs[3],
      steps: Object.freeze(steps),
      penalty: Object.freeze({ tranches: nums[2], percent: nums[3], everyMinutes: nums[4] }),
      revision: nums[1],
      previous: previous === '' ? null : previous,
    });
    return Object.freeze({ plan, signatures: Object.freeze(signatures) });
  } catch {
    return null;
  }
}

/** '#/plan/sign?d=<encodeAgreement(agreement)>' */
export function signHash(agreement) {
  return `#/plan/sign?d=${encodeAgreement(agreement)}`;
}

/** Agreement of a '#/plan/sign?d=...' hash (with or without the leading '#'); null for any other hash or a bad d. */
export function agreementFromSignHash(hash) {
  const m = /^#?\/plan\/sign\?d=([A-Za-z0-9_.*-]+)$/.exec(String(hash ?? ''));
  return m ? decodeAgreement(m[1]) : null;
}

/** The tracking hash unchanged, followed by '&a=<encoded agreement>' (an existing a parameter is replaced). */
export function withAgreement(trackingHash, agreement) {
  const base = String(trackingHash ?? '').replace(/&a=[^&]*/g, '');
  return `${base}&a=${encodeAgreement(agreement)}`;
}

/** Agreement carried by a tracking hash, or null (no a parameter, or an invalid one). */
export function agreementFromTracking(hash) {
  const text = String(hash ?? '');
  const m = /[?&]a=([^&]*)/.exec(text);
  return m ? decodeAgreement(m[1]) : null;
}
