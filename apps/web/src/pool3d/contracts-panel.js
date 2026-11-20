// Left "Contracts" panel of the 3D page (the cards of the contracts, the streams and the vault), pure: a small panel
// that folds to a readable tab, docks on the left or on the right, takes the height of its content (never the full
// page) and is folded by default, in the planning as while the 3D plays (decision of 20/11: the Plan panel and the
// story say the same). A choice of the viewer (userToggle) wins over the default.

export const CONTRACTS_TAB = 'Contracts';
export const SIDES = Object.freeze(['left', 'right']);

/**
 * @param {{ screen: string }} journeyState
 * @param {{ collapsed?: boolean, side?: 'left'|'right' }} [userToggle]
 * @returns {{ collapsed: boolean, side: 'left'|'right', tabLabel: string, fitContent: true }}
 */
export function contractsPanel(journeyState, userToggle = {}) {
  const byDefault = journeyState?.screen === 'animation' || journeyState?.screen === 'planning';
  const collapsed = typeof userToggle?.collapsed === 'boolean' ? userToggle.collapsed : byDefault;
  const side = SIDES.includes(userToggle?.side) ? userToggle.side : 'left';
  const arrow = collapsed ? (side === 'left' ? '▸' : '◂') : (side === 'left' ? '◂' : '▸');
  return Object.freeze({ collapsed, side, tabLabel: `${CONTRACTS_TAB} ${arrow}`, fitContent: true });
}

/** The other side, for the dock button. */
export function otherSide(side) {
  return side === 'right' ? 'left' : 'right';
}
