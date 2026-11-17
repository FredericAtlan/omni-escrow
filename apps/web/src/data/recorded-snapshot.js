// Recorded snapshot of the subgraph, bundled at build time when config/subgraph-snapshot.json exists (written by
// scripts/subgraph-snapshot.mjs). import.meta.glob returns an empty object when the file is absent: the app then has
// no snapshot (null) and Real run keeps its 'Live unavailable' behaviour.
const FILES = import.meta.glob('../../../../config/subgraph-snapshot.json', { eager: true, import: 'default' });

export const RECORDED_SNAPSHOT = Object.values(FILES)[0] ?? null;
