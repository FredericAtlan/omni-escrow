// Simulated sender: records the notification and emits it to an injected sink
// (cockpit toast, or an array in tests). No network call.

/**
 * @param {{ sink?: ((notification: object) => void) | Array<object> }} [options]
 */
export function createSimSender({ sink } = {}) {
  const sent = [];
  return {
    kind: 'sim',
    sent,
    async send(notification) {
      const record = { ...notification, recipients: [...notification.recipients] };
      sent.push(record);
      if (Array.isArray(sink)) sink.push(record);
      else if (typeof sink === 'function') sink(record);
      return record;
    },
  };
}
