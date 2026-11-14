// Live Push Protocol sender. The client is injected: { channel: { send(recipients, { notification, payload }) } }.
// The default factory (createPushClient) uses the installed official SDK (@pushprotocol/restapi 1.7.32,
// ethers 5.8.0, root node_modules); it is only called by scripts/notify-live.mjs, never in tests.
import { toPushPayload } from '../message.mjs';

export const PUSH_ENVS = Object.freeze(['staging', 'prod']);

/**
 * @param {{ client: { channel: { send: Function } } }} options
 */
export function createPushSender({ client } = {}) {
  if (!client || !client.channel || typeof client.channel.send !== 'function') {
    throw new TypeError('invalid Push client: channel.send(recipients, options) expected');
  }
  return {
    kind: 'live',
    async send(notification) {
      return client.channel.send([...notification.recipients], toPushPayload(notification));
    },
  };
}

/** SDK CONSTANTS.ENV key for PUSH_ENV ('staging' by default; 'prod' as found in constants.d.ts of the installed SDK). */
export function pushEnvKey(pushEnv) {
  const value = (pushEnv ?? '').trim() || 'staging';
  if (!PUSH_ENVS.includes(value)) throw new Error(`invalid PUSH_ENV: ${value} (expected: ${PUSH_ENVS.join(' or ')})`);
  return value === 'prod' ? 'PROD' : 'STAGING';
}

function pick(mod, name) {
  return mod[name] ?? mod.default?.[name];
}

/**
 * Live factory: signer = new ethers.Wallet(PUSH_CHANNEL_PRIVATE_KEY), then PushAPI.initialize(signer, { env }).
 * The key is read from the environment passed as a parameter (process.env), never written in the code.
 * @param {Record<string, string|undefined>} env
 */
export async function createPushClient(env) {
  const key = env.PUSH_CHANNEL_PRIVATE_KEY;
  if (typeof key !== 'string' || key.trim() === '') throw new Error('PUSH_CHANNEL_PRIVATE_KEY missing from the environment');
  const restapi = await import('@pushprotocol/restapi');
  const ethersMod = await import('ethers');
  const PushAPI = pick(restapi, 'PushAPI');
  const CONSTANTS = pick(restapi, 'CONSTANTS');
  const ethers = pick(ethersMod, 'ethers') ?? ethersMod;
  const signer = new ethers.Wallet(key.trim());
  return PushAPI.initialize(signer, { env: CONSTANTS.ENV[pushEnvKey(env.PUSH_ENV)] });
}
