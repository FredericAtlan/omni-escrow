// Builds a notification, identical in simulated mode (cockpit toast) and live mode (Push).
// Pure ESM module: no Node dependency, neither @pushprotocol/restapi nor ethers.
import { DEADLINE_SOON, recipientsFor } from './events.mjs';
import { explorerTxUrl, formatTimestamp, formatTokenAmount, shortAddress } from './format.mjs';

/** Demo channel name: it only appears in the message content. */
export const CHANNEL_NAME = 'Omni-Escrow';

export const DEFAULT_OPTIONS = Object.freeze({ decimals: 6, symbol: 'USDC' });

const TEMPLATES = {
  FundsReleased: ({ id, amount, to }) => ({
    kind: 'released',
    title: `Grant Funds Released — escrow #${id}`,
    body: `${CHANNEL_NAME}: ${amount} released for escrow #${id} to ${to}, after proof verification.`,
  }),
  FallbackClaimed: ({ id, amount, to }) => ({
    kind: 'released-fallback',
    title: `Grant Funds Released — escrow #${id} (fallback)`,
    body: `${CHANNEL_NAME}: ${amount} released for escrow #${id} to ${to} through the fallback (claimFallback), because the reactive callback did not arrive.`,
  }),
  FundsRefunded: ({ id, amount, to }) => ({
    kind: 'refunded',
    title: `Grant Funds Refunded — escrow #${id}`,
    body: `${CHANNEL_NAME}: ${amount} refunded to the DAO ${to} for escrow #${id} (deadline passed with no verified proof).`,
  }),
  EscrowVerified: ({ id, amount }) => ({
    kind: 'verified',
    title: `Milestone Verified — escrow #${id}`,
    body: `${CHANNEL_NAME}: proof verified for escrow #${id} (${amount}). The funds are being released.`,
  }),
  DeadlineExtended: ({ id, amount, args }) => ({
    kind: 'deadline-extended',
    title: `Deadline Extended — escrow #${id}`,
    body: `${CHANNEL_NAME}: deadline of escrow #${id} (${amount}) extended from ${formatTimestamp(args.oldDeadline)} to ${formatTimestamp(args.newDeadline)}.`,
  }),
  [DEADLINE_SOON]: ({ id, amount, args, escrow }) => ({
    kind: 'deadline-soon',
    title: `Deadline in 24h — escrow #${id}`,
    body: `${CHANNEL_NAME}: escrow #${id} (${amount}) reaches its deadline on ${formatTimestamp(args.deadline ?? escrow.deadline)}. Without a verified proof by then, the DAO can be refunded.`,
  }),
};

/**
 * @param {{ name: string, args?: object, txHash?: string|null, chainId?: number }} event
 * @param {{ id: string, dao?: string, beneficiary?: string, amount?: string|bigint, deadline?: number|string }} escrow
 * @param {{ decimals?: number, symbol?: string, explorerBaseUrl?: string }} [options]
 * @returns {{ kind: string, title: string, body: string, dates: { old?: string, new?: string, deadline?: string }, cta: string|null, recipients: string[], escrowId: string, amount: string }}
 */
export function buildNotification(event, escrow, options = {}) {
  const template = TEMPLATES[event?.name];
  if (!template) throw new TypeError(`event not notifiable: ${event?.name}`);
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const args = event.args ?? {};
  const escrowId = String(escrow?.id ?? args.escrowId ?? '');
  if (escrowId === '') throw new TypeError('escrow id missing');
  const rawAmount = args.amount ?? escrow?.amount;
  if (rawAmount === undefined || rawAmount === null || rawAmount === '') throw new TypeError(`amount missing for escrow #${escrowId}`);
  const amount = formatTokenAmount(rawAmount, opts.decimals, opts.symbol);
  const recipients = recipientsFor(event, escrow);
  if (recipients.length === 0) throw new TypeError(`no recipient for ${event.name} (escrow #${escrowId})`);
  const to = shortAddress(recipients[0]);
  const { kind, title, body } = template({ id: escrowId, amount, to, args, escrow: escrow ?? {} });
  // Deadline dates already formatted (UTC), for translated previews: without them, {old}/{new}/{deadline} stay raw.
  const dates = {};
  if (args.oldDeadline !== undefined) dates.old = formatTimestamp(args.oldDeadline);
  if (args.newDeadline !== undefined) dates.new = formatTimestamp(args.newDeadline);
  const deadline = args.deadline ?? escrow?.deadline;
  if (deadline !== undefined) dates.deadline = formatTimestamp(deadline);
  return {
    kind,
    title,
    body,
    dates,
    cta: explorerTxUrl(opts.explorerBaseUrl, event.txHash),
    recipients,
    escrowId,
    amount,
  };
}

/** channel.send payload, exactly as in the verified Push documentation. */
export function toPushPayload(notification) {
  const { title, body, cta } = notification;
  return { notification: { title, body }, payload: { title, body, cta } };
}
