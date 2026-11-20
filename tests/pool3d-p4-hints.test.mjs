// 3D page, scenario P4 (apps/web/src/pool3d): the list of the run's contracts (top left) with their state during the
// simulation, the tooltips on the trades and the delivered pallets, the pallets used up as the steps are built, and
// the mosaic liner of the pool.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { P4 } from '../apps/web/src/logic/stream-scenarios.js';
import { runP4, scenarioEnd } from '../apps/web/src/logic/stream-sim.js';
import { p4Run } from '../apps/web/src/pool3d/run-data.js';
import { contractStatus, materialLeft, materialTip, personTip } from '../apps/web/src/pool3d/streams-3d.js';

const SRC = (...p) => readFileSync(join(ROOT, 'apps', 'web', ...p), 'utf8');

test('the recorded run gives nine contracts, each with its step, trade and proofs', () => {
  if (p4Run.simulated) return;
  assert.equal(p4Run.contracts.length, 9);
  for (const c of p4Run.contracts) {
    assert.ok(P4.steps.some((s) => s.n === c.step), `step ${c.step}`);
    assert.ok(c.trade && c.stage && c.txs.length > 0);
    assert.ok(c.txs.every((x) => !x.url || x.url.startsWith('https://')));
  }
});

test('a trade says what it does and how it is paid; the landscapers tell the incident', () => {
  const mason = P4.steps.find((s) => s.mode !== 'by-the-day').artisan;
  assert.match(personTip(mason), new RegExp(`^${mason} · .+ · paid per task`));
  assert.match(personTip(P4.incident.artisan), /paused by Reactive/);
  assert.match(personTip(P4.incident.replacementLabel), /hired after Reactive paused the first/);
});

test('a pallet says what material it is, for which step and its price', () => {
  const tip = materialTip({ label: 'Liner roll', step: 6, amount: '40' });
  assert.match(tip, /^Liner roll · for step 6 · bought directly, 40 /);
});

test('a pallet is whole before its step, shrinks while it is built and is gone once done', () => {
  const conf = { startAt: 10, payAt: 20 };
  assert.equal(materialLeft(false, null, conf, 0), 0);
  assert.equal(materialLeft(true, { started: false, state: 'waiting' }, conf, 0), 1);
  assert.equal(materialLeft(true, { started: true, state: 'working', mode: 'task' }, conf, 15), 0.5);
  assert.equal(materialLeft(true, { started: true, state: 'working', mode: 'by-the-day', paid: 25, cap: 100 }, conf, 0), 0.75);
  assert.equal(materialLeft(true, { started: true, state: 'done' }, conf, 99), 0);
});

test('the contracts follow the simulation: every one is paid or settled at the end, the first landscaper stopped', () => {
  if (p4Run.simulated) return;
  const end = runP4(P4, scenarioEnd(P4) + 1);
  const states = p4Run.contracts.map((c) => contractStatus(c, end));
  const first = p4Run.contracts.findIndex((c) => c.step === P4.incident.step && c.mode === 'stream' && !c.relocked);
  assert.equal(states[first], 'stopped');
  states.forEach((s, i) => { if (i !== first) assert.ok(['paid', 'settled'].includes(s), `${i}: ${s}`); });
  assert.ok(p4Run.contracts.map((c) => contractStatus(c, runP4(P4, 0))).every((s) => s === '' || s === 'active'));
});

