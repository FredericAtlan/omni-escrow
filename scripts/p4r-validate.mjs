// Pure validation of a P4R record (real run of P4: "I buy the kit and hire the trades").
// Used by tests/p4r-validate.test.mjs on a fixture now, and later on deployments/testnet.json once the
// maintainer has recorded liveScenarios.P4R. No I/O, no network.
//
// Expected shape (amounts are integer strings in token units, 6 decimals):
//   { budget, stages[8] {step, stage, trade, mode:'task'|'stream', amount, outcome, ...},
//     streams[] {role, beneficiaryLabel, ratePerDay, cap, retention, paidToArtisan, refundedToPayer,
//                relocked?, events[], paused?:{by:'reactive', reason:'no-check-in'}, stoppedTx?, callbacks[]},
//     purchases[] {label, amount, beforeStep, tx} }
//
// Balance: paid (released tasks + purchases + stream payments) + returned (refunds not re-locked) == budget.

const ADDRESS_RE = /0x[0-9a-fA-F]{40}/;

function big(v, path, errors) {
  if (typeof v !== 'string' && typeof v !== 'number') {
    errors.push(`${path}: amount missing`);
    return 0n;
  }
  const s = String(v);
  if (!/^\d+$/.test(s)) {
    errors.push(`${path}: amount must be a non-negative integer (token units)`);
    return 0n;
  }
  return BigInt(s);
}

function nonEmpty(v) {
  return typeof v === 'string' && v.length > 0;
}

/**
 * @param {object} record liveScenarios.P4R
 * @returns {{ok: boolean, errors: string[], totals?: {paid: string, returned: string, budget: string}}}
 */
