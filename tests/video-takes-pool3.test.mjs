// Cut pool3 of scripts/video-takes.mjs (v3 of the pool video): the shots of the home page v2 and of the signed plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../scripts/video-takes.mjs', import.meta.url), 'utf8');
const IDS = ['v3Today', 'v3Plan', 'signedWhy', 'signedPlan', 'signedProof', 'whatIf', 'v3Numbers', 'v3Next', 'v3Cta'];

test('pool3 is an accepted cut and lists the nine shots in the script order, 75 s in all', () => {
  assert.match(SRC, /\['90', 'long', '170', 'pool', 'pool3', 'signed'\]\.includes\(CUT\)/);
  const start = SRC.indexOf('  pool3: [');
  const cut = SRC.slice(start, SRC.indexOf('  ],', start));
  const found = [...cut.matchAll(/\['(\w+)', \{ seconds: (\d+) \}\]/g)];
  assert.deepEqual(found.map((m) => m[1]), IDS);
  assert.equal(found.reduce((n, m) => n + Number(m[2]), 0), 75);
});

test('every new shot is defined, fills its planned seconds and sends nothing', () => {
  for (const id of IDS.filter((x) => x !== 'whatIf')) {
    const at = SRC.indexOf(`  ${id}: {`);
    assert.ok(at > 0, `${id} is defined`);
    const body = SRC.slice(at, SRC.indexOf('\n  },\n', at));
    assert.match(body, /await fillTo\(p, shot, t0\)/, `${id}: fills its seconds`);
    assert.doesNotMatch(body, /\.fill\(|eth_sendTransaction|eth_signTypedData|Lock the plan/, `${id}: nothing typed, signed or sent`);
  }
});

test('the recorder can use an installed Chromium without downloading one', () => {
  assert.match(SRC, /process\.env\.CHROMIUM_PATH \? \{ executablePath: process\.env\.CHROMIUM_PATH \}/);
});
