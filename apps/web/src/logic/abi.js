// Loads the frozen ABIs (single source: packages/contracts/abi/*.json) through a Vite JSON import, then
// delegates to abi-events.js. Browser-only module (the tests read the files with fs).
import daoEscrowAbi from '../../../../packages/contracts/abi/DAOEscrow.json';
import proofVerifierAbi from '../../../../packages/contracts/abi/ProofVerifier.json';
import { errorEntry, errorSignature, eventNames, eventSignature, validateEventTable } from './abi-events.js';
import { EVENT_CONTRACT } from './graph-model.js';

export const ABIS = Object.freeze({ DAOEscrow: daoEscrowAbi, ProofVerifier: proofVerifierAbi });

/** Problems of the cockpit's event → contract table against the frozen ABIs (empty = consistent). */
export const ABI_PROBLEMS = Object.freeze(validateEventTable(EVENT_CONTRACT, ABIS));

/** Every event name of the frozen ABIs (fixture validation). */
export const ABI_EVENT_NAMES = Object.freeze(new Set(Object.values(ABIS).flatMap((abi) => eventNames(abi))));

/** ABI signature of an event of either contract, for the proof panel. */
export function signatureOf(name) {
  for (const [contract, abi] of Object.entries(ABIS)) {
    const sig = eventSignature(abi, name);
    if (sig) return { contract, signature: sig };
  }
  return null;
}

/** Error entry of a contract's frozen ABI by name, with its signature derived from the inputs (read-only), or null. */
export function errorOf(contract, name) {
  const abi = ABIS[contract];
  if (!abi) return null;
  const entry = errorEntry(abi, name);
  return entry ? { contract, entry, signature: errorSignature(abi, name) } : null;
}
