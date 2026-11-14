// The live-loop section of the runbook contains, in order, the 6 steps of the Sepolia → Lasna → Sepolia
// loop, and these steps only use environment variables declared in config/sponsors.json
// (no local variable, no hard-coded address or key).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNBOOK = path.join(ROOT, 'docs', 'RUNBOOK.md');
const SPONSORS = path.join(ROOT, 'config', 'sponsors.json');

function readRunbook() {
  return readFileSync(RUNBOOK, 'utf8').normalize('NFC');
}

function declaredEnv() {
  const cfg = JSON.parse(readFileSync(SPONSORS, 'utf8'));
  return new Set(cfg.sponsors.flatMap((s) => s.keys.map((k) => k.env)));
}

// "## Live loop …" section up to the next level-2 heading (or the end).
function extractLoop(md) {
  const start = /^## Live loop\b.*$/m.exec(md);
  if (!start) return null;
  const rest = md.slice(start.index + start[0].length);
  const next = /^## /m.exec(rest);
  return md.slice(start.index, start.index + start[0].length + (next ? next.index : rest.length));
}

// "### Loop n. Title" blocks with their raw text (heading included).
function stepBlocks(section) {
  const re = /^### Loop (\d+)\.\s+(.*)$/gm;
  const heads = [...section.matchAll(re)];
  return heads.map((m, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : section.length;
    const raw = section.slice(m.index, end);
    return { n: Number(m[1]), title: m[2].trim(), raw, body: raw.slice(m[0].length) };
  });
}

function codeBlocks(text) {
  return [...text.matchAll(/```[a-zA-Z]*\n([\s\S]*?)```/g)].map((m) => m[1]);
}

const has = (body, s) => body.includes(s);

const STEPS = [
  {
    label: 'predict the reactive contract address',
    title: /predict the reactive contract address/i,
    check: (b) => [
      ...(has(b, 'cast compute-address') ? [] : ['cast compute-address missing']),
      ...(has(b, 'REACTIVE_CONTRACT') ? [] : ['REACTIVE_CONTRACT missing']),
    ],
  },
  {
    label: 'deploy Sepolia with REACTIVE_CONTRACT',
    title: /deploy sepolia.*REACTIVE_CONTRACT/i,
    check: (b) => [
      ...(has(b, 'Deploy.s.sol') ? [] : ['Deploy.s.sol missing']),
      ...(has(b, 'SEPOLIA_RPC_URL') ? [] : ['SEPOLIA_RPC_URL missing']),
    ],
  },
  {
    label: 'deploy the reactive contract on Lasna',
    title: /deploy.*lasna/i,
    check: (b) => [
      ...(has(b, 'DeployReactive.s.sol') ? [] : ['DeployReactive.s.sol missing']),
      ...(has(b, 'LASNA_RPC_URL') ? [] : ['LASNA_RPC_URL missing']),
    ],
  },
  {
    label: 'fund both sides',
    title: /fund both sides/i,
    check: (b) => {
      const out = [];
      const lines = b.split('\n');
      if (!lines.some((l) => l.includes('depositTo(address)') && l.includes('CALLBACK_PROXY_ADDR') && l.includes('$ESCROW_ADDR'))) {
        out.push('depositTo to the Callback Proxy for ESCROW_ADDR missing');
      }
      if (!lines.some((l) => l.includes('coverDebt()') && l.includes('$REACTIVE_CONTRACT'))) {
        out.push('coverDebt() of the reactive contract missing');
      }
      if (!has(b, 'lREACT')) out.push('lREACT funding not mentioned');
      return out;
    },
  },
  {
    label: 'trigger a proof',
    title: /trigger a proof/i,
    check: (b) => (has(b, 'submitProof') ? [] : ['submitProof missing']),
  },
  {
    label: 'record the 3 hashes',
    title: /record the 3 hashes/i,
    check: (b) => {
      const out = [];
      const idx = ['Origin tx', 'Reactive tx', 'Callback tx'].map((k) => b.indexOf(k));
      if (idx.some((i) => i < 0)) out.push('one of the 3 hashes is missing');
      else if (!(idx[0] < idx[1] && idx[1] < idx[2])) out.push('3 hashes out of order');
      if (!has(b, 'MilestoneVerified')) out.push('MilestoneVerified missing');
      if (!has(b, 'FundsReleased')) out.push('FundsReleased missing');
      return out;
    },
  },
];

