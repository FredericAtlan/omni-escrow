// Vite configuration of the cockpit. Vite and @vitejs/plugin-react are installed at the repository root (node_modules)
// by the setup command. No URL or address here: VITE_SUBGRAPH_URL is read from the .env
// at the repository root (envDir); only variables prefixed VITE_ are exposed to the browser.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  plugins: [react()],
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
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
});
