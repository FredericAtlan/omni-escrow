// Pre-filled, frozen demo data (Simulate mode): no keyboard input, no key.
// FICTITIOUS, readable public addresses (same convention as packages/subgraph/mock/fixtures/local-sim.json:
// da0a = DAO, be01 = beneficiary, 519a = signer), built at run time by padding to 20 bytes.
// In Real run, the displayed addresses are those of the escrow really indexed (FundsLocked event read from the
// subgraph whose URL comes from the Vite environment variable VITE_SUBGRAPH_URL): no value in the code.
import { t } from '../copy/en.js';

/** Readable fictitious address: '0x' + hexadecimal tag padded to 40 characters. */
export function demoAddress(tag) {
  if (typeof tag !== 'string' || !/^[0-9a-f]{1,40}$/.test(tag)) throw new TypeError('hexadecimal tag expected');
  return `0x${tag.padStart(40, '0')}`;
}

export const DEMO_DATA = Object.freeze({
  dao: demoAddress('da0a'),
  beneficiary: demoAddress('be01'),
  signer: demoAddress('519a'),
  /** 50,000 USDC (6 decimals), like AMOUNT of packages/contracts/test/utils/EscrowTestBase.sol. */
  amount: '50000000000',
  decimals: 6,
  symbol: 'USDC',
  /** Deadline of the success path escrow: 7 days after the lock. */
  deadlineOffsetSec: 7 * 24 * 3600,
  /**
   * ACCELERATED deadline of the refund path escrow (simulation): 10 s after the lock, so before the simulated
   * refund (12 s later in the DEMO_TIMELINE of demo-script.js).
   */
  refundDeadlineOffsetSec: 10,
  escrowLabel: t('scenario.data.escrowLabel'),
  /** Escrow ids of the simulation (success path, refund path). */
  successEscrowId: '1',
  refundEscrowId: '2',
});

/** Label of an amount in base units (e.g. '50000000000' → '50,000 USDC'), English number format. */
export function formatDemoAmount(amount = DEMO_DATA.amount, decimals = DEMO_DATA.decimals, symbol = DEMO_DATA.symbol) {
  const raw = BigInt(String(amount));
  const unit = 10n ** BigInt(decimals);
  const whole = (raw / unit).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (raw % unit).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${whole}${frac ? `.${frac}` : ''} ${symbol}`;
}

/**
 * Data shown by the cockpit: frozen in Simulate; in Real run, those of the FundsLocked event really received
 * (lockEvent), or null while no lock is indexed.
 */
export function demoDataFor(mode, lockEvent = null) {
  if (mode !== 'live') return DEMO_DATA;
  if (!lockEvent || lockEvent.name !== 'FundsLocked') return null;
  const a = lockEvent.args ?? {};
  return Object.freeze({
    ...DEMO_DATA,
    dao: a.dao ?? null,
    beneficiary: a.beneficiary ?? null,
    signer: null,
    amount: a.amount ?? null,
  });
}
