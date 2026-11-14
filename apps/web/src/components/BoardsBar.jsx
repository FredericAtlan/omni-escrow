import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { BOARDS, boardStep } from '../logic/boards.js';
import { parseMarkdown } from '../logic/markdown.js';

// Board texts, bundled at build time (no request, no dependency): docs/architecture/<id>.md.
const SOURCES = import.meta.glob('../../../../docs/architecture/*.md', { query: '?raw', import: 'default', eager: true });
const sourceOf = (id) => Object.entries(SOURCES).find(([path]) => path.endsWith(`/${id}.md`))?.[1] ?? '';
// Pre-rendered diagrams (scripts/architecture-render.mjs): fingerprinted URLs, so a new rendering is never cached.
const IMAGES = import.meta.glob('../../../../docs/architecture/rendered/*.svg', { query: '?url', import: 'default', eager: true });
const imageOf = (id) => Object.entries(IMAGES).find(([path]) => path.endsWith(`/${id}.svg`))?.[1] ?? '';

function Spans({ spans }) {
  return spans.map((s, i) => {
    if (s.type === 'strong') return <strong key={i}>{s.text}</strong>;
    if (s.type === 'code') return <code key={i}>{s.text}</code>;
    if (s.type === 'link') return <a key={i} href={s.href} target="_blank" rel="noopener noreferrer">{s.text}</a>;
    return <Fragment key={i}>{s.text}</Fragment>;
  });
}

/** One board: its markdown, the mermaid block replaced by the pre-rendered image (click: full size, new tab). */
function Board({ id, title }) {
  const blocks = parseMarkdown(sourceOf(id));
  return blocks.map((b, i) => {
    if (b.type === 'heading') return b.level === 1 ? null : <h3 key={i}><Spans spans={b.spans} /></h3>;
    if (b.type === 'paragraph') return <p key={i}><Spans spans={b.spans} /></p>;
    if (b.type === 'list') return <ul key={i} className="help-list">{b.items.map((it, j) => <li key={j}><Spans spans={it} /></li>)}</ul>;
    if (b.type === 'code') return <pre key={i} className="board-code"><code>{b.text}</code></pre>;
    if (b.type === 'mermaid') {
      return (
        <a key={i} className="board-figure" href={imageOf(id)} target="_blank" rel="noopener noreferrer" title={t('boards.full')}>
          <img src={imageOf(id)} alt={t('boards.diagram', { title })} />
        </a>
      );
    }
    return (
      <div key={i} className="board-table-wrap">
        <table className="board-table">
          <thead><tr>{b.head.map((c, j) => <th key={j}><Spans spans={c} /></th>)}</tr></thead>
          <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}><Spans spans={c} /></td>)}</tr>)}</tbody>
        </table>
      </div>
    );
  });
}

/**
 * Architecture boards: one wireframe icon in the top bar, right of the help '?'. A click opens a floating reader, like
 * the help (native modal <dialog>, Escape closes it, focus back to the icon), with every board listed as a coloured
 * tab (logic/boards.js); ← → browse the boards inside the reader.
 */
export default function BoardsBar() {
  const [openId, setOpenId] = useState(null);
  const dialog = useRef(null);
  const trigger = useRef(null);

  useEffect(() => {
    const el = dialog.current;
    if (openId && el && !el.open) {
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    }
  }, [openId]);
  const close = useCallback(() => {
    const el = dialog.current;
    if (el?.open) {
      if (typeof el.close === 'function') el.close();
      else el.removeAttribute('open');
    }
    setOpenId(null);
    trigger.current?.focus();
  }, []);
  const step = useCallback((delta) => setOpenId((id) => boardStep(id, delta)), []);
  const onKey = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target?.getAttribute?.('role') === 'tab' || e.target === dialog.current || e.target?.closest?.('.board-dialog')) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    }
  };

  const board = BOARDS.find((b) => b.id === openId);
  const title = board ? t(`board.${board.id}.title`) : '';
  return (
    <>
      <button ref={trigger} type="button" className="board-trigger" aria-label={t('boards.aria')} title={t('boards.aria')}
        aria-haspopup="dialog" onClick={() => setOpenId(BOARDS[0].id)}>
        <Icon name="board" size={16} />
      </button>
      {board && (
        <dialog
          ref={dialog}
          className={`help-dialog board-dialog tone-${board.tone}`}
          aria-labelledby="board-title"
          onCancel={(e) => { e.preventDefault(); close(); }}
          onClick={(e) => { if (e.target === dialog.current) close(); }}
          onKeyDown={onKey}
        >
          <div className="help-body">
            <div className="help-head">
              <h2 id="board-title"><Icon name="board" size={18} className="board-title-icon" /> {t('boards.aria')}</h2>
              <button type="button" className="ghost help-close" onClick={close} aria-label={t('common.close')}>
                <Icon name="cross" size={16} />
              </button>
            </div>
            <div className="board-tabs" role="tablist" aria-label={t('boards.aria')}>
              {BOARDS.map((b, i) => (
                <button key={b.id} type="button" role="tab" aria-selected={b.id === board.id} tabIndex={b.id === board.id ? 0 : -1}
                  className={`board-tab tone-${b.tone}${b.id === board.id ? ' is-active' : ''}`} onClick={() => setOpenId(b.id)}>
                  <Icon name="board" size={14} /> <span className="board-tab-n">{i + 1}</span> {t(`board.${b.id}.title`)}
                </button>
              ))}
            </div>
            <section role="tabpanel" aria-label={title} className="board-panel">
              <Board key={board.id} id={board.id} title={title} />
            </section>
          </div>
        </dialog>
      )}
    </>
  );
}
