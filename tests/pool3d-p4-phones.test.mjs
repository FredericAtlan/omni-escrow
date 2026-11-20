// 20/11 — P4: each trade's phone opens beside that trade, as in P1. A trade paid at the end of its step used to walk
// back to its vehicle during its phone moment (the phone floated alone); a landscaper not arrived yet had its phone
// shown next to the homeowner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const web = (...p) => readFileSync(join(ROOT, 'apps', 'web', ...p), 'utf8');

test('P4 phones: the trade stands still and in view during its phone moment, before any other rule', () => {
  const streams = web('src', 'pool3d', 'streams-3d.js');
  const loop = streams.slice(streams.indexOf('function placePeople('));
  const phone = loop.indexOf("if (p.mode === 'phone') {");
  assert.ok(phone > 0, 'placePeople keeps a trade holding a phone');
  assert.ok(phone < loop.indexOf('inc.replacementLabel && state.landscapers < 2'), 'checked before the replacement rule');
  assert.match(loop, /if \(p\.mode === 'phone'\) \{\n\s*placeVehicle\(name, true, dt\);\n\s*p\.g\.visible = true; p\.walking = false;/);
});

test('P4 phones: a trade not arrived yet appears for its own phone (pairAppears), P1 keeps its rule', () => {
  const replay = web('src', 'pool3d', 'replay.js');
  assert.match(replay, /d\.pairAt !== p && \(d\.pairAt\.g\.visible \|\| d\.pairAppears\)\)/);
  assert.match(replay, /const \{ pair: other, pairAt, pairAppears, \.\.\.first \} = d;/);
  assert.match(replay, /pairAt: streams\.person\(rs\.label\), pairAppears: true \}/);
  assert.equal((replay.match(/pairAppears: true/g) ?? []).length, 1, 'only the P4 stream openings use it');
});
