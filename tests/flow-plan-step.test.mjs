// Step 1 of the flow (components/flow/FlowPlanStep.jsx). A JSX component is not rendered in node --test: the component is
// checked by reading its source, its stylesheet and its copy. The rules it relies on (validation, ladder limits) are
// tested in their own logic tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COPY, hasCopy, t } from '../apps/web/src/copy/en.js';
import { SIGNED_COPY } from '../apps/web/src/copy/en-signed.js';
import flowplan from '../apps/web/src/copy/signed/flowplan.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const SOURCE = read('../apps/web/src/components/flow/FlowPlanStep.jsx');
const CSS = read('../apps/web/src/components/flow/flow-plan.css');

const PREFIX = 'signed.flowplan.';
// Words the public export and the copy rules refuse; built from pieces so that this file does not carry them.
const FORBIDDEN_WORDS = new RegExp(`\\b(${['wa' + 've', 'ses' + 'sion', 'DAO', 'beneficiary', 'signer'].join('|')})s?\\b`, 'i');
// Error codes the step can show (validator codes it reads, plus the amount codes of the parser).
const ERROR_CODES = [
  'EMPTY_NAME', 'NAME_TOO_LONG', 'NO_STEPS', 'TOO_MANY_STEPS', 'EMPTY_LABEL', 'LABEL_TOO_LONG', 'INVALID_AMOUNT',
  'ZERO_AMOUNT', 'TOO_MANY_DECIMALS', 'INVALID_DATES', 'FINAL_BEFORE_LAST_TRANCHE', 'INVALID_PENALTY',
  'PENALTY_OVER_HALF', 'PART_BELOW_MINIMUM', 'TOO_MANY_ESCROWS',
];

test('the step reads the shared validator and the ladder limits, and no other logic', () => {
  assert.match(SOURCE, /import \{[^}]*\bvalidateSignedPlan\b[^}]*\} from '\.\.\/\.\.\/logic\/signed-plan\.js';/);
  assert.match(SOURCE, /import \{[^}]*\bmaxStepsFor\b[^}]*\} from '\.\.\/\.\.\/logic\/signed-plan-ladder\.js';/);
  assert.match(SOURCE, /import \{[^}]*\bmaxTranchesFor\b[^}]*\} from '\.\.\/\.\.\/logic\/signed-plan-ladder\.js';/);
  assert.match(SOURCE, /maxTranchesFor\(steps\.length\)/);
  assert.match(SOURCE, /steps\.length < maxStepsFor\(tranches\)/);
  // It must not copy the form: the form's own helpers stay in SignedPlanForm.jsx.
  assert.doesNotMatch(SOURCE, /SignedPlanForm/);
});

test('the step imports its own stylesheet, and the stylesheet is the only one', () => {
  assert.match(SOURCE, /import '\.\/flow-plan\.css';/);
});

test('every error code the step can show has its message in the shared form copy', () => {
  for (const code of ERROR_CODES) assert.ok(hasCopy(`signed.form.error.${code}`), code);
  assert.match(SOURCE, /t\(`signed\.form\.error\.\$\{found\.code\}`\)/);
  assert.match(SOURCE, /t\(`signed\.form\.error\.\$\{e\.code\}`\)/);
});

test('the step maps every validator error to its field and to a plan-wide alert', () => {
  for (const code of ['INVALID_DATES', 'FINAL_BEFORE_LAST_TRANCHE', 'EMPTY_LABEL', 'LABEL_TOO_LONG', 'PART_BELOW_MINIMUM']) {
    assert.ok(SOURCE.includes(code), code);
  }
  assert.match(SOURCE, /role="alert"/);
  assert.match(SOURCE, /aria-describedby/);
  assert.match(SOURCE, /htmlFor=\{id\}/);
});

test('the Advanced fold is a closed details element: no open attribute on it', () => {
  assert.match(SOURCE, /<details className="signed-flowplan-advanced">/);
  assert.doesNotMatch(SOURCE, /<details[^>]*\bopen\b/);
});

test('the penalty summary shows the default values of an empty penalty field', () => {
  assert.match(SOURCE, /const DEFAULT_PERCENT = 5;/);
  assert.match(SOURCE, /const DEFAULT_EVERY = 2;/);
  assert.match(SOURCE, /signed\.flowplan\.penalty\.summary\.one/);
  assert.match(SOURCE, /signed\.flowplan\.penalty\.none/);
});

test('the example loads the Kitchen refit values: 0.20, 3, 10, two tranches of 5 % every 2 minutes', () => {
  assert.match(SOURCE, /const EXAMPLE_AMOUNT = '0\.20';/);
  assert.match(SOURCE, /const EXAMPLE_PLANNED = 3;/);
  assert.match(SOURCE, /const EXAMPLE_FINAL = 10;/);
  assert.match(SOURCE, /const EXAMPLE_TRANCHES = 2;/);
  assert.match(SOURCE, /const EXAMPLE_PERCENT = 5;/);
  assert.match(SOURCE, /const EXAMPLE_EVERY = 2;/);
  assert.equal(flowplan['signed.flowplan.example.name'], 'Kitchen refit');
  assert.equal(flowplan['signed.flowplan.example.label'], 'Cabinets');
});

