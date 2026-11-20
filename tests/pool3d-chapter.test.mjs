// Chapter banner of the 3D (decision of 20/11): the frieze of steps at the top, 'Step n of N · title' above the story
// drawn as a cartoon caption; larger phones with the Omni-Escrow logo; larger bubbles that name the trade.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { poolRun } from '../apps/web/src/pool3d/run-data.js';
import { chapterHtml, chapterModel, chapterSteps, P1_STAGES, p1StageStatus, p4StepStatus } from '../apps/web/src/pool3d/chapter.js';
import { P4 } from '../apps/web/src/logic/stream-scenarios.js';

const web = (...p) => readFileSync(join(ROOT, 'apps', 'web', ...p), 'utf8');
const RUN = poolRun.map((s) => ({ ...s, stage: s.title }));

test('steps: five stages for the pool project, the eight steps of the kit for P4', () => {
  assert.deepEqual(chapterSteps('P1'), [...P1_STAGES]);
  assert.deepEqual(chapterSteps('P4'), P4.steps.map((s) => s.title));
});

test('model: the step in progress, the ones done or refunded, the line above the story', () => {
  const m = chapterModel(P1_STAGES, 2, ['done', null, null, null, null]);
  assert.equal(m.label, 'Step 2 of 5 · Excavation');
  assert.deepEqual(m.dots.map((d) => d.state), ['done', 'now', 'todo', 'todo', 'todo']);
  assert.equal(chapterModel(P4.steps.map((s) => s.title), 0, []).label, 'Deposit · the homeowner fills the vault');
  assert.equal(chapterModel(P1_STAGES, null, ['done', 'done', 'done', 'done', 'done']).label, 'All 5 steps done');
  assert.equal(chapterModel(P1_STAGES, null, []).label, '');
  // A refunded stage in progress again (re-locked) is shown in progress, not refunded.
  assert.equal(chapterModel(P1_STAGES, 4, [null, null, null, 'warn', null]).dots[3].state, 'now');
  const html = chapterHtml(m);
  assert.equal((html.match(/<li class="ch-dot/g) ?? []).length, 5);
  assert.match(html, /is-done"[^>]*><span aria-hidden="true">✓<\/span><span class="sr-only">Step 1, Deposit: done/);
  assert.match(html, /is-now"[^>]*><span aria-hidden="true">2<\/span>/);
});

test('status: P1 from the replayed escrows (the re-locked heating counts as done once paid), P4 from the simulation', () => {
  const refundAt = RUN.findIndex((s) => s.outcome === 'REFUNDED');
  const outcomes = RUN.map((s, i) => (i <= refundAt ? (s.outcome === 'REFUNDED' ? 'refunded' : 'paid') : null));
  assert.equal(p1StageStatus(RUN, outcomes)[3], 'warn');
  const all = RUN.map((s) => (s.outcome === 'REFUNDED' ? 'refunded' : 'paid'));
  assert.deepEqual(p1StageStatus(RUN, all), ['done', 'done', 'done', 'done', 'done']);
  assert.deepEqual(p4StepStatus([{ n: 1, state: 'done' }, { n: 8, paused: true }]), ['done', null, null, null, null, null, null, 'warn']);
});

test('page: the story in a full-width cream footer, the frieze of steps on its top edge, between it and the 3D', () => {
  const html = web('pool-3d.html');
  assert.match(html, /data-fold="Story">Story ▾<\/button><ol id="chapter" class="chapter" aria-label="Steps of the story" hidden><\/ol><span class="fold-body chapter-step" id="chapter-step" hidden><\/span><span class="fold-body" id="narr"/);
  assert.match(html, /\.chapter \{ position:absolute; top:0; left:50%; transform:translate\(-50%, -50%\);/);
  assert.match(html, /\.narr\.foldable:not\(\.folded\) \{ position:fixed !important; left:0 !important; right:0; bottom:0 !important;[^}]*background:var\(--story-paper\);[^}]*border-top:3px solid var\(--story-ink\);[^}]*font-size:16px/);
  // The vault, the dock and the Plan panel stand above the footer.
  assert.match(html, /\.vault \{ bottom:calc\(var\(--story-h\) \+ 16px\); \}/);
  // Folded, the footer stays a thin band and the Story button sits at its right end, never under the dots.
  assert.match(html, /\.narr\.foldable\.folded \.fold \{ position:absolute; top:50%; right:16px; transform:translateY\(-50%\); \}/);
  assert.match(html, /\.narr\.foldable\.folded \.chapter \{ top:auto; bottom:100%; transform:translate\(-50%, -8px\); \}/);
  assert.match(html, /#planpanel \{ max-height:calc\(100vh - 76px - var\(--story-h\)\); \}/);
  assert.match(html, /body:not\(\[data-journey="animation"\]\) \.chapter \{ display:none; \}/);
  const replay = web('src', 'pool3d', 'replay.js');
  assert.match(replay, /updateReadable\(camera\);\n\s*updateChapter\(\);/);
  // The best view and every framing are centred in the space above the story footer, folded or not.
  assert.match(replay, /camera\.setViewOffset\(innerWidth, innerHeight, 0, h \/ 2, innerWidth, innerHeight\)/);
  assert.match(replay, /new ResizeObserver\(frameAboveFooter\)\.observe\(narrBox\)/);
  assert.match(replay, /attributeFilter: \['data-journey'\]/);
});

test('phones and bubbles: closer camera on a phone moment, the logo in the app header, the trade named in its bubble', () => {
  const replay = web('src', 'pool3d', 'replay.js');
  assert.match(replay, /addScaledVector\(dir, pair \? 4\.2 : 3\.6\)/);
  assert.match(replay, /controls\.minDistance = 1\.5;/);
  assert.match(replay, /look\.y \+= \.3;/);
  assert.match(replay, /controls\.minDistance = minDistance;\n  \}/);
  assert.match(replay, /waitBubble\.scale\.set\(4\.6, 1\.15, 1\)/);
  assert.match(replay, /bubble\(who, s\.trade\)/);
  assert.match(replay, /`⏳ \$\{trade\} · waiting for approval`/);
  const phone = web('src', 'pool3d', 'phone.js');
  assert.match(phone, /new URL\('\.\/logo\.svg', document\.baseURI\)/);
  assert.equal((phone.match(/appHeader\(g, /g) ?? []).length, 2);
  const streams = web('src', 'pool3d', 'streams-3d.js');
  assert.match(streams, /sprite\.scale\.set\(4\.2, 1\.26, 1\)/);
  assert.match(streams, /pauseSign\.scale\.set\(5\.2, 1\.3, 1\)/);
});
