#!/usr/bin/env node
// Records the real response of the subgraph for every escrow of config/live-scenarios.json into
// config/subgraph-snapshot.json, so Real run can replay OUR testnet runs when the subgraph does not answer.
// Read-only: one GraphQL POST, no key, no transaction. The URL comes from the environment only:
//
//   SUBGRAPH_URL=<query URL of the subgraph> node scripts/subgraph-snapshot.mjs
//
// The query is the cockpit's own (apps/web/src/logic/queries.js), the deployment block is copied from
// deployments/testnet.json (apps/web/src/logic/subgraph-snapshot.js deploymentBlock). Checked by
// tests/cockpit-subgraph-snapshot.test.mjs once the file exists.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cockpitQuery } from '../apps/web/src/logic/queries.js';
import { escrowIdsFor } from '../apps/web/src/logic/live-scenarios.js';
import { indexedEscrowId } from '../apps/web/src/logic/stacks.js';
import { recordedIndexStack } from '../apps/web/src/data/recorded-registry.js';
import { deploymentBlock, SNAPSHOT_QUERY_KEY } from '../apps/web/src/logic/subgraph-snapshot.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUTPUT = 'config/subgraph-snapshot.json';

/**
 * Every escrow id of the live record (scenarios and plans), as the subgraph indexes them (a dedicated stack's escrows,
 * E1 and E4, and the runs replayed on v3 carry their offset: logic/stacks.js), as numbers, sorted, without duplicates.
 */
export function recordEscrowIds(liveScenarios) {
  const ids = new Set();
  for (const key of Object.keys(liveScenarios ?? {})) {
    for (const id of escrowIdsFor(key, liveScenarios) ?? []) ids.add(Number(indexedEscrowId(id, recordedIndexStack(key))));
  }
  return [...ids].sort((a, b) => a - b);
}

/**
 * Queries the subgraph for `escrowIds` and returns the snapshot object. fetchImpl is injectable (tests).
 * Throws on a missing URL, an HTTP error, GraphQL errors or a response without escrows.
 */
export async function takeSnapshot({ url, fetchImpl = globalThis.fetch, escrowIds, deployment, now = () => new Date() }) {
  if (typeof url !== 'string' || url.trim() === '') throw new Error('SUBGRAPH_URL is not set');
  if (!Array.isArray(escrowIds) || escrowIds.length === 0) throw new Error('no escrow id to record');
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');
  const ids = escrowIds.map((id) => String(id));
  const query = cockpitQuery(Math.min(1000, ids.length), { escrowIds: ids });
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ query }),
  });
  if (!res || !res.ok) throw new Error(`subgraph answered HTTP ${res ? res.status : 'none'}`);
  const payload = await res.json();
  if (Array.isArray(payload?.errors) && payload.errors.length > 0) throw new Error(`GraphQL errors: ${payload.errors.map((e) => e.message).join(' ; ')}`);
  if (!Array.isArray(payload?.data?.escrows)) throw new Error('subgraph response without escrows');
  return {
    recordedFrom: 'subgraph',
    recordedAt: now().toISOString(),
    deployment: deploymentBlock(deployment),
    escrowIds: escrowIds.map(Number),
    responses: { [SNAPSHOT_QUERY_KEY]: payload.data },
  };
}

async function main() {
  const url = process.env.SUBGRAPH_URL;
  if (!url) {
    process.stderr.write('subgraph-snapshot: set SUBGRAPH_URL to the query URL of the subgraph (nothing written).\n');
    process.exit(2);
  }
  const liveScenarios = JSON.parse(readFileSync(join(ROOT, 'config', 'live-scenarios.json'), 'utf8'));
  const deployment = JSON.parse(readFileSync(join(ROOT, 'deployments', 'testnet.json'), 'utf8'));
  const escrowIds = recordEscrowIds(liveScenarios);
  const snapshot = await takeSnapshot({ url, escrowIds, deployment });
  const got = new Set(snapshot.responses[SNAPSHOT_QUERY_KEY].escrows.map((e) => Number(e.escrowId ?? e.id)));
  const missing = escrowIds.filter((id) => !got.has(id));
  writeFileSync(join(ROOT, OUTPUT), `${JSON.stringify(snapshot, null, 2)}\n`);
  process.stdout.write(`subgraph-snapshot: ${got.size} escrows recorded in ${OUTPUT}${missing.length ? `; not indexed: ${missing.join(', ')}` : ''}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    process.stderr.write(`subgraph-snapshot: ${err.message}\n`);
    process.exit(1);
  });
}