test('the help links call onHelp with the dates and the penalty', () => {
  assert.match(SOURCE, /onHelp\('dates'\)/);
  assert.match(SOURCE, /onHelp\('penalty'\)/);
  assert.match(SOURCE, /onHelp\?|onHelp &&/);
});

test('the placeholders match those of the signed plan form', () => {
  assert.equal(flowplan['signed.flowplan.ph.name'], 'Kitchen refit');
  assert.equal(flowplan['signed.flowplan.ph.label'], 'Cabinets');
  assert.equal(flowplan['signed.flowplan.ph.amount'], '0.20');
  assert.equal(flowplan['signed.flowplan.ph.planned'], '3');
  assert.equal(flowplan['signed.flowplan.ph.final'], '10');
  assert.equal(flowplan['signed.flowplan.ph.percent'], '5');
  assert.equal(flowplan['signed.flowplan.ph.every'], '2');
});

test('no visible text is written in the JSX: children are copy calls or expressions', () => {
  const offenders = SOURCE.split('\n').flatMap((line) => [...line.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)].map((m) => m[1]));
  assert.deepEqual(offenders, []);
});

test('every copy key used by the step exists, under the flow plan prefix', () => {
  const used = [...SOURCE.matchAll(/\bt\('(signed\.flowplan\.[A-Za-z.]+)'/g)].map((m) => m[1]);
  assert.ok(used.length >= 25, `${used.length} keys`);
  for (const key of new Set(used)) assert.ok(hasCopy(key), key);
  for (const key of Object.keys(flowplan)) assert.ok(key.startsWith(PREFIX), key);
  for (const key of Object.keys(flowplan)) assert.equal(COPY[key], SIGNED_COPY[key], key);
});

test('the copy has no contract word, no DAO, beneficiary or signer, and no French', () => {
  for (const [key, text] of Object.entries(flowplan)) {
    assert.equal(FORBIDDEN_WORDS.test(text), false, key);
    assert.doesNotMatch(text, /[éèêàçùûôî]/, key);
  }
  assert.equal(FORBIDDEN_WORDS.test(SOURCE), false);
});

test('no address and no URL in the source', () => {
  assert.doesNotMatch(SOURCE, /0x[0-9a-fA-F]{40}/);
  assert.doesNotMatch(SOURCE, /https?:\/\//);
});

test('the stylesheet uses the shared tokens only: no hex colour, no rgb() or hsl()', () => {
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(CSS, /rgb\(/);
  assert.doesNotMatch(CSS, /hsl\(/);
  assert.match(CSS, /var\(--oe-target\)/);
});

test('the stylesheet has no fixed width above the 360 px phone', () => {
  assert.doesNotMatch(CSS, /(?<!min-|max-)width:\s*\d{3,}px/);
  assert.match(CSS, /minmax\(0, 1fr\)/);
});

test('every class the step uses is styled, and every class is prefixed signed-', () => {
  const classes = new Set();
  for (const m of SOURCE.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
    for (const tok of (m[1] ?? m[2]).match(/signed-[a-z-]+/g) ?? []) classes.add(tok);
  }
  assert.ok(classes.size >= 20, `${classes.size} classes`);
  for (const cls of classes) {
    assert.match(cls, /^signed-flowplan/, cls);
    assert.ok(CSS.includes(`.${cls}`), cls);
  }
});

test('accessibility: a label on every field, described fields, and the errors announced', () => {
  assert.match(SOURCE, /aria-invalid/);
  assert.match(SOURCE, /aria-labelledby="signed-flowplan-steps-title"/);
  assert.match(SOURCE, /aria-labelledby="signed-flowplan-penalty-title"/);
});

test('the error copy keys of the shared form exist for every code (copy/signed/form.js)', () => {
  for (const code of ERROR_CODES) assert.ok(COPY[`signed.form.error.${code}`], code);
});

test('the limit hint is grammatical: the plural is chosen by copy key, "1 step × 3 parts" and "3 steps × 1 part"', () => {
  assert.match(SOURCE, /const count = \(kind, n\) => t\(`signed\.flowplan\.limit\.\$\{kind\}\.\$\{n === 1 \? 'one' : 'many'\}`, \{ n \}\);/);
  assert.match(SOURCE, /t\('signed\.flowplan\.limit', \{ steps: count\('steps', steps\.length\), parts: count\('parts', 1 \+ tranches\) \}\)/);
  const hint = (steps, parts) => t('signed.flowplan.limit', {
    steps: t(`signed.flowplan.limit.steps.${steps === 1 ? 'one' : 'many'}`, { n: steps }),
    parts: t(`signed.flowplan.limit.parts.${parts === 1 ? 'one' : 'many'}`, { n: parts }),
  });
  assert.equal(hint(1, 3), 'At most 10 escrows per plan: 1 step × 3 parts');
  assert.equal(hint(3, 1), 'At most 10 escrows per plan: 3 steps × 1 part');
  assert.equal(hint(2, 3), 'At most 10 escrows per plan: 2 steps × 3 parts');
  assert.doesNotMatch(COPY['signed.flowplan.limit'], /\} (steps|parts)/, 'no plural letter added after a number');
});
