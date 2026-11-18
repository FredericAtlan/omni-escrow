// The 3D page shows its loading screen again before entering a scene (main.js enterScene). When the scene was already
// drawn for the planning (entry choice, then 'Replay the real run in 3D'), no new first frame comes to hide it: the
// scene played behind an opaque 'Laying out the plan…' (18/11, seen on P4). enter() hides it once the first frame is
// past. Source checks, no WebGL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

const read = (f) => readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', f), 'utf8');

test('entering the scene after the planning hides the loading screen shown again by main.js', () => {
  const main = read('main.js');
  const enterScene = main.slice(main.indexOf('async function enterScene()'), main.indexOf('const JOURNEY_OF'));
  assert.match(enterScene, /loading\.classList\.remove\('done'\)/, 'the loading screen is shown again before entering');
  const replay = read('replay.js');
  const enter = replay.slice(replay.indexOf('function enter(id'), replay.indexOf('function leave('));
  assert.match(enter, /if \(!firstFrame\) fx\.hideLoading\(\);\n  \}$/m, 'hidden at the end of enter() once the first frame is past');
  assert.match(replay, /if \(firstFrame\) \{ firstFrame = false; fx\.hideLoading\(\); \}/, 'a fresh scene still hides it on its first frame');
});
