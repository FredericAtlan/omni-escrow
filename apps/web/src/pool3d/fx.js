// Finish of the 3D page: warm light, soft shadows and contact shadows, ambient occlusion baked at load time into a
// generated ground texture (no binary file, no post-processing pass), floating dust in the sun, water ripples, the
// sound button (WebAudio, muted by default, sound.js) and the short loading screen. Quality levels (quality.js) are
// applied here: pixel ratio, shadow map size, shadows on or off, share of particles.
import * as THREE from 'three';
import { LEVEL_SETTINGS } from './quality.js';
import { createSound } from './sound.js';

/** Radial texture, dark in the middle: the contact shadow under an object. */
function contactTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  r.addColorStop(0, 'rgba(30,22,12,.55)'); r.addColorStop(0.6, 'rgba(30,22,12,.18)'); r.addColorStop(1, 'rgba(30,22,12,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/**
 * Ambient occlusion of the garden, computed once: every footprint (house, vault, terrace, pool edge, plant room) darkens
 * the lawn around it with a soft falloff, drawn on a canvas and laid on the lawn with a multiply blend.
 */
function bakeGroundAO(footprints, size = 44, px = 512) {
  const c = document.createElement('canvas'); c.width = c.height = px;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, px, px);
  const k = px / size;
  g.filter = 'blur(10px)';
  for (const [x, z, w, d, strength] of footprints) {
    g.fillStyle = `rgba(90,80,60,${strength})`;
    g.fillRect((x - w / 2 + size / 2) * k, (z - d / 2 + size / 2) * k, w * k, d * k);
  }
  g.filter = 'none';
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * @param {object} world scene API of scene.js
 * @param {{ mobile: boolean, reduced: boolean, soundButton: HTMLElement, loading: HTMLElement }} o
 */
export function createFx(world, { mobile, reduced, soundButton, loading }) {
  const { scene, renderer, sun } = world;
  // Warm palette: a golden afternoon sun, a warmer sky fill, slightly brighter exposure.
  sun.color.set(0xffe2b8);
  sun.intensity = 2.9;
  sun.shadow.radius = 4;
  renderer.toneMappingExposure = 1.08;
  scene.fog.color.set(0xeee7d6);

  // Contact shadows under the main objects.
  const contactMat = new THREE.MeshBasicMaterial({ map: contactTexture(), transparent: true, depthWrite: false });
  const contact = (x, z, w, d) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), contactMat);
    m.position.set(x, 0.018, z); m.renderOrder = 1; scene.add(m); return m;
  };
  contact(-11, -7, 7.2, 6.2);
  contact(world.vaultPos.x, world.vaultPos.z, 3.6, 3.4);
  contact(-15.4, -6.4, 4, 4);
  contact(9.5, 7.5, 3.6, 1.6);

  // Baked ambient occlusion on the lawn.
  const ao = new THREE.Mesh(
    new THREE.PlaneGeometry(44, 44).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: bakeGroundAO([
      [-11, -7, 6.4, 5.4, 0.55], [-15.4, -6.4, 3.6, 3.7, 0.35], [world.vaultPos.x, world.vaultPos.z, 3.2, 3, 0.5],
      [0, 0, world.PW + 1.2, world.PD + 1.2, 0.35], [6.8, -4, 3, 2.2, 0.3], [9.5, 7.5, 3.2, 1, 0.25],
    ], 44, mobile ? 256 : 512), blending: THREE.MultiplyBlending, transparent: true, depthWrite: false, premultipliedAlpha: true }),
  );
  ao.position.y = 0.014; ao.renderOrder = 1; scene.add(ao);

  // Dust motes in the sunlight.
  const count = mobile ? 120 : 320;
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (Math.random() - 0.5) * 30; pos[i * 3 + 1] = Math.random() * 5 + 0.3; pos[i * 3 + 2] = (Math.random() - 0.5) * 30;
    seed[i] = Math.random() * 6.28;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({ color: 0xfff1cf, size: 0.06, transparent: true, opacity: 0.55, depthWrite: false }));
  scene.add(dust);

  // Sound: muted by default, the audio context starts only after a click on the sound button. The button is hidden
  // until the party music is available (sound.js party()) and hidden again when the party ends (lot 5).
  const raw = createSound({ AudioContextCtor: globalThis.AudioContext ?? globalThis.webkitAudioContext ?? null });
  const paintSound = () => {
    const st = raw.state();
    soundButton.hidden = !st.available;
    soundButton.setAttribute('aria-pressed', String(st.on));
    soundButton.textContent = st.on ? `🔊 ${st.label}` : `🔇 ${st.label}`;
  };
  const sound = Object.assign(Object.create(raw), {
    party: (style) => { raw.party(style); paintSound(); },
    stopParty: () => { raw.stopParty(); paintSound(); },
    gesture: () => { raw.gesture(); paintSound(); },
  });
  soundButton.onclick = () => { raw.toggle(); paintSound(); };
  paintSound();

  let particleShare = 1;
  /** Applies a quality level ('high' | 'medium' | 'low'). */
  function applyQuality(level) {
    const s = LEVEL_SETTINGS[level] ?? LEVEL_SETTINGS.high;
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio ?? 1, mobile ? Math.min(1.5, s.pixelRatio) : s.pixelRatio));
    if (sun.shadow.mapSize.x !== s.shadowMap) {
      sun.shadow.mapSize.set(s.shadowMap, s.shadowMap);
      sun.shadow.map?.dispose(); sun.shadow.map = null;
    }
    sun.castShadow = s.shadows;
    particleShare = s.particles;
    dust.visible = s.particles > 0.5;
    renderer.setSize(innerWidth, innerHeight);
  }

  let time = 0;
  /** Per-frame update: dust drift and the ripple of the water. */
  function update(dt, site) {
    time += dt;
    if (dust.visible && !reduced) {
      const p = dustGeo.attributes.position;
      for (let i = 0; i < count; i++) {
        const y = p.getY(i) + dt * 0.12;
        p.setY(i, y > 5.5 ? 0.3 : y);
        p.setX(i, p.getX(i) + Math.sin(time * 0.6 + seed[i]) * dt * 0.15);
      }
      p.needsUpdate = true;
    }
    if (site?.waterTop?.visible && !reduced) {
      site.waterTop.material.opacity = 0.3 + 0.08 * Math.sin(time * 1.7);
      site.waterTop.position.y += Math.sin(time * 2.1) * 0.0004;
    }
  }

  function hideLoading() {
    loading.classList.add('done');
    setTimeout(() => { loading.hidden = true; }, 400);
  }

  return { sound, applyQuality, update, hideLoading, particles: () => particleShare };
}
