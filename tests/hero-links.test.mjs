// Links of the two hero cards (Plan it, See it in 3D, See the proofs): one class for both cards, a font size of at
// least 14 px declared on it, and a touch target of at least 44 px high on phones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CSS = readFileSync(new URL('../apps/web/src/launchpad.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const HERO = readFileSync(new URL('../apps/web/src/components/HomeHero.jsx', import.meta.url), 'utf8');

/** Top-level rules and the rules of each @media block: [{ media, selector, body }]. */
function rules(css) {
  const out = [];
  let i = 0;
  const walk = (text, media) => {
    const re = /([^{}]+)\{/g;
    let m;
    while ((m = re.exec(text))) {
      const head = m[1].trim();
      let depth = 1;
      let j = re.lastIndex;
      while (depth > 0 && j < text.length) {
        if (text[j] === '{') depth++;
        else if (text[j] === '}') depth--;
        j++;
      }
      const body = text.slice(re.lastIndex, j - 1);
      if (head.startsWith('@media')) walk(body, head);
      else out.push({ media, selector: head, body });
      re.lastIndex = j;
    }
  };
  walk(css, null, i);
  return out;
}

const px = (body, prop) => {
  const m = body.match(new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`));
  return m ? Number(m[1]) : null;
};
const LINK = /(^|,)\s*\.home-hero-card-link\s*(,|$)/;

test('.home-hero-card-link declares a font size of at least 14 px', () => {
  const base = rules(CSS).filter((r) => r.media === null && LINK.test(r.selector));
  assert.equal(base.length, 1, 'one base rule');
  const size = px(base[0].body, 'font-size');
  assert.ok(size !== null && size >= 14, `font-size ${size}`);
  // No media query lowers it again.
  for (const r of rules(CSS).filter((x) => x.media && LINK.test(x.selector))) {
    const s = px(r.body, 'font-size');
    assert.ok(s === null || s >= 14, `${r.media}: font-size ${s}`);
  }
});

test('.home-hero-card-link: min-height of at least 44 px in the phone media query', () => {
  const phone = rules(CSS).filter((r) => r.media && /max-width:\s*480px/.test(r.media) && LINK.test(r.selector));
  assert.ok(phone.length >= 1, 'phone rule present');
  assert.ok(phone.some((r) => (px(r.body, 'min-height') ?? 0) >= 44), 'min-height >= 44px');
});

test('same style in both cards: one shared class, no per-card override', () => {
  for (const r of rules(CSS)) {
    if (/home-hero-card-link(?![s\w-])/.test(r.selector)) {
      assert.doesNotMatch(r.selector, /\.is-p[0-9]|:nth-child|\.home-hero-card\.[\w-]+/, r.selector);
    }
  }
  assert.match(HERO, /HERO_CARD_LINK_CLASS|home-hero-card-link/);
});
