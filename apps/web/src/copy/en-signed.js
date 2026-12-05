// Copy of the signed plan: one fragment per part (copy/signed/*.js), merged here and spread into COPY (copy/en.js).
// A key that appears in two fragments is a programming error and stops the load.
import ladder from './signed/ladder.js';
import guide from './signed/guide.js';
import form from './signed/form.js';
import review from './signed/review.js';
import banner from './signed/banner.js';
import home from './signed/home.js';
import howto from './signed/howto.js';
import funds from './signed/funds.js';
import timeline from './signed/timeline.js';
import actions from './signed/actions.js';
import explain from './signed/explain.js';
import flowplan from './signed/flowplan.js';
import flowwallets from './signed/flowwallets.js';
import flowglance from './signed/flowglance.js';
import flowshell from './signed/flowshell.js';
import flowscreen from './signed/flowscreen.js';

const FRAGMENTS = { ladder, guide, form, review, banner, home, howto, funds, timeline, actions, explain, flowplan, flowwallets, flowglance, flowshell, flowscreen };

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
