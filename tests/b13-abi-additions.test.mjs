// Audit fix M7 — ABI additions: packages/contracts/abi/DAOEscrow.json carries the selectors of the new functions, events and
// errors of the compiled DAOEscrow (out/, produced by forge test before node --test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { readBuiltAbi, readFrozenAbi } from './abi-utils.mjs';

const NEW_FUNCTIONS = ['MIN_LOCK_AMOUNT_FLOOR()', 'MIN_LOCK_AMOUNT_CEILING()', 'MAX_LOCK_DURATION()', 'minLockAmount()', 'setMinLockAmount(uint256)'];
const NEW_EVENTS = ['MinLockAmountSet(uint256,uint256)'];
const NEW_ERRORS = ['MinLockAmountOutOfRange(uint256)', 'AmountBelowMinimum(uint256,uint256)', 'DeadlineTooFar(uint64,uint64)'];

test('DAOEscrow.json contains the selectors of the B13 functions, events and errors of the compiled contract', () => {
  const built = readBuiltAbi('DAOEscrow');
  assert.ok(built, 'forge artifact out/DAOEscrow.sol/DAOEscrow.json missing');
  const compiled = new ethers.utils.Interface(built);
  const file = new ethers.utils.Interface(readFrozenAbi('DAOEscrow'));
  for (const sig of NEW_FUNCTIONS) {
    assert.equal(file.getSighash(sig), compiled.getSighash(sig), sig);
    assert.equal(file.getSighash(sig), ethers.utils.id(sig).slice(0, 10), sig);
  }
  for (const sig of NEW_EVENTS) assert.equal(file.getEventTopic(sig), compiled.getEventTopic(sig), sig);
  for (const sig of NEW_ERRORS) assert.equal(file.getSighash(file.getError(sig)), compiled.getSighash(compiled.getError(sig)), sig);
  assert.equal(file.getFunction('setMinLockAmount(uint256)').stateMutability, 'nonpayable');
  for (const v of ['MIN_LOCK_AMOUNT_FLOOR()', 'MIN_LOCK_AMOUNT_CEILING()', 'MAX_LOCK_DURATION()', 'minLockAmount()']) {
    assert.equal(file.getFunction(v).stateMutability, 'view', v);
  }
});
