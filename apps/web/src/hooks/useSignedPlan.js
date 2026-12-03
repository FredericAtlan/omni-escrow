// State of a plan being signed by the three parties: the agreement (plan + signatures), its fingerprint, who may sign,
// and the one wallet request that exists here: an EIP-712 signature (no transaction, no call batch).
import { useCallback, useMemo, useState } from 'react';
import { planHash } from '../logic/signed-plan.js';
import { agreementDigest, agreementTypedData, recoverSigner, roleOf, signatureStatus } from '../logic/signed-plan-sign.js';
import { signHash } from '../logic/signed-plan-link.js';
import { t } from '../copy/en.js';
import { useWalletConnection } from './wallet-connection.jsx';

const fail = (code) => Object.assign(new Error(code), { code });

/** Agreement after one signature: stored under the role of `account`; other signatures kept. Throws with .code. */
export function withSignature(agreement, account, signature) {
  const { plan, signatures } = agreement;
  const role = roleOf(plan, account);
  if (!role) throw fail('NOT_PARTY');
  const signer = recoverSigner(agreementDigest(plan, planHash(plan)), signature);
  if (!signer || signer.toLowerCase() !== String(account).toLowerCase()) throw fail('BAD_SIGNATURE');
  return Object.freeze({ plan, signatures: Object.freeze({ ...signatures, [role]: signature }) });
}

/** Agreement after a proposed change: new plan, no signature (the fingerprint changed). */
export function withProposal(agreement, nextPlan) {
  void agreement;
  return Object.freeze({ plan: nextPlan, signatures: Object.freeze({}) });
}

const MESSAGE_OF = Object.freeze({
  NOT_PARTY: 'signed.review.error.notParty',
  BAD_SIGNATURE: 'signed.review.error.badSignature',
});

/** useSignedPlan(initialAgreement) -> { agreement, hash, status, role, busy, error, sign, propose, shareHash } */
export function useSignedPlan(initialAgreement) {
  const { provider, account, chainOk } = useWalletConnection();
  const [agreement, setAgreement] = useState(() => Object.freeze({
    plan: initialAgreement.plan,
    signatures: Object.freeze({ ...(initialAgreement.signatures ?? {}) }),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const hash = useMemo(() => planHash(agreement.plan), [agreement.plan]);
  const status = useMemo(() => signatureStatus(agreement.plan, hash, agreement.signatures), [agreement, hash]);
  const role = roleOf(agreement.plan, account);
  const shareHash = useMemo(() => signHash(agreement), [agreement]);

  // Called from a click only.
  const sign = useCallback(async () => {
    if (busy) return;
    setError(null);
    if (!provider || !account) { setError(t('signed.review.error.connect')); return; }
    if (!chainOk) { setError(t('signed.review.error.chain')); return; }
    if (!roleOf(agreement.plan, account)) { setError(t('signed.review.error.notParty')); return; }
    setBusy(true);
    try {
      const signature = await provider.request({
        method: 'eth_signTypedData_v4',
        params: [account, JSON.stringify(agreementTypedData(agreement.plan, hash))],
      });
      // Checked before the state update: a bad signature from the wallet becomes a message, never a render error.
      setAgreement(withSignature(agreement, account, signature));
    } catch (e) {
      if (e?.code === 4001) setError(t('signed.review.error.rejected'));
      else setError(t(MESSAGE_OF[e?.code] ?? 'signed.review.error.generic'));
    } finally {
      setBusy(false);
    }
  }, [busy, provider, account, chainOk, agreement, hash]);

  const propose = useCallback((nextPlan) => {
    setError(null);
    setAgreement((current) => withProposal(current, nextPlan));
  }, []);

  return { agreement, hash, status, role, busy, error, sign, propose, shareHash };
}
