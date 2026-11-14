// Notifier: builds the notification (same content in both modes) and picks the sender.
// In live mode, if sending fails, it falls back to the simulated toast (fallbackSender).
import { buildNotification } from './message.mjs';

/**
 * @param {{ mode: 'sim'|'live', sender: { send: Function }, fallbackSender?: { send: Function }, options?: object, onError?: Function }} config
 */
export function createNotifier({ mode, sender, fallbackSender, options = {}, onError } = {}) {
  if (mode !== 'sim' && mode !== 'live') throw new TypeError(`invalid mode: ${mode}`);
  if (!sender || typeof sender.send !== 'function') throw new TypeError('sender.send required');
  if (fallbackSender !== undefined && typeof fallbackSender?.send !== 'function') throw new TypeError('invalid fallbackSender.send');
  return {
    mode,
    async notify(event, escrow) {
      const notification = buildNotification(event, escrow, options);
      if (mode === 'sim') {
        await sender.send(notification);
        return { mode: 'sim', notification };
      }
      try {
        await sender.send(notification);
        return { mode: 'live', notification };
      } catch (error) {
        if (!fallbackSender) throw error;
        if (typeof onError === 'function') onError(error, notification);
        await fallbackSender.send(notification);
        return { mode: 'fallback', notification, error };
      }
    },
  };
}
