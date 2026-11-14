// Home card badge: 'Live on testnet' only for a scenario actually played (config/live-scenarios.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cardCopy, scenarioById, SCENARIO_IDS } from '../apps/web/src/logic/scenarios.js';
import { resolveLiveEscrow } from '../apps/web/src/logic/live-scenarios.js';

const MAPPING = JSON.parse(readFileSync(new URL('../config/live-scenarios.json', import.meta.url), 'utf8'));

test('every card tells the truth: played → Live on testnet, live not played → Not run on testnet yet, otherwise Simulate only', () => {
  for (const id of SCENARIO_IDS) {
    const s = scenarioById(id);
    const played = resolveLiveEscrow(id, MAPPING).status === 'mapped';
    const copy = cardCopy(s, { played });
    if (!s.live) assert.equal(copy.live, 'Simulate only', id);
    else if (played) assert.equal(copy.live, 'Live on testnet', id);
    else assert.equal(copy.live, 'Not run on testnet yet', id);
  }
});

test('a live scenario missing from the table never shows "Live on testnet"', () => {
  assert.equal(cardCopy(scenarioById('E1'), { played: false }).live, 'Not run on testnet yet');
  assert.equal(cardCopy(scenarioById('E1'), { played: false }).liveTag, 'not-run');
});
