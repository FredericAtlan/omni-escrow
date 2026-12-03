// Signed plan form (components/SignedPlanForm.jsx): the component is checked by reading its source, its copy and its
// logic imports, since a JSX component is not rendered in node --test. Module rules are checked in the logic tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hasCopy } from '../apps/web/src/copy/en.js';
import form from '../apps/web/src/copy/signed/form.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const SOURCE = read('../apps/web/src/components/SignedPlanForm.jsx');
const CSS = read('../apps/web/src/signed-plan-form.css');

/** Error codes of the validator (contract, L1 table), plus the amount codes of the parser and INVALID_SHAPE. */
const ERROR_CODES = [
  'EMPTY_NAME', 'NAME_TOO_LONG', 'INVALID_ADDRESS', 'ZERO_ADDRESS', 'PARTIES_NOT_DISTINCT', 'NO_STEPS', 'TOO_MANY_STEPS',
  'EMPTY_LABEL', 'LABEL_TOO_LONG', 'INVALID_AMOUNT', 'ZERO_AMOUNT', 'TOO_MANY_DECIMALS', 'INVALID_DATES',
  'FINAL_BEFORE_LAST_TRANCHE', 'INVALID_PENALTY', 'PENALTY_OVER_HALF', 'PART_BELOW_MINIMUM', 'TOO_MANY_ESCROWS',
  'OVER_CAP', 'INVALID_REVISION', 'INVALID_SHAPE',
];

test('the form validates with the plan model and prices its ladder with the ladder module', () => {
  assert.match(SOURCE, /import \{[^}]*\bvalidateSignedPlan\b[^}]*\} from '\.\.\/logic\/signed-plan\.js';/);
  assert.match(SOURCE, /import \{[^}]*\b(ladderEscrows|stepLadder)\b[^}]*\} from '\.\.\/logic\/signed-plan-ladder\.js';/);
});

test('no visible text is written in the JSX: children are copy calls or expressions', () => {
  const offenders = SOURCE.split('\n').flatMap((line) => [...line.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)].map((m) => m[1]));
  assert.deepEqual(offenders, []);
});

test('every error code of the model has its copy key', () => {
  for (const code of ERROR_CODES) {
    assert.ok(hasCopy(`signed.form.error.${code}`), code);
    assert.ok(form[`signed.form.error.${code}`], code);
  }
});

test('every copy key used by the form exists, under the form prefix', () => {
  const used = [...SOURCE.matchAll(/\bt\('(signed\.form\.[A-Za-z.]+)'/g)].map((m) => m[1]);
  assert.ok(used.length >= 30);
  for (const key of new Set(used)) assert.ok(hasCopy(key), key);
  for (const key of Object.keys(form)) assert.ok(key.startsWith('signed.form.'), key);
});

test('the stylesheet uses the shared tokens only: no hex colour, no rgb() or hsl()', () => {
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(CSS, /rgb\(/);
  assert.doesNotMatch(CSS, /hsl\(/);
  assert.match(CSS, /var\(--oe-target\)/);
});

test('accessibility: described fields, an alert list, and a label bound to every party field', () => {
  assert.match(SOURCE, /aria-describedby/);
  assert.match(SOURCE, /role="alert"/);
  assert.match(SOURCE, /htmlFor=\{id\}/);
  for (const party of ['homeowner', 'trade', 'approver']) {
    assert.match(SOURCE, new RegExp(`'${party}'`), party);
  }
});

test('onSubmit runs only after the validation result is checked as ok', () => {
  assert.match(SOURCE, /if \(!result\.ok\) return;\s*onSubmit\?\.\(\);/);
  assert.doesNotMatch(SOURCE, /onSubmit\?\.\(\);[\s\S]*?result\.ok\) return;/);
});

test('the limits of the ladder bound the penalty choice and the add-step button', () => {
  assert.match(SOURCE, /import \{[^}]*\bmaxTranchesFor\b[^}]*\} from '\.\.\/logic\/signed-plan-ladder\.js';/);
  assert.match(SOURCE, /import \{[^}]*\bmaxStepsFor\b[^}]*\} from '\.\.\/logic\/signed-plan-ladder\.js';/);
  assert.match(SOURCE, /maxTranchesFor\(steps\.length\)/);
  assert.match(SOURCE, /steps\.length < maxStepsFor\(tranches\)/);
});
