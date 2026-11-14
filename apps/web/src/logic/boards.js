// Architecture boards shown in the top bar (components/BoardsBar.jsx): one wireframe icon per board (title: copy board.<id>.title), each in its own
// colour, next to the help '?'. The text is docs/architecture/<id>.md, the diagram its pre-rendered image
// docs/architecture/rendered/<id>.svg (scripts/architecture-render.mjs). Pure module.

export const BOARDS = Object.freeze([
  Object.freeze({ id: '01-overview', tone: 'accent' }),
  Object.freeze({ id: '02-reactive-loop', tone: 'released' }),
  Object.freeze({ id: '03-lifecycle', tone: 'verified' }),
  Object.freeze({ id: '04-fraud', tone: 'danger' }),
  Object.freeze({ id: '05-resilience', tone: 'fallback' }),
  Object.freeze({ id: '06-proof-data', tone: 'locked' }),
]);

/** Previous / next board in the reader (wraps: the reader is browsed, not played to an end). */
export function boardStep(id, delta) {
  const i = BOARDS.findIndex((b) => b.id === id);
  if (i < 0) return BOARDS[0].id;
  return BOARDS[(i + delta + BOARDS.length) % BOARDS.length].id;
}
