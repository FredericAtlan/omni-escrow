// Design pictograms (24 × 24 grid, 2 px stroke, colour inherited through currentColor): pure data (SVG paths)
// rendered by components/Icon.jsx. No icon library (no dependency added).
// 'cross' is the one icon added for the 'Attempt rejected' step.

export const ICON_PATHS = Object.freeze({
  lock: Object.freeze(['M7 11V8a5 5 0 0 1 10 0v3', 'M5 11h14v10H5z', 'M12 15v2']),
  unlock: Object.freeze(['M7 11V8a5 5 0 0 1 9.6-2', 'M5 11h14v10H5z', 'M12 15v2']),
  check: Object.freeze(['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M8 12.5l3 3l5-6']),
  shield: Object.freeze(['M12 3l8 3v6c0 4.6-3.4 8-8 9c-4.6-1-8-4.4-8-9V6z', 'M8.5 12l2.5 2.5l4.5-5']),
  undo: Object.freeze(['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3']),
  lifebuoy: Object.freeze(['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z', 'M5.6 5.6l3.6 3.6', 'M14.8 14.8l3.6 3.6', 'M18.4 5.6l-3.6 3.6', 'M9.2 14.8l-3.6 3.6']),
  clock: Object.freeze(['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M12 7v5l3 2']),
  bolt: Object.freeze(['M13 2L4 14h7l-1 8l9-12h-7z']),
  help: Object.freeze(['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6', 'M12 17h.01']),
  play: Object.freeze(['M7 4l13 8l-13 8z']),
  replay: Object.freeze(['M4 12a8 8 0 1 0 2.3-5.7', 'M4 4v4h4']),
  pending: Object.freeze(['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M8 12h.01', 'M12 12h.01', 'M16 12h.01']),
  dot: Object.freeze(['M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z']),
  external: Object.freeze(['M14 4h6v6', 'M20 4l-9 9', 'M18 14v6H4V6h6']),
  bell: Object.freeze(['M6 16V11a6 6 0 0 1 12 0v5l2 2H4z', 'M10 20a2 2 0 0 0 4 0']),
  cross: Object.freeze(['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M9 9l6 6', 'M15 9l-6 6']),
  back: Object.freeze(['M15 5l-7 7l7 7']),
  // Edge tab of the steps panel (› hides it, ‹ shows it).
  next: Object.freeze(['M9 5l7 7l-7 7']),
  stop: Object.freeze(['M7 7h10v10H7z']),
  // Top bar 'Connect your wallet' button.
  // Architecture boards (BoardsBar.jsx): a wireframe, two blocks joined by a link, coloured per board.
  board: Object.freeze(['M3 4h8v6H3z', 'M13 14h8v6h-8z', 'M7 10v7h6', 'M15 7h6', 'M15 4v6']),
  wallet: Object.freeze(['M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', 'M4 7l11-3v3', 'M16 13h2']),
});

export const ICON_NAMES = Object.freeze(Object.keys(ICON_PATHS));

export function hasIcon(name) {
  return Object.prototype.hasOwnProperty.call(ICON_PATHS, name);
}
