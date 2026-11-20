// Replay of the pool project's real run in 3D: the five construction animations, the payments (the gold ingots fly
// from the vault to the trade, or back home for a refund), the phone moments, the camera moves and the "Best view"
// button (key B), the tap on a signpost, and the animation loop. Choreography of the validated design prototype, moved
// as it is. Page parameters: ?auto starts the replay at once, ?speed=N plays it N times faster, ?music=house|afro|latin
// picks the party music; under prefers-reduced-motion the replay jumps through the run without animation.
// three.js comes with the scene (scene.js, phone.js), loaded by startReplay: readReplayOptions stays importable
// without WebGL (and by node --test).

import { PARTY_MUSIC, PARTY_STYLE } from './party-music.js';
import { approverOfRun } from './run-data.js';
import { chapterHtml, chapterModel, chapterSteps, p1StageStatus, p4StepStatus } from './chapter.js';

// Who signs the approvals of each recorded run (run-data.js approverOfRun): the narration and the approval phones say it.
const P1_APPROVER = approverOfRun('P1');
const P4_APPROVER = approverOfRun('P4');

/** Reduced-motion speed: the replay runs through without visible motion. */
export const REDUCED_SPEED = 40;

/**
 * Options of the page: { auto, speed, reduced, music } from the query string and the prefers-reduced-motion media
 * query. music: the style of the party music (party-music.js), PARTY_STYLE unless ?music= names another one.
 * @param {{ search?: string, matchMedia?: (q: string) => { matches: boolean } }} env
 */
