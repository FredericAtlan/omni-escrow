// Loads the frozen ABIs (single source: packages/contracts/abi/*.json) through a Vite JSON import, then
// delegates to abi-events.js. Browser-only module (the tests read the files with fs).
import daoEscrowAbi from '../../../../packages/contracts/abi/DAOEscrow.json';
import proofVerifierAbi from '../../../../packages/contracts/abi/ProofVerifier.json';
// ABIs of the v3 deployment (scripts/abi-v3.mjs): the frozen ones above keep the v2 events, v3 adds a few.
import daoEscrowV3Abi from '../../../../deployments/abi/v3/DAOEscrow.json';
import proofVerifierV3Abi from '../../../../deployments/abi/v3/ProofVerifier.json';
import { v3Calls } from './abi-v3.js';
import { errorEntry, errorSignature, eventNames, eventSignature, validateEventTable } from './abi-events.js';
import { EVENT_CONTRACT } from './graph-model.js';

export const ABIS = Object.freeze({ DAOEscrow: daoEscrowAbi, ProofVerifier: proofVerifierAbi });

/** ABIs per deployment: v2 = the frozen ones, v3 = deployments/abi/v3. */
export const ABIS_BY_DEPLOYMENT = Object.freeze({
  v2: ABIS,
  v3: Object.freeze({ DAOEscrow: daoEscrowV3Abi, ProofVerifier: proofVerifierV3Abi }),
});

/** Calls added in v3 (callbackFee, credits, withdrawCredit), encoded from the v3 ABI. */
export const V3_CALLS = v3Calls(daoEscrowV3Abi);

/** Problems of the cockpit's event → contract table against the frozen ABIs (empty = consistent). */
export const ABI_PROBLEMS = Object.freeze(validateEventTable(EVENT_CONTRACT, ABIS));

/** Every event name of the frozen ABIs (fixture validation). */
export const ABI_EVENT_NAMES = Object.freeze(new Set(Object.values(ABIS_BY_DEPLOYMENT)
  .flatMap((abis) => Object.values(abis).flatMap((abi) => eventNames(abi)))));

/** ABI signature of an event of either contract, for the proof panel. */
export function signatureOf(name) {
  // v2 first (frozen ABIs), then the events added in v3 (EscrowPaymentCredited…).
  for (const abis of Object.values(ABIS_BY_DEPLOYMENT)) {
    for (const [contract, abi] of Object.entries(abis)) {
      const sig = eventSignature(abi, name);
      if (sig) return { contract, signature: sig };
    }
  }
  return null;
}

/** Error entry of a contract's frozen ABI by name, with its signature derived from the inputs (read-only), or null. */
export function errorOf(contract, name) {
  // v2 first, then the errors added in v3 (CallbackFeeMismatch…).
  for (const abis of Object.values(ABIS_BY_DEPLOYMENT)) {
    const abi = abis[contract];
    const entry = abi ? errorEntry(abi, name) : null;
    if (entry) return { contract, entry, signature: errorSignature(abi, name) };
  }
  return null;
}
