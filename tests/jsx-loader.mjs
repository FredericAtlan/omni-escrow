// Module hook for node --test: loads the .jsx components of apps/web with the JSX transform of the installed Vite
// (transformWithOxc, automatic React runtime), so a test can render a real component with renderToStaticMarkup.
// Registered by tests/render-jsx.mjs; every other file goes through the default loader.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

let transformJsx = null;

async function transformer() {
  if (transformJsx) return transformJsx;
  const vite = await import('vite');
  if (typeof vite.transformWithOxc === 'function') {
    transformJsx = async (code, path) => (await vite.transformWithOxc(code, path, { jsx: { runtime: 'automatic' } })).code;
  } else {
    const { transform } = await import('rolldown/experimental');
    transformJsx = async (code, path) => (await transform(path, code, { jsx: { runtime: 'automatic' } })).code;
  }
  return transformJsx;
}

export async function load(url, context, nextLoad) {
  if (!url.startsWith('file:') || !url.endsWith('.jsx')) return nextLoad(url, context);
  const path = fileURLToPath(url);
  const source = await readFile(path, 'utf8');
  const code = await (await transformer())(source, path);
  return { format: 'module', source: code, shortCircuit: true };
}
