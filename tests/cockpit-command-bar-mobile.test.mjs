// Mobile fix: the cockpit command bar (mode selector + Play) is readable at 320, 375 and 414 px.
// Text assertions on styles.css and hud.css (same method as cockpit-mobile-margin.test.mjs); no rendering.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const STYLES = stripComments(read('apps', 'web', 'src', 'styles.css'));
const HUD = stripComments(read('apps', 'web', 'src', 'hud.css'));
const COMMAND_BAR = read('apps', 'web', 'src', 'components', 'CommandBar.jsx');
const MODE_SWITCH = read('apps', 'web', 'src', 'components', 'ModeSwitch.jsx');

const MOBILE_QUERY = '(max-width: 480px)';

/** Body of the first @media block for this query (balanced braces). */
function mediaBody(css, query) {
  const start = css.indexOf(`@media ${query}`);
  assert.ok(start >= 0, `@media ${query} missing`);
  let i = css.indexOf('{', start) + 1;
  let depth = 1;
  const from = i;
  for (; i < css.length && depth > 0; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') depth -= 1;
  }
  return css.slice(from, i - 1);
}

/** Flat rules { selector, body } of a block without nested braces. */
function rules(block) {
  return [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
}

/** CSS with every @media block removed (top-level rules only). */
function outsideMedia(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const at = css.indexOf('@media', i);
    if (at < 0) { out += css.slice(i); break; }
    out += css.slice(i, at);
    let j = css.indexOf('{', at) + 1;
    let depth = 1;
    for (; j < css.length && depth > 0; j += 1) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') depth -= 1;
    }
    i = j;
  }
  return out;
}

const decl = (body, prop) => {
  const m = new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`).exec(body);
  return m ? m[1].trim() : null;
};

const MOBILE = mediaBody(STYLES, MOBILE_QUERY);
const MOBILE_RULES = rules(MOBILE);
const BAR_SELECTOR = /\.command-bar|\.mode-switch|\.mode-option/;
const barRules = MOBILE_RULES.filter((r) => BAR_SELECTOR.test(r.selector));
const ruleFor = (selector) => {
  const r = MOBILE_RULES.find((x) => x.selector === selector);
  assert.ok(r, `mobile rule "${selector}" missing`);
  return r.body;
};

test('real selectors of the bar: .command-bar (CommandBar.jsx), .mode-switch and .mode-option (ModeSwitch.jsx), Play as .cta', () => {
  assert.match(COMMAND_BAR, /className="command-bar hud-command"/);
  assert.match(COMMAND_BAR, /className="cta" onClick=\{onPlay\}/);
  assert.match(MODE_SWITCH, /className="mode-switch"/);
  assert.match(MODE_SWITCH, /className=\{`mode-option/);
  // The mobile breakpoint used is at most 860 px.
  assert.ok(Number(/max-width: (\d+)px/.exec(MOBILE_QUERY)[1]) <= 860);
  assert.ok(barRules.length >= 3, 'mobile rules of the bar present');
});

test('mobile: the bar wraps (flex-wrap: wrap), the mode selector takes its own line', () => {
  const bar = ruleFor('.command-bar');
  assert.equal(decl(bar, 'flex-wrap'), 'wrap');
  assert.match(bar, /position:\s*fixed/);
  assert.equal(decl(bar, 'height'), 'auto', 'the bar grows to two lines');
  assert.doesNotMatch(bar, /flex-wrap:\s*nowrap/);
  assert.equal(decl(bar, 'overflow-x'), 'hidden', 'no horizontal scrolling');
  assert.equal(decl(ruleFor('.command-bar .mode-switch'), 'flex'), '1 1 100%');
  // The bottom-of-page reserve covers two rows of 44 px + margins.
  const cockpit = ruleFor('.cockpit');
  assert.ok(Number(/padding-bottom:\s*(\d+)px/.exec(cockpit)[1]) >= 8 + 44 + 8 + 44 + 8);
});

test('mobile: min-width: 0 / max-width: 100% on the bar and its children, no width > 280 px', () => {
  assert.equal(decl(ruleFor('.command-bar'), 'max-width'), '100%');
  for (const sel of ['.command-bar .mode-switch', '.command-bar .mode-option', '.command-bar > button']) {
    const body = ruleFor(sel);
    assert.equal(decl(body, 'min-width'), '0', `${sel}: min-width`);
    assert.equal(decl(body, 'max-width'), '100%', `${sel}: max-width`);
  }
  for (const r of barRules) {
    for (const m of r.body.matchAll(/(?:^|[;\s])((?:min-)?width)\s*:\s*([^;]+)/g)) {
      for (const px of m[2].matchAll(/(\d+(?:\.\d+)?)px/g)) {
        assert.ok(Number(px[1]) <= 280, `${r.selector}: ${m[1]} ${m[2]} > 280 px`);
      }
    }
  }
});

