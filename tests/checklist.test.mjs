import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderChecklist,
  renderEnvExample,
  loadSponsors,
  listEnvNames,
  validateSponsors,
} from '../scripts/generate-checklist.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GENERATOR = path.join(ROOT, 'scripts', 'generate-checklist.mjs');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const clone = (value) => JSON.parse(JSON.stringify(value));

function runGenerator(args) {
  return spawnSync(process.execPath, [GENERATOR, ...args], { encoding: 'utf8' });
}

function envEntries(text) {
  const entries = [];
  for (const line of text.split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    assert.ok(match, `unexpected line in config/env.example: ${line}`);
    entries.push({ name: match[1], value: match[2] });
  }
  return entries;
}

function checklistNames(section) {
  return [...section.matchAll(/^- \[ \] `([A-Z][A-Z0-9_]*)`/gm)].map((m) => m[1]);
}

function stripSolidityComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

const LOOP_VARIABLES = [
  'REACTIVE_RPC_URL',
  'REACTIVE_PRIVATE_KEY',
  'SEPOLIA_RPC_URL',
  'LASNA_RPC_URL',
  'LASNA_EXPLORER',
  'LASNA_SYSTEM_CONTRACT',
  'LASNA_DEPLOYER_ADDR',
  'REACTIVE_CONTRACT',
  'CALLBACK_PROXY_ADDR',
  'PROOF_VERIFIER_ADDR',
  'ESCROW_ADDR',
  'ORIGIN_CHAIN_ID',
  'DESTINATION_CHAIN_ID',
  'CALLBACK_GAS_LIMIT',
  'REACTIVE_FUNDING_WEI',
];

test('deterministic rendering', () => {
  const sponsors = loadSponsors(ROOT);
  assert.equal(renderChecklist(sponsors), renderChecklist(clone(sponsors)));
  assert.equal(renderEnvExample(sponsors), renderEnvExample(clone(sponsors)));
});

test('docs/CHECKLIST_KEYS.md is byte-identical to the rendering', () => {
  assert.equal(read('docs/CHECKLIST_KEYS.md'), renderChecklist(loadSponsors(ROOT)));
});

test('config/env.example is byte-identical to the rendering', () => {
  assert.equal(read('config/env.example'), renderEnvExample(loadSponsors(ROOT)));
});

test('every key appears in the checklist and in env.example, and vice versa', () => {
  const keys = listEnvNames(loadSponsors(ROOT)).sort();
  const checklist = read('docs/CHECKLIST_KEYS.md');
  const [bySponsor, ownership] = checklist.split('\n## Ownership\n');
  assert.ok(ownership, 'Ownership section missing');
  assert.deepEqual(checklistNames(bySponsor).sort(), keys);
  assert.deepEqual(checklistNames(ownership).sort(), keys);
  const envNames = envEntries(read('config/env.example')).map((e) => e.name);
  assert.equal(new Set(envNames).size, envNames.length, 'duplicate variable in env.example');
  assert.deepEqual(envNames.sort(), keys);
});

test('env.example: all values are empty (no secret, no deployment address)', () => {
  for (const { name, value } of envEntries(read('config/env.example'))) {
    assert.equal(value, '', `${name} must stay empty`);
  }
});

test('sensitive keys are owned by the maintainer', () => {
  const sponsors = loadSponsors(ROOT);
  for (const sponsor of sponsors.sponsors) {
    for (const key of sponsor.keys) {
      if (/PRIVATE_KEY|SECRET|API_KEY|TOKEN|DEPLOY_KEY/.test(key.env)) {
        assert.equal(key.owner, 'maintainer', `${key.env} must be owned by the maintainer`);
      }
    }
  }
});

test('CLI --check: exit code 0 on the repository', () => {
  const result = runGenerator(['--check']);
  assert.equal(result.status, 0, result.stderr);
});

