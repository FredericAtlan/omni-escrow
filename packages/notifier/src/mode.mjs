// Mode selection: 'live' only if the operator has explicitly enabled live sending (PUSH_LIVE_ENABLED=validated)
// AND the channel key is present in the environment. Only the key's presence is checked, never its value.

export const GATE_VALIDATED = 'validated';

/**
 * @param {Record<string, string|undefined>} env
 * @param {{ forceSim?: boolean }} [opts]
 * @returns {'sim'|'live'}
 */
export function resolveMode(env = {}, opts = {}) {
  if (opts && opts.forceSim) return 'sim';
  const gate = env?.PUSH_LIVE_ENABLED;
  const key = env?.PUSH_CHANNEL_PRIVATE_KEY;
  const hasKey = typeof key === 'string' && key.trim() !== '';
  return gate === GATE_VALIDATED && hasKey ? 'live' : 'sim';
}
