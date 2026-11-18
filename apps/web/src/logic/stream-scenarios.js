// Loader and validator of config/stream-scenarios.json (scenario P4 'I buy the kit and hire the trades', simulation
// data). Pure module, importable by node --test, the cockpit and the 3D page: it is the only reader of the P4 table, the
// other modules take P4 from here (no copy of the table anywhere else). Amounts stay decimal strings in the file and
// are checked in integer micro-units (logic/token-amount.js). As long as no run 'P4R' is recorded in
// deployments/testnet.json (liveScenarios), P4 is labelled 'Simulated' and never shown as a real run.
import STREAM_SCENARIOS from '../../../../config/stream-scenarios.json' with { type: 'json' };
import TESTNET_DEPLOYMENT from '../../../../deployments/testnet.json' with { type: 'json' };
import { fromMicro, toMicro, vaultText } from './token-amount.js';

export const SIMULATED_LABEL = 'Simulated';
export const MODES = Object.freeze(['by-the-day', 'by-the-task']);
export const STEP_COUNT = 8;
export const TRADE_COUNT = 7;
export const MATERIAL_COUNT = 8;
export const GROUPS = Object.freeze(['excavation', 'shell', 'plumbing', 'electrical', 'liner', 'plant-room', 'heating', 'garden']);

const HEX = /0x[0-9a-fA-F]{6,}/;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isInt = (v) => Number.isInteger(v) && v > 0;
const isText = (v) => typeof v === 'string' && v.trim() !== '';

function fail(msg) {
  throw new Error(`stream-scenarios: ${msg}`);
}

function strings(v) {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(strings);
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)]);
  return [];
}

function micro(v, where) {
  try {
    return toMicro(v);
  } catch {
    return fail(`${where}: amount must be a decimal string`);
  }
}

/** Amount a step may pay at most, in micro-units: the cap of a stream, the price of a task. */
export function stepCapMicro(step) {
  return step.mode === 'by-the-day' ? toMicro(step.cap) : toMicro(step.amount);
}

/** Checks one scenario (P4 shape). Returns it frozen. */
function checkScenario(id, sc) {
  if (!sc || sc.id !== id) fail(`${id}: id mismatch`);
  if (!isText(sc.title)) fail(`${id}: title missing`);
  if (sc.simulated !== true) fail(`${id}: the scenario must be marked simulated`);
  if (!isText(sc.unit)) fail(`${id}: unit missing`);
  if (!isNum(sc.dayLength) || sc.dayLength <= 0) fail(`${id}: dayLength must be a positive number`);
  const budget = micro(sc.budget, `${id}.budget`);
  if (!Array.isArray(sc.steps) || sc.steps.length !== STEP_COUNT) fail(`${id}: exactly ${STEP_COUNT} steps expected`);
  const ids = new Set();
  sc.steps.forEach((step, i) => {
    const where = `${id}.${step?.id}`;
    if (!isText(step?.id) || ids.has(step.id)) fail(`${where}: missing or repeated step id`);
    ids.add(step.id);
    if (step.n !== i + 1) fail(`${where}: steps numbered 1 to ${STEP_COUNT} in order`);
    if (!isText(step.title) || !isText(step.artisan)) fail(`${where}: title and artisan required`);
    if (!MODES.includes(step.mode)) fail(`${where}: mode must be by-the-day or by-the-task`);
    if (!Array.isArray(step.groups) || step.groups.length === 0) fail(`${where}: at least one plan group`);
    for (const g of step.groups) if (!GROUPS.includes(g)) fail(`${where}: unknown group ${g}`);
    if (!isNum(step.startAt)) fail(`${where}: startAt must be a number`);
    if (step.mode === 'by-the-day') {
      const rate = micro(step.ratePerDay, `${where}.ratePerDay`);
      const cap = micro(step.cap, `${where}.cap`);
      if (!isInt(step.days)) fail(`${where}: days must be a positive integer`);
      if (rate * step.days > cap) fail(`${where}: rate x days above the cap`);
      if (step.amount !== undefined) fail(`${where}: a stream has a cap, not an amount`);
    } else {
      micro(step.amount, `${where}.amount`);
      if (!isNum(step.payAt) || step.payAt < step.startAt) fail(`${where}: payAt after startAt required for a task`);
    }
  });
  const artisans = new Set(sc.steps.map((s) => s.artisan));
  if (artisans.size !== TRADE_COUNT) fail(`${id}: exactly ${TRADE_COUNT} distinct artisans expected, got ${artisans.size}`);
  if (!Array.isArray(sc.materials) || sc.materials.length !== MATERIAL_COUNT) fail(`${id}: exactly ${MATERIAL_COUNT} materials expected`);
  const matIds = new Set();
  for (const m of sc.materials) {
    const where = `${id}.material.${m?.id}`;
    if (!isText(m?.id) || matIds.has(m.id)) fail(`${where}: missing or repeated material id`);
    matIds.add(m.id);
    if (!isText(m.label)) fail(`${where}: label required`);
    micro(m.amount, `${where}.amount`);
    const step = sc.steps.find((s) => s.n === m.step);
    if (!step) fail(`${where}: unknown step ${m.step}`);
    if (!isNum(m.at) || m.at >= step.startAt) fail(`${where}: delivered before its step starts`);
  }
  const labour = sc.steps.reduce((a, s) => a + stepCapMicro(s), 0);
  const materials = sc.materials.reduce((a, m) => a + toMicro(m.amount), 0);
  if (labour + materials !== budget) fail(`${id}: labour ${labour} + materials ${materials} must equal the budget ${budget}`);
  const inc = sc.incident;
  if (inc) {
    const step = sc.steps.find((s) => s.n === inc.step);
    if (!step || step.mode !== 'by-the-day') fail(`${id}: incident must name a step paid continuously`);
    if (inc.artisan !== step.artisan) fail(`${id}: incident artisan must be the artisan of its step`);
    if (!isInt(inc.stopsOnDay) || inc.stopsOnDay > step.days) fail(`${id}: stopsOnDay inside the stream`);
    const dayStart = step.startAt + (inc.stopsOnDay - 1) * sc.dayLength;
    if (!isNum(inc.pausedAt) || inc.pausedAt < dayStart || inc.pausedAt >= dayStart + sc.dayLength) fail(`${id}: pausedAt inside day ${inc.stopsOnDay}`);
    if (!isNum(inc.stoppedAt) || inc.stoppedAt < inc.pausedAt) fail(`${id}: stoppedAt after pausedAt`);
    if (!isNum(inc.replacementStartAt) || inc.replacementStartAt < inc.stoppedAt) fail(`${id}: replacement after the stop`);
    for (const k of ['label', 'reason', 'replacement', 'replacementLabel']) if (!isText(inc[k])) fail(`${id}: incident.${k} required`);
  }
  return Object.freeze(sc);
}