test('the page has the contracts list, its states and the tooltip; the replay wires them for P4', () => {
  const html = SRC('pool-3d.html');
  assert.match(html, /id="chips-p4" aria-label="Contracts"/);
  assert.match(html, /id="hover-tip" role="tooltip"/);
  for (const s of ['settled', 'paused', 'stopped']) assert.match(html, new RegExp(`\\.chips button\\.${s}::after`));
  assert.match(html, /body:not\(\[data-scenario="P4"\]\) #chips-p4 \{ display:none; \}/);
  const replay = SRC('src', 'pool3d', 'replay.js');
  assert.match(replay, /streams\.pickables\(\)/);
  assert.match(replay, /contractStatus\(c, state\)/);
  assert.match(SRC('src', 'pool3d', 'main.js'), /p4Contracts/);
});

test('the pool liner is a mosaic of coloured tiles, not a grey sheet', () => {
  const scene = SRC('src', 'pool3d', 'scene.js');
  assert.match(scene, /const linerTex = tex\(256, 128,[\s\S]{0,200}const tiles = \['#3fc1d9'/);
  assert.doesNotMatch(scene, /#c4e9f3/);
});

test('plan view from the scene: the scene holds, the plan highlights its step, the button goes back where it was', async () => {
  const { renderPlanView, RESUME_3D } = await import('../apps/web/src/pool3d/plan-view.js');
  assert.match(renderPlanView('P4', { resume: true }), new RegExp(`id="plan-start">${RESUME_3D}</button>`));
  assert.doesNotMatch(renderPlanView('P4'), new RegExp(RESUME_3D));
  const main = SRC('src', 'pool3d', 'main.js');
  assert.match(main, /resumeId = action === 'planView' \? scenarioId : null;/);
  assert.match(main, /scene3d\.enter\(scenarioId, \{ resume: resumeId === scenarioId \}\)/);
  assert.match(main, /row\.classList\.add\('is-current'\)/);
  const replay = SRC('src', 'pool3d', 'replay.js');
  assert.match(replay, /if \(!held\) for \(let i = tweens\.length/);
  assert.match(replay, /function currentStep\(\)/);
  assert.match(SRC('pool-3d.html'), /#planview \.step-row\.is-current \{/);
});

test('scenario 2 in 3D: no badge floating in the middle of the garden', () => {
  assert.doesNotMatch(SRC('src', 'pool3d', 'streams-3d.js'), /simBadge/);
});

test('scenario 2 in 3D: every material has its own model, and the homeowner celebrates the end of the job', () => {
  const streams = SRC('src', 'pool3d', 'streams-3d.js');
  const models = /const MODELS = \{([\s\S]*?)\n    \};/.exec(streams)[1];
  for (const m of P4.materials) assert.match(models, new RegExp(`(^|\\s)'?${m.id}'?: \\(\\) =>`), `model for ${m.id}`);
  assert.match(streams, /if \(state\.finished && !p\.walking\) p\.mode = 'dance';/);
  const replay = SRC('src', 'pool3d', 'replay.js');
  assert.match(replay, /if \(finished && !p4Celebrated\) \{ p4Celebrated = true; celebrateP4\(\); \}/);
  assert.match(replay, /async function celebrateP4\(\) \{[\s\S]*?S\.owner\.mode = 'dance';\s*confetti\(\);/);
});

test('3D screen: controls in dark translucent glass, a green check on what is paid or settled', () => {
  const html = SRC('pool-3d.html');
  assert.match(html, /body\[data-screen="scene"\] \{ --glass:/);
  assert.match(html, /backdrop-filter:blur\(8px\)/);
  assert.match(html, /\.chips button\.settled::after \{ content:" · Settled ✓"/);
  // Accessibility pass (20/11): the top bar is the page's banner landmark, a <header>.
  assert.match(html, /<a class="back" href="\.\/index\.html#\/">Back to the cockpit<\/a>\s*<\/header>/, 'back link in the top bar');
});

test('scenario 2 in 3D: the pallets are not shrunk, their items leave one by one as the step uses them', async () => {
  const { piecesLeft } = await import('../apps/web/src/pool3d/streams-3d.js');
  assert.equal(piecesLeft(5, 1), 5);
  assert.equal(piecesLeft(5, 0.5), 3);
  assert.equal(piecesLeft(5, 0.01), 1);
  assert.equal(piecesLeft(5, 0), 0);
  const streams = SRC('src', 'pool3d', 'streams-3d.js');
  assert.doesNotMatch(streams, /p\.scale\.setScalar\(0\.35/);
  assert.match(streams, /p\.pieces\.forEach\(\(o, k\) => \{ o\.visible = k < keep; \}\)/);
});

test('end of the build: a pool party (guests in the printed party T-shirt, two dancing in the water, a beach ball) in both scenarios; pallets twice as big', () => {
  const replay = SRC('src', 'pool3d', 'replay.js');
  assert.match(replay, /async function poolParty\(S\)/);
  assert.equal((replay.match(/poolParty\(S\);/g) ?? []).length, 2, 'P1 handover and P4 end');
  assert.equal((replay.match(/shirt: 0xffffff, legs: 0x4a6f9c, print: true/g) ?? []).length, 7, 'every guest wears the party T-shirt');
  assert.doesNotMatch(replay, /outfit:/);
  assert.doesNotMatch(replay, /'swim'\)?;|mode === 'swim'/, 'the guests in the pool dance like the others');
  assert.match(replay, /p\.baseY = SWIM_Y; face\(p, x, PD \/ 2 \+ 1\.2\); p\.mode = 'dance';/);
  assert.match(SRC('src', 'pool3d', 'scene.js'), /print: o\.tool === 'phone' \|\| o\.print === true/);
  const streams = SRC('src', 'pool3d', 'streams-3d.js');
  assert.match(streams, /g\.scale\.setScalar\(2\);/);
  assert.match(streams, /const dropSpot = \(i\) => \[-11\.5 \+ i \* 2\.6, 7\.2\];/);
});

test('3D: the story and the vault boxes are see-through and fold to a small tab; scenario 2 has more loungers', () => {
  const html = SRC('pool-3d.html');
  assert.match(html, /<div class="narr foldable" id="narr-box"><button type="button" class="fold" aria-controls="narr" aria-expanded="true"/);
  assert.match(html, /<div class="vault foldable" id="vault-box"><button type="button" class="fold" aria-controls="vault-body"/);
  assert.match(html, /\.foldable\.folded \.fold-body \{ display:none; \}/);
  assert.match(html, /body\[data-screen="scene"\] \.narr, body\[data-screen="scene"\] \.vault \{ background:#0b142470; \}/);
  const main = SRC('src', 'pool3d', 'main.js');
  assert.match(main, /vault: document\.getElementById\('vault-body'\)/);
  assert.match(main, /try \{ localStorage\.setItem\(key, folded \? '1' : '0'\); \} catch/);
  assert.match(SRC('src', 'pool3d', 'scene.js'), /S\.moreLoungers = new Group\(\); S\.moreLoungers\.visible = false;/);
  assert.match(SRC('src', 'pool3d', 'streams-3d.js'), /S\.moreLoungers\.visible = true;/);
});

test('scenario 2 in 3D: phone moments zoomed like scenario 1 (approve, payment received, Reactive pause then stop)', () => {
  const replay = SRC('src', 'pool3d', 'replay.js');
  assert.match(replay, /function watchP4Phones\(\)/);
  assert.match(replay, /phoneMoment\(site\.owner, 'approve', \{ ref: c\.ref/);
  assert.match(replay, /phoneMoment\(site\.owner, 'paused', \{[^}]*\}, 1300, 'stopped'\)/);
  assert.match(replay, /phoneMoment\(p, 'received'/);
  assert.match(replay, /streams\.pause\(\);\s*try \{ await p4PhoneMoment\(ev\); \}/, 'the simulation waits during a moment');
  const phone = SRC('src', 'pool3d', 'phone.js');
  assert.match(phone, /kind === 'paused' \|\| kind === 'stopped'/);
  assert.match(phone, /'Stop the stream'/);
});

test('scenario 2 in 3D: a trade who has finished leaves and is hidden until one of its steps starts', () => {
  const streams = SRC('src', 'pool3d', 'streams-3d.js');
  // Back at its vehicle with no step in progress, the trade gets in (hidden); it gets out when one of its steps starts.
  assert.match(streams, /if \(\(!s \|\| !onSite\) && !p\.walking\) \{ p\.g\.visible = false; continue; \}/);
  assert.match(streams, /if \(!\(onSite && s && parked\)\) continue;/);
  assert.match(streams, /person: \(name\) => people\[name\] \?\? null,/);
});

test('3D: the homeowner stands in front of the porch step, and nothing hides a phone (line of sight cleared)', () => {
  assert.match(SRC('src', 'pool3d', 'scene.js'), /S\.owner\.g\.position\.set\(-10, 0, -3\.7\)/);
  const replay = SRC('src', 'pool3d', 'replay.js');
  assert.match(replay, /const hidden = occluders\(camAt, at, p\);/);
  assert.match(replay, /hidden\.forEach\(\(o\) => \{ o\.visible = true; \}\);/);
});

test('3D: no lamp posts in the garden; the line-of-sight check skips the floating labels', () => {
  assert.doesNotMatch(SRC('src', 'pool3d', 'scene.js'), /\[\[14\.5, 8\.7\], \[9\.9, 5\.1\]\]/);
  assert.match(SRC('src', 'pool3d', 'replay.js'), /if \(hit\.object\.isSprite\) continue;/);
});

test('3D P4: the party ends at sunset (sky, fog and light blend), back to daylight on a new run', () => {
  const scene = SRC('src', 'pool3d', 'scene.js'), replay = SRC('src', 'pool3d', 'replay.js');
  assert.match(scene, /function setDusk\(k\)/);
  assert.match(scene, /sun\.position\.lerpVectors\(SUN_DAY, SUN_DUSK, k\)/);
  assert.match(replay, /poolParty\(S\);\n    sunset\(\);/);
  assert.match(replay, /scenarioId = id;\n    daylight\(\);/);
});

test('3D: the list on the left (stages, or streams and contracts) folds in one go', () => {
  const html = SRC('pool-3d.html'), main = SRC('src', 'pool3d', 'main.js');
  assert.match(html, /id="chips-fold" aria-controls="chips chips-p4"/);
  assert.match(html, /body\.chips-folded \.chips \{ display:none; \}/);
  assert.match(main, /document\.body\.classList\.toggle\('chips-folded', folded\)/);
});

test('3D P4: shooting stars at nightfall, two or three every five seconds, stopped by daylight', () => {
  const replay = SRC('src', 'pool3d', 'replay.js');
  assert.match(replay, /if \(id === duskId && !reduced\) shootingStars\(id\);/);
  assert.match(replay, /next = 5;\n        const n = 2 \+ \(Math\.random\(\) < \.5 \? 1 : 0\);/);
});

test('3D: top-bar actions are solid buttons, fold tabs are dashed capsules', () => {
  const html = SRC('pool-3d.html');
  assert.match(html, /\.hud button\.primary \{ background:linear-gradient\(135deg,#7c3aed 0%,#5b21b6 100%\)/);
  assert.match(html, /body\[data-screen="scene"\] \.fold, body\[data-screen="scene"\] #medal-toggle,[^{]*\{\n\s*background:#0b142499; color:#c9d6e3; border:1px dashed/);
});

test('3D P4: the gold stack follows the vault, top ingots first, and is gone when the budget is spent', () => {
  const streams = SRC('src', 'pool3d', 'streams-3d.js');
  assert.match(streams, /const keep = state\.vaultLeft <= 0 \|\| !state\.budget \? 0 : Math\.ceil\(\(all \* state\.vaultLeft\) \/ state\.budget\);/);
  assert.match(streams, /S\.ingots\.forEach\(\(o, i\) => \{ o\.visible = i < keep; \}\);/);
  assert.match(SRC('src', 'pool3d', 'replay.js'), /const stack = site\.ingots\.filter\(\(o\) => o\.visible\);/);
});

test('the people who stand still at the end (party guests, homeowner, builder) keep apart and clear of the furniture', () => {
  const replay = SRC('src', 'pool3d', 'replay.js');
  const PD = Number(SRC('src', 'pool3d', 'scene.js').match(/const PW = \d+, PD = (\d+)/)[1]);
  const num = (e) => Number(new Function('PD', `return ${e}`)(PD));
  const spots = [...replay.matchAll(/model: '([a-z0-9-]+)'[^\n]*\b(at|swim): \[([^,\]]+), ([^\]]+)\]/g)]
    .map((m) => ({ who: m[1], swim: m[2] === 'swim', x: num(m[3]), z: num(m[4]) }));
  assert.equal(spots.length, 7, 'the seven guests');
  const [ox, oz] = replay.match(/const OWNER_CHEER = Object\.freeze\(\[([^,]+), ([^\]]+)\]\)/).slice(1).map(Number);
  assert.match(replay, /walk\(S\.builder, V\(0, 0, 3\.2\), 1200\)/, 'the builder stays at [0, 3.2] until the end of P1');
  const dry = [...spots.filter((s) => !s.swim), { who: 'owner', x: ox, z: oz }, { who: 'builder', x: 0, z: 3.2 }];
  const wet = spots.filter((s) => s.swim);
  for (const group of [dry, wet]) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const d = Math.hypot(group[i].x - group[j].x, group[i].z - group[j].z);
        assert.ok(d >= 1, `${group[i].who} and ${group[j].who} are ${d.toFixed(2)} m apart`);
      }
    }
  }
  // Furniture of the handover (scene.js), as rectangles [x0, z0, x1, z1]: loungers (0.7 × 1.8 m, turned on the short
  // sides), the parasol's base, the plants, the shower; a standing person needs 0.4 m around its centre.
  const lounger = (x, z, turned) => (turned ? [x - 0.9, z - 0.35, x + 0.9, z + 0.35] : [x - 0.35, z - 0.9, x + 0.35, z + 0.9]);
  const furniture = [lounger(-1.6, -3.7), lounger(0, -3.7), lounger(-5.3, -1.2, 1), lounger(-5.3, 1.2, 1), lounger(5.3, -1.6, 1),
    lounger(5.3, 0.8, 1), lounger(-3.2, -3.7), lounger(3.4, -3.7), [1.25, -4.25, 1.95, -3.55], [-5.05, -3.25, -4.55, -2.75],
    [4.55, -3.25, 5.05, -2.75], [-5.6, -1.7, -5.0, -1.1]];
  const scene = SRC('src', 'pool3d', 'scene.js');
  for (const f of ['for (const x of [-1.6, 0]) lounger(S.props, x, -3.7);', '[[-5.3, -1.2, 0xff7043, Math.PI / 2], [-5.3, 1.2, 0xfdd835, Math.PI / 2], [5.3, -1.6, 0xec407a, -Math.PI / 2], [5.3, 0.8, 0x26a69a, -Math.PI / 2],',
    "[-3.2, -3.7, 0xff7043, 0], [3.4, -3.7, 0xfdd835, 0]]", 'S.parasol.position.set(1.6, 0, -3.9)', 'for (const [x, z] of [[-4.8, -3.0], [4.8, -3.0]])', 'box(.6, .04, .6, mat.wood, S.props, -5.3, .02, -1.4);']) {
    assert.ok(scene.includes(f), `furniture moved: update this test (${f})`);
  }
  for (const p of dry) {
    for (const [x0, z0, x1, z1] of furniture) {
      const dx = Math.max(x0 - p.x, 0, p.x - x1), dz = Math.max(z0 - p.z, 0, p.z - z1);
      assert.ok(Math.hypot(dx, dz) >= 0.4, `${p.who} at [${p.x}, ${p.z}] touches the furniture at [${x0}, ${z0}, ${x1}, ${z1}]`);
    }
  }
});

test('nobody lifts their arms over their head: the end of the job and the party are danced (dance.js)', () => {
  const replay = SRC('src', 'pool3d', 'replay.js'), streams = SRC('src', 'pool3d', 'streams-3d.js');
  for (const src of [replay, streams]) {
    assert.doesNotMatch(src, /'cheer'/);
    assert.doesNotMatch(src, /p\.(arm|armL)\.rotation\.x = (p\.armL\.rotation\.x = )?Math\.PI/, 'no arm straight up');
    assert.match(src, /else if \(p\.mode === 'dance'\) dance\(p\);/);
    assert.match(src, /if \(p\.mode !== 'dance'\) stopDance\(p\);/);
  }
});
