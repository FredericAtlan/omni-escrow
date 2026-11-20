// Help '?', 'How to check' (20/11): the five contracts of the deployment, the two of the streams included, their
// addresses read from the deployment record (never written in the code).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const help = readFileSync(new URL('../apps/web/src/components/HelpButton.jsx', import.meta.url), 'utf8');
const DEP = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url), 'utf8'));

test('the help lists the stream contracts, read from the record', () => {
  assert.match(help, /name: 'StreamEscrow', chain: 'sepolia'[^}]*address: DEPLOYMENT\.streams\?\.streamEscrow/);
  assert.match(help, /name: 'StreamReactiveRelay', chain: 'lasna'[^}]*address: DEPLOYMENT\.streams\?\.streamReactiveRelay/);
  assert.match(DEP.streams.streamEscrow, /^0x[0-9a-fA-F]{40}$/);
  assert.match(DEP.streams.streamReactiveRelay, /^0x[0-9a-fA-F]{40}$/);
  assert.doesNotMatch(help, /0x[0-9a-fA-F]{40}(?!\$)/, 'no address written in the component');
});

test('3D plan panel: the sticky buttons at the bottom have a solid background, the rows never show through', () => {
  const html = readFileSync(new URL('../apps/web/pool-3d.html', import.meta.url), 'utf8');
  const rule = /#planpanel \.pp-cta \{([^}]*)\}/.exec(html)?.[1] ?? '';
  assert.match(rule, /position:sticky/);
  assert.match(rule, /background:var\(--panel-solid, var\(--card\)\)/);
  assert.match(rule, /z-index:1/);
});
