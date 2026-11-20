// Top bar of the 3D page (decision of 20/11): play, pause, best view and sound are icons; their words stay the
// accessible name and the tooltip. Pure: main.js paints the buttons from their current label, node --test reads it.

/** Icon of a top-bar button from its current label ('❚❚ Pause', '▶ Resume', '🔇 Sound off', 'Replay the real run'…). */
export function hudIcon(id, label = '') {
  const text = String(label);
  if (id === 'sound') return /^\s*🔊/u.test(text) ? '🔊' : '🔇';
  if (id === 'best') return '⌖';
  if (id === 'pause') return /resume/i.test(text) ? '▶' : '❚❚';
  return /^[^\p{L}]*pause/iu.test(text) ? '❚❚' : '▶';
}

/** The words of a label without its leading symbol: 'Pause' for '❚❚ Pause', 'Sound off' for '🔇 Sound off'. */
export const hudName = (label = '') => String(label).replace(/^[^\p{L}]+/u, '').trim();
