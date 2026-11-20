// Callback fee of a lock (v3: DAOEscrow.callbackFee(), sent as the value of every lock; v2: 0, lock not payable).
// `fee` is read once the wallet is connected, for the sentence shown before the lock (logic/lock-fee.js); `readFee()` reads
// it again at the click, because the owner may change it: the value sent is always the one read last.
import { useCallback, useEffect, useState } from 'react';
import { V3_CALLS } from '../logic/abi.js';
import { lockValue } from '../logic/abi-v3.js';
import { decodeUint } from '../logic/wallet.js';

export function useLockFee({ deployment, escrow, readCall, provider }) {
  const [fee, setFee] = useState(null);
  const readFee = useCallback(async () => (deployment === 'v3'
    ? lockValue(deployment, decodeUint(await readCall(escrow, V3_CALLS.callbackFee())))
    : 0n), [deployment, escrow, readCall]);
  useEffect(() => {
    if (!provider) { setFee(null); return undefined; }
    let stop = false;
    readFee().then((v) => { if (!stop) setFee(v); }, () => { if (!stop) setFee(null); });
    return () => { stop = true; };
  }, [provider, readFee]);
  return { fee, readFee };
}
