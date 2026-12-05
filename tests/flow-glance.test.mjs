// "Your plan at a glance" panel of the signed-plan flow (components/flow/FlowGlance.jsx, its CSS and its copy).
// The component is JSX: it is not rendered here, its logic is read from the timeline module and its source is checked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planTimeline } from '../apps/web/src/logic/signed-plan-timeline.js';
import { hasCopy, COPY } from '../apps/web/src/copy/en.js';
import flowglance from '../apps/web/src/copy/signed/flowglance.js';

const H = '0x' + '11'.repeat(20);
const T = '0x' + '22'.repeat(20);
const P = '0x' + '33'.repeat(20);
const DECIMALS = 6;
const COMPONENT = new URL('../apps/web/src/components/flow/FlowGlance.jsx', import.meta.url);
const CSS = new URL('../apps/web/src/flow-glance.css', import.meta.url);
const COPY_FILE = new URL('../apps/web/src/copy/signed/flowglance.js', import.meta.url);

/** Two steps, tranches on both: markers at several minutes, the last one at the final date. */
const plan = Object.freeze({
  v: 1,
  chainId: 11155111,
  escrow: '0x' + '44'.repeat(20),
  name: 'Kitchen',
  homeowner: H,
  trade: T,
  approver: P,
  steps: [
    { label: 'Cabinet', amount: '0.20', plannedMinutes: 3, finalMinutes: 10 },
    { label: 'Floor', amount: '0.40', plannedMinutes: 20, finalMinutes: 40 },
  ],
  penalty: { tranches: 2, percent: 5, everyMinutes: 2 },
  revision: 1,
  previous: null,
});

/** Words the public files must not contain (contract §1.4), spelled in pieces so this file does not hold them. */
const FORBIDDEN = new RegExp(
  [
    '\\bwa' + 've\\b',
    '\\bsess' + 'ion\\b',
    '\\bsign' + 'er\\b',
    '\\bD' + 'AO\\b',
    '\\bbenefi' + 'ciary\\b',
    'at' + 'elier',
    'work' + 'shop',
    'company' + 'os',
    'clau' + 'de',
    'gemi' + 'ni',
  ].join('|'),
  'i',
);

test('the markers stay on the track: every point lies between 0 and the end of the axis', () => {
  const view = planTimeline(plan, DECIMALS);
  const { endMinute, points } = view.axis;
  assert.equal(endMinute, 40);
  for (const p of points) {
    assert.ok(p.minute >= 0 && p.minute <= endMinute, `${p.id} at ${p.minute}`);
  }
  assert.equal(points.length, 6);
});

test('the segments run from 0 to the end of the axis without a gap', () => {
  const { endMinute, segments } = planTimeline(plan, DECIMALS).axis;
  assert.equal(segments[0].fromMinute, 0);
  assert.equal(segments.at(-1).toMinute, endMinute);
  for (let i = 1; i < segments.length; i += 1) {
    assert.equal(segments[i].fromMinute, segments[i - 1].toMinute);
  }
});

test('statuses give each marker its state; without a plan the panel has no timeline', () => {
  const view = planTimeline(plan, DECIMALS, { statuses: ['PAID', 'REFUNDED', 'APPROVED'] });
  const byN = Object.fromEntries(view.axis.points.map((p) => [p.n, p.state]));
  assert.equal(byN[1], 'done');
  assert.equal(byN[2], 'late');
  assert.equal(byN[3], 'now');
  assert.equal(byN[4], 'planned');
  assert.equal(planTimeline(null, DECIMALS), null);
  assert.equal(planTimeline({ ...plan, steps: [] }, DECIMALS), null);
});

test('the component takes the plan, the funds report, the next step and the statuses as props', () => {
  const src = readFileSync(COMPONENT, 'utf8');
  assert.match(src, /export default function FlowGlance\(\{ plan, decimals, symbol, report = null, next = null, statuses = null \}\)/);
  assert.match(src, /planTimeline\(plan, decimals, \{ statuses \}\)/);
  assert.match(src, /report\?\.rows/);
  assert.match(src, /t\(next\.key, next\.params \?\? \{\}\)/);
});

test('the component shows the empty text when the plan is absent or invalid, and no timeline', () => {
  const src = readFileSync(COMPONENT, 'utf8');
  assert.match(src, /plan \? planTimeline\(/);
  assert.match(src, /\) : \(\s*<p className="signed-glance-empty">\{t\('signed\.flowglance\.empty'\)\}<\/p>/);
});

test('the funds are one line per wallet, with a check or a cross, and no detail', () => {
  const src = readFileSync(COMPONENT, 'utf8');
  assert.match(src, /<ul className="signed-glance-funds">/);
  assert.match(src, /FUND_ICON = Object\.freeze\(\{ ok: 'check', none: 'check', missing: 'cross', unknown: 'help' \}\)/);
  assert.match(src, /\{rows\.map\(\(row\) => \(/);
  assert.equal(/needUsdc|needEth|haveUsdc|haveEth|missingUsdc|missingEth/.test(src), false);
});

test('the component uses its own CSS, the state icons and the next step is optional', () => {
  const src = readFileSync(COMPONENT, 'utf8');
  assert.match(src, /import '\.\.\/\.\.\/flow-glance\.css';/);
  assert.match(src, /\{next && \(/);
  assert.match(src, /aria-labelledby="signed-glance-title"/);
  assert.match(src, /id="signed-glance-title"/);
  for (const name of ['clock', 'check', 'undo', 'bolt', 'cross', 'help']) {
    assert.match(src, new RegExp(`'${name}'`));
  }
});

test('every copy key of the panel exists, and every key of its fragment is used', () => {
  const sources = [COMPONENT].map((url) => readFileSync(url, 'utf8')).join('\n');
  const used = new Set(sources.match(/'signed\.flowglance\.[\w.]+'/g).map((k) => k.slice(1, -1)));
  assert.ok(used.size >= 15);
  for (const key of used) assert.equal(hasCopy(key), true, key);
  for (const key of Object.keys(flowglance)) {
    assert.ok(key.startsWith('signed.flowglance.'), key);
    assert.equal(COPY[key], flowglance[key], key);
    assert.ok(used.has(key), `unused key ${key}`);
  }
});

test('the copy fragment and the component hold no forbidden word', () => {
  for (const url of [COMPONENT, CSS, COPY_FILE, new URL(import.meta.url)]) {
    const text = readFileSync(url, 'utf8');
    assert.equal(FORBIDDEN.test(text), false, url.pathname);
  }
});

test('the component and its CSS hold no literal address, URL or colour', () => {
  for (const url of [COMPONENT, CSS]) {
    const text = readFileSync(url, 'utf8');
    assert.equal(/0x[0-9a-fA-F]{40}/.test(text), false, url.pathname);
    assert.equal(/https?:\/\//.test(text), false, url.pathname);
  }
  const css = readFileSync(CSS, 'utf8');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(css), false);
  assert.match(css, /var\(--oe-state-refunded\)/);
});

test('the CSS fits a 320 px screen: no fixed width above it, the track has no minimum width', () => {
  const css = readFileSync(CSS, 'utf8');
  const fixed = [...css.matchAll(/(?:min-|max-)?width:\s*(\d+)px/g)].map((m) => Number(m[1]));
  assert.ok(fixed.every((px) => px <= 320), `fixed widths: ${fixed}`);
  assert.equal(/min-width:\s*\d+px/.test(css), false);
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /\.signed-glance-track \{[^}]*position: relative/);
});
