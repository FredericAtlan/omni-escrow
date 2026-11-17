// Links of the architecture boards (logic/markdown.js): only https: URLs and in-page anchors become links; any other
// target is rendered as its plain text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inline, isSafeHref, parseMarkdown } from '../apps/web/src/logic/markdown.js';

test('javascript:, data: and http: links are rendered as plain text, without anchor', () => {
  for (const href of ['javascript:void', 'data:text/html;base64,PHNjcmlwdD4=', 'http://example.invalid/x', 'JavaScript:void', '//example.invalid', 'vbscript:x']) {
    const spans = inline(`see [x](${href}) here`);
    assert.ok(!spans.some((s) => s.type === 'link'), href);
    assert.equal(spans.map((s) => s.text).join(''), 'see x here', href);
    assert.equal(isSafeHref(href), false, href);
  }
  // The exact case of [x](javascript:alert(1)): no anchor, and the target never reaches an href.
  const spans = inline('[x](javascript:alert(1))');
  assert.ok(!spans.some((s) => s.type === 'link'));
  assert.ok(!spans.some((s) => 'href' in s));
  assert.equal(spans[0].text, 'x');
});

test('https: links and #anchors are kept', () => {
  const [a] = inline('[docs](https://example.invalid/docs)');
  assert.deepEqual(a, { type: 'link', text: 'docs', href: 'https://example.invalid/docs' });
  const [b] = inline('[up](#overview)');
  assert.deepEqual(b, { type: 'link', text: 'up', href: '#overview' });
  const blocks = parseMarkdown('A [bad](javascript:alert(1)) and [good](#top).');
  const spans = blocks[0].spans;
  assert.deepEqual(spans.filter((s) => s.type === 'link').map((s) => s.href), ['#top']);
});
