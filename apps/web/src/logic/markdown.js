// Minimal markdown reader for the architecture boards (docs/architecture/*.md): headings, paragraphs, lists, tables,
// fenced code (a mermaid block becomes the board image), **bold**, `code` and [links](url). Pure module: it returns
// a block tree, the component renders it with React elements (no HTML string is ever injected).

/**
 * True for a link target the boards may open: an https: URL or an in-page anchor (#…). Anything else (javascript:,
 * data:, http:, relative paths, protocol-relative //…) is rendered as plain text.
 */
export function isSafeHref(href) {
  const h = String(href ?? '').trim();
  return /^https:\/\/[^\s/]/i.test(h) || /^#[^\s]*$/.test(h);
}

/** Inline spans of a line: [{ type: 'text'|'strong'|'code'|'link', text, href? }]; unsafe links become text. */
export function inline(text) {
  const out = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ type: 'text', text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ type: 'strong', text: m[1] });
    else if (m[2] !== undefined) out.push({ type: 'code', text: m[2] });
    else if (isSafeHref(m[4])) out.push({ type: 'link', text: m[3], href: m[4] });
    else out.push({ type: 'text', text: m[3] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/**
 * Blocks of a markdown text: heading { level, spans }, paragraph { spans }, list { items: [spans] },
 * table { head: [spans], rows: [[spans]] }, code { lang, text }, mermaid { index } (n-th mermaid block).
 */
export function parseMarkdown(md) {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let mermaid = 0;
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const fence = /^```(\w*)/.exec(line);
    if (fence) {
      const body = [];
      for (i += 1; i < lines.length && !lines[i].startsWith('```'); i += 1) body.push(lines[i]);
      i += 1;
      blocks.push(fence[1] === 'mermaid' ? { type: 'mermaid', index: mermaid++ } : { type: 'code', lang: fence[1], text: body.join('\n') });
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { blocks.push({ type: 'heading', level: h[1].length, spans: inline(h[2]) }); i += 1; continue; }
    if (line.trim().startsWith('|') && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? '')) {
      const head = cells(line).map(inline);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].trim().startsWith('|'); i += 1) rows.push(cells(lines[i]).map(inline));
      blocks.push({ type: 'table', head, rows });
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && lines[i].trim()) {
        if (/^\s*[-*]\s+/.test(lines[i])) items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        else items[items.length - 1] += ` ${lines[i].trim()}`;
        i += 1;
      }
      blocks.push({ type: 'list', items: items.map(inline) });
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*[-*]\s|\s*\|)/.test(lines[i])) { para.push(lines[i].trim()); i += 1; }
    if (para.length) blocks.push({ type: 'paragraph', spans: inline(para.join(' ')) });
    else i += 1;
  }
  return blocks;
}
