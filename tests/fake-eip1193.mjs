// In-memory fake EIP-1193 provider to replay the cockpit "Your wallet" mode without MetaMask, network or key.
// Not a test file (name outside the *.test.mjs pattern): imported by tests/cockpit-wallet-e2e.test.mjs.
//
// It simulates a minimal, deterministic world: a "home" chain (the escrow chain, passed by the test from
// logic/wallet.js), the Lasna chain (passed by the test from config/reactive-lasna.json), FAKE contract
// stacks (addresses built by the test, no real deployment), a simulated clock and a simulated "Reactive":
// on each CRON tick (CRON_PERIOD_S of logic/wallet.js), an online stack releases the verified escrows and refunds
// the expired ones (at most CRON_MAX_REFUNDS per tick); an "outage" stack never reacts (E1); a "lasna" stack
// only reacts if its Reactive contract has no debt on Lasna, and each tick costs it tickCostWei (E4).
// Selectors come from logic/wallet.js and logic/wallet-dry.js (themselves checked against the frozen ABI by
// tests/cockpit-wallet.test.mjs), error names from their tables, the FundsLocked signature from the frozen ABI.
// Transaction hashes, batch ids and signatures are FAKE (sha-256 of a counter), never written to disk.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventSignature } from '../apps/web/src/logic/abi-events.js';
import {
  CRON_PERIOD_S, encodeAddress, encodeUint, PROOF_ERRORS, REFUND_ERRORS, SELECTORS, STATUS,
} from '../apps/web/src/logic/wallet.js';
import { LASNA_SELECTORS, toHex } from '../apps/web/src/logic/wallet-dry.js';
// Proofs signed outside the wallet (the stand-in Who approves of a run): their signer is recovered as ProofVerifier does.
import { proofSigner } from '../apps/web/src/logic/approver-key.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DAO_ESCROW_ABI = JSON.parse(readFileSync(join(ROOT, 'packages', 'contracts', 'abi', 'DAOEscrow.json'), 'utf8'));

/** The 10 EIP-1193 / EIP-5792 / EIP-3326 / EIP-3085 methods used by the cockpit. */
export const SUPPORTED_METHODS = Object.freeze([
  'eth_requestAccounts', 'eth_chainId', 'wallet_switchEthereumChain', 'wallet_addEthereumChain', 'eth_sendTransaction',
  'eth_getTransactionReceipt', 'eth_call', 'wallet_getCapabilities', 'wallet_sendCalls', 'wallet_getCallsStatus',
]);
/** Side methods called by the engine (useWalletRun.js, wallet-connection.jsx): signature, balance, block. */
export const EXTRA_METHODS = Object.freeze(['eth_accounts', 'eth_signTypedData_v4', 'eth_getBalance', 'eth_getBlockByNumber']);
/** CRON refunds per tick (comment of logic/wallet-batch.js: "at most 10 per tick"). */
export const CRON_MAX_REFUNDS = 10;
/** FAKE topic of FundsLocked (sha-256 of its signature read from the frozen ABI, not keccak-256). */
export const FUNDS_LOCKED_TOPIC = `0x${createHash('sha256').update(eventSignature(DAO_ESCROW_ABI, 'FundsLocked')).digest('hex')}`;

const lc = (a) => String(a ?? '').toLowerCase();
const sha = (s) => createHash('sha256').update(s).digest('hex');
/** DAOEscrow.RESYNC_COOLDOWN (contrats v2). */
const RESYNC_COOLDOWN_S = 600;
const SIG_OF = new Map(Object.entries({ ...SELECTORS, ...LASNA_SELECTORS }).map(([sig, sel]) => [sel, sig]));
const ERROR_SELECTOR = new Map([...Object.entries(PROOF_ERRORS), ...Object.entries(REFUND_ERRORS)].map(([sel, name]) => [name, sel]));

function rpcError(code, message, data) {
  const e = { code, message };
  if (data !== undefined) e.data = data;
  return e;
}

/** Revert of a simulated contract: error name (ABI) and encoded data when the selector is known to the cockpit. */
class Revert extends Error {
  constructor(name, args = []) {
    super(`execution reverted: ${name}`);
    this.errorName = name;
    const sel = ERROR_SELECTOR.get(name);
    this.revertData = sel ? `0x${sel}${args.map((a) => encodeUint(a)).join('')}` : undefined;
  }
}

