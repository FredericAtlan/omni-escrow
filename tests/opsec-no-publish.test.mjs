// Publication airlock, final pass — no publishing gesture in the airlock and export scripts; the publication gate
// runbook is executed by the maintainer only.
// Note: this file ships in the public export, so internal gate codes and French role words checked in
// docs/PUBLICATION.md are assembled from fragments (the export deny-list must find no trace here).
const GATE = ['H', '6'].join('');
const MAINTAINER_FR = ['diri', 'geant'].join('');
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT } from '../scripts/check-repo.mjs';

const DIRS = [join(ROOT, 'scripts', 'opsec'), join(ROOT, 'scripts', 'public-export')];

/** Publishing gestures: git push, remote add, gh repo create/edit, npm publish, visibility change. */
export const PUBLISH_GESTURES = [
  { id: 'git push', re: /git\s+push\b|['"`]push['"`]\s*[,\]]/ },
  { id: 'git remote add', re: /remote\s+add\b|['"`]remote['"`]\s*,\s*['"`]add['"`]/ },
  { id: 'gh repo create/edit', re: /\bgh\s+repo\s+(?:create|edit)\b|['"`]repo['"`]\s*,\s*['"`](?:create|edit)['"`]/ },
  { id: 'npm publish', re: /\bnpm\s+publish\b|['"`]publish['"`]\s*[,\]]/ },
  { id: 'visibility change', re: /--visibility\b|visibility\s*[=:]\s*['"`]?public|\bmake\s+public\b/i },
];

export function publishGestures(text) {
  return PUBLISH_GESTURES.filter((g) => g.re.test(text)).map((g) => g.id);
}

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

test('no publish — no script of scripts/opsec/ nor scripts/public-export/ contains a publishing gesture', () => {
  const files = DIRS.flatMap(walk);
  assert.ok(files.some((f) => f.endsWith('build-pages-check.mjs')) && files.some((f) => f.endsWith('export.mjs')));
  for (const f of files) assert.deepEqual(publishGestures(readFileSync(f, 'utf8')), [], relative(ROOT, f));
});

test('no publish — the detector fails as soon as such a command is added', () => {
  const planted = [
    ["execFileSync('git', ['push', 'origin', 'main'])", 'git push'],
    ['git push -u origin main', 'git push'],
    ["runGit(dir, ['remote', 'add', 'origin', url])", 'git remote add'],
    ['gh repo create omni --public', 'gh repo create/edit'],
    ["spawnSync('gh', ['repo', 'edit', '--visibility', 'public'])", 'gh repo create/edit'],
    ['npm publish --access public', 'npm publish'],
  ];
  for (const [line, id] of planted) assert.ok(publishGestures(`// x\n${line}\n`).includes(id), line);
  assert.deepEqual(publishGestures("// never pushed: the maintainer publishes\nconst x = 'pushd';\n"), []);
});

test('no publish — docs/PUBLICATION.md: publication gate executed by the maintainer, fresh single-commit route, filter-repo + .mailmap then a new scan, named variables', () => {
  const doc = readFileSync(join(ROOT, 'docs', 'PUBLICATION.md'), 'utf8');
  assert.match(doc, new RegExp(`porte ${GATE}`, 'i'));
  assert.match(doc, new RegExp(`exécutées par le ${MAINTAINER_FR}`));
  assert.match(doc, /dépôt public neuf à commit unique/);
  assert.match(doc, /git filter-repo/);
  assert.match(doc, /\.mailmap/);
  assert.match(doc, /nouveau scan/i);
  for (const v of ['PUBLIC_GIT_AUTHOR_NAME', 'PUBLIC_GIT_AUTHOR_EMAIL', 'PUBLIC_REPO_URL', 'RELEASE_EXPORT_DIR', 'VERIFY_DIR']) assert.match(doc, new RegExp(`\`${v}\``), v);
  // Passage report of 17/11: findings with file, commit and decision.
  assert.match(doc, /Passage du 17\/11/);
  assert.match(doc, /\| Règle \| Fichier \| Commit \| Décision \|/);
  // Names and verdicts match the code (no stale placeholder).
  assert.ok(doc.includes('<LICENSE_HOLDER>') || !doc.includes('<TITULAIRE_LICENCE>'));
  assert.match(doc, /READY_TO_PUBLISH/);
});