test('mobile: Play and mode selector options ≥ 44 px tall', () => {
  for (const sel of ['.command-bar .mode-option', '.command-bar > button', '.command-bar button, .mode-option']) {
    const v = decl(ruleFor(sel), 'min-height');
    assert.ok(v, `${sel}: min-height`);
    assert.ok(Number.parseFloat(v) >= 44, `${sel}: ${v} < 44 px`);
  }
  // No mobile rule of the bar goes back below 44 px.
  for (const r of barRules.filter((x) => /button|mode-option/.test(x.selector))) {
    const v = decl(r.body, 'min-height');
    if (v) assert.ok(Number.parseFloat(v) >= 44, `${r.selector}: ${v}`);
  }
  // The second 480 px block (option compaction) does not override the bar rule: less specific selector.
  const later = STYLES.slice(STYLES.indexOf(MOBILE) + MOBILE.length);
  assert.doesNotMatch(later, /\.command-bar \.mode-option/);
  assert.match(later, /\n\s*\.mode-option \{ padding: 5px 8px; \}/, 'generic compaction, less specific than .command-bar .mode-option');
});

test('above 860 px nothing changes: rules outside the mobile block identical', () => {
  const base = outsideMedia(STYLES);
  const barBase = /(^|\})\s*\.command-bar \{([^}]*)\}/.exec(base);
  assert.ok(barBase);
  assert.deepEqual(barBase[2].split(';').map((s) => s.trim()).filter(Boolean), [
    'display: flex', 'align-items: center', 'gap: var(--oe-space-2)', 'min-width: 0',
    'padding: var(--oe-space-2) var(--oe-space-5)', 'border-bottom: 1px solid var(--oe-border)', 'background: var(--oe-bg)',
  ]);
  assert.match(base, /\n\.mode-option \{ border-radius: var\(--oe-radius-sm\); border-color: transparent; background: transparent; padding: 5px 12px; font-size: var\(--oe-fs-sm\); \}/);
  assert.match(base, /\.mode-switch \{\s*display: flex;\s*align-items: center;\s*gap: var\(--oe-space-1\);\s*padding: 3px;\s*border: 1px solid var\(--oe-border\);\s*border-radius: var\(--oe-radius-md\);\s*background: var\(--oe-bg\);\s*flex: none;\s*\}/);
  assert.match(mediaBody(STYLES, '(max-width: 1280px)'), /\.command-bar \{ height: 52px; flex: none; flex-wrap: nowrap; overflow: hidden; \}/);
  assert.match(mediaBody(STYLES, '(min-width: 1281px)'), /\.command-bar \{ height: 52px; flex: none; flex-wrap: nowrap; overflow: hidden; \}/);
  // The new properties only appear in the mobile block.
  for (const sel of ['.command-bar .mode-switch', '.command-bar .mode-option', '.command-bar > button']) {
    assert.ok(!base.includes(`${sel} {`), `${sel} outside media`);
  }
  // hud.css does not touch the command bar outside media queries (neither height nor wrapping).
  for (const r of rules(outsideMedia(HUD)).filter((x) => /\.hud-command|\.command-bar/.test(x.selector))) {
    assert.doesNotMatch(r.body, /flex-wrap|(?:^|[;\s])(min-|max-)?(width|height)\s*:/, r.selector);
  }
});

test('design tokens: no colour literal in the mobile rules of the bar, --oe-danger never as color', () => {
  for (const r of barRules) {
    assert.doesNotMatch(r.body, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/, `${r.selector}: colour literal`);
    assert.doesNotMatch(r.body, /(?:^|[;\s])color\s*:\s*var\(--oe-danger\)/, `${r.selector}: --oe-danger as text`);
  }
  const root = /:root \{[\s\S]*?\n\}/.exec(STYLES)[0];
  const outside = STYLES.replace(root, '');
  assert.doesNotMatch(outside, /#[0-9a-fA-F]{3,8}\b(?![\w-])|\brgba?\(|\bhsla?\(/, 'styles.css: colour literal outside :root');
  // --oe-danger stays reserved for icons and borders: no rule of the bar, outside an icon, uses it as color.
  for (const r of rules(STYLES + HUD).filter((x) => /\.command-bar|\.hud-command|\.mode-/.test(x.selector) && !/\.icon/.test(x.selector))) {
    assert.doesNotMatch(r.body, /(?:^|[;\s])color\s*:\s*var\(--oe-danger\)/, r.selector);
  }
});
