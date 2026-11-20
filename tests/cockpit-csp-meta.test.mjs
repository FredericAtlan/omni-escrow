// apps/web/index.html: description without the word DAO, and a Content-Security-Policy meta limited to the page's own
// origin in the source; at build, vite.config.js adds the origins the cockpit fetches (the public Lasna RPC of
// config/reactive-lasna.json and the subgraph of VITE_SUBGRAPH_URL), read from their sources, never written in the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { connectOrigins, httpsOrigin, withConnectOrigins, withoutCspMeta } from '../apps/web/csp-origins.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const HTML = read('apps/web/index.html');
const CONFIG = read('apps/web/vite.config.js');

test('meta description: the project wording, no "DAO"', () => {
  const m = /<meta name="description" content="([^"]*)"/.exec(HTML);
  assert.ok(m);
  assert.equal(m[1], "Your project's budget releases on proof: Who approves signs off, then the payout runs automatically.");
  // The human approval (Who approves) and the automatic release are told apart: no "no human" promise.
  assert.match(m[1], /Who approves/);
  assert.match(m[1], /automatically/);
  assert.doesNotMatch(m[1], /no human/i);
  assert.doesNotMatch(m[1], /DAO/);
});

test('meta Content-Security-Policy with the expected directives and no frame-ancestors', () => {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(HTML);
  assert.ok(m, 'CSP meta present');
  const directives = Object.fromEntries(m[1].split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
    const [name, ...values] = d.split(/\s+/);
    return [name, values.join(' ')];
  }));
  assert.equal(directives['default-src'], "'self'");
  assert.equal(directives['script-src'], "'self'");
  assert.equal(directives['style-src'], "'self' 'unsafe-inline'");
  assert.equal(directives['img-src'], "'self' data:");
  assert.equal(directives['connect-src'], "'self'");
  assert.doesNotMatch(HTML, /frame-ancestors/);
});

test('vite.config.js adds the listed origins to connect-src at build, and drops the meta on the dev server', () => {
  assert.match(CONFIG, /apply: 'build'/);
  assert.match(CONFIG, /apply: 'serve'/);
  assert.match(CONFIG, /VITE_SUBGRAPH_URL/);
  assert.match(CONFIG, /config\/reactive-lasna\.json/);
  assert.match(CONFIG, /connectOrigins\(\{ subgraphUrl: env\.VITE_SUBGRAPH_URL, lasna \}\)/);
  assert.doesNotMatch(CONFIG, /https:\/\/[a-z]/i, 'no origin written in the configuration');
  assert.doesNotMatch(read('apps/web/csp-origins.mjs'), /https:\/\/[a-z]/i, 'no origin written in the helper');
});

test('the built connect-src holds every origin the cockpit fetches: the Lasna RPC and the subgraph, nothing else', () => {
  const lasna = JSON.parse(read('config/reactive-lasna.json'));
  const rpcOrigin = new URL(lasna.rpcUrl).origin;
  // The cockpit fetches the Lasna RPC from config/reactive-lasna.json (wallet scenarios) and the subgraph.
  assert.match(read('apps/web/src/hooks/useWalletRun.js'), /rpc\(LASNA\.rpcUrl/);
  const subgraphUrl = 'https://subgraph.test.invalid/query';
  const origins = connectOrigins({ subgraphUrl, lasna });
  assert.deepEqual(origins, [rpcOrigin, 'https://subgraph.test.invalid']);
  const built = withConnectOrigins(HTML, origins);
  const connect = /connect-src ([^;"]*)/.exec(built)[1].trim().split(/\s+/);
  assert.deepEqual(connect, ["'self'", ...origins]);
  // Without the subgraph URL, the Lasna RPC is still allowed; http or malformed URLs never enter the policy.
  assert.deepEqual(connectOrigins({ subgraphUrl: undefined, lasna }), [rpcOrigin]);
  assert.deepEqual(connectOrigins({ subgraphUrl: 'http://plain.test.invalid', lasna: { rpcUrl: 'javascript:alert(1)' } }), []);
  assert.equal(httpsOrigin('not a url'), '');
  // Dev server: the meta is removed.
  assert.doesNotMatch(withoutCspMeta(HTML), /Content-Security-Policy/);
  assert.match(withoutCspMeta(HTML), /<meta name="description"/);
});
