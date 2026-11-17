// Vite configuration of the cockpit. Vite and @vitejs/plugin-react are installed at the repository root (node_modules)
// by the setup command. No URL or address here: VITE_SUBGRAPH_URL is read from the .env
// at the repository root (envDir); only variables prefixed VITE_ are exposed to the browser.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { connectOrigins, withConnectOrigins, withoutCspMeta } from './csp-origins.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const lasna = JSON.parse(readFileSync(new URL('../../config/reactive-lasna.json', import.meta.url), 'utf8'));

/**
 * Content-Security-Policy of index.html (meta http-equiv). Build: connect-src gets the origins the cockpit fetches
 * (csp-origins.mjs: the public Lasna RPC of config/reactive-lasna.json and the subgraph of VITE_SUBGRAPH_URL), read
 * from their sources, never written here. Dev server: the meta is removed (inline React refresh preamble).
 */
function cspPlugin(origins) {
  return [
    {
      name: 'cockpit-csp-build',
      apply: 'build',
      transformIndexHtml: (html) => withConnectOrigins(html, origins),
    },
    {
      name: 'cockpit-csp-serve',
      apply: 'serve',
      transformIndexHtml: (html) => withoutCspMeta(html),
    },
  ];
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, 'VITE_');
  return {
    plugins: [react(), ...cspPlugin(connectOrigins({ subgraphUrl: env.VITE_SUBGRAPH_URL, lasna }))],
    // Relative paths: the build runs at the root of a domain as well as under a sub-path (GitHub Pages,
    // /<repo>/). Routes live in the URL hash, so no server-side rewrite is needed.
    base: './',
    envDir: repoRoot,
    envPrefix: 'VITE_',
    // Local Vite cache in apps/web (ignored by git) rather than in node_modules.
    cacheDir: '.vite-cache',
    server: {
      // The cockpit imports the frozen ABIs (packages/contracts/abi) and the transition table of the subgraph.
      fs: { allow: [repoRoot] },
    },
    // three.js is served from the vendored copy (apps/web/vendor/three, licence in apps/web/licenses/), never from a
    // CDN and never as an npm dependency. Anchored patterns: 'three/addons/…' is not captured by the 'three' alias.
    resolve: {
      alias: [
        { find: /^three\/addons\//, replacement: `${fileURLToPath(new URL('./vendor/three/examples/jsm/', import.meta.url))}` },
        { find: /^three$/, replacement: fileURLToPath(new URL('./vendor/three/build/three.module.js', import.meta.url)) },
      ],
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      target: 'es2022',
      // Two pages: the cockpit and the separate 3D replay of the pool project. The CSP plugin applies to both.
      rollupOptions: {
        input: {
          main: fileURLToPath(new URL('./index.html', import.meta.url)),
          pool3d: fileURLToPath(new URL('./pool-3d.html', import.meta.url)),
        },
      },
    },
  };
});
