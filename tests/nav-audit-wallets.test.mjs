// 18/11 (Fred's feedback): the cockpit audit covers what the 3D page shows for the addresses: contracts and wallets in
// two lists, every role wallet of the run, its explorer, and the honest note (one test wallet per role, ours).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { runAudit, whoGroupsOf } from '../apps/web/src/logic/run-audit.js';
import { addressesOf } from '../apps/web/src/pool3d/run-data.js';
import { ROLE_WALLETS_NOTE } from '../apps/web/src/pool3d/plan-view.js';
import { t } from '../apps/web/src/copy/en.js';
import { recordedRegistryOf } from '../apps/web/src/data/recorded-registry.js';

// The registry the recorded runs were made on (v2 archive once testnet.json is v3, phase 2).
const deployment = recordedRegistryOf('P1');

for (const sc of ['P1', 'P4']) {
  test(`${sc}: the cockpit audit lists every address of the 3D page, contracts then wallets, with the role note`, () => {
    const a = runAudit(deployment, sc);
    const groups = whoGroupsOf(a.who);
    assert.deepEqual(groups.map((g) => g.key), ['contracts', 'wallets']);
    const listed = groups.flatMap((g) => g.items.map((w) => `${w.chain}:${w.address.toLowerCase()}`)).sort();
    const shown3d = addressesOf(sc).map((w) => `${w.chain}:${w.address.toLowerCase()}`).sort();
    assert.deepEqual(listed, shown3d, 'same addresses as the 3D page');
    const wallets = groups[1].items;
    for (const role of Object.keys(deployment.liveScenarios[`${sc}R`].wallets.roles ?? {})) {
      if (a.steps.some((s) => s.trade === role) || ['Homeowner', 'Who approves'].includes(role)) assert.ok(wallets.some((w) => w.label === role), role);
    }
    assert.equal(groups[1].title, `Wallets (${wallets.length})`);
    assert.equal(groups[1].note, ROLE_WALLETS_NOTE);
  });
}

test("the trio's audit door says 'Audit', and the window shows each address's explorer", () => {
  assert.equal(t('trio.proof'), 'Audit · real run');
  assert.equal(t('audit.walletsNote'), ROLE_WALLETS_NOTE);
  const comp = readFileSync(join(ROOT, 'apps', 'web', 'src', 'components', 'RunAudit.jsx'), 'utf8');
  assert.match(comp, /whoGroups\.map\(/);
  assert.match(comp, /w\.chain === 'lasna' \? 'Reactscan' : 'Etherscan'/);
  assert.deepEqual(whoGroupsOf([{ label: 'x', address: '0x1', chain: 'sepolia' }]).map((g) => g.key), ['all'], 'ungrouped entries stay one list');
});
