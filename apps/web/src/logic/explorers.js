// Links to the public explorers. Path format (/tx/, /address/): explicit assumption, checked against the
// explorer while running the runbook (section 'Cockpit Live') for Lasna.

export const EXPLORERS = Object.freeze({
  sepolia: 'https://sepolia.etherscan.io',
  lasna: 'https://lasna.reactscan.net',
});

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function isTxHash(value) {
  return typeof value === 'string' && TX_HASH.test(value);
}

export function isAddress(value) {
  return typeof value === 'string' && ADDRESS.test(value);
}

function base(chain) {
  return Object.prototype.hasOwnProperty.call(EXPLORERS, chain) ? EXPLORERS[chain] : null;
}

/** Transaction link, or null when the chain is unknown or the hash is malformed. */
export function txUrl(chain, hash) {
  const root = base(chain);
  return root && isTxHash(hash) ? `${root}/tx/${hash}` : null;
}

/** Address link, or null when the chain is unknown or the address is malformed. */
export function addressUrl(chain, address) {
  const root = base(chain);
  return root && isAddress(address) ? `${root}/address/${address}` : null;
}

/**
 * Proof link of ONE step, built from the transaction hash of the observation of that step (its own escrow, filtered
 * by the Live source), never from another escrow or the last global event.
 * @param {{ txHash?: string|null, chain?: string|null }|null} obs
 * @returns {{ txHash: string, url: string, explorer: 'sepolia'|'lasna' } | null}
 */
export function proofLink(obs) {
  if (!obs || !isTxHash(obs.txHash)) return null;
  const explorer = obs.chain ?? 'sepolia';
  const url = txUrl(explorer, obs.txHash);
  return url ? Object.freeze({ txHash: obs.txHash, url, explorer }) : null;
}

/** Short form of a hash or an address for display (0x1234…abcd). */
export function shortHex(value) {
  if (typeof value !== 'string' || value.length < 14) return value ?? '';
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/** Sourcify repository (verified sources): the 'exact match' page of a contract, by chain id. */
export const SOURCIFY = 'https://repo.sourcify.dev';

/** Sourcify link of a verified contract, or null when the chain id or the address is malformed. */
export function sourcifyUrl(chainId, address) {
  const id = Number(chainId);
  return Number.isSafeInteger(id) && id > 0 && isAddress(address) ? `${SOURCIFY}/${id}/${address}` : null;
}
