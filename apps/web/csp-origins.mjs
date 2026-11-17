// Origins the cockpit connects to (connect-src of the Content-Security-Policy meta), read from their single sources,
// never written here: the subgraph of Real run (VITE_SUBGRAPH_URL, environment) and the public Lasna RPC read by the
// wallet scenarios (config/reactive-lasna.json rpcUrl, used by hooks/useWalletRun.js). Wallets talk through the
// injected provider, not through fetch. Pure module, used by vite.config.js and by tests/cockpit-csp-meta.test.mjs.

/** Origin of an https URL ('' for anything else). */
export function httpsOrigin(raw) {
  try {
    const url = new URL(String(raw ?? '').trim());
    return url.protocol === 'https:' ? url.origin : '';
  } catch {
    return '';
  }
}

/**
 * connect-src origins besides 'self', in a stable order, without duplicates.
 * @param {{ subgraphUrl?: string|null, lasna?: { rpcUrl?: string }|null }} sources
 */
export function connectOrigins({ subgraphUrl = null, lasna = null } = {}) {
  return [...new Set([httpsOrigin(lasna?.rpcUrl), httpsOrigin(subgraphUrl)].filter(Boolean))];
}

const META = /(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(" \/>)/;

/** index.html with the given origins appended to connect-src of the CSP meta (unchanged without meta or origins). */
export function withConnectOrigins(html, origins) {
  const list = (origins ?? []).filter(Boolean);
  if (list.length === 0) return html;
  return html.replace(META, (whole, open, policy, close) => `${open}${policy.replace("connect-src 'self'", `connect-src 'self' ${list.join(' ')}`)}${close}`);
}

/** index.html without the CSP meta (dev server: the React refresh preamble is an inline script). */
export function withoutCspMeta(html) {
  return html.replace(new RegExp(`${META.source}\\s*`), '');
}
