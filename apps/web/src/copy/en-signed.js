// Copy of the signed plan: one fragment per part (copy/signed/*.js), merged here and spread into COPY (copy/en.js).
// A key that appears in two fragments is a programming error and stops the load.
import ladder from './signed/ladder.js';
import guide from './signed/guide.js';
import form from './signed/form.js';
import review from './signed/review.js';
import banner from './signed/banner.js';
import home from './signed/home.js';

const FRAGMENTS = { ladder, guide, form, review, banner, home };

function merge(fragments) {
  const out = {};
  for (const [name, fragment] of Object.entries(fragments)) {
    for (const [key, text] of Object.entries(fragment)) {
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new Error(`signed copy: key ${key} is defined twice (fragment ${name})`);
      out[key] = text;
    }
  }
  return Object.freeze(out);
}

export const SIGNED_COPY = merge(FRAGMENTS);
