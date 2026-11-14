// Pure reading of the events of an ABI passed as a parameter (no list copied by hand).
// The app injects the frozen ABIs through logic/abi.js (Vite JSON import); the tests read them with fs.
import { t } from '../copy/en.js';

function typeOf(input) {
  if (typeof input.type === 'string' && input.type.startsWith('tuple')) {
    return `(${(input.components || []).map(typeOf).join(',')})${input.type.slice('tuple'.length)}`;
  }
  return input.type;
}

function assertAbi(abi) {
  if (!Array.isArray(abi)) throw new TypeError('ABI expected: raw JSON array');
}

/** Entries of type event of the ABI. */
export function eventEntries(abi) {
  assertAbi(abi);
  return abi.filter((entry) => entry && entry.type === 'event' && typeof entry.name === 'string');
}

/** Event names of the ABI, without duplicates, in file order. */
export function eventNames(abi) {
  return [...new Set(eventEntries(abi).map((entry) => entry.name))];
}

/** Canonical signature 'Name(type,...)' or null when the event is not in the ABI. */
export function eventSignature(abi, name) {
  const entry = eventEntries(abi).find((e) => e.name === name);
  if (!entry) return null;
  return `${entry.name}(${(entry.inputs || []).map(typeOf).join(',')})`;
}

/** Entries of type error of the ABI (custom revert errors). */
export function errorEntries(abi) {
  assertAbi(abi);
  return abi.filter((entry) => entry && entry.type === 'error' && typeof entry.name === 'string');
}

/** Error entry of the ABI by its name, or null. */
export function errorEntry(abi, name) {
  return errorEntries(abi).find((e) => e.name === name) ?? null;
}

/** Canonical signature 'Name(type,...)' of an error, derived from its ABI inputs, or null when absent. */
export function errorSignature(abi, name) {
  const entry = errorEntry(abi, name);
  if (!entry) return null;
  return `${entry.name}(${(entry.inputs || []).map(typeOf).join(',')})`;
}

/** Input names of an error of the ABI (in order), or null when the error is absent. */
export function errorInputNames(abi, name) {
  const entry = errorEntry(abi, name);
  return entry ? (entry.inputs || []).map((i) => i.name) : null;
}

/**
 * Index event name → emitting contract, from { ContractName: abi }.
 * A name found in two ABIs is reported (ambiguity) instead of being picked at random.
 */
export function eventIndex(abisByContract) {
  const index = new Map();
  const conflicts = [];
  for (const [contract, abi] of Object.entries(abisByContract)) {
    for (const name of eventNames(abi)) {
      if (index.has(name) && index.get(name) !== contract) conflicts.push(name);
      else index.set(name, contract);
    }
  }
  return { index, conflicts };
}

/**
 * Checks a table { EventName: contract } against the ABIs.
 * Returns the list of problems (empty when the table is consistent), worded from the copy table.
 */
export function validateEventTable(table, abisByContract) {
  const { index } = eventIndex(abisByContract);
  const problems = [];
  for (const [name, contract] of Object.entries(table)) {
    if (!index.has(name)) problems.push(t('error.abi.missing', { name }));
    else if (index.get(name) !== contract) problems.push(t('error.abi.wrongContract', { name, actual: index.get(name), expected: contract }));
  }
  return problems;
}