const wordAt = (data, i) => data.slice(10 + 64 * i, 10 + 64 * (i + 1));
const uintAt = (data, i) => BigInt(`0x${wordAt(data, i) || '0'}`);
const addrAt = (data, i) => `0x${wordAt(data, i).slice(24)}`;
const big = (v) => (v === undefined || v === null ? 0n : BigInt(v));

/**
 * @param {object} options
 * @param {string[]} [options.accounts] exposed fake accounts
 * @param {string} options.chainId current chain (hex)
 * @param {string[]} [options.knownChains] chains known to the wallet (hex); the others give 4902
 * @param {object|null} [options.capabilities] response of wallet_getCapabilities; null: the method rejects
 * @param {{method:string, code:number}} [options.rejectNext] rejection injected on the next call of this method
 * @param {Record<string, bigint|string>} [options.gasBalanceByAddress] native balances on Lasna (lREACT, wei)
 * @param {Record<string, bigint|string>} [options.debtByAddress] debts to the Lasna system contract
 * @param {Record<string, bigint|string>} [options.reserveByAddress] reserves at the Lasna system contract
 * @param {(tx:object) => string|undefined} [options.ethCall] forced eth_call response (undefined: simulation)
 * @param {string} options.homeChain escrow chain (hex)
 * @param {object} options.lasna config/reactive-lasna.json (chainId, rpcUrl, systemContract, faucet, tickCostWei)
 * @param {Array<{escrow:string, verifier:string, usdc:string, reactive:string|null, mode:'online'|'outage'|'lasna', fallbackDelayS?:number}>} options.stacks
 * @param {number} [options.startTime] initial simulated clock (seconds)
 * @param {number} [options.blockTimeS] duration of a simulated block
 * @param {number} [options.batchPendingPolls] "pending" responses (100) before a batch is confirmed
 * @param {boolean} [options.switchOnAdd] wallet_addEthereumChain also switches to the added chain (like MetaMask)
 */
