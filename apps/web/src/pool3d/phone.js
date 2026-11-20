// Phone screens of the 3D page, drawn on a canvas: the approver (Who approves, or the homeowner, per the record) signs off a stage, the homeowner locks one again, the trades see
// their wallet credited, the homeowner sees a refund. Rendering of the validated design prototype, moved as it is.
import * as THREE from 'three';

/**
 * One large phone (a group in `world.scene`, hidden until a phone moment) and the function that draws its screen.
 * @param {{ scene: THREE.Scene, M: Function, rbox: Function, mesh: Function, box: Function }} world
 * @param {(raw: number) => string} usdc amount in base units → '0.30', '0.034' (duos.js duoAmount: three decimals when they count)
 */
export function createPhone(world, usdc) {
  const { scene, M, rbox, mesh, box } = world;
  const { Group } = THREE;
  // Drawn at twice its layout size (400 × 800): the screen stays sharp when the camera zooms on the phone.
  const SHARP = 2;
  const phoneCanvas = document.createElement('canvas'); phoneCanvas.width = 400 * SHARP; phoneCanvas.height = 800 * SHARP;
  const phoneTex = new THREE.CanvasTexture(phoneCanvas); phoneTex.colorSpace = THREE.SRGBColorSpace; phoneTex.anisotropy = 8;
  const phone = new Group(); phone.visible = false; scene.add(phone);
  // The Omni-Escrow logo (public/logo.svg, same origin) in the header of the homeowner's app; loaded once, long before
  // the first phone moment. Until it is loaded the header shows the name alone.
  const logo = globalThis.Image ? new Image() : null;
  if (logo) logo.src = new URL('./logo.svg', document.baseURI).href;
  const appHeader = (g, sub) => {
    const ready = logo?.complete && logo.naturalWidth > 0;
    if (ready) g.drawImage(logo, 24, 78, 64, 64);
    g.fillStyle = '#fff'; g.textAlign = 'left'; g.font = 'bold 34px system-ui'; g.fillText('Omni-Escrow', ready ? 100 : 28, 108);
    g.font = '21px system-ui'; g.fillText(sub, ready ? 100 : 28, 140);
  };
  rbox(1.0, 1.98, .09, .1, M(0x1c1f24, { roughness: .35, metalness: .4 }), phone, 0, 0, 0);
  mesh(new THREE.PlaneGeometry(.9, 1.8), new THREE.MeshBasicMaterial({ map: phoneTex, toneMapped: false }), phone, 0, 0, .047).castShadow = false;
  box(.22, .05, .01, M(0x000000), phone, 0, .9, .05);

  /**
   * kind: 'approve' | 'approved' | 'lock' | 'locked' | 'received' | 'refund' | 'paused' | 'stopped' | 'card'; d: the stage
   * (id or ref, stage, trade, amount…). 'card' (duos of lot 4b, duos.js): one side of a moment, already worded —
   * { side: 'home'|'trade', who, big, tone: 'ok'|'info'|'warn', sub, from, note, foot }.
   */
  function drawPhone(kind, d, tap = false) {
    const g = phoneCanvas.getContext('2d'), W = 400, H = 800;
    g.setTransform(SHARP, 0, 0, SHARP, 0, 0);
    const wrap = (text, x, y, maxW, lh) => { let line = ''; for (const w of text.split(' ')) { const tst = line ? line + ' ' + w : w; if (g.measureText(tst).width > maxW && line) { g.fillText(line, x, y); line = w; y += lh; } else line = tst; } g.fillText(line, x, y); return y + lh; };
    const card = (y, h, fill = '#ffffff') => { g.fillStyle = fill; g.beginPath(); g.roundRect(20, y, W - 40, h, 20); g.fill(); g.strokeStyle = '#d5ded8'; g.lineWidth = 2; g.stroke(); };
    // P4 (recorded run): an escrow '#202' or a stream 'stream 9'; P1: the escrow id.
    if (kind === 'card') { drawCard(g, W, H, d, wrap, card); phoneTex.needsUpdate = true; return; }
    const esc = d.ref ? (d.ref.startsWith('#') ? `Escrow ${d.ref}` : d.ref.replace(/^stream/, 'Stream')) : `Escrow #${d.id}`;
    const wallet = kind === 'received' || kind === 'refund';
    g.fillStyle = '#eef3f0'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#14231b'; g.font = '600 20px system-ui'; g.textAlign = 'left'; g.fillText('9:41', 28, 40); g.textAlign = 'right'; g.fillText('Sepolia ●', W - 28, 40);
    g.fillStyle = wallet ? '#1e3a5f' : '#004d40'; g.fillRect(0, 60, W, 100);
    // d.role: who holds this phone when it is not the homeowner (an approval signed by Who approves, run-data.js).
    if (wallet) { g.fillStyle = '#fff'; g.textAlign = 'left'; g.font = 'bold 32px system-ui'; g.fillText('Wallet', 28, 106); g.font = '21px system-ui'; g.fillText(d.who, 28, 140); }
    else appHeader(g, `Pool project · ${d.role ?? 'homeowner'}`);
    if (wallet) {
      const refund = kind === 'refund';
      g.textAlign = 'center'; g.fillStyle = refund ? '#c4571c' : '#0b7a5a'; g.font = 'bold 92px system-ui'; g.fillText('+' + usdc(d.amount), W / 2, 300);
      g.fillStyle = '#14231b'; g.font = '600 26px system-ui'; g.fillText(refund ? 'test USDC refunded' : 'test USDC received', W / 2, 344);
      card(380, 210); g.textAlign = 'left'; g.fillStyle = '#5b6b61'; g.font = '21px system-ui'; g.fillText(refund ? 'Refund from' : 'From', 44, 420);
      g.fillStyle = '#14231b'; g.font = 'bold 25px system-ui'; const y = wrap(`${esc} · ${d.stage}`, 44, 454, W - 90, 32);
      g.fillStyle = '#5b6b61'; g.font = '21px system-ui'; wrap(d.note ?? (refund ? 'Deadline passed. Sent back by the Reactive cron. No action needed.' : 'Paid by Reactive on approval. No invoice to chase.'), 44, y + 6, W - 90, 28);
      card(612, 90); g.fillStyle = '#5b6b61'; g.font = '21px system-ui'; g.fillText('Balance', 44, 664); g.textAlign = 'right'; g.fillStyle = '#14231b'; g.font = 'bold 28px system-ui'; g.fillText(`${usdc(d.balance)} test USDC`, W - 44, 666);
    } else if (kind === 'paused' || kind === 'stopped') {
      // P4: Reactive paused a stream (no check-in); the homeowner stops it, the rest of the cap comes back.
      const stopped = kind === 'stopped';
      card(186, 330, '#fff4ec'); g.textAlign = 'left'; g.fillStyle = '#5b6b61'; g.font = '21px system-ui'; g.fillText(esc, 44, 228);
      g.fillStyle = '#14231b'; g.font = 'bold 30px system-ui'; let y = wrap(d.stage, 44, 270, W - 90, 36);
      g.fillStyle = '#c4571c'; g.font = 'bold 28px system-ui'; y = wrap(stopped ? '■ Stream stopped' : '⏸ Paused by Reactive', 44, y + 12, W - 90, 34);
      g.fillStyle = '#5b6b61'; g.font = '21px system-ui';
      // amountText / backText: the figures already worded (three decimals when they count, duos.js), else usdc().
      const kept = d.amountText ?? usdc(d.amount), back = d.backText ?? usdc(d.back);
      wrap(stopped ? `The ${d.trade.toLowerCase()} keeps ${kept} test USDC; ${back} test USDC comes back to you.` : `No check-in from the ${d.trade.toLowerCase()}: nothing more flows. Paid so far: ${kept} test USDC.`, 44, y + 8, W - 90, 27);
      g.fillStyle = stopped ? '#fde3d3' : (tap ? '#9c4316' : '#c4571c'); g.beginPath(); g.roundRect(40, 560, W - 80, 92, 46); g.fill();
      g.fillStyle = stopped ? '#c4571c' : '#fff'; g.textAlign = 'center'; g.font = 'bold 32px system-ui';
      g.fillText(stopped ? '✓ Stopped' : 'Stop the stream', W / 2, 618);
      if (tap) { g.fillStyle = 'rgba(255,255,255,.45)'; g.beginPath(); g.arc(W / 2 + 40, 606, 34, 0, Math.PI * 2); g.fill(); }
      if (stopped) { g.fillStyle = '#5b6b61'; g.font = '21px system-ui'; wrap('You can hire a second landscaper.', W / 2, 700, W - 80, 28); }
    } else {
      const lock = kind === 'lock' || kind === 'locked', done = kind === 'approved' || kind === 'locked';
      card(186, 330); g.textAlign = 'left'; g.fillStyle = '#5b6b61'; g.font = '21px system-ui'; g.fillText(lock ? `Lock again · ${esc}` : esc, 44, 228);
      g.fillStyle = '#14231b'; g.font = 'bold 30px system-ui'; let y = wrap(d.stage, 44, 270, W - 90, 36);
      g.font = '24px system-ui'; y = wrap(`${usdc(d.amount)} test USDC → ${d.trade}`, 44, y + 10, W - 90, 30);
      g.fillStyle = '#5b6b61'; g.font = '21px system-ui'; wrap(lock ? 'Released when you approve. Refunded by the Reactive cron if the deadline passes.' : 'Approve only if the work is done.', 44, y + 12, W - 90, 27);
      g.fillStyle = done ? '#d9efe5' : (tap ? '#085e45' : '#0b7a5a'); g.beginPath(); g.roundRect(40, 560, W - 80, 92, 46); g.fill();
      g.fillStyle = done ? '#0b7a5a' : '#fff'; g.textAlign = 'center'; g.font = 'bold 32px system-ui';
      g.fillText(done ? (lock ? '✓ Locked' : '✓ Approved') : (lock ? `Lock ${usdc(d.amount)} test USDC` : 'Approve'), W / 2, 618);
      if (tap) { g.fillStyle = 'rgba(255,255,255,.45)'; g.beginPath(); g.arc(W / 2 + 40, 606, 34, 0, Math.PI * 2); g.fill(); }
      if (done) { g.fillStyle = '#5b6b61'; g.font = '21px system-ui'; wrap(lock ? 'Escrow watched by Reactive.' : 'Reactive will pay the trade on Sepolia.', W / 2, 700, W - 80, 28); }
    }
    phoneTex.needsUpdate = true;
  }

  // One side of a duo: the homeowner's app (green) or the trade's wallet (blue), a big figure, where it comes from, why.
  function drawCard(g, W, H, d, wrap, card) {
    const home = d.side === 'home';
    g.fillStyle = '#eef3f0'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#14231b'; g.font = '600 20px system-ui'; g.textAlign = 'left'; g.fillText('9:41', 28, 40); g.textAlign = 'right'; g.fillText('Sepolia ●', W - 28, 40);
    g.fillStyle = home ? '#004d40' : '#1e3a5f'; g.fillRect(0, 60, W, 100);
    if (home) appHeader(g, 'Pool project · homeowner');
    else { g.fillStyle = '#fff'; g.textAlign = 'left'; g.font = 'bold 32px system-ui'; g.fillText('Wallet', 28, 106); g.font = '21px system-ui'; g.fillText(d.who, 28, 140); }
    const tone = { ok: '#0b7a5a', info: '#1e5aa8', warn: '#c4571c' }[d.tone] ?? '#0b7a5a';
    g.textAlign = 'center'; g.fillStyle = tone; g.font = `bold ${String(d.big).length > 6 ? 64 : 88}px system-ui`; g.fillText(d.big, W / 2, 290);
    g.fillStyle = '#14231b'; g.font = '600 25px system-ui'; wrap(d.sub, W / 2, 336, W - 60, 30);
    card(390, d.foot ? 230 : 300); g.textAlign = 'left'; g.fillStyle = '#14231b'; g.font = 'bold 24px system-ui';
    const y = wrap(d.from, 44, 430, W - 90, 30);
    g.fillStyle = '#5b6b61'; g.font = '21px system-ui'; wrap(d.note, 44, y + 6, W - 90, 28);
    if (d.foot) { card(640, 90, home ? '#d9efe5' : '#dde8f6'); g.fillStyle = tone; g.font = 'bold 22px system-ui'; g.textAlign = 'center'; wrap(d.foot, W / 2, 692, W - 80, 28); }
  }

  return { phone, drawPhone };
}
