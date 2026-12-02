// 'Plan your own' without a trusted third party: the homeowner approves each step themselves. The deployed contract
// refuses an approval from the wallet that pays (SignerIsPayer), so, as in the wallet scenarios (logic/approver-key.js),
// the approval key is a stand-in key created in this tab when the plan is locked. It lives in memory only, in this
// module (never stored, shown, put in a URL or logged), for the life of the page: a reload erases it, and the steps not
// approved yet then come back to the homeowner at their deadline, like any escrow. Keyed by the key's public address,
// which is the Who approves designated at the lock (ProofVerifier.signerOf).
const keys = new Map();

/** Creates the approval key of a plan about to be locked; resolves to its public address. */
export async function createPlanApprover() {
  const { createApproverKey } = await import('./approver-key.js');
  const key = createApproverKey();
  keys.set(key.address.toLowerCase(), key);
  return key.address;
}

/** The approval key created in this tab for that address, or null (another wallet, or the page was reloaded). */
export function planApproverFor(address) {
  return keys.get(String(address ?? '').toLowerCase()) ?? null;
}

/** Forgets every key of this tab (tests, and a closing page). */
export function wipePlanApprovers() {
  for (const key of keys.values()) key.wipe();
  keys.clear();
}