export function readReplayOptions({ search = '', matchMedia = null } = {}) {
  const params = new URLSearchParams(search);
  const reduced = Boolean(matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const asked = Number(params.get('speed'));
  const speed = reduced ? REDUCED_SPEED : (Number.isFinite(asked) && asked > 0 ? asked : 1);
  const music = Object.hasOwn(PARTY_MUSIC, params.get('music') ?? '') ? params.get('music') : PARTY_STYLE;
  return Object.freeze({ auto: params.has('auto'), speed, reduced, music });
}

/**
 * Starts the 3D replay.
 * @param {object} ui elements and data prepared by main.js: stage, narr, left, panel, chips, play, best, showProof,
 *   run (steps with stage, trade, id, amount in base units, outcome, replaces), titleOf, usdc, budget (base units),
 *   ingotUnit (base units per ingot), signRange, lockedRange, allRange, options ({ auto, speed, reduced }).
 */
export async function startReplay(ui) {
  const [{ createScene }, { createPhone }] = await Promise.all([import('./scene.js'), import('./phone.js')]);
  const { narr, left, panel, chips, play, showProof, usdc, budget, ingotUnit, lockedRange, allRange } = ui;
  const RUN = ui.run;
  const { speed: SPEED, reduced, music: MUSIC = PARTY_STYLE } = ui.options;
  const mobile = matchMedia('(pointer: coarse)').matches;
  const world = createScene({ container: ui.stage, mobile, speed: SPEED, steps: RUN, titleOf: ui.titleOf, signRange: ui.signRange });
  await world.peopleReady; // the realistic people (people.js), before the first figure is made
  const {
    THREE, V, renderer, scene, camera, controls, HOME, mesh, mat, rnd, ease, back, lerp, tweens, tween, wait, spawn,
    stepParticles, windU, trees, clouds, birds, falling, dropLeaf, streaks, puffs, puff, vaultPos, ingotGeo, posts,
    setLamp, walk, face, dance, stopDance, setBeat, pose, pop, dust, drive, rippleTex, PW, PD, DEPTH, person, setDusk,
  } = world;
  const { Vector3 } = THREE;
  const duos = await import('./duos.js');
  // Phones: three decimals when the third one counts (duos.js duoAmount: 34 000 → '0.034', never '0.03').
  const { phone, drawPhone } = createPhone(world, duos.duoAmount);
  // Lot 4b (duos.js): the trade's phone beside the homeowner's at the key moments, the same event seen from both sides.
  const { phone: phone2, drawPhone: drawPhone2 } = createPhone(world, duos.duoAmount);
  const p4Duo = duos.p4DuoData();
  // P1: a small bubble above the trade while the work waits for its approval (lot 4b).
  // 20/11: larger, and it names the trade that waits.
  const waitBubble = world.label('⏳ Waiting for approval · money locked', '#1e3a5f');
  waitBubble.scale.set(4.6, 1.15, 1); waitBubble.visible = false; scene.add(waitBubble); world.keepReadable(waitBubble);
  let bubbleOn = null, bubbleText = '';
  const bubble = (p, trade = null) => {
    bubbleOn = p; waitBubble.visible = Boolean(p);
    const text = trade ? `⏳ ${trade} · waiting for approval` : '';
    if (p && text && text !== bubbleText) {
      bubbleText = text;
      const made = world.label(text, '#1e3a5f'), fresh = made.material.map; made.material.dispose();
      waitBubble.material.map.dispose(); waitBubble.material.map = fresh; waitBubble.material.needsUpdate = true;
    }
  };
  // End of the animation (part 6 bis): what happened, the homeowner's summary, then the cockpit to check it.
  const endBox = document.getElementById('endcard');
  function endCard(id) {
    if (!endBox) return;
    if (!id) { endBox.hidden = true; return; }
    endBox.innerHTML = duos.endCardHtml(id, { run: RUN, p4: p4Duo });
    endBox.hidden = false;
    endBox.querySelector('[data-end-close]').onclick = () => { endBox.hidden = true; };
    endBox.querySelector('[data-end-replay]').onclick = () => { endBox.hidden = true; if (scenarioId === 'P4') { streams.restart(); streams.play(); play.textContent = P4_PAUSE; } else replay(); };
  }
  const [{ createBlueprint }, { createSceneChrome }, { createStreams3D, contractStatus }, { createFx }, { createQualityGovernor }, { groupsForStep, elementInfo, PLAN_ELEMENTS }, { SIMULATED, P4_SOURCE }] = await Promise.all([
    import('./blueprint.js'), import('./opening.js'), import('./streams-3d.js'), import('./fx.js'), import('./quality.js'), import('./plan-groups.js'), import('./scenarios-3d.js'),
  ]);
  // P4 replays its recorded run once liveScenarios.P4R exists (P4_SOURCE), otherwise it plays the simulation.
  const p4Real = P4_SOURCE !== SIMULATED;
  const P4_PLAY = p4Real ? 'Play the replay' : 'Play the simulation';
  const P4_PAUSE = p4Real ? 'Pause the replay' : 'Pause the simulation';
  const P4_TAG = `<span class="${p4Real ? 'real' : 'sim'}">${P4_SOURCE}</span>`;
  let site = null;
  let scenarioId = null;
  const buildSite = () => {
    fx.sound.stopParty();
    site = world.buildSite();
    // The recorded run (P1) shows its own trades, signposts and project sign; the simulated P4 brings its own trades.
    const p1 = scenarioId !== 'P4';
    for (const p of [site.builder, site.crew, site.installer]) p.g.visible = p1;
    posts.forEach((p) => { p.visible = p1; });
    world.sign.visible = p1;
  };

  // ---------- finish, technical plan, opening, P4 ----------
  const phoneLayout = matchMedia('(max-width: 760px)').matches;
  const fx = createFx(world, { mobile, reduced, soundButton: ui.sound, loading: ui.loading });
  const quality = createQualityGovernor({ threshold: 40, window: 90, initial: mobile ? 'medium' : 'high', onChange: (level) => fx.applyQuality(level) });
  fx.applyQuality(quality.level());
  const blueprint = createBlueprint(world);
  // Medallion (the same SVG plan, small, 'Plan · <step>') and the camera descent from above the plan.
  const chrome = createSceneChrome({
    medallion: ui.medallion, medalToggle: ui.medalToggle, camera, controls, home: HOME, phone: phoneLayout, reduced,
  });
  const streams = createStreams3D(world, {
    sound: fx.sound, narr, getSite: () => site,
    onStep: (groups, done, title) => { blueprint.setLit(groups, done); chrome.setPlan(groups, title); },
  });
  const vaultBox = ui.vault, vaultHtml = vaultBox.innerHTML;
  const playLabel = play.textContent;
  let busy = false;
  // Plan view from the scene: the scene holds (tweens and the P4 clock stop) and resumes where it was on the way back.
  let held = false, p4WasPlaying = false, p1Index = -1;
  /**
   * Enters the scene for a scenario: the camera comes down from above the plan; P1 replays, P4 plays. With resume
   * (back from the plan view, same scenario) the scene goes on from where it was left, camera included.
   */
  function enter(id, { resume = false } = {}) {
    endCard(null); bubble(null);
    held = false;
    if (resume && id === scenarioId) {
      document.body.dataset.scenario = id;
      blueprint.setGardenVisible(false);
      streams.show(id === 'P4');
      chrome.show();
      if (id === 'P4' && p4WasPlaying) { streams.play(); play.textContent = P4_PAUSE; }
      fx.hideLoading();
      return;
    }
    scenarioId = id;
    daylight();
    document.body.dataset.scenario = id;
    blueprint.setGardenVisible(false);
    streams.show(id === 'P4');
    if (!busy) buildSite();
    blueprint.setLit([]);
    chrome.descend({ ownFlight: id === 'P4' || busy });
    if (id === 'P4') {
      vaultBox.innerHTML = `<b id="p4vault">${streams.vaultText()}</b> · test USDC<br><small>${P4_TAG} · ${p4Real ? 'proofs in the plan view' : 'no recorded run'}</small>`;
      chrome.setPlan([], 'Setting out & excavation');
      streams.restart();
      play.textContent = P4_PAUSE;
    } else {
      play.textContent = playLabel;
      vaultBox.innerHTML = vaultHtml;
      chrome.setPlan(groupsForStep('P1', 'Deposit'), 'Deposit');
      replay();
    }
    // The page shows the loading screen again before entering (main.js enterScene). When the scene already drew its
    // first frame (planning in 3D first, then Replay), no new first frame will hide it: hide it here.
    if (!firstFrame) fx.hideLoading();
  }
  /** Leaves the scene (back to the plan view or to the entry). */
  function leave({ hold = false } = {}) {
    held = hold;
    p4WasPlaying = streams.isPlaying();
    streams.pause();
    chrome.hide();
    blueprint.setGardenVisible(true);
    panel.style.display = 'none';
  }
  // Lights the groups of a stage of the recorded run on the plan; finished stages keep a soft tint.
  const lightP1 = (i) => {
    const title = (s) => (s.replaces ? 'Heating · new installer' : s.stage);
    blueprint.setLit(groupsForStep('P1', title(RUN[i])), RUN.slice(0, i).flatMap((s) => groupsForStep('P1', title(s))));
    chrome.setPlan(groupsForStep('P1', title(RUN[i])), title(RUN[i]));
  };

  let remaining = budget;
  // Pay = the ingots themselves fly from the vault stack to the trade (or back home for a refund).
  async function pay(S, amount, to, arc = 5) {
    const n = Math.round(amount / ingotUnit), batch = S.ingots.splice(S.ingots.length - n, n).reverse();
    await Promise.all(batch.map((o, i) => wait(i * 140).then(() => { const from = o.position.clone(); const r0 = o.rotation.y;
      return tween(1150, k => { const e = ease(k); o.position.lerpVectors(from, to, e); o.position.y += Math.sin(Math.PI * e) * arc; o.rotation.set(e * 6, r0 + e * 3, 0); o.scale.setScalar(1 - .5 * Math.max(0, e - .8) / .2); });
    }).then(() => o.parent.remove(o))));
    remaining -= amount; left.textContent = usdc(remaining);
  }
  // Camera moves: the latest move wins (a "Best view" click never fights a stage move), and every stage move is
  // remembered as the best view of that moment.
  let camId = 0, bestView = { pos: HOME.pos.clone(), target: HOME.target.clone() };
  async function shot(pos, target, ms = 1300, remember = true) {
    const id = ++camId; if (remember) bestView = { pos: pos.clone(), target: target.clone() };
    const p0 = camera.position.clone(), t0 = controls.target.clone(); controls.enabled = false;
    await tween(ms, k => { if (id !== camId) return; const e = ease(k); camera.position.lerpVectors(p0, pos, e); controls.target.lerpVectors(t0, target, e); });
    if (id === camId) controls.enabled = true;
  }
  window.__cam = (x, y, z, tx, ty, tz) => shot(V(x, y, z), V(tx, ty, tz), 10, false); // hook for screenshots
  ui.best.onclick = () => shot(bestView.pos, bestView.target, 900, false);
  addEventListener('keydown', e => { if (e.key === 'b' || e.key === 'B') shot(bestView.pos, bestView.target, 900, false); });

  // ---------- phones: the homeowner signs on a phone, the trades see their wallet credited ----------
  // One large phone pops up in front of the person and faces the camera; the camera zooms on it.
  const wallets = {};
  // Top-level objects crossed by the line camera → phone (and by two lines just beside it), except the person and the
  // ground: what would hide the phone.
  const sightRay = new THREE.Raycaster();
  function occluders(from, to, p) {
    const found = new Set();
    const dir = to.clone().sub(from);
    const len = dir.length(); dir.normalize();
    const side = V(dir.z, 0, -dir.x).multiplyScalar(.35);
    for (const off of [V(0, 0, 0), side, side.clone().negate()]) {
      sightRay.set(from.clone().add(off), dir); sightRay.far = len - .3; sightRay.camera = camera;
      for (const hit of sightRay.intersectObjects(scene.children, true)) {
        if (hit.object.isSprite) continue; // labels float above, they never hide a phone
        let o = hit.object;
        while (o.parent && o.parent !== scene && o.parent !== site.root && !o.parent.userData?.container && o.parent.type !== 'Scene') o = o.parent;
        if (o === p.g || o === phone || o === phone2 || o === site.root || o.userData?.container || !o.visible) continue;
        if (o.isMesh && o.geometry?.type === 'PlaneGeometry' && hit.point.y < .2) continue;
        found.add(o);
      }
    }
    return [...found].filter((o) => !o.userData?.ground && o !== scene);
  }
  // d.pair (a duo, duos.js): the other side of the moment, { kind, d } or a 'card' screen, drawn on the second phone
  // at the right of the first one; the camera steps back to frame both.
  // d.pairAt (a person on the site): the other side is shown next to that person instead, right after the first phone,
  // so each phone opens beside whoever holds it. Without it (or if that person is not on the site), the duo as above;
  // d.pairAppears (P4, a trade not arrived yet): that trade appears by its vehicle for its phone (streams-3d.js).
  async function phoneMoment(p, kind, d, hold = 1100, after = null) {
    if (d.pair && d.pairAt && d.pairAt !== p && (d.pairAt.g.visible || d.pairAppears)) {
      const { pair: other, pairAt, pairAppears, ...first } = d;
      await phoneMoment(p, kind, first, hold, after);
      const o = other.kind ? other : { kind: 'card', d: other };
      return phoneMoment(pairAt, o.kind, o.d, hold);
    }
    drawPhone(kind, d);
    const pair = d.pair ? (d.pair.kind ? d.pair : { kind: 'card', d: d.pair }) : null;
    if (pair) drawPhone2(pair.kind, pair.d);
    // Framing: the person and the phone held up beside them. Near the house the camera comes from the garden side,
    // so no vehicle or smoke sits between the camera and the homeowner.
    const o = p.g.position.clone();
    const dir = (p === site.owner && o.z < -3 ? V(-.4, 0, 1) : camera.position.clone().sub(o).setY(0)).normalize();
    const side = V(dir.z, 0, -dir.x);
    const at = o.clone().add(V(0, 1.5, 0)).addScaledVector(dir, .5).addScaledVector(side, .5);
    const look = o.clone().add(V(0, 1.45, 0)).addScaledVector(side, .3);
    if (pair) { at.addScaledVector(side, -.45); phone2.position.copy(at).addScaledVector(side, .9); look.copy(at).addScaledVector(side, .45).setY(at.y - .05); }
    phone.position.copy(at); phone.scale.setScalar(.001); phone.visible = true;
    phone2.scale.setScalar(.001); phone2.visible = Boolean(pair);
    const was = p.mode; p.mode = 'phone'; face(p, o.x + dir.x + side.x * .5, o.z + dir.z + side.z * .5);
    // Close enough for the screen to be read (about half the height of the view): the orbit's minimum distance is
    // lifted for the moment, then put back.
    const camAt = look.clone().addScaledVector(dir, pair ? 4.2 : 3.6).add(V(0, pair ? .2 : .3, 0));
    const minDistance = controls.minDistance; controls.minDistance = 1.5;
    // The camera aims a little above the phone, so the phone sits lower in the view, under the story caption.
    look.y += .3;
    // Nothing between the camera and the phone: a lamp post, a tree or a sign in the line of sight is hidden for the moment.
    const hidden = occluders(camAt, at, p);
    if (pair) hidden.push(...occluders(camAt, phone2.position, p).filter((o) => !hidden.includes(o)));
    hidden.forEach((o) => { o.visible = false; });
    await Promise.all([shot(camAt, look, 800, false), tween(450, k => { phone.scale.setScalar(Math.max(.001, back(k) * .7)); if (pair) phone2.scale.setScalar(Math.max(.001, back(k) * .7)); })]);
    window.__phone = `${kind}:${d.id || d.ref || 'new'}${pair ? `+${pair.kind === 'card' ? pair.d.side : pair.kind}` : ''}`; (window.__phoneLog ??= []).push(window.__phone); await wait(hold); window.__phone = '';
    if (after) { drawPhone(kind, d, true); await wait(350); drawPhone(after, d); await wait(900); }
    await tween(250, k => { phone.scale.setScalar(Math.max(.001, .7 * (1 - k))); phone2.scale.setScalar(Math.max(.001, .7 * (1 - k))); }); phone.visible = false; phone2.visible = false; p.mode = was === 'phone' ? 'idle' : was;
    hidden.forEach((o) => { o.visible = true; });
    await shot(bestView.pos, bestView.target, 700, false);
    controls.minDistance = minDistance;
  }
  // The person of a P1 trade on the site.
  const tradePerson = (trade) => ({ 'Pool builder': site.builder, 'Excavation crew': site.crew, 'New heating installer': site.installer2, 'Heating installer': site.installer }[trade] ?? site.builder);
  async function approveAndPay(s, who) {
    bubble(null);
    // Who signs: read from the recorded run (Who approves, a wallet apart from the homeowner, or the homeowner).
    narr.textContent = `${P1_APPROVER.name} signs off “${s.stage}” on their phone: one tap.`;
    await phoneMoment(site.owner, 'approve', { ...s, role: P1_APPROVER.phone }, 1000, 'approved');
    narr.textContent = `Reactive sees the approval on Sepolia and pays ${usdc(s.amount)} to the ${s.trade.toLowerCase()} on Sepolia.`;
    await pay(site, s.amount, who.g.position.clone().setY(1.2));
    wallets[s.trade] = (wallets[s.trade] || 0) + s.amount;
    narr.textContent = `The ${s.trade.toLowerCase()}'s wallet is credited: +${usdc(s.amount)} test USDC. The homeowner did nothing else.`;
    const duo = duos.p1PaidDuo(s, wallets[s.trade]);
    await phoneMoment(site.owner, 'card', { ...duo.home, id: s.id, pair: duo.trade, pairAt: who }, 1500);
  }
  // The refunded stage is locked again for a new heating installer, who installs the equipment.
  async function relock(S, s) {
    S.owner.mode = S.builder.mode = 'idle';
    narr.textContent = `The homeowner hires a new heating installer and locks the ${usdc(s.amount)} again from their phone: escrow #${s.id}.`;
    await shot(V(-4, 6, 4), V(-9.5, 1, -4.6));
    await phoneMoment(S.owner, 'lock', s, 1000, 'locked');
    const from = S.owner.g.position.clone().setY(1.3);
    const n = Math.max(1, Math.round(s.amount / ingotUnit));
    await Promise.all(Array.from({ length: n }, (_, i) => i).map(i => { const o = mesh(ingotGeo, mat.gold, S.root, from.x, from.y, from.z); o.rotation.y = Math.PI / 2; S.ingots.push(o);
      const to = V(vaultPos.x + (i - (n - 1) / 2) * .29, .26, vaultPos.z + 2.06);
      return wait(i * 140).then(() => tween(1150, k => { const e = ease(k); o.position.lerpVectors(from, to, e); o.position.y += Math.sin(Math.PI * e) * 4; o.rotation.x = (1 - e) * 6; })); }));
    remaining += s.amount; left.textContent = usdc(remaining);
    narr.textContent = 'The new heating installer comes and fits the filtration, the pump and the heat pump.';
    await shot(V(13, 6, 4.5), V(6.4, .8, -3.4));
    S.installer2.g.visible = true;
    await walk(S.installer2, V(8.7, 0, -2.4), 2600);
    // On arrival, the new installer's phone: the amount locked again is reserved for them.
    await phoneMoment(S.installer2, 'card', { ...duos.p1RelockDuo(s).trade, id: s.id }, 1300);
    face(S.installer2, 6.8, -4); S.installer2.mode = 'work';
    for (const e of S.equip) { e.visible = true; spawn(e, V(0, 0, 0), { floor: .1, bounce: .3 }); await wait(380); }
    for (const pp of S.pipes) { pp.visible = true; await tween(650, k => { pp.scale.z = Math.max(.001, ease(k)); }); }
    await wait(700); S.installer2.mode = 'idle'; S.fanOn = true;
    await wait(800);
  }

  // ---------- the five construction animations ----------
  const STAGES = {
    async Deposit(S) {
      narr.textContent = 'Stage 1 · Deposit. The pool builder sets out the site and the materials are delivered.';
      await shot(V(5, 7, 18), V(-2, 0, 5));
      S.truck.visible = true;
      await Promise.all([drive(S.truck, -22, -1, 2800), walk(S.builder, V(5, 0, 3.6), 2800)]);
      face(S.builder, -1, 8.6);
      await tween(800, k => { S.truck.bed.rotation.z = .6 * ease(k); });
      for (const c of S.truck.cargo.slice().reverse()) {
        S.root.attach(c); S.pallets.push(spawn(c, V(-2.6 - Math.random(), .8, rnd(-.4, .4)), { floor: 0, bounce: .3 }));
        await wait(280);
      }
      await tween(600, k => { S.truck.bed.rotation.z = .6 * (1 - ease(k)); });
      drive(S.truck, -1, 24, 2600, k => k * k).then(() => S.truck.visible = false);
      S.builder.mode = 'work';
      for (const s of S.stakes) { await walk(S.builder, V(s.position.x * 1.15, 0, s.position.z * 1.3), 700); face(S.builder, s.position.x, s.position.z); s.visible = true; dust(s.position.clone().setY(.2), 5); await tween(380, k => s.scale.y = Math.max(.001, back(k))); }
      S.builder.mode = 'idle';
      for (const s of S.strings) { s.visible = true; await tween(350, k => s.scale.x = Math.max(.001, k)); }
      const c0 = new THREE.Color(0x9cc884), c1 = new THREE.Color(0x9a7a58);
      await tween(700, k => S.plug.material.color.lerpColors(c0, c1, k));
      await walk(S.builder, V(1, 0, 3.6), 900); face(S.builder, 0, 0);
      S.kit.visible = true; await pop(S.kit, 600);
    },
    async Excavation(S) {
      narr.textContent = 'Stage 2 · Excavation. The excavation crew digs the pool and piles the earth.';
      await shot(V(1, 7, 12.5), V(-3.5, -.5, 1.5));
      S.ex.g.visible = true;
      await Promise.all([drive(S.ex.g, -22, -6.6, 2800), walk(S.crew, V(-8.8, 0, 2.6), 2800)]);
      face(S.crew, -4, 0); S.crew.mode = 'wait';
      const marks = S.strings.concat(S.stakes);
      await tween(300, k => marks.forEach(s => s.scale.setScalar(Math.max(.001, 1 - k))));
      S.ex.working = true;
      for (let cycle = 0; cycle < 3; cycle++) {
        await pose(S.ex, { yaw: 0, b: -.25, s: -.55, k: -.1 }, 650);
        if (cycle === 0) { S.plug.visible = false; S.pit.visible = true; }
        const tip = new Vector3(); S.ex.bucket.getWorldPosition(tip); dust(tip, 8);
        const d0 = S.depth, d1 = DEPTH * (cycle + 1) / 3;
        await Promise.all([pose(S.ex, { k: 1.1, s: -1.3 }, 650), tween(650, k => S.setDepth(lerp(d0, d1, k)))]);
        await pose(S.ex, { b: .7, s: -1.1 }, 550);
        await pose(S.ex, { yaw: -Math.PI / 2 }, 650);
        await pose(S.ex, { k: -1.3 }, 300);
        S.ex.bucket.getWorldPosition(tip);
        for (let i = 0; i < 10; i++) {
          const clod = mesh(new THREE.DodecahedronGeometry(rnd(.14, .26), 0), mat.dirt, scene, tip.x, tip.y - .3, tip.z);
          spawn(clod, V(rnd(-.75, .75), rnd(0, 1), rnd(-.75, .75)), { floor: S.pile.scale.y * .8, spin: V(6, 0, 6), removeOnLand: true,
            onLand: () => { const s = Math.min(1, S.pile.scale.x + .035); S.pile.scale.set(s, Math.min(1.2, S.pile.scale.y + .04), s); } });
        }
        await pose(S.ex, { yaw: 0, k: -.6 }, 650);
      }
      await pose(S.ex, { b: .55, s: -1.25, k: -.6 }, 500); S.ex.working = false;
      drive(S.ex.g, -6.6, -24, 2600, k => k * k).then(() => S.ex.g.visible = false);
      S.crew.mode = 'idle'; walk(S.crew, V(-9.5, 0, 6.5), 1400).then(() => face(S.crew, 0, 0));
    },
    async ['Pool shell & liner'](S) {
      narr.textContent = 'Stage 3 · Pool shell & liner. The pool builder pours the floor, raises the walls, lays the liner and the coping.';
      await shot(V(6, 9.5, 9.5), V(0, -1, 0));
      S.mixer.visible = S.barrow.visible = true; pop(S.mixer, 600); pop(S.barrow, 600); S.mixerOn = true;
      await walk(S.builder, V(0, 0, 3.2), 1200); face(S.builder, 0, 0); S.builder.mode = 'work';
      S.pallets.forEach(p => tween(800, k => p.scale.setScalar(Math.max(.001, 1 - k))));
      S.slab.visible = true; await tween(1200, k => { S.slab.scale.x = Math.max(.001, ease(k)); });
      S.shell.visible = true; await tween(1300, k => { const h = Math.max(.001, DEPTH * ease(k)); S.shell.scale.y = h; S.shell.position.y = -DEPTH + h / 2; });
      S.liner.visible = true; await tween(1300, k => { S.liner.scale.x = Math.max(.001, ease(k)); S.liner.position.x = -(PW - .2) / 2 * (1 - ease(k)); });
      S.steps.visible = true; S.poolLights.forEach(l => l.visible = true);
      const spots = [];
      for (let i = 0; i < 9; i++) { const x = -PW / 2 + .45 + i * (PW - .9) / 8; spots.push([x, -PD / 2 - .25, 0], [x, PD / 2 + .25, 0]); }
      for (const z of [-1.5, -.5, .5, 1.5]) spots.push([-PW / 2 - .25, z, 1], [PW / 2 + .25, z, 1]);
      for (const [i, [x, z, rot]] of spots.entries()) {
        const c = world.rbox(rot ? 1.0 : .95, .12, .5, .03, mat.stone, S.root, x, 3.5, z); if (rot) c.rotation.y = Math.PI / 2;
        spawn(c, V(0, 0, 0), { floor: .06, bounce: .3 }); S.coping.push(c);
        if (i % 2) await wait(110);
      }
      await wait(900); S.builder.mode = 'idle'; S.mixerOn = false;
    },
    async ['Filtration, pump & heating'](S, s) {
      narr.textContent = 'Stage 4 · Filtration, pump & heating. The heating installer never shows up…';
      await shot(V(14, 7, 5), V(7, 1, -4));
      S.pad.visible = true; S.ghost.visible = true; S.installer.mode = 'wait';
      await pop(S.clock, 600);
      await tween(3200, k => { S.hand.rotation.z = -k * Math.PI * 4; S.gm.opacity = .35 + .45 * Math.abs(Math.sin(k * 18)); });
      S.ring.material.color.set(0xd84315); S.gm.color.set(0xd84315);
      narr.textContent = `Deadline passed, nothing delivered. The Reactive cron refunds ${usdc(s.amount)} to the homeowner. Nobody had to do anything.`;
      await shot(V(1, 8, 9), V(-7, 1, -6), 1100);
    },
    async Handover(S) {
      narr.textContent = 'Stage 5 · Handover. The pool is filled and handed over to the homeowner.';
      await shot(V(9, 7.5, 10.5), V(0, -.3, -1));
      for (const o of [S.kit, S.mixer, S.barrow]) tween(600, k => o.scale.setScalar(Math.max(.001, 1 - ease(k)))).then(() => o.visible = false);
      S.water.visible = S.waterTop.visible = true;
      await tween(2600, k => { const h = Math.max(.001, (DEPTH - .18) * ease(k)); S.water.scale.y = h; S.water.position.y = -DEPTH + h / 2; S.waterTop.position.y = -DEPTH + h + .005;
        S.poolLights.forEach(l => l.material.emissiveIntensity = 2 * k); });
      S.steamUntil = t + 4; tween(1600, k => S.water.material.color.lerpColors(new THREE.Color(0x3fd0e8), new THREE.Color(0x5fdcef), k));
      narr.textContent = 'Stage 5 · Handover. The heat pump warms the water; the pool is handed over to the homeowner.';
      await pop(S.ladder, 450); await pop(S.props, 650);
      await walk(S.owner, V(OWNER_CHEER[0], 0, OWNER_CHEER[1]), 2200); face(S.owner, 0, 0);
      S.builder.mode = 'dance'; face(S.builder, ...OWNER_CHEER); S.owner.mode = 'dance';
      confetti();
      poolParty(S);
      await wait(1200);
    },
  };

  // Confetti over the pool: the end of the job.
  function confetti() {
    const colors = [0xf57c00, 0x1e88e5, 0xfbc02d, 0x2e7d32, 0xd81b60];
    for (let i = 0; i < 80; i++) {
      const c = mesh(new THREE.PlaneGeometry(.18, .1), new THREE.MeshBasicMaterial({ color: colors[i % 5], side: THREE.DoubleSide }), scene, 0, 2.5, 0);
      spawn(c, V(rnd(-3, 3), rnd(4, 8), rnd(-2, 2)), { floor: .05, spin: V(rnd(0, 8), 0, rnd(0, 8)), ttl: 3.5 });
    }
  }
  // Pool party once the pool is handed over: guests in the party T-shirt (the names of the two chains) come in from the gate; two dive in
  // and dance in the water, the others by the edge; a beach ball floats on the water. Built on the site, so the next replay
  // (buildSite) clears them.
  // Where people stand still at the end: each spot keeps at least a metre from the others (the builder dances at
  // [0, 3.2]) and stays clear of the loungers, the parasol, the plants and the shower (tests/pool3d-p4-hints.test.mjs).
  // The homeowner dances between the two loungers of the near side (P1 and P4), in front of the pool edge.
  const OWNER_CHEER = Object.freeze([-2.4, -2.55]);
  const GUESTS = Object.freeze([
    { model: 'swim-f1', shirt: 0xffffff, legs: 0x4a6f9c, print: true, energy: .5, hair: 0x3e2723, longHair: true, hat: null, at: [-3.4, PD / 2 + 1.0] },
    { model: 'swim-m1', shirt: 0xffffff, legs: 0x4a6f9c, print: true, energy: .95, hair: 0x212121, hat: null, skinTone: 0xc68642, swim: [-1.4, 0.5] },
    { model: 'swim-f2', shirt: 0xffffff, legs: 0x4a6f9c, print: true, energy: .9, hair: 0xd7a35b, longHair: true, hat: null, swim: [1.5, -0.4] },
    { model: 'swim-m2', shirt: 0xffffff, legs: 0x4a6f9c, print: true, energy: .65, hair: 0x5d4037, hat: null, at: [3.4, PD / 2 + 1.0] },
    { model: 'swim-f3', shirt: 0xffffff, legs: 0x4a6f9c, print: true, energy: .8, hair: 0x8d5524, longHair: true, hat: null, skinTone: 0x8d5524, at: [1.7, PD / 2 + 1.4] },
    { model: 'guest-m', shirt: 0xffffff, legs: 0x4a6f9c, print: true, energy: .45, hat: 0xf0d58c, at: [-6.6, 0.2] },
    { model: 'guest-f', shirt: 0xffffff, legs: 0x4a6f9c, print: true, energy: .9, hair: 0x6d4c41, longHair: true, hat: null, at: [6.6, 2.4] },
  ]);
  const SWIM_Y = -1.25;
  async function poolParty(S) {
    if (S.party) return;
    S.party = [];
    await world.partyReady; // swimmers and guests (people.js), loaded in the background
    if (S !== site) return; // the site was rebuilt meanwhile
    fx.sound.party(MUSIC); // heard once the sound is on
    const ball = new THREE.Group(); ball.position.set(0.3, -0.05, 0.6); S.root.add(ball);
    [0xffffff, 0xe53935, 0x1e88e5, 0xfdd835].forEach((c, i) => mesh(new THREE.SphereGeometry(0.22, 16, 12, i * Math.PI / 2, Math.PI / 2), new THREE.MeshStandardMaterial({ color: c, roughness: .5 }), ball, 0, 0, 0));
    S.ball = ball;
    await Promise.all(GUESTS.map(async (o, i) => {
      const p = person(o);
      p.g.position.set(13 + (i % 2) * 0.8, 0, 10 - i * 0.4);
      S.people.push(p); S.party.push(p);
      await wait(i * 450);
      const [x, z] = o.swim ?? o.at;
      if (o.swim) {
        await walk(p, V(x, 0, PD / 2 + 0.5), 3200);
        const from = p.g.position.clone(), to = V(x, SWIM_Y, z);
        await tween(700, (k) => { p.g.position.lerpVectors(from, to, k); p.g.position.y += Math.sin(Math.PI * k) * 1.4; p.g.rotation.x = k * 0.6; });
        // In the water they dance like the others (dance.js, about their level in the pool), facing the guests on the edge.
        p.g.rotation.x = 0; p.baseY = SWIM_Y; face(p, x, PD / 2 + 1.2); p.mode = 'dance';
        dust(V(x, -0.15, z), 10);
      } else {
        await walk(p, V(x, 0, z), 3200);
        face(p, 0, 0); p.mode = 'dance';
      }
    }));
  }

  // P4 phone moments, zoomed like P1's: a task step done → Who approves (from the record) signs off, then the trade sees the payment; the
  // stream Reactive paused → the homeowner is alerted and stops it; a stream settled → the trade sees what flowed. The
  // simulation waits during each moment (one at a time, in order).
  const p4Phones = { prev: null, queue: [], busy: false, wallets: {}, opened: new Set(), bought: false };
  // Lot 4b: the stream of the record behind a simulated step (the second landscaper's is the re-locked one).
  const recordStream = (step) => p4Duo?.streams.find((x) => x.step === step.n && x.relocked === Boolean(step.replacedBy)) ?? null;
  const contractOf = (step, replacement = false) => ui.p4Contracts?.contracts?.find((c) => c.step === step.n && (c.mode === 'task' || Boolean(c.relocked) === replacement)) ?? null;
  async function p4PhoneMoment(ev) {
    const { step } = ev;
    // Duos (duos.js): the first direct purchase, a continuous payment that opens, the warranty released by Reactive.
    if (ev.kind === 'purchase') {
      if (!p4Duo?.purchase) return;
      const duo = duos.p4PurchaseDuo(p4Duo.purchase);
      narr.textContent = `The homeowner buys the ${p4Duo.purchase.label.toLowerCase()} directly: the supplier is paid on delivery, from the vault.`;
      await phoneMoment(site.owner, 'card', { ...duo.home, ref: 'purchase', pair: duo.trade }, 1500);
      return;
    }
    if (ev.kind === 'open' || ev.kind === 'retention') {
      const rs = recordStream(step);
      if (!rs) return;
      const open = ev.kind === 'open';
      const duo = open ? duos.p4StreamDuo(rs, step.title) : duos.p4RetentionDuo(rs, step.title);
      narr.textContent = open
        ? `A continuous payment opens for the ${rs.label.toLowerCase()}: ${duo.trade.big} test USDC reserved for them at most, paid by the day while they check in.`
        : `Warranty over: Reactive releases the ${rs.retentionBps / 100} % held back to the ${rs.label.toLowerCase()} (+${duos.duoAmount(rs.retentionReleased)} test USDC).`;
      await phoneMoment(site.owner, 'card', { ...duo.home, ref: `${open ? 'stream' : 'warranty'} ${rs.id}`, pair: duo.trade, pairAt: streams.person(rs.label), pairAppears: true }, 1500);
      return;
    }
    if (ev.kind === 'pause') {
      const c = contractOf(step);
      if (!c) return;
      // What the trade keeps: the recorded run's figure (both phones show the same), the simulation's otherwise.
      const rs = recordStream(step);
      const kept = Number(rs?.paid ?? step.paid ?? c.paid);
      const pair = rs ? duos.p4PausedTrade(rs, step.title) : null;
      await phoneMoment(site.owner, 'paused', { ref: c.ref, stage: step.title, trade: step.artisan, amount: kept, back: Number(c.amount) - kept, amountText: duos.duoAmount(kept), backText: duos.duoAmount(Number(c.amount) - kept), pair, pairAt: streams.person(step.artisan) }, 1300, 'stopped');
      return;
    }
    const replaced = Boolean(step.replacedBy);
    const c = contractOf(step, replaced);
    if (!c) return;
    const who = replaced ? step.replacedBy : step.artisan;
    const p = streams.person(who);
    const amount = Number(c.paid ?? c.amount);
    if (c.mode === 'task') await phoneMoment(site.owner, 'approve', { ref: c.ref, stage: step.title, trade: who, amount, role: P4_APPROVER.phone }, 900, 'approved');
    if (!p) return;
    p4Phones.wallets[who] = (p4Phones.wallets[who] ?? 0) + amount;
    await phoneMoment(p, 'received', { ref: c.ref, stage: step.title, who, amount, balance: p4Phones.wallets[who],
      note: c.mode === 'task' ? undefined : 'Paid by the second while the work went on. Settled by Reactive.' }, 1100);
    // A stream with a retention: the warranty is over, Reactive releases what it held back (record: retentionReleased).
    const rs = c.mode === 'stream' ? recordStream(step) : null;
    if (rs && BigInt(rs.retentionReleased) > 0n) await p4PhoneMoment({ kind: 'retention', step });
  }
  async function runP4Phones() {
    if (p4Phones.busy) return;
    p4Phones.busy = true;
    while (p4Phones.queue.length && scenarioId === 'P4') {
      const ev = p4Phones.queue.shift();
      const was = streams.isPlaying();
      streams.pause();
      try { await p4PhoneMoment(ev); } catch (e) { console.error(e); }
      if (was && scenarioId === 'P4') { streams.play(); play.textContent = P4_PAUSE; }
    }
    p4Phones.busy = false;
  }
  function watchP4Phones() {
    const st = streams.state();
    const prev = p4Phones.prev;
    if (!st) return;
    if (!prev || st.t < prev.t) { p4Phones.prev = st; if (prev) { p4Phones.queue.length = 0; p4Phones.wallets = {}; p4Phones.opened.clear(); p4Phones.bought = false; endCard(null); } return; }
    if (!p4Phones.bought && st.deliveries?.[0]?.delivered && !prev.deliveries?.[0]?.delivered) { p4Phones.bought = true; p4Phones.queue.push({ kind: 'purchase' }); }
    st.steps.forEach((cur, i) => {
      const was = prev.steps[i];
      if (!was) return;
      if (!was.paused && cur.paused) p4Phones.queue.push({ kind: 'pause', step: cur });
      const key = [cur.n, cur.trade].join(':');
      if (cur.mode === 'by-the-day' && cur.state === 'flowing' && !p4Phones.opened.has(key)) { p4Phones.opened.add(key); p4Phones.queue.push({ kind: 'open', step: cur }); }
      if (was.state !== 'done' && cur.state === 'done') p4Phones.queue.push({ kind: 'done', step: cur });
    });
    p4Phones.prev = st;
    if (p4Phones.queue.length) runP4Phones();
  }

  // P4: once the last step is done the homeowner walks to the pool and dances with the trades, under confetti.
  let p4Celebrated = false;
  async function celebrateP4() {
    const S = site;
    await walk(S.owner, V(OWNER_CHEER[0], 0, OWNER_CHEER[1]), 2200); face(S.owner, 0, 0);
    S.owner.mode = 'dance';
    confetti();
    poolParty(S);
    sunset();
    endCard('P4');
  }
  // The party ends the day: the sun goes down slowly over the garden (sky, fog and light blend to the sunset).
  let duskId = 0;
  async function sunset() {
    const id = ++duskId;
    await tween(12000, (k) => { if (id === duskId) setDusk(ease(k)); });
    if (id === duskId && !reduced) shootingStars(id);
  }
  function daylight() { duskId++; setDusk(0); }
  // Nightfall: two or three shooting stars cross the sky every five seconds (real time, whatever the speed), until
  // the scene goes back to daylight. Each one is a thin streak facing the camera, far in front of it, above the garden.
  let starTex = null;
  function shootingStars(id) {
    if (!starTex) {
      const c = document.createElement('canvas'); c.width = 128; c.height = 8; const g = c.getContext('2d');
      const gr = g.createLinearGradient(0, 0, 128, 0); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(.85, 'rgba(255,244,220,.8)'); gr.addColorStop(1, 'rgba(255,255,255,1)');
      g.fillStyle = gr; g.fillRect(0, 2, 128, 4); starTex = new THREE.CanvasTexture(c);
    }
    const live = [];
    let next = 0.6;
    const spawnStar = () => {
      const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd);
      const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();
      const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
      const start = camera.position.clone().addScaledVector(fwd, 60).addScaledVector(right, rnd(-28, 28)).addScaledVector(up, rnd(14, 24));
      const dir = right.clone().multiplyScalar(Math.random() < .5 ? -1 : 1).addScaledVector(up, -rnd(.35, .6)).normalize();
      const m = new THREE.Mesh(new THREE.PlaneGeometry(9, .14), new THREE.MeshBasicMaterial({ map: starTex, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
      m.position.copy(start); m.quaternion.copy(camera.quaternion);
      // the streak lies along its direction, as seen from the camera: rotate it in the camera plane
      m.rotateZ(Math.atan2(dir.dot(up), dir.dot(right)));
      m.renderOrder = -1; scene.add(m);
      live.push({ m, dir, life: 0, dur: rnd(.7, 1.1), speed: rnd(26, 36) });
    };
    tweens.push((dt) => {
      const real = dt / SPEED;
      if (id !== duskId) { live.forEach((s) => { scene.remove(s.m); s.m.geometry.dispose(); s.m.material.dispose(); }); return true; }
      next -= real;
      if (next <= 0) {
        next = 5;
        const n = 2 + (Math.random() < .5 ? 1 : 0);
        for (let i = 0; i < n; i++) setTimeout(() => { if (id === duskId) spawnStar(); }, i * rnd(250, 700));
      }
      for (let i = live.length - 1; i >= 0; i--) {
        const s = live[i]; s.life += real;
        const k = s.life / s.dur;
        s.m.position.addScaledVector(s.dir, s.speed * real);
        s.m.material.opacity = k < .2 ? k / .2 : Math.max(0, 1 - (k - .2) / .8);
        if (k >= 1) { scene.remove(s.m); s.m.geometry.dispose(); s.m.material.dispose(); live.splice(i, 1); }
      }
      return false;
    });
  }

  // ---------- replay of the real run ----------
  window.__progress = 'ready';
  async function replayRun() {
    if (busy) return; busy = true; play.disabled = true; ui.change.disabled = true; panel.style.display = 'none';
    for (const k in wallets) delete wallets[k]; phone.visible = false; phone2.visible = false; endCard(null);
    buildSite(); remaining = budget; left.textContent = usdc(budget); posts.forEach(p => setLamp(p, 0x9aa3a8)); posts.forEach(p => p.lamp.material.emissiveIntensity = 0);
    chips.forEach(c => c.className = '');
    narr.textContent = `The homeowner locks ${usdc(budget)} test USDC once: five escrows, ${lockedRange}, one per stage.`;
    await shot(HOME.pos, HOME.target, 900); await wait(1400);
    // 1 · Lock, seen from both sides: the homeowner's budget locked, the first trade's money reserved before the work.
    const lockDuo = duos.p1LockDuo(RUN, budget);
    narr.textContent = `Locked before any work: the ${lockDuo.trade.who.toLowerCase()} sees ${lockDuo.trade.big} test USDC reserved for them. Nobody can take it back.`;
    await phoneMoment(site.owner, 'card', { ...lockDuo.home, id: 'lock', pair: lockDuo.trade, pairAt: tradePerson(lockDuo.trade.who) }, 1800);
    for (const [i, s] of RUN.entries()) {
      window.__progress = s.stage; p1Index = i; chips.forEach((c, j) => c.classList.toggle('active', i === j)); lightP1(i);
      const who = tradePerson(s.trade);
      if (s.outcome === 'RELEASED') bubble(who, s.trade);
      if (s.replaces) await relock(site, s); else if (STAGES[s.stage]) await STAGES[s.stage](site, s);
      if (s.outcome === 'RELEASED') {
        await approveAndPay(s, who);
        setLamp(posts[i], 0x2e9e6b); chips[i].classList.add('paid');
      } else if (s.outcome === 'REFUNDED') {
        await pay(site, s.amount, V(-10, 1.2, -4.6), 4);
        setLamp(posts[i], 0xe08a3c); chips[i].classList.add('refunded');
        await tween(500, k => site.clock.scale.setScalar(Math.max(.001, 1 - k))); site.ghost.visible = false;
        wallets.Homeowner = (wallets.Homeowner || 0) + s.amount;
        narr.textContent = `The homeowner's wallet gets ${usdc(s.amount)} back. No reminder, no action.`;
        // The late installer sees why on their own phone, then leaves the site.
        await phoneMoment(site.owner, 'refund', { ...s, who: 'Homeowner', balance: wallets.Homeowner, pair: duos.p1RefundDuo(s, wallets.Homeowner).trade, pairAt: site.installer }, 1500);
        site.installer.g.visible = false;
      }
      await wait(700);
    }
    chips.forEach(c => c.classList.remove('active')); p1Index = -1;
    narr.textContent = `Our real testnet run: five steps paid on approval, the missed heating refunded by the cron and handed to a new installer. Six escrows, ${allRange}.`;
    await shot(V(12, 10, 14), V(-1, 0, -2), 1600);
    blueprint.setLit([], RUN.flatMap((s) => groupsForStep('P1', s.replaces ? 'Heating · new installer' : s.stage)));
    bubble(null); endCard('P1');
    window.__progress = 'done'; busy = false; play.disabled = false; ui.change.disabled = false;
  }
  // An exception during the replay never leaves Play and 'Change scenario' disabled.
  async function replay() {
    if (busy) return;
    try { await replayRun(); } finally { busy = false; play.disabled = false; ui.change.disabled = false; }
  }
  play.onclick = () => {
    if (scenarioId !== 'P4') { replay(); return; }
    if (streams.isPlaying()) { streams.pause(); play.textContent = P4_PLAY; } else { streams.play(); play.textContent = P4_PAUSE; }
  };

  // ---------- technical plan: hover and click on an element (garden copy during the descent, or the medallion) ----------
  const planRay = new THREE.Raycaster(), planPtr = new THREE.Vector2();
  const medalView = ui.medallion.querySelector('.medal-view');
  const KNOWN = new Set(PLAN_ELEMENTS.map((e) => e.id));
  medalView.addEventListener('click', (e) => {
    const id = e.target.closest?.('[data-element]')?.getAttribute('data-element');
    if (id && KNOWN.has(id)) showElement(id);
  });
  function pickPlan(e) {
    if (!blueprint.garden.visible) return null;
    const c = renderer.domElement.getBoundingClientRect();
    planPtr.set(((e.clientX - c.left) / c.width) * 2 - 1, -((e.clientY - c.top) / c.height) * 2 + 1);
    planRay.setFromCamera(planPtr, camera);
    return planRay.intersectObjects(blueprint.gardenPickables, false)[0]?.object ?? null;
  }
  const showElement = (id) => {
    const info = elementInfo(id, scenarioId === 'P4' ? 'P4' : 'P1');
    panel.style.display = 'block';
    panel.innerHTML = `<b>${info.label}</b> <span class="tag">${info.groupLabel}</span><br>Who: ${info.who}<br>How it is paid: ${info.howPaid}${scenarioId === 'P4' ? ` ${P4_TAG}` : ''}<p></p><button type="button" id="close">Close</button>`;
    panel.querySelector('#close').onclick = () => { panel.style.display = 'none'; };
  };
  addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const o = pickPlan(e);
    blueprint.setHover(o);
    document.body.style.cursor = o ? 'pointer' : '';
  });
  addEventListener('click', (e) => {
    if (e.target !== renderer.domElement) return;
    const o = pickPlan(e);
    if (o) { blueprint.setHover(o); showElement(o.userData.elementId); }
  });

  // ---------- P4: what a pallet or a trade is, under the pointer (a tap shows it for a moment on touch screens) ----------
  const tip = document.getElementById('hover-tip');
  const tipRay = new THREE.Raycaster(), tipPtr = new THREE.Vector2();
  let tipTimer = 0;
  function pickTip(e) {
    if (scenarioId !== 'P4' || !tip) return null;
    const r = renderer.domElement.getBoundingClientRect();
    tipPtr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    tipRay.setFromCamera(tipPtr, camera);
    let o = tipRay.intersectObjects(streams.pickables(), true)[0]?.object ?? null;
    while (o && !o.userData.tip) o = o.parent;
    return o?.userData.tip ?? null;
  }
  function showTip(text, e) {
    if (!tip) return;
    if (!text) { tip.style.display = 'none'; return; }
    tip.textContent = text;
    tip.style.display = 'block';
    const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
    const y = Math.min(e.clientY + 16, innerHeight - tip.offsetHeight - 8);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const text = pickTip(e);
    showTip(text, e);
    if (text) document.body.style.cursor = 'help';
  });
  renderer.domElement.addEventListener('pointerleave', () => showTip(null));
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch') return;
    const text = pickTip(e);
    showTip(text, e);
    clearTimeout(tipTimer);
    if (text) tipTimer = setTimeout(() => showTip(null), 2500);
  });

  // ---------- P4: the contracts list (top left), its state follows the 3D simulation ----------
  let contractsKey = '';
  function updateContracts() {
    const list = ui.p4Contracts;
    const state = streams.state();
    if (!list || !state) return;
    const states = list.contracts.map((c) => contractStatus(c, state));
    const current = state.steps.find((x) => x.started && x.state !== 'done')?.n ?? null;
    const key = `${states.join(',')}|${current}`;
    if (key === contractsKey) return;
    contractsKey = key;
    list.buttons.forEach((b, i) => { b.className = states[i]; });
  }

  // ---------- tap a signpost to open its proofs ----------
  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2(); let downAt = 0;
  renderer.domElement.addEventListener('pointerdown', () => downAt = performance.now());
  renderer.domElement.addEventListener('pointerup', e => {
    if (performance.now() - downAt > 250) return;
    const r = renderer.domElement.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera); let o = ray.intersectObjects(posts, true)[0]?.object;
    while (o && !o.userData.stage) o = o.parent; if (o) showProof(o.userData);
  });

  // ---------- loop ----------
  // The story footer covers the bottom of the screen while the 3D plays: the centre of the projection moves to the middle
  // of the space above it, so the best view and every framing stay clear of the footer, folded or not (20/11).
  const narrBox = document.getElementById('narr-box');
  let footerShift = -1;
  const frameAboveFooter = () => {
    const top = narrBox && innerWidth >= 761 && document.body.dataset.journey === 'animation' ? narrBox.getBoundingClientRect().top : innerHeight;
    const h = Math.max(0, Math.min(innerHeight / 2, Math.round(innerHeight - top)));
    if (h === footerShift) return;
    footerShift = h;
    if (h) camera.setViewOffset(innerWidth, innerHeight, 0, h / 2, innerWidth, innerHeight); else camera.clearViewOffset();
  };
  const resize = () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.fov = innerWidth < innerHeight ? 62 : 45; footerShift = -1; frameAboveFooter(); camera.updateProjectionMatrix(); };
  addEventListener('resize', resize); resize();
  if (narrBox && globalThis.ResizeObserver) new ResizeObserver(frameAboveFooter).observe(narrBox);
  new MutationObserver(frameAboveFooter).observe(document.body, { attributes: true, attributeFilter: ['data-journey'] });
  narrBox?.addEventListener('transitionend', frameAboveFooter);
  buildSite();
  const clock = new THREE.Clock(); let t = 0, puffClock = 0, realT = 0;
  let firstFrame = true;
  renderer.setAnimationLoop(() => {
    const realDt = clock.getDelta();
    quality.sample(realDt * 1000);
    const dt = Math.min(realDt, 1 / 20) * SPEED; t += dt; realT += Math.min(realDt, 1 / 20);
    // The dancers' beat: the party music as heard, otherwise its tempo on the real clock (not sped up).
    setBeat(fx.sound.partyBeat() ?? realT * PARTY_MUSIC[MUSIC].bpm / 60);
    chrome.update(Math.min(realDt, 1 / 20));
    blueprint.update(Math.min(realDt, 1 / 20));
    streams.update(scenarioId === 'P4' ? dt : 0, fx.particles());
    fx.update(dt, site);
    if (scenarioId === 'P4') {
      const vault = document.getElementById('p4vault');
      const txt = streams.vaultText();
      if (vault && vault.textContent !== txt) vault.textContent = txt;
      if (!streams.isPlaying() && play.textContent === P4_PAUSE) play.textContent = P4_PLAY;
      updateContracts();
      watchP4Phones();
      const finished = Boolean(streams.state()?.finished);
      if (finished && !p4Celebrated) { p4Celebrated = true; celebrateP4(); }
      else if (!finished && p4Celebrated) { p4Celebrated = false; endCard(null); site.owner.mode = 'idle'; fx.sound.stopParty(); daylight(); }
    }
    if (!held) for (let i = tweens.length - 1; i >= 0; i--) if (tweens[i](dt)) tweens.splice(i, 1);
    if (site.ball) { site.ball.position.y = -0.08 + Math.sin(t * 1.7) * .04; site.ball.rotation.y += dt * .4; }
    stepParticles(dt);
    for (const p of site.people) {
      const sw = p.walking ? Math.sin(t * 11) : 0;
      p.legL.rotation.x = sw * .6; p.legR.rotation.x = -sw * .6; p.armL.rotation.x = -sw * .5;
      if (p.walking) p.g.position.y = Math.abs(Math.sin(t * 11)) * .06;
      p.arm.rotation.z = p.armL.rotation.z = 0;
      if (p.mode !== 'dance') stopDance(p);
      if (p.mode === 'work') p.arm.rotation.x = -1.3 + Math.sin(t * 12) * .7;
      else if (p.mode === 'phone') p.arm.rotation.x = -1.25;
      else if (p.mode === 'dance') dance(p);
      else if (p.mode === 'wait') { p.arm.rotation.x = Math.sin(t * 2) * .1; p.g.rotation.y += Math.sin(t * .8) * .002; }
      else p.arm.rotation.x = sw * .5;
    }
    if (site.clock.scale.x > .01) site.clock.lookAt(camera.position);
    // Gold shine: the rays turn and pulse and fade as ingots leave the stack; twinkles flash on the top ingots.
    const stack = site.ingots.filter((o) => o.visible); // P4 hides the ingots as the vault empties
    const gold = stack.length / 20;
    site.rays.visible = gold > 0; site.rays.material.rotation = t * .2; site.rays.material.opacity = Math.min(1, gold) * (.65 + .25 * Math.sin(t * 2.2));
    site.glints.forEach((g, i) => {
      const o = stack[stack.length - 1 - ((i * 3) % Math.max(1, stack.length))], f = Math.max(0, Math.sin(t * 2.6 + i * 1.9));
      g.visible = Boolean(o); if (!o) return; g.position.set(o.position.x + (i % 2 ? .12 : -.1), o.position.y + .14, o.position.z + .12); g.scale.setScalar(.05 + .5 * f * f * f);
    });
    // Ambient life: clouds, birds, beacons, mixer drum, floating ring, exhaust smoke and wheel dust.
    for (const c of clouds) { c.position.x += c.speed * dt; if (c.position.x > 42) c.position.x = -42; }
    windU.value = t;
    const gust = Math.sin(t * .9) * .5 + .5;
    for (const tr of trees) { tr.rotation.z = Math.sin(t * 1.3 + tr.phase) * (.012 + .02 * gust); tr.rotation.x = Math.sin(t * 1.05 + tr.phase * 1.7) * .012; }
    for (const m of falling) {
      if (m.position.y <= .03) { m.rest -= dt; if (m.rest <= 0) dropLeaf(m); continue; }
      m.position.x += (.7 + .9 * gust) * dt + Math.sin(t * 2 + m.ph) * .012; m.position.z += .3 * dt + Math.cos(t * 1.7 + m.ph) * .01; m.position.y -= (.45 + .25 * Math.sin(t * 3 + m.ph)) * dt;
      m.rotation.x += m.spin.x * dt; m.rotation.y += m.spin.y * dt; m.rotation.z += m.spin.z * dt;
      if (m.position.y <= .03 || Math.hypot(m.position.x, m.position.z) > 21) { m.position.y = .03; m.rotation.set(-Math.PI / 2, 0, rnd(0, 6)); m.rest = rnd(2, 5); }
    }
    for (const m of streaks) { m.age += dt; if (m.age > 2.2) { m.age = rnd(-2.5, 0); const a = rnd(0, 6.3), r = rnd(3, 16); m.position.set(Math.cos(a) * r - 3, rnd(.8, 3.2), Math.sin(a) * r); }
      const k = Math.max(0, m.age) / 2.2; m.material.opacity = m.age > 0 ? Math.sin(Math.PI * k) * .45 * (.5 + gust) : 0; m.position.x += dt * 3.2; m.scale.x = .6 + k; }
    for (const b of birds) { const a = t * .22 + b.phase; b.position.set(Math.cos(a) * b.r, b.h + Math.sin(t + b.phase) * .4, Math.sin(a) * b.r); b.rotation.y = Math.atan2(-Math.cos(a), -Math.sin(a)); b.wings.forEach((w, i) => w.rotation.x = (i ? 1 : -1) * Math.sin(t * 12 + b.phase) * .6); }
    const blink = .4 + .6 * Math.max(0, Math.sin(t * 9));
    site.truck.beacon.material.emissiveIntensity = blink; site.ex.beacon.material.emissiveIntensity = blink;
    if (site.mixerOn) site.drum.rotation.y += dt * 4;
    if (site.fanOn) site.fan.rotation.z += dt * 14;
    world.updateReadable(camera);
    updateChapter();
    if (phone.visible) phone.lookAt(camera.position);
    if (phone2.visible) phone2.lookAt(camera.position);
    if (bubbleOn) { if (bubbleOn.g.visible) waitBubble.position.set(bubbleOn.g.position.x, 2.7, bubbleOn.g.position.z); waitBubble.visible = bubbleOn.g.visible && !phone.visible; }
    if (site.props.scale.x > .5) { const y = -.16 + Math.sin(t * 1.6) * .02; site.float.position.y = y; site.float.stripes.forEach(s => s.position.y = y); site.float.rotation.z = t * .1; }
    puffClock += dt;
    if (puffClock > .16) { puffClock = 0;
      if (t < (site.steamUntil || 0)) for (let i = 0; i < 2; i++) puff(V(rnd(-3.4, 3.4), -.12, rnd(-1.8, 1.8)), 0xffffff, 1.8);
      if (site.ex.g.visible && (site.ex.working || site.ex.g.moving)) { const at = new Vector3(); site.ex.exhaustTip.getWorldPosition(at); puff(at, 0x5f6366); }
      for (const v of [site.truck, site.ex.g]) if (v.visible && v.moving) puff(V(v.position.x - 1.8, .2, v.position.z + rnd(-.8, .8)), 0xcbb79a, 1); }
    for (let i = puffs.length - 1; i >= 0; i--) { const p = puffs[i]; p.age += dt; p.m.position.y += dt * .7; p.m.scale.setScalar(1 + p.age * 2); p.m.material.opacity = .55 * Math.max(0, 1 - p.age / p.life);
      if (p.age > p.life) { scene.remove(p.m); p.m.material.dispose(); puffs.splice(i, 1); } }
    if (site.waterTop.visible && !reduced) { rippleTex.offset.x = t * .03; rippleTex.offset.y = Math.sin(t * .4) * .05; }
    if (!chrome.flying()) controls.update();
    // The medallion is the SVG plan of blueprint.js (DOM, redrawn by chrome.setPlan): one WebGL render per frame.
    world.syncPeople();
    renderer.render(scene, camera);
    if (firstFrame) { firstFrame = false; fx.hideLoading(); }
  });
  // Chapter banner (chapter.js): the frieze of steps and 'Step n of N · title' above the story; redrawn only when it changes.
  const chapterEl = document.getElementById('chapter'), chapterStep = document.getElementById('chapter-step');
  let chapterKey = '';
  function updateChapter() {
    if (!chapterEl || !chapterStep) return;
    const titles = chapterSteps(scenarioId);
    const status = scenarioId === 'P4'
      ? p4StepStatus(streams.state()?.steps)
      : p1StageStatus(RUN, chips.map((c) => (c.classList.contains('paid') ? 'paid' : c.classList.contains('refunded') ? 'refunded' : null)));
    const started = scenarioId === 'P4' ? Boolean(streams.state()) : busy || status.some(Boolean);
    const model = chapterModel(titles, stepIndex(), status);
    const key = `${scenarioId}|${started}|${model.label}|${model.dots.map((d) => d.state).join(',')}`;
    if (key === chapterKey) return;
    chapterKey = key;
    chapterEl.hidden = !started;
    chapterEl.innerHTML = started ? chapterHtml(model) : '';
    chapterStep.hidden = !started || !model.label;
    chapterStep.textContent = model.label;
  }
  /** Row of the plan view the scene is on: the escrow being replayed (P1) or the step at work (P4); null otherwise. */
  function currentStep() {
    if (scenarioId === 'P1') return busy && p1Index >= 0 ? String(RUN[p1Index].id) : null;
    const st = streams.state();
    const at = st?.steps?.find((x) => x.started && x.state !== 'done') ?? st?.steps?.find((x) => x.state !== 'done');
    return at ? String(at.id) : null;
  }
  /**
   * Number of the step in progress for the right panel: P1 1 to 5 (the re-locked heating escrow is step 4), P4 0 while
   * the homeowner fills the vault (step 0 Deposit), then 1 to 8; null when nothing plays.
   */
  function stepIndex() {
    if (scenarioId === 'P1') {
      if (!busy || p1Index < 0) return null;
      const s = RUN[p1Index];
      const order = ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Handover'];
      return s.replaces ? 4 : order.indexOf(s.stage) + 1 || null;
    }
    if (streams.inDeposit()) return 0;
    const id = currentStep();
    const n = streams.state()?.steps?.find((x) => String(x.id) === id)?.n;
    return Number.isInteger(n) ? n : null;
  }
  /**
   * Planning in 3D: the camera straight above the grey plan on the lawn, nothing plays, the medallion is not shown (the
   * right panel holds the plan). A new scenario rebuilds the site; the same one keeps the scene where it was (held).
   */
  let planCam = null;
  function plan(id) {
    if (id !== scenarioId) {
      scenarioId = id;
      held = false;
      daylight();
      document.body.dataset.scenario = id;
      streams.show(false);
      if (!busy) buildSite();
    } else {
      planCam = { pos: camera.position.clone(), target: controls.target.clone() };
      held = true;
      p4WasPlaying = p4WasPlaying || streams.isPlaying();
      streams.pause();
    }
    chrome.hide();
    blueprint.setGardenVisible(true);
    blueprint.setLit([]);
    chrome.overhead();
    panel.style.display = 'none';
    fx.hideLoading();
  }
  /** Lights groups on the plan of the lawn (the selection of the right panel); the others stay grey. */
  function highlight(groups) { blueprint.setLit([...groups]); }
  /** Pause / resume of the animation: P1 holds its tweens, P4 stops its clock. Returns true when paused. */
  function togglePause() {
    if (scenarioId === 'P4') {
      if (streams.isPlaying()) { streams.pause(); play.textContent = P4_PLAY; return true; }
      streams.play(); play.textContent = P4_PAUSE; return false;
    }
    held = !held;
    return held;
  }
  /** Back to the camera of the animation left for the planning. */
  function restoreCamera() {
    if (!planCam) return;
    camera.position.copy(planCam.pos); controls.target.copy(planCam.target); planCam = null;
  }
  const enterAnimation = (id, o) => { restoreCamera(); enter(id, o); };
  return {
    enter: enterAnimation, leave, replay, currentStep, stepIndex, plan, highlight, togglePause,
    isHeld: () => held || (scenarioId === 'P4' && !streams.isPlaying()),
    /** A user gesture (Replay / Start or a click in the page): the audio context may start; the party music too. */
    gesture: () => fx.sound.gesture(),
    p4Time: () => streams.time(),
  };
}
