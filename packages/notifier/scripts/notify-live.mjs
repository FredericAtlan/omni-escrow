#!/usr/bin/env node
// Live entry point for Push notifications, run manually by the operator (see docs/RUNBOOK.md, Push notifications).
// Variables read from the environment (never a value in the code):
//   PUSH_CHANNEL_PRIVATE_KEY, PUSH_ENV, PUSH_LIVE_ENABLED, SUBGRAPH_URL, EXPLORER_BASE_URL.
// Refuses to run unless live sending is enabled (PUSH_LIVE_ENABLED=validated). Single pass: queries the subgraph, sends
// the notifications not sent yet (local state file), and falls back to the simulated toast (console) if Push fails.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { resolveMode } from '../src/mode.mjs';
import { createNotifier } from '../src/notifier.mjs';
import { createPushClient, createPushSender } from '../src/senders/push-sender.mjs';
import { createSimSender } from '../src/senders/sim-sender.mjs';
import { ESCROWS_QUERY, planNotifications } from '../src/subgraph.mjs';

const STATE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.notify-live-state.json');

function loadSent() {
  if (!existsSync(STATE_FILE)) return new Set();
  return new Set(JSON.parse(readFileSync(STATE_FILE, 'utf8')).sent ?? []);
}

function saveSent(sent) {
  writeFileSync(STATE_FILE, `${JSON.stringify({ sent: [...sent].sort() }, null, 2)}\n`, 'utf8');
}

async function querySubgraph(url) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: ESCROWS_QUERY }),
  });
  if (!res.ok) throw new Error(`subgraph: HTTP ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error(`subgraph: ${JSON.stringify(json.errors)}`);
  return json.data?.escrows ?? [];
}

async function main(env) {
  if (resolveMode(env) !== 'live') {
    throw new Error('live sending not enabled (PUSH_LIVE_ENABLED) or PUSH_CHANNEL_PRIVATE_KEY missing: live mode refused. The default mode is the cockpit\'s simulated toast.');
  }
  if (!env.SUBGRAPH_URL) throw new Error('SUBGRAPH_URL missing from the environment');
  if (!env.EXPLORER_BASE_URL) process.stderr.write('EXPLORER_BASE_URL missing: cta = null\n');

  const client = await createPushClient(env);
  const notifier = createNotifier({
    mode: 'live',
    sender: createPushSender({ client }),
    fallbackSender: createSimSender({ sink: (n) => process.stdout.write(`[simulated toast] ${n.title} — ${n.body}\n`) }),
    options: { explorerBaseUrl: env.EXPLORER_BASE_URL || undefined },
    onError: (error) => process.stderr.write(`Push send failed, falling back to toast: ${error.message}\n`),
  });

  const escrows = await querySubgraph(env.SUBGRAPH_URL);
  const sent = loadSent();
  const nowSec = Math.floor(Date.now() / 1000);
  for (const item of planNotifications(escrows, nowSec)) {
    if (sent.has(item.key)) continue;
    const result = await notifier.notify(item.event, item.escrow);
    process.stdout.write(`${result.mode} · ${item.key} → ${result.notification.recipients.join(', ')}\n`);
    if (result.mode === 'live') sent.add(item.key);
  }
  saveSent(sent);
}

main(process.env).catch((error) => {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exitCode = 1;
});
