// Complementary guard: the live loop section of the runbook only uses environment
// variables declared in config/sponsors.json. No local shell variable, no command
// substitution.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function declaredVars() {
  const cfg = JSON.parse(readFileSync(join(root, 'config/sponsors.json'), 'utf8'));
  const names = new Set();
  for (const s of cfg.sponsors) for (const k of s.keys) names.add(k.env);
  return names;
}

function loopSection(md) {
  const start = md.indexOf('## Live loop');
  assert.ok(start >= 0, '"## Live loop" section missing from the runbook');
  return md.slice(start);
}

function codeBlocks(text) {
  const blocks = [];
  const re = /```[a-z]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text)) !== null) blocks.push(m[1]);
  return blocks;
}

export function findViolations(md, declared) {
  const problems = [];
  const section = loopSection(md);
  // $VAR and ${VAR...} references in the whole section text.
  const refRe = /\$\{?([A-Za-z_][A-Za-z0-9_]*)/g;
  let m;
  while ((m = refRe.exec(section)) !== null) {
    if (!declared.has(m[1])) problems.push(`undeclared reference ${m[1]}`);
  }
  for (const block of codeBlocks(section)) {
    if (block.includes('$(')) problems.push('command substitution $(...)');
    for (const rawLine of block.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const exp = /^export\s+(.+)$/.exec(line);
      if (exp) {
        for (const tok of exp[1].split(/\s+/)) {
          const name = tok.split('=')[0];
          if (!declared.has(name)) problems.push(`undeclared export ${name}`);
        }
        continue;
      }
      const assign = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
      if (assign) problems.push(`local variable ${assign[1]}`);
    }
  }
  return problems;
}

test('the live loop section of the runbook only uses declared variables, with no local variable', () => {
  const md = readFileSync(join(root, 'docs/RUNBOOK.md'), 'utf8');
  assert.deepStrictEqual(findViolations(md, declaredVars()), []);
});

test('mutation: a local shell variable is detected', () => {
  const md = readFileSync(join(root, 'docs/RUNBOOK.md'), 'utf8');
  const mutated = md.replace(
    '### Loop 6.',
    '```bash\nLOCAL_TMP=$(cast block-number --rpc-url "$SEPOLIA_RPC_URL")\necho "$LOCAL_TMP"\n```\n\n### Loop 6.',
  );
  const v = findViolations(mutated, declaredVars());
  assert.ok(v.includes('local variable LOCAL_TMP'));
  assert.ok(v.includes('undeclared reference LOCAL_TMP'));
  assert.ok(v.includes('command substitution $(...)'));
});

test('mutation: an undeclared export is detected', () => {
  const md = readFileSync(join(root, 'docs/RUNBOOK.md'), 'utf8');
  const mutated = md.replace('### Loop 6.', '```bash\nexport NOT_DECLARED_X=1\n```\n\n### Loop 6.');
  assert.ok(findViolations(mutated, declaredVars()).includes('undeclared export NOT_DECLARED_X'));
});
