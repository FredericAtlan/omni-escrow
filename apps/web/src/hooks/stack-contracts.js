// Contracts of each testnet stack (logic/stacks.js), from the public deployment records: never written in the code.
import MAIN from '../../../../deployments/testnet.json';
import E1 from '../../../../deployments/testnet-outage.json';
import E4 from '../../../../deployments/testnet-dry.json';
import { stackContracts, stackOf } from '../logic/stacks.js';

export const DEPLOYMENTS = Object.freeze({ main: MAIN, e1: E1, e4: E4 });

/** Contracts a scenario plays on: its dedicated stack (E1, E4) or the main one. */
export function contractsFor(scenarioId) {
  return stackContracts(DEPLOYMENTS, stackOf(scenarioId));
}