/**
 * Validated scenarios of the file. Throws on a bad shape, on a 0x… string (no address or hash in simulation data) or
 * when the file is not marked simulated.
 * @returns {{ P4: object }}
 */
export function loadStreamScenarios(json = STREAM_SCENARIOS) {
  if (!json || json.version !== 2) fail('version 2 expected');
  if (json.simulated !== true || json.source !== 'simulation') fail('the file must be marked simulated');
  for (const s of strings(json)) if (HEX.test(s)) fail(`no 0x value allowed: ${s}`);
  const out = {};
  for (const [id, sc] of Object.entries(json.scenarios ?? {})) out[id] = checkScenario(id, sc);
  if (!out.P4) fail('scenario P4 missing');
  return Object.freeze(out);
}

/** Recorded runs of the testnet deployment (liveScenarios keys: 'P1R', …). */
export function recordedRuns(deployments = TESTNET_DEPLOYMENT) {
  return Object.freeze(Object.keys(deployments?.liveScenarios ?? {}));
}

/** Key of the recorded run of a scenario ('P4' → 'P4R'). */
const runKey = (scenarioId) => `${String(scenarioId)}R`;

/**
 * Source label of a scenario: 'Simulated' while no run '<id>R' is recorded, 'Recorded run available' otherwise. The
 * recorded run itself is shown by the cockpit (StreamPlanRecorded) and the 3D page (logic/p4-real-run.js); the cockpit
 * simulation keeps its 'Simulated' badge.
 */
export function sourceLabel(scenarioId, runs = recordedRuns()) {
  const list = Array.isArray(runs) ? runs : Object.keys(runs ?? {});
  return list.includes(runKey(scenarioId)) ? 'Recorded run available' : SIMULATED_LABEL;
}

/** True when a real run of the scenario is recorded (and so shown by the cockpit and the 3D page). */
export function hasRealRun(scenarioId, runs = recordedRuns()) {
  const list = Array.isArray(runs) ? runs : Object.keys(runs ?? {});
  return list.includes(runKey(scenarioId));
}

/** The validated scenarios of config/stream-scenarios.json. */
export const STREAMS = loadStreamScenarios();
export const P4 = STREAMS.P4;

/** One validated scenario by id ('P4'); throws on an unknown id. */
export function loadStreamScenario(id) {
  const sc = STREAMS[String(id)];
  if (!sc) fail(`unknown scenario ${id}`);
  return sc;
}

/** Amount in micro-units as a decimal string of the test token: 73700 → '0.0737' (4 places by default). */
export function formatUsdc(units, places = 4) {
  return fromMicro(units, places);
}

/** 'Vault 0.63 of 1.00 left'. */
export function vaultLine(leftUnits, totalUnits) {
  return vaultText(leftUnits, totalUnits);
}