function checkRunbookSteps(md) {
  const section = extractLoop(md);
  if (!section) return ['live loop section missing'];
  const blocks = stepBlocks(section);
  const problems = [];
  let last = -1;
  for (const step of STEPS) {
    const i = blocks.findIndex((b) => step.title.test(b.title));
    if (i === -1) {
      problems.push(`missing step: ${step.label}`);
      continue;
    }
    if (i <= last) problems.push(`step out of order: ${step.label}`);
    last = Math.max(last, i);
    for (const p of step.check(blocks[i].body)) problems.push(`${step.label}: ${p}`);
  }
  return problems;
}

const DEFAULT_EXPANSION = /\$\{[A-Za-z_][A-Za-z0-9_]*:?[-=][^}]*\}/g;

function checkRunbookEnv(md, declared) {
  const section = extractLoop(md);
  if (!section) return ['live loop section missing'];
  const problems = [];
  for (const m of section.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) {
    if (!declared.has(m[1])) problems.push(`undeclared variable ${m[1]}`);
  }
  for (const code of codeBlocks(section)) {
    for (const raw of code.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const stripped = line.replace(DEFAULT_EXPANSION, '');
      if (/0x[0-9a-fA-F]{40}/.test(stripped)) problems.push(`hard-coded address: ${line.slice(0, 40)}`);
      if (/--private-key\s+(?!"?\$)/.test(line)) problems.push('hard-coded private key');
      const ex = /^export\s+(.+)$/.exec(line);
      if (ex) {
        for (const tok of ex[1].split(/\s+/)) {
          const name = tok.split('=')[0];
          if (!declared.has(name)) problems.push(`undeclared export ${name}`);
        }
        continue;
      }
      const loc = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
      if (loc) problems.push(`local variable ${loc[1]}`);
    }
  }
  if (/0x[0-9a-fA-F]{64}/.test(section)) problems.push('32-byte hex value in the live loop section');
  return problems;
}

function mutate(md, from, to) {
  assert.ok(md.includes(from), `expected fragment missing from the runbook: ${from}`);
  return md.replace(from, to);
}

test('the runbook contains the 6 live loop steps in order, using environment variables only', () => {
  const md = readRunbook();
  const section = extractLoop(md);
  assert.ok(section, 'live loop section missing');
  assert.equal(stepBlocks(section).length, 6);
  assert.deepEqual(checkRunbookSteps(md), []);
  assert.deepEqual(checkRunbookEnv(md, declaredEnv()), []);
});

test('every variable cited in the live loop section is declared in config/sponsors.json', () => {
  const md = readRunbook();
  const declared = declaredEnv();
  const refs = new Set([...extractLoop(md).matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]));
  assert.ok(refs.size > 0);
  for (const name of ['SEPOLIA_RPC_URL', 'LASNA_RPC_URL', 'CALLBACK_PROXY_ADDR', 'ESCROW_ADDR', 'REACTIVE_CONTRACT']) {
    assert.ok(refs.has(name), `${name} not used in the live loop section`);
  }
  for (const name of refs) assert.ok(declared.has(name), `${name} not declared`);
});

test('mutation: two swapped steps are detected', () => {
  const md = readRunbook();
  const blocks = stepBlocks(extractLoop(md));
  const swapped = mutate(md, blocks[1].raw + blocks[2].raw, blocks[2].raw + blocks[1].raw);
  assert.ok(checkRunbookSteps(swapped).some((p) => p.startsWith('step out of order')));
});

test('mutation: a missing step is detected', () => {
  const md = readRunbook();
  const head = /^### Loop 4\. .*$/m.exec(md);
  assert.ok(head);
  const broken = md.replace(head[0], '#### paragraph');
  assert.ok(checkRunbookSteps(broken).includes('missing step: fund both sides'));
});

test('mutation: the deposit to the Callback Proxy for the escrow is required', () => {
  const md = readRunbook();
  const broken = md.replace(/"depositTo\(address\)" "\$ESCROW_ADDR"/, '"balanceOf(address)" "$ESCROW_ADDR"');
  assert.notEqual(broken, md);
  assert.ok(checkRunbookSteps(broken).some((p) => p.includes('depositTo to the Callback Proxy')));
});

test('mutation: coverDebt() of the reactive contract is required', () => {
  const md = readRunbook();
  const broken = md.replace(/"\$REACTIVE_CONTRACT" "coverDebt\(\)"/g, '"$REACTIVE_CONTRACT" "noop()"');
  assert.notEqual(broken, md);
  assert.ok(checkRunbookSteps(broken).some((p) => p.includes('coverDebt()')));
});

test('mutation: the order of the 3 hashes is required', () => {
  const md = readRunbook();
  const broken = md
    .replace('Origin tx', '@@TMP@@')
    .replace('Callback tx', 'Origin tx')
    .replace('@@TMP@@', 'Callback tx');
  assert.notEqual(broken, md);
  assert.ok(checkRunbookSteps(broken).some((p) => p.includes('3 hashes out of order')));
});

test('mutation: a local shell variable is detected', () => {
  const md = readRunbook();
  const line = 'cast nonce "$LASNA_DEPLOYER_ADDR" --rpc-url "$LASNA_RPC_URL"\n';
  const broken = mutate(md, line, `${line}NONCE=$(cast nonce "$LASNA_DEPLOYER_ADDR")\n`);
  assert.ok(checkRunbookEnv(broken, declaredEnv()).includes('local variable NONCE'));
});

test('mutation: an undeclared export is detected', () => {
  const md = readRunbook();
  const line = 'cast nonce "$LASNA_DEPLOYER_ADDR" --rpc-url "$LASNA_RPC_URL"\n';
  const broken = mutate(md, line, `${line}export UNDECLARED_THING=<VALUE>\n`);
  assert.ok(checkRunbookEnv(broken, declaredEnv()).includes('undeclared export UNDECLARED_THING'));
});

test('mutation: a reference to an undeclared variable is detected', () => {
  const md = readRunbook();
  const line = 'cast nonce "$LASNA_DEPLOYER_ADDR" --rpc-url "$LASNA_RPC_URL"\n';
  const broken = mutate(md, line, `${line}cast balance "$NOT_DECLARED_ADDR" --rpc-url "$LASNA_RPC_URL"\n`);
  assert.ok(checkRunbookEnv(broken, declaredEnv()).includes('undeclared variable NOT_DECLARED_ADDR'));
});

test('mutation: a hard-coded address in a command is detected', () => {
  const md = readRunbook();
  const broken = md.replace(/"\$\{CALLBACK_PROXY_ADDR:-(0x[0-9a-fA-F]{40})\}"/, '"$1"');
  assert.notEqual(broken, md);
  assert.ok(checkRunbookEnv(broken, declaredEnv()).some((p) => p.startsWith('hard-coded address')));
});

test('mutation: a plaintext private key is detected', () => {
  const md = readRunbook();
  const fake = `0x${randomBytes(32).toString('hex')}`;
  const line = 'cast nonce "$LASNA_DEPLOYER_ADDR" --rpc-url "$LASNA_RPC_URL"\n';
  const broken = mutate(md, line, `${line}cast send "$ESCROW_ADDR" --private-key ${fake}\n`);
  const problems = checkRunbookEnv(broken, declaredEnv());
  assert.ok(problems.includes('hard-coded private key'));
  assert.ok(problems.includes('32-byte hex value in the live loop section'));
});
