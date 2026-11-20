// scripts/verify-contracts.sh (20/11): the five contracts of the deployment, the two of the streams included, and a
// Sourcify copy of the Sepolia ones (the cockpit's help links each contract to Sourcify). Source shape only: the
// script reads the chain and the record, its dry run is played by hand (no network in the tests).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sh = readFileSync(new URL('../scripts/verify-contracts.sh', import.meta.url), 'utf8');

test('the stream contracts are verified when the record has them, with their arguments rebuilt and cross-checked', () => {
  assert.match(sh, /S_ESCROW=\$\(dep streams\.streamEscrow\); S_RELAY=\$\(dep streams\.streamReactiveRelay\)/);
  assert.match(sh, /streamEscrow\(\)\(address\)[\s\S]*?fail "StreamReactiveRelay\.streamEscrow\(\) ≠ streams\.streamEscrow/);
  assert.match(sh, /constructor\(address,address,address\)" "\$S_TOKEN" "\$PROXY" "\$S_RELAY"/);
  assert.match(sh, /constructor\(uint256,address,uint64,uint256,uint16\)" "\$S_CHAIN" "\$S_ESCROW" "\$S_GAS" "\$S_CRON" "\$S_MAX"/);
  assert.match(sh, /add "Etherscan Sepolia: StreamEscrow"/);
  assert.match(sh, /add "Sourcify \(Reactive Lasna\): StreamReactiveRelay"/);
});

test('Sepolia contracts also go to Sourcify (no key), unless SKIP_SOURCIFY_SEPOLIA=1', () => {
  for (const c of ['ProofVerifier', 'DAOEscrow', 'StreamEscrow']) assert.match(sh, new RegExp(`add "Sourcify Sepolia: ${c}"`));
  assert.match(sh, /if \[\[ "\$\{SKIP_SOURCIFY_SEPOLIA:-0\}" != "1" \]\]; then/);
});

test('the dry run reads no key and sends nothing; the key is never an argument', () => {
  const dry = sh.indexOf('if [[ $DRY -eq 1 ]]; then');
  const key = sh.indexOf('step "4. Etherscan key"');
  assert.ok(dry > 0 && key > dry, 'the dry run stops before the key is read');
  assert.doesNotMatch(sh, /--etherscan-api-key/);
  assert.doesNotMatch(sh, /echo[^\n]*\$ETHERSCAN_API_KEY/);
});
