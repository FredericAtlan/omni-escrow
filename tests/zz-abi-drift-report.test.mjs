// Diagnostic report, run last (alphabetical order) so that any drift of the frozen ABIs
// stays readable at the end of the output. It validates nothing: validation lives in tests/abi-freeze.test.mjs.
import { test } from 'node:test';
import { CONTRACTS, readFrozenAbi, readBuiltAbi, diffAbi, signature } from './abi-utils.mjs';

test('report — frozen ABI drift (diagnostic only)', (t) => {
  for (const name of CONTRACTS) {
    let built;
    let frozen;
    try {
      built = readBuiltAbi(name);
      frozen = readFrozenAbi(name);
    } catch (err) {
      t.diagnostic(`${name}: cannot read (${err.message})`);
      continue;
    }
    if (!built) {
      t.diagnostic(`${name}: out/${name}.sol/${name}.json missing`);
      continue;
    }
    const d = diffAbi(frozen, built);
    if (d.missing.length === 0 && d.extra.length === 0) {
      t.diagnostic(`${name}: no drift (${built.length} entries)`);
      continue;
    }
    for (const e of d.missing) t.diagnostic(`${name} + to freeze: ${signature(e)} ${JSON.stringify(e)}`);
    for (const e of d.extra) t.diagnostic(`${name} - to remove: ${signature(e)} ${JSON.stringify(e)}`);
  }
});
