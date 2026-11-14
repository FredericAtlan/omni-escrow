// 'Prove' line of level 3: the Foundry tests that prove a scenario, read from the public
// table config/scenario-tests.json (passed as a parameter: this module stays pure and testable under node --test).
// Format: { "<scenarioId>": [ { "file": "packages/contracts/test/<...>.t.sol", "contract": "<TestContract>",
// "test": "<testFunction>" } ] }. No test name is ever invented here: an empty list reads 'No dedicated Foundry test
// yet', a scenario absent from the table reads 'Test mapping not supplied yet'.
import { t } from '../copy/en.js';

export const PROVE_KIND = Object.freeze({ MAPPED: 'mapped', NONE: 'none', UNMAPPED: 'unmapped' });

const FILE = /^packages\/contracts\/test\/[A-Za-z0-9_/.-]+\.t\.sol$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** True when an entry of the table has the expected shape (file under packages/contracts/test, identifiers). */
export function isTestRef(ref) {
  return Boolean(ref) && typeof ref === 'object'
    && typeof ref.file === 'string' && FILE.test(ref.file) && !ref.file.includes('..')
    && typeof ref.contract === 'string' && IDENT.test(ref.contract)
    && typeof ref.test === 'string' && IDENT.test(ref.test);
}

/**
 * Prove line of a scenario.
 * @param {string} scenarioId catalog id (S1…E6)
 * @param {Record<string, Array<{file:string, contract:string, test:string}>>|null} mapping config/scenario-tests.json
 * @returns {{ kind:'mapped', tests:Array<{file, contract, test, label}>, text:string }
 *   | { kind:'none'|'unmapped', tests:[], text:string }}
 */
export function proveLine(scenarioId, mapping) {
  const list = mapping && typeof mapping === 'object' && Object.prototype.hasOwnProperty.call(mapping, scenarioId)
    ? mapping[scenarioId]
    : null;
  if (!Array.isArray(list)) return Object.freeze({ kind: PROVE_KIND.UNMAPPED, tests: Object.freeze([]), text: t('mode.prove.unmapped') });
  const tests = list.filter(isTestRef).map((r) => Object.freeze({
    file: r.file, contract: r.contract, test: r.test, label: `${r.contract}.${r.test}`,
  }));
  if (tests.length === 0) return Object.freeze({ kind: PROVE_KIND.NONE, tests: Object.freeze([]), text: t('mode.prove.none') });
  return Object.freeze({ kind: PROVE_KIND.MAPPED, tests: Object.freeze(tests), text: tests.map((x) => x.label).join(', ') });
}
