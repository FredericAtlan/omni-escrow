// Lot 5 (18/11): the top bar's way back is 'Home', since the home screen is no longer a list of scenarios.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import { t } from '../apps/web/src/copy/en.js';

test("the top bar's way back reads 'Home'", () => {
  assert.equal(t('app.back'), 'Home');
  assert.match(readFileSync(join(ROOT, 'apps', 'web', 'src', 'components', 'TopBar.jsx'), 'utf8'), /<Icon name="back" size=\{14\} \/> \{t\('app\.back'\)\}/);
  assert.doesNotMatch(readFileSync(join(ROOT, 'apps', 'web', 'src', 'copy', 'en.js'), 'utf8'), /All scenarios/);
});
