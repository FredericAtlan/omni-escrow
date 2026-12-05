// Signed plan shell (components/SignedPlanStepBar.jsx, components/SignedPlanBlock.jsx) and the help paragraphs of
// components/SignedPlanForm.jsx. JSX is not rendered in node --test: the components are checked by reading their source,
// their stylesheet and their copy fragment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hasCopy } from '../apps/web/src/copy/en.js';
import explain from '../apps/web/src/copy/signed/explain.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const BAR = read('../apps/web/src/components/SignedPlanStepBar.jsx');
const BLOCK = read('../apps/web/src/components/SignedPlanBlock.jsx');
const FORM = read('../apps/web/src/components/SignedPlanForm.jsx');
const CSS = read('../apps/web/src/signed-plan-flow.css');
const SOURCES = { bar: BAR, block: BLOCK, css: CSS, copy: read('../apps/web/src/copy/signed/explain.js') };

// Words banned from every file of the public tree; built in pieces so this test does not contain them itself.
const BANNED = [
  'wa' + 've', 'ses' + 'sion', 'sign' + 'er', 'D' + 'AO', 'benefi' + 'ciary',
  'atel' + 'ier', 'work' + 'shop', 'company' + 'os', 'cla' + 'ude', 'gem' + 'ini',
];
const BANNED_RE = new RegExp(`\\b(${BANNED.join('|')})\\b`, 'i');

test('the step bar lists five numbered steps, marks the current one and the done ones in words', () => {
  for (const n of [1, 2, 3, 4, 5]) {
    assert.ok(hasCopy(`signed.explain.bar.${n}`), `bar ${n}`);
    assert.ok(explain[`signed.explain.bar.${n}`], `bar ${n}`);
  }
  assert.match(BAR, /aria-current=\{isCurrent \? 'step' : undefined\}/);
  assert.match(BAR, /\[1, 2, 3, 4, 5\]/);
  assert.match(BAR, /done\.includes\(n\)/);
  assert.match(BAR, /<Icon name="check"/);
  assert.match(BAR, /t\('signed\.explain\.done'\)/);
  assert.match(BAR, /t\(`signed\.explain\.bar\.\$\{n\}`\)/);
});

test('the block is numbered, shows its summary when closed and its children when open', () => {
  assert.match(BLOCK, /\{!open && summary && <p className="signed-flow-block-summary">/);
  assert.match(BLOCK, /\{open && \(\s*<div className="signed-flow-block-body" id=\{bodyId\}>\s*\{children\}/);
  assert.match(BLOCK, /onClick=\{onToggle\}/);
  assert.match(BLOCK, /aria-expanded=\{open \? 'true' : 'false'\}/);
  assert.match(BLOCK, /aria-controls=\{bodyId\}/);
  assert.match(BLOCK, /\{onToggle && \(/);
  assert.match(BLOCK, /t\('signed\.explain\.edit'\)/);
  assert.match(BLOCK, /aria-labelledby=\{titleId\}/);
});

test('every copy key of the shell and of the form hints exists, under the explain prefix', () => {
  const used = [BAR, BLOCK, FORM]
    .flatMap((src) => [...src.matchAll(/'(signed\.explain\.[A-Za-z0-9.]+)'/g)].map((m) => m[1]));
  assert.ok(used.length >= 10);
  for (const key of new Set(used)) assert.ok(hasCopy(key), key);
  for (const key of Object.keys(explain)) assert.ok(key.startsWith('signed.explain.'), key);
  for (const key of ['signed.explain.block.1.intro', 'signed.explain.block.2.intro']) {
    assert.ok(hasCopy(key), key);
    assert.ok(explain[key].length > 0, key);
  }
});

test('the explanation texts are in English and use the imposed vocabulary', () => {
  for (const [name, src] of Object.entries(SOURCES)) {
    assert.doesNotMatch(src, BANNED_RE, name);
    assert.doesNotMatch(src, /0x[0-9a-fA-F]{40}/, name);
    assert.doesNotMatch(src, /https?:\/\//, name);
  }
  for (const [key, text] of Object.entries(explain)) {
    assert.doesNotMatch(text, BANNED_RE, key);
    assert.match(text, /[A-Za-z]/, key);
  }
  assert.match(explain['signed.explain.block.2.intro'], /Homeowner/);
  assert.match(explain['signed.explain.block.2.intro'], /Trade/);
  assert.match(explain['signed.explain.block.2.intro'], /Who approves/);
});

test('the form has one help paragraph per group, bound to its fields through aria-describedby', () => {
  for (const id of ['name', 'parties', 'step', 'dates', 'penalty']) {
    const hint = `signed-hint-${id}`;
    assert.match(FORM, new RegExp(`<p className="signed-form-hint" id="${hint}">`), hint);
    assert.ok(FORM.split(`'${hint}'`).length >= 2 || FORM.includes(`'${hint}'`), `${hint} is bound`);
    assert.ok(hasCopy(`signed.explain.hint.${id}`), id);
  }
  assert.match(FORM, /const ui = \(id, message, hint\) => \{/);
  assert.match(FORM, /filter\(Boolean\)\.join\(' '\)/);
  assert.match(FORM, /'aria-describedby': described \|\| undefined/);
  assert.match(FORM, /\{\.\.\.ui\(id, message, 'signed-hint-parties'\)\}/);
  assert.match(FORM, /\{\.\.\.ui\(fieldId\(pre\('label'\)\), messageFor\(pre\('label'\)\), 'signed-hint-step'\)\}/);
  assert.match(FORM, /\{\.\.\.ui\(fieldId\('penalty\.percent'\), messageFor\('penalty\.percent'\), 'signed-hint-penalty'\)\}/);
});

test('the form keeps its visible text in copy calls only', () => {
  const offenders = FORM.split('\n').flatMap((line) => [...line.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)].map((m) => m[1]));
  assert.deepEqual(offenders, []);
});

test('the stylesheet uses the shared tokens only and its classes carry the signed prefix', () => {
  assert.doesNotMatch(CSS, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(CSS, /rgb\(/);
  assert.doesNotMatch(CSS, /hsl\(/);
  assert.match(CSS, /var\(--oe-target\)/);
  const classes = [...CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]);
  assert.ok(classes.length > 10);
  // State modifiers follow the repo's `is-*` convention (as in signed-plan-form.css); every other class is signed-*.
  for (const cls of new Set(classes)) assert.ok(cls.startsWith('signed-') || cls.startsWith('is-'), cls);
});

test('the components import their stylesheet and the icon component', () => {
  assert.match(BAR, /import '\.\.\/signed-plan-flow\.css';/);
  assert.match(BLOCK, /import '\.\.\/signed-plan-flow\.css';/);
  assert.match(BAR, /import Icon from '\.\/Icon\.jsx';/);
  assert.match(BLOCK, /import Icon from '\.\/Icon\.jsx';/);
});
