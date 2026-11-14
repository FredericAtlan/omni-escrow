// Architecture boards (docs/architecture/*.md): one up-to-date image per board, markdown reader, top bar icons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { boards, mermaidBlocks, recordedHash, sourceHash, SVG_DIR, BOARDS_DIR } from '../scripts/architecture-render.mjs';
import { BOARDS, boardStep } from '../apps/web/src/logic/boards.js';
import { inline, parseMarkdown } from '../apps/web/src/logic/markdown.js';
import { hasIcon } from '../apps/web/src/theme/icons.js';
import { t } from '../apps/web/src/copy/en.js';

const read = (p) => readFileSync(join(ROOT, p), 'utf8');

test('boards: one per file, a single mermaid diagram, image rendered from the current source', () => {
  const files = readdirSync(BOARDS_DIR).filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(files.map((f) => f.replace(/\.md$/, '')), BOARDS.map((b) => b.id), 'logic/boards.js lists every board, in order');
  for (const b of boards()) {
    assert.equal(mermaidBlocks(readFileSync(join(BOARDS_DIR, `${b.name}.md`), 'utf8')).length, 1, b.name);
    const svgPath = join(SVG_DIR, `${b.name}.svg`);
    assert.ok(existsSync(svgPath), `${b.name}.svg missing: node scripts/architecture-render.mjs`);
    const svg = readFileSync(svgPath, 'utf8');
    assert.equal(recordedHash(svg), sourceHash(b.source), `${b.name}: stale image, rerun node scripts/architecture-render.mjs`);
    // Safe image: no script, no event handler, no external resource.
    assert.doesNotMatch(svg, /<script|\son[a-z]+=|xlink:href="http|href="http/i, b.name);
  }
});

test('boards: titles, distinct colors, "board" icon, circular navigation', () => {
  for (const b of BOARDS) assert.ok(t(`board.${b.id}.title`).length > 3, b.id);
  assert.equal(new Set(BOARDS.map((b) => b.tone)).size, BOARDS.length, 'one color per board');
  assert.ok(hasIcon('board'));
  assert.equal(boardStep(BOARDS[0].id, -1), BOARDS.at(-1).id);
  assert.equal(boardStep(BOARDS.at(-1).id, 1), BOARDS[0].id);
  assert.equal(boardStep('unknown', 1), BOARDS[0].id);
  const css = read('apps/web/src/styles.css');
  for (const b of BOARDS) assert.match(css, new RegExp(`\\.tone-${b.tone} \\{ --board:`), b.tone);
});

test('boards: a single icon right of the help button, modal reader with every board as a tab', () => {
  const top = read('apps/web/src/components/TopBar.jsx');
  assert.match(top, /<HelpButton \/>\n\s*<BoardsBar \/>/);
  const bar = read('apps/web/src/components/BoardsBar.jsx');
  assert.match(bar, /showModal\(\)/);
  assert.equal((bar.match(/className="board-trigger"/g) ?? []).length, 1, 'a single icon in the top bar');
  assert.match(bar, /role="tablist"/);
  assert.match(bar, /\{BOARDS\.map\(\(b, i\) => \(/, 'every board as a tab');
  assert.match(bar, /import\.meta\.glob\('\.\.\/\.\.\/\.\.\/\.\.\/docs\/architecture\/\*\.md'/);
  assert.doesNotMatch(bar, /dangerouslySetInnerHTML|innerHTML/, 'no injected HTML');
});

test('markdown reader: headings, paragraphs, lists, tables, code, mermaid, bold, inline code and links', () => {
  const md = '# T\n\nIntro **bold** and `code`,\nmore [link](https://x.test).\n\n```mermaid\nflowchart LR\n```\n\n- a\n  more\n- b\n\n| A | B |\n|---|---|\n| 1 | `2` |\n\n```bash\nls\n```\n';
  const b = parseMarkdown(md);
  assert.deepEqual(b.map((x) => x.type), ['heading', 'paragraph', 'mermaid', 'list', 'table', 'code']);
  assert.deepEqual(b[1].spans.map((s) => s.type), ['text', 'strong', 'text', 'code', 'text', 'link', 'text']);
  assert.equal(b[1].spans[5].href, 'https://x.test');
  assert.deepEqual(b[3].items.map((i) => i.map((s) => s.text).join('')), ['a more', 'b']);
  assert.equal(b[4].rows[0][1][0].type, 'code');
  assert.deepEqual(b[5], { type: 'code', lang: 'bash', text: 'ls' });
  assert.deepEqual(inline('plain'), [{ type: 'text', text: 'plain' }]);
});
