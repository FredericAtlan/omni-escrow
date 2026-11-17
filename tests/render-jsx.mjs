// Imports a .jsx component of apps/web for a node test (see tests/jsx-loader.mjs) and renders it to static HTML.
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

let registered = false;

/** Default export of apps/web/src/<relPath> (a .jsx component). */
export async function importComponent(relPath) {
  if (!registered) {
    register('./jsx-loader.mjs', import.meta.url);
    registered = true;
  }
  const mod = await import(new URL(`../apps/web/src/${relPath}`, import.meta.url).href);
  return mod.default;
}

/** Static HTML of a component with its props. */
export function render(Component, props) {
  return renderToStaticMarkup(createElement(Component, props));
}