export function validateP4R(record) {
  const errors = [];
  if (!record || typeof record !== 'object') return { ok: false, errors: ['record missing'] };

  const budget = big(record.budget, 'budget', errors);
  const stages = Array.isArray(record.stages) ? record.stages : [];
  const streams = Array.isArray(record.streams) ? record.streams : [];
  const purchases = Array.isArray(record.purchases) ? record.purchases : [];

  if (stages.length !== 8) errors.push(`stages: expected 8, got ${stages.length}`);
  stages.forEach((st, i) => {
    if (!nonEmpty(st?.stage)) errors.push(`stages[${i}]: stage label missing`);
    if (!nonEmpty(st?.trade)) errors.push(`stages[${i}]: trade missing`);
    if (st?.mode !== 'task' && st?.mode !== 'stream') errors.push(`stages[${i}]: mode must be task or stream`);
  });

  if (streams.length !== 2 && streams.length !== 3) {
    errors.push(`streams: expected 2 trades by the day (plus the replacement), got ${streams.length}`);
  }
  const roles = new Set(streams.map((s) => s?.role));
  for (const role of ['Excavation crew', 'Landscaper']) {
    if (!roles.has(role)) errors.push(`streams: role ${role} missing`);
  }
  const pausedThenStopped = streams.filter(
    (s) => s?.paused?.by === 'reactive' && s?.paused?.reason === 'no-check-in' && nonEmpty(s?.stoppedTx),
  );
  if (pausedThenStopped.length !== 1) {
    errors.push('streams: exactly one stream must be paused by Reactive for no check-in, then stopped');
  }
  pausedThenStopped.forEach((s) => {
    if (!Array.isArray(s.callbacks) || s.callbacks.length === 0) {
      errors.push('streams: the pause for absence needs its Reactive callback transaction');
    }
  });

  if (purchases.length !== 8) errors.push(`purchases: expected 8, got ${purchases.length}`);
  purchases.forEach((p, i) => {
    if (!nonEmpty(p?.label)) errors.push(`purchases[${i}]: label missing`);
    if (!nonEmpty(p?.tx)) errors.push(`purchases[${i}]: tx missing`);
    const b = Number(p?.beforeStep);
    if (!Number.isInteger(b) || b < 1 || b > 8) errors.push(`purchases[${i}]: beforeStep must be 1..8`);
  });

  let paid = 0n;
  let refunded = 0n;
  let relocked = 0n;
  // A step paid by the day is counted through its streams (paidToArtisan, refundedToPayer); its own amount must equal
  // what its streams paid, so a step amount can never hide a gap in the balance.
  stages.forEach((st, i) => {
    if (st?.mode !== 'stream') return;
    if (st.outcome !== 'SETTLED' && st.outcome !== 'STOPPED') {
      errors.push(`stages[${i}]: outcome of a step by the day must be SETTLED or STOPPED`);
    }
    const ofStep = streams.filter((s) => Number(s?.step) === Number(st.step));
    if (ofStep.length === 0) {
      errors.push(`stages[${i}]: step by the day without stream`);
      return;
    }
    const a = big(st.amount, `stages[${i}].amount`, errors);
    const streamed = ofStep.reduce((acc, s, k) => acc + big(s?.paidToArtisan, `stages[${i}].streams[${k}].paidToArtisan`, []), 0n);
    if (a !== streamed) errors.push(`stages[${i}]: amount ${a} != paid by its streams ${streamed}`);
  });
  streams.forEach((s, i) => {
    const st = Number(s?.step);
    if (!stages.some((x) => x?.mode === 'stream' && Number(x.step) === st)) {
      errors.push(`streams[${i}]: no step by the day ${s?.step}`);
    }
  });
  stages.forEach((st, i) => {
    if (st?.mode !== 'task') return;
    const a = big(st.amount, `stages[${i}].amount`, errors);
    if (st.outcome === 'RELEASED' || st.outcome === 'REFUNDED') {
      if (!nonEmpty(st.reactiveTx)) errors.push(`stages[${i}]: ${st.outcome} needs its Reactive callback transaction`);
    }
    if (st.outcome === 'RELEASED') paid += a;
    else if (st.outcome === 'REFUNDED') refunded += a;
    else errors.push(`stages[${i}]: outcome must be RELEASED or REFUNDED`);
  });
  purchases.forEach((p, i) => {
    paid += big(p?.amount, `purchases[${i}].amount`, errors);
  });
  streams.forEach((s, i) => {
    paid += big(s?.paidToArtisan, `streams[${i}].paidToArtisan`, errors);
    refunded += big(s?.refundedToPayer ?? '0', `streams[${i}].refundedToPayer`, errors);
    if (s?.relocked !== undefined) relocked += big(s.relocked, `streams[${i}].relocked`, errors);
  });
  if (relocked > refunded) errors.push('streams: re-locked more than was refunded');
  const returned = refunded - relocked;
  if (paid + returned !== budget) {
    errors.push(`balance: paid ${paid} + returned ${returned} != budget ${budget}`);
  }

  // Proof integrity: one Reactive callback = one transaction. The same hash cited for two releases or two
  // settlements means the record was built from the wrong logs.
  const seen = new Map();
  const cite = (tx, where) => {
    if (!nonEmpty(tx)) return;
    const k = String(tx).toLowerCase();
    if (seen.has(k)) errors.push(`${where}: transaction ${tx} already cited by ${seen.get(k)}`);
    else seen.set(k, where);
  };
  stages.forEach((st, i) => cite(st?.reactiveTx, `stages[${i}].reactiveTx`));
  streams.forEach((s, i) => (Array.isArray(s?.callbacks) ? s.callbacks : []).forEach((c, j) => {
    if (!nonEmpty(c?.tx)) errors.push(`streams[${i}].callbacks[${j}]: transaction missing`);
    cite(c?.tx, `streams[${i}].callbacks[${j}]`);
  }));
  streams.forEach((s, i) => (Array.isArray(s?.events) ? s.events : []).forEach((e, j) => {
    if (!nonEmpty(e?.tx)) errors.push(`streams[${i}].events[${j}]: transaction missing`);
  }));

  // Warranty retention (lot R): a retention held on a stream must be released in full by its Reactive callback.
  streams.forEach((s, i) => {
    const held = big(s?.retention ?? '0', `streams[${i}].retention`, errors);
    if (held === 0n) return;
    const released = big(s?.retentionReleased, `streams[${i}].retentionReleased`, errors);
    if (released !== held) errors.push(`streams[${i}]: retention ${held} held but ${released} released`);
    const settle = (Array.isArray(s?.callbacks) ? s.callbacks : []).find((c) => c?.kind === 'settleRetention');
    if (!settle) errors.push(`streams[${i}]: retention without its Reactive settleRetention callback`);
    else if (big(settle.amount, `streams[${i}].settleRetention.amount`, errors) !== held) {
      errors.push(`streams[${i}]: settleRetention amount differs from the retention`);
    }
  });

  // One wallet per role (lot R): when the record names the roles, each has its own address and the approvals do not
  // come from the homeowner.
  const named = record.wallets?.roles;
  if (named && typeof named === 'object') {
    const byAddress = new Map();
    for (const [role, address] of Object.entries(named)) {
      if (!ADDRESS_RE.test(String(address ?? ''))) { errors.push(`wallets.roles.${role}: not an address`); continue; }
      const k = String(address).toLowerCase();
      if (byAddress.has(k)) errors.push(`wallets.roles: ${role} and ${byAddress.get(k)} share an address`);
      else byAddress.set(k, role);
    }
    for (const role of ['Homeowner', 'Who approves', 'Excavation crew', 'Landscaper', 'Second landscaper', 'Supplier']) {
      if (!named[role]) errors.push(`wallets.roles: ${role} missing`);
    }
  }

  // Display safety: the record carries labels for the screen, never a beneficiary address.
  stages.forEach((st, i) => {
    if (ADDRESS_RE.test(String(st?.trade ?? '')) || ADDRESS_RE.test(String(st?.stage ?? ''))) {
      errors.push(`stages[${i}]: label looks like an address`);
    }
  });
  streams.forEach((s, i) => {
    if (ADDRESS_RE.test(String(s?.beneficiaryLabel ?? ''))) errors.push(`streams[${i}]: label looks like an address`);
  });

  return {
    ok: errors.length === 0,
    errors,
    totals: { paid: String(paid), returned: String(returned), budget: String(budget) },
  };
}