export function createFakeProvider(options = {}) {
  const {
    accounts = [`0x${'a1'.repeat(20)}`], chainId, knownChains = [], capabilities, rejectNext = null, gasBalanceByAddress = {},
    debtByAddress = {}, reserveByAddress = {}, ethCall = null, homeChain, lasna = null, stacks = [], startTime = 1_800_000_000,
    blockTimeS = 12, batchPendingPolls = 1, switchOnAdd = true,
  } = options;
  if (typeof chainId !== 'string' || !/^0x[0-9a-f]+$/i.test(chainId)) throw new TypeError('chainId hex required');
  if (typeof homeChain !== 'string') throw new TypeError('homeChain hex required');
  const lasnaHex = lasna ? lc(toHex(lasna.chainId)) : null;
  const faucetHex = lasna ? lc(toHex(lasna.faucet.chainId)) : null;
  const home = lc(homeChain);
  const stackList = stacks.map((s) => ({
    ...s, escrow: lc(s.escrow), verifier: lc(s.verifier), usdc: lc(s.usdc), reactive: s.reactive ? lc(s.reactive) : null,
    fallbackDelayS: s.fallbackDelayS ?? 300,
  }));
  const lowerMap = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [lc(k), BigInt(v)]));

  const state = {
    chainId: lc(chainId),
    knownChains: new Set([lc(chainId), ...knownChains.map(lc)]),
    accounts: accounts.map(lc),
    connected: false,
    rejectNext,
    rpcCalls: [],
    receipts: new Map(),
    batches: new Map(),
    counter: 0,
    // Simulated world (cloned for atomic batches).
    world: {
      now: startTime,
      nextTick: startTime + CRON_PERIOD_S,
      block: 1,
      escrows: Object.fromEntries(stackList.map((s) => [s.escrow, { count: 0, items: {} }])),
      allowances: {},
      lasnaBalances: lowerMap(gasBalanceByAddress),
      debts: lowerMap(debtByAddress),
      reserves: lowerMap(reserveByAddress),
      signatures: {},
      transfers: [],
      events: [],
    },
  };
  /** Log of every wallet call (including the current chain at call time). */
  const calls = [];

  const stackOfEscrow = (a) => stackList.find((s) => s.escrow === a);
  const stackOfVerifier = (a) => stackList.find((s) => s.verifier === a);
  const isUsdc = (a) => stackList.some((s) => s.usdc === a);
  const allowanceKey = (token, owner, spender) => `${token}|${lc(owner)}|${lc(spender)}`;
  const nextId = (kind) => { state.counter += 1; return `0x${sha(`fake-${kind}|${state.counter}`)}`; };
  const emit = (w, stack, name, escrowId, source, extra = {}) => w.events.push({
    name, escrow: stack.escrow, escrowId: String(escrowId), source, at: w.now, ...extra,
  });

  /** Runs (or simulates if dry) a call on chain `chain`; returns { result, logs } or throws Revert. */
  function exec(tx, dry, chain = state.chainId) {
    const w = state.world;
    const to = lc(tx.to);
    const from = lc(tx.from);
    const data = String(tx.data ?? '0x');
    const value = big(tx.value);
    const sig = SIG_OF.get(data.slice(2, 10).toLowerCase());
    const ok = (result = '0x', logs = []) => ({ result, logs });
    const onHome = chain === home;
    const escrowStack = onHome ? stackOfEscrow(to) : null;
    const verifierStack = onHome ? stackOfVerifier(to) : null;

    if (escrowStack) {
      const book = w.escrows[escrowStack.escrow];
      const id = () => uintAt(data, 0).toString();
      const get = (i) => {
        const e = book.items[i];
        if (!e) throw new Revert('UnknownEscrow', [i]);
        return e;
      };
      switch (sig) {
        case 'lock(address,uint256,address,uint64)': {
          const beneficiary = addrAt(data, 0);
          const amount = uintAt(data, 1);
          const signer = addrAt(data, 2);
          const deadline = Number(uintAt(data, 3));
          if (amount === 0n) throw new Revert('InvalidAmount');
          // Third version (stack option distinctApprover): the payer never approves its own payment.
          if (escrowStack.distinctApprover && lc(signer) === lc(from)) throw new Revert('SignerIsPayer');
          if (deadline <= w.now) throw new Revert('DeadlineInPast');
          const key = allowanceKey(escrowStack.usdc, from, escrowStack.escrow);
          const allowed = big(w.allowances[key]);
          if (allowed < amount) throw new Revert('InsufficientFunds', [amount, allowed]);
          if (dry) return ok();
          w.allowances[key] = allowed - amount;
          book.count += 1;
          const eid = String(book.count);
          book.items[eid] = {
            dao: from, beneficiary, amount, signer, deadline, status: STATUS.LOCKED, verified: false, proofHash: null, claimableAt: 0,
            // Observed on testnet (E4): a Reactive contract in debt does not receive the EscrowTermsSet emitted
            // during its debt; it does not follow that escrow until it is re-announced (resyncTerms, v2 contracts).
            tracked: !reactiveInDebt(w, escrowStack), lastResyncAt: 0,
          };
          emit(w, escrowStack, 'FundsLocked', eid, 'tx');
          return ok(`0x${encodeUint(eid)}`, [{
            address: escrowStack.escrow,
            topics: [FUNDS_LOCKED_TOPIC, `0x${encodeUint(eid)}`, `0x${encodeAddress(from)}`, `0x${encodeAddress(beneficiary)}`],
            data: `0x${encodeUint(amount)}`,
          }]);
        }
        case 'escrowState(uint256)': return ok(`0x${encodeUint(book.items[id()]?.status ?? 0)}`);
        case 'claimableAt(uint256)': return ok(`0x${encodeUint(book.items[id()]?.claimableAt ?? 0)}`);
        case 'extendDeadline(uint256,uint64)': {
          const e = get(id());
          const nd = Number(uintAt(data, 1));
          if (from !== e.dao) throw new Revert('NotEscrowDAO');
          if (e.status !== STATUS.LOCKED) throw new Revert('NotLocked');
          if (nd <= e.deadline) throw new Revert('DeadlineNotExtended');
          if (nd <= w.now) throw new Revert('DeadlineInPast');
          if (dry) return ok();
          emit(w, escrowStack, 'DeadlineExtended', id(), 'tx', { oldDeadline: e.deadline, newDeadline: nd });
          e.deadline = nd;
          if (!reactiveInDebt(w, escrowStack)) e.tracked = true; // the v2 relay re-registers on DeadlineExtended
          return ok();
        }
        case 'refund(uint256)': {
          const e = get(id());
          if (from !== e.dao) throw new Revert('NotEscrowDAO');
          if (e.status === STATUS.REFUNDED) throw new Revert('AlreadyRefunded');
          if (e.status !== STATUS.LOCKED) throw new Revert('NotLocked');
          if (e.verified) throw new Revert('MilestoneAlreadyVerified');
          if (w.now <= e.deadline) throw new Revert('DeadlineNotReached');
          if (dry) return ok();
          e.status = STATUS.REFUNDED;
          emit(w, escrowStack, 'FundsRefunded', id(), 'tx');
          return ok();
        }
        case 'recordVerification(uint256)': {
          const e = get(id());
          if (e.status !== STATUS.LOCKED) throw new Revert('NotLocked');
          if (!e.verified) throw new Revert('NotVerified', [id()]);
          if (dry) return ok();
          e.status = STATUS.VERIFIED;
          e.claimableAt = w.now + escrowStack.fallbackDelayS;
          emit(w, escrowStack, 'EscrowVerified', id(), 'tx');
          return ok();
        }
        case 'resyncTerms(uint256)': { // v2 contracts: parties only, open escrow, once per 10 min
          const e = get(id());
          if (from !== e.dao && from !== e.beneficiary && from !== e.signer) throw new Revert('NotEscrowParty');
          if (e.status !== STATUS.LOCKED && e.status !== STATUS.VERIFIED) throw new Revert('EscrowNotOpen', [id()]);
          if (e.lastResyncAt !== 0 && w.now < e.lastResyncAt + RESYNC_COOLDOWN_S) throw new Revert('ResyncCooldown', [e.lastResyncAt + RESYNC_COOLDOWN_S]);
          if (dry) return ok();
          e.lastResyncAt = w.now;
          if (!reactiveInDebt(w, escrowStack)) e.tracked = true;
          emit(w, escrowStack, 'EscrowResynced', id(), 'tx');
          return ok();
        }
        case 'claimFallback(uint256)': {
          const e = get(id());
          if (e.status !== STATUS.VERIFIED) throw new Revert('NotVerified', [id()]);
          if (from !== e.beneficiary) throw new Revert('NotBeneficiary');
          if (w.now < e.claimableAt) throw new Revert('FallbackDelayNotElapsed', [e.claimableAt]);
          if (dry) return ok();
          e.status = STATUS.RELEASED;
          emit(w, escrowStack, 'FallbackClaimed', id(), 'tx');
          return ok();
        }
        default: throw new Revert('UnsupportedCall');
      }
    }

    if (verifierStack) {
      const book = w.escrows[verifierStack.escrow];
      switch (sig) {
        case 'isVerified(uint256)': return ok(`0x${encodeUint(book.items[uintAt(data, 0).toString()]?.verified ? 1 : 0)}`);
        case 'submitProof(uint256,bytes32,bytes)': {
          const eid = uintAt(data, 0).toString();
          const proofHash = `0x${wordAt(data, 1)}`;
          const offset = Number(uintAt(data, 2)) * 2;
          const len = Number(BigInt(`0x${data.slice(10 + offset, 10 + offset + 64)}`));
          const signature = `0x${data.slice(10 + offset + 64, 10 + offset + 64 + len * 2)}`;
          const e = book.items[eid];
          if (!e) throw new Revert('UnknownMilestone', [eid]);
          if (e.verified) throw new Revert('AlreadyVerified', [eid]);
          if (w.now > e.deadline) throw new Revert('ProofAfterDeadline', [eid, e.deadline]);
          const recovered = proofSigner({ verifier: verifierStack.verifier, escrowId: BigInt(eid), proofHash, signature, chainId: Number(BigInt(chain)) });
          const rec = w.signatures[lc(signature)]
            ?? (recovered ? { signer: recovered, verifier: verifierStack.verifier, escrowId: eid, proofHash: lc(proofHash) } : null);
          if (!rec || rec.signer !== lc(e.signer) || rec.verifier !== verifierStack.verifier || rec.escrowId !== eid || rec.proofHash !== lc(proofHash)) {
            throw new Revert('InvalidSignature');
          }
          if (dry) return ok();
          e.verified = true;
          e.proofHash = lc(proofHash);
          emit(w, verifierStack, 'MilestoneVerified', eid, 'tx');
          return ok();
        }
        default: throw new Revert('UnsupportedCall');
      }
    }

    if (onHome && isUsdc(to)) {
      switch (sig) {
        case 'approve(address,uint256)': {
          if (dry) return ok(`0x${encodeUint(1)}`);
          w.allowances[allowanceKey(to, from, addrAt(data, 0))] = uintAt(data, 1);
          return ok(`0x${encodeUint(1)}`);
        }
        case 'allowance(address,address)': return ok(`0x${encodeUint(big(w.allowances[allowanceKey(to, addrAt(data, 0), addrAt(data, 1))]))}`);
        case 'balanceOf(address)': return ok(`0x${encodeUint(1_000_000_000n)}`);
        default: throw new Revert('UnsupportedCall');
      }
    }

    if (lasna && chain === faucetHex && to === lc(lasna.faucet.address) && sig === 'request(address)') {
      if (dry) return ok();
      const who = lc(addrAt(data, 0));
      w.lasnaBalances[who] = big(w.lasnaBalances[who]) + value * BigInt(lasna.faucet.lreactPerEth);
      return ok();
    }

    if (lasna && chain === lasnaHex && to === lc(lasna.systemContract)) {
      const target = lc(addrAt(data, 0));
      switch (sig) {
        case 'debts(address)': return ok(`0x${encodeUint(big(w.debts[target]))}`);
        case 'reserves(address)': return ok(`0x${encodeUint(big(w.reserves[target]))}`);
        case 'depositTo(address)': {
          const have = big(w.lasnaBalances[from]);
          if (have < value) throw new Revert('InsufficientBalance');
          if (dry) return ok();
          w.lasnaBalances[from] = have - value;
          const debt = big(w.debts[target]);
          const paid = value < debt ? value : debt;
          w.debts[target] = debt - paid;
          w.reserves[target] = big(w.reserves[target]) + (value - paid);
          w.events.push({ name: 'DepositTo', reactive: target, value, source: 'tx', at: w.now });
          return ok();
        }
        default: throw new Revert('UnsupportedCall');
      }
    }

    // Address without simulated code on this chain: as on a real chain, a plain value transfer that succeeds.
    if (!dry && value > 0n) w.transfers.push({ chain, from, to, value, data });
    return ok();
  }

  /** True if the Reactive contract of the stack is in debt (it then receives no event). */
  function reactiveInDebt(w, s) {
    return s.mode === 'lasna' && big(w.debts[s.reactive]) > 0n;
  }

  /** Cost of a CRON tick for a Reactive contract on Lasna: reserve, then balance, the rest as debt. */
  function charge(w, reactive) {
    let cost = BigInt(lasna.tickCostWei);
    const fromReserve = big(w.reserves[reactive]) < cost ? big(w.reserves[reactive]) : cost;
    w.reserves[reactive] = big(w.reserves[reactive]) - fromReserve;
    cost -= fromReserve;
    const fromBalance = big(w.lasnaBalances[reactive]) < cost ? big(w.lasnaBalances[reactive]) : cost;
    w.lasnaBalances[reactive] = big(w.lasnaBalances[reactive]) - fromBalance;
    cost -= fromBalance;
    w.debts[reactive] = big(w.debts[reactive]) + cost;
  }

  /** A tick of the simulated Reactive: release callbacks, then CRON refunds. */
  function runReactive() {
    const w = state.world;
    for (const s of stackList) {
      if (s.mode === 'outage') continue;
      if (s.mode === 'lasna' && big(w.debts[s.reactive]) > 0n) {
        w.events.push({ name: 'CronStalled', escrow: s.escrow, source: 'reactive', at: w.now });
        continue;
      }
      const book = w.escrows[s.escrow];
      // The relay only subscribes to the CRON (and only pays for a tick) if it follows at least one open escrow (cronActive);
      // the tick that refunds the last one is billed.
      const following = Object.values(book.items).some((e) => e.tracked !== false
        && (e.status === STATUS.LOCKED || e.status === STATUS.VERIFIED));
      for (const [eid, e] of Object.entries(book.items)) {
        if (e.tracked === false) continue; // missed registration: invisible to the relay
        if (e.verified && (e.status === STATUS.LOCKED || e.status === STATUS.VERIFIED)) {
          e.status = STATUS.RELEASED;
          emit(w, s, 'FundsReleased', eid, 'reactive');
        }
      }
      let refunded = 0;
      for (const [eid, e] of Object.entries(book.items)) {
        if (refunded >= CRON_MAX_REFUNDS) break;
        if (e.status === STATUS.LOCKED && !e.verified && w.now > e.deadline && e.tracked !== false) {
          e.status = STATUS.REFUNDED;
          refunded += 1;
          emit(w, s, 'FundsRefunded', eid, 'reactive');
        }
      }
      if (s.mode === 'lasna' && following) charge(w, s.reactive);
    }
  }

  /** Advances the simulated clock by `seconds`, playing each CRON tick crossed. */
  function advance(seconds) {
    const w = state.world;
    const target = w.now + Math.max(0, Number(seconds));
    while (w.nextTick <= target) {
      w.now = Math.max(w.now, w.nextTick);
      runReactive();
      w.nextTick += CRON_PERIOD_S;
    }
    w.now = Math.max(w.now, target);
  }

  function mine(tx) {
    const hash = nextId('tx');
    let status = '0x1';
    let logs = [];
    try {
      ({ logs } = exec(tx, false));
    } catch (e) {
      if (!(e instanceof Revert)) throw e;
      status = '0x0';
    }
    const receipt = { status, transactionHash: hash, blockNumber: toHex(state.world.block), logs };
    state.receipts.set(hash, receipt);
    return receipt;
  }

  /** A block passes: the clock moves without playing a tick (crossed ticks are caught up on the next advance). */
  function closeBlock() {
    state.world.block += 1;
    state.world.now += blockTimeS;
  }

  function requireAccount(from) {
    if (!state.connected) throw rpcError(4100, 'Unauthorized: call eth_requestAccounts first');
    if (from !== undefined && !state.accounts.includes(lc(from))) throw rpcError(4100, `Unknown account ${from}`);
  }

  async function request({ method, params = [] } = {}) {
    calls.push({ method, params, chainId: state.chainId });
    if (state.rejectNext && state.rejectNext.method === method) {
      const { code } = state.rejectNext;
      state.rejectNext = null;
      throw rpcError(code, code === 4001 ? 'User rejected the request.' : 'Request rejected');
    }
    switch (method) {
      case 'eth_requestAccounts':
        state.connected = true;
        return [...state.accounts];
      case 'eth_accounts':
        return state.connected ? [...state.accounts] : [];
      case 'eth_chainId':
        return state.chainId;
      case 'wallet_switchEthereumChain': {
        const wanted = lc(params?.[0]?.chainId);
        if (!state.knownChains.has(wanted)) throw rpcError(4902, `Unrecognized chain ID ${wanted}`);
        state.chainId = wanted;
        return null;
      }
      case 'wallet_addEthereumChain': {
        const wanted = lc(params?.[0]?.chainId);
        if (!/^0x[0-9a-f]+$/.test(wanted)) throw rpcError(-32602, 'Invalid chainId');
        state.knownChains.add(wanted);
        if (switchOnAdd) state.chainId = wanted;
        return null;
      }
      case 'eth_sendTransaction': {
        const tx = params?.[0] ?? {};
        requireAccount(tx.from);
        // Without an explicit gas limit, the wallet estimates: a call that would fail is rejected before sending.
        if (!tx.gas) {
          try {
            exec(tx, true);
          } catch (e) {
            if (e instanceof Revert) throw rpcError(-32603, e.message, e.revertData);
            throw e;
          }
        }
        const receipt = mine(tx);
        closeBlock();
        return receipt.transactionHash;
      }
      case 'eth_getTransactionReceipt':
        return state.receipts.get(lc(params?.[0])) ?? state.receipts.get(params?.[0]) ?? null;
      case 'eth_call': {
        const tx = params?.[0] ?? {};
        if (typeof ethCall === 'function') {
          const forced = ethCall(tx);
          if (forced !== undefined) return forced;
        }
        try {
          return exec(tx, true).result;
        } catch (e) {
          if (e instanceof Revert) throw rpcError(3, e.message, e.revertData);
          throw e;
        }
      }
      case 'wallet_getCapabilities':
        if (capabilities === null) throw rpcError(4200, 'wallet_getCapabilities is not supported');
        return capabilities ?? {};
      case 'wallet_sendCalls': {
        const req = params?.[0] ?? {};
        requireAccount(req.from);
        if (lc(req.chainId) !== state.chainId) throw rpcError(5710, 'Unsupported chain id');
        const snapshot = structuredClone(state.world);
        const receipts = [];
        let failed = false;
        for (const call of req.calls ?? []) {
          const receipt = mine({ from: req.from, ...call });
          receipts.push(receipt);
          if (receipt.status !== '0x1') failed = true;
        }
        if (failed && req.atomicRequired) state.world = snapshot;
        closeBlock();
        const id = nextId('batch');
        state.batches.set(id, { polls: 0, receipts, failed });
        return { id };
      }
      case 'wallet_getCallsStatus': {
        const batch = state.batches.get(params?.[0]);
        if (!batch) throw rpcError(5730, 'Unknown bundle id');
        batch.polls += 1;
        if (batch.polls <= batchPendingPolls) return { version: '2.0.0', id: params[0], chainId: state.chainId, atomic: true, status: 100 };
        return {
          version: '2.0.0', id: params[0], chainId: state.chainId, atomic: true, status: batch.failed ? 500 : 200, receipts: batch.receipts,
        };
      }
      case 'eth_signTypedData_v4': {
        const [who, json] = params;
        requireAccount(who);
        const typed = typeof json === 'string' ? JSON.parse(json) : json;
        const escrowId = String(typed?.message?.escrowId);
        const proofHash = lc(typed?.message?.proofHash);
        const verifier = lc(typed?.domain?.verifyingContract);
        const seed = `fake-sig|${lc(who)}|${verifier}|${escrowId}|${proofHash}|${typed?.domain?.chainId}`;
        const signature = `0x${sha(`${seed}|r`)}${sha(`${seed}|s`)}1b`;
        state.world.signatures[signature] = { signer: lc(who), verifier, escrowId, proofHash };
        return signature;
      }
      case 'eth_getBalance': {
        const who = lc(params?.[0]);
        return toHex(state.chainId === lasnaHex ? big(state.world.lasnaBalances[who]) : 10n ** 18n);
      }
      case 'eth_getBlockByNumber':
        return { number: params?.[0] ?? toHex(state.world.block), timestamp: toHex(state.world.now) };
      default:
        throw rpcError(4200, `Unsupported method: ${method}`);
    }
  }

  /**
   * Fake fetch of the public Lasna RPC (readDryStatus, rpc of logic/wallet-dry.js): served by the in-memory world,
   * never by the network. Any other URL is rejected.
   */
  async function rpcFetch(url, init) {
    const body = JSON.parse(init?.body ?? '{}');
    state.rpcCalls.push({ url, method: body.method, params: body.params });
    const reply = (payload) => ({ json: async () => ({ jsonrpc: '2.0', id: body.id ?? 1, ...payload }) });
    if (!lasna || url !== lasna.rpcUrl) return reply({ error: { code: -32000, message: `unknown RPC ${url}` } });
    try {
      if (body.method === 'eth_call') return reply({ result: exec(body.params[0], true, lasnaHex).result });
      if (body.method === 'eth_getBalance') return reply({ result: toHex(big(state.world.lasnaBalances[lc(body.params[0])])) });
      return reply({ error: { code: -32601, message: `method ${body.method} not served` } });
    } catch (e) {
      return reply({ error: { code: 3, message: e.message } });
    }
  }

  return {
    request,
    calls,
    state,
    rpcFetch,
    advance,
    /** Injects a rejection (e.g. { method: 'eth_sendTransaction', code: 4001 }) on the next call of the method. */
    injectReject(next) { state.rejectNext = next; },
    /** Simulated escrow (read-only for the assertions). */
    escrow(escrowAddress, escrowId) { return state.world.escrows[lc(escrowAddress)]?.items[String(escrowId)] ?? null; },
  };
}