test('CLI --check: exit code 1 when sponsors.json changes, then 0 after regeneration', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'checklist-'));
  try {
    mkdirSync(path.join(tmp, 'config'));
    mkdirSync(path.join(tmp, 'docs'));
    for (const rel of ['config/sponsors.json', 'config/env.example', 'docs/CHECKLIST_KEYS.md']) {
      copyFileSync(path.join(ROOT, rel), path.join(tmp, rel));
    }
    assert.equal(runGenerator(['--check', '--root', tmp]).status, 0);

    const sponsors = JSON.parse(readFileSync(path.join(tmp, 'config/sponsors.json'), 'utf8'));
    sponsors.sponsors[0].keys[0].description += ' (modified)';
    writeFileSync(path.join(tmp, 'config/sponsors.json'), JSON.stringify(sponsors, null, 2));

    const stale = runGenerator(['--check', '--root', tmp]);
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /docs\/CHECKLIST_KEYS\.md/);
    assert.match(stale.stderr, /config\/env\.example/);

    assert.equal(runGenerator(['--root', tmp]).status, 0);
    assert.equal(runGenerator(['--check', '--root', tmp]).status, 0);
    assert.equal(readFileSync(path.join(tmp, 'docs/CHECKLIST_KEYS.md'), 'utf8'), renderChecklist(sponsors));
    assert.equal(readFileSync(path.join(tmp, 'config/env.example'), 'utf8'), renderEnvExample(sponsors));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('validation: duplicate variable, owner, required, invalid name', () => {
  const base = loadSponsors(ROOT);

  const dup = clone(base);
  dup.sponsors[1].keys.push(clone(dup.sponsors[0].keys[0]));
  assert.throws(() => validateSponsors(dup), /duplicate/);

  const owner = clone(base);
  owner.sponsors[0].keys[0].owner = 'nobody';
  assert.throws(() => validateSponsors(owner), /owner/);

  const required = clone(base);
  required.sponsors[0].keys[0].required = 'yes';
  assert.throws(() => validateSponsors(required), /required/);

  const name = clone(base);
  name.sponsors[0].keys[0].env = 'invalid-name';
  assert.throws(() => validateSponsors(name), /env/);

  assert.throws(() => validateSponsors({}), /sponsors/);
});

test('live loop variables declared in sponsors.json, with the public default values documented', () => {
  const sponsors = loadSponsors(ROOT);
  const keys = new Map(listKeys(sponsors).map((k) => [k.env, k]));
  for (const name of LOOP_VARIABLES) assert.ok(keys.has(name), `${name} missing from config/sponsors.json`);
  assert.match(keys.get('LASNA_RPC_URL').description, /https:\/\/lasna-rpc\.rnk\.dev\//);
  assert.match(keys.get('LASNA_EXPLORER').description, /https:\/\/lasna\.reactscan\.net\//);
  assert.match(keys.get('LASNA_SYSTEM_CONTRACT').description, /0x8888888888888888888888888888888888888888/);
  assert.match(keys.get('CALLBACK_PROXY_ADDR').description, /0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4/);
  assert.match(keys.get('ORIGIN_CHAIN_ID').description, /11155111/);
  assert.match(keys.get('DESTINATION_CHAIN_ID').description, /11155111/);
  assert.match(keys.get('CALLBACK_GAS_LIMIT').description, /1000000/);
  assert.match(keys.get('CALLBACK_GAS_LIMIT').description, /100000/);

  function listKeys(s) {
    return s.sponsors.flatMap((sp) => sp.keys);
  }
});

test('every variable read by DeployReactive.s.sol is declared', () => {
  const declared = new Set(listEnvNames(loadSponsors(ROOT)));
  const source = stripSolidityComments(read('packages/contracts/script/DeployReactive.s.sol'));
  const names = [...new Set([...source.matchAll(/"([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)"/g)].map((m) => m[1]))];
  assert.ok(names.length > 0, 'no environment variable found in DeployReactive.s.sol');
  for (const name of names) assert.ok(declared.has(name), `${name} read by DeployReactive.s.sol but missing from sponsors.json`);
});

test('every variable referenced in the runbook is declared (except local shell variables)', () => {
  const declared = new Set(listEnvNames(loadSponsors(ROOT)));
  const runbook = read('docs/RUNBOOK.md');
  const locals = new Set([...runbook.matchAll(/^\s*([A-Z][A-Z0-9_]*)=\$\(/gm)].map((m) => m[1]));
  const referenced = new Set([...runbook.matchAll(/\$\{?([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]));
  assert.ok(referenced.size > 0);
  for (const name of referenced) {
    if (locals.has(name)) continue;
    assert.ok(declared.has(name), `${name} cited in docs/RUNBOOK.md but missing from sponsors.json`);
  }
});
