// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "../utils/EscrowTestBase.sol";
import {DAOEscrow} from "../../src/DAOEscrow.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {MockFeeToken} from "../mocks/MockFeeToken.sol";

/// @title Security review — fee-on-transfer tokens
/// @notice DAOEscrow checks the balance received on lock (delta == amount), but not the outgoing amounts.
contract FeeOnTransferTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("milestone-1");

    MockFeeToken internal fee;
    ProofVerifier internal fVerifier;
    DAOEscrow internal fEscrow;

    function setUp() public override {
        super.setUp();
        fee = new MockFeeToken(0);
        address predicted = vm.computeCreateAddress(address(this), uint256(vm.getNonce(address(this))) + 1);
        fVerifier = new ProofVerifier(predicted);
        fEscrow = new DAOEscrow(address(fVerifier), address(fee), address(proxy), reactiveContract);
        fEscrow.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol
        assertEq(address(fEscrow), predicted);
        address[2] memory daos = [daoA, daoB];
        for (uint256 i; i < 2; ++i) {
            fee.mint(daos[i], DAO_FUNDS);
            vm.prank(daos[i]);
            fee.approve(address(fEscrow), type(uint256).max);
        }
    }

    function _fLock(address dao, address signer) internal returns (uint256 id) {
        vm.prank(dao);
        id = fEscrow.lock(beneficiary, AMOUNT, signer, deadline);
    }

    function _fProve(uint256 id, uint256 pk) internal {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, fVerifier.digest(id, PROOF));
        fVerifier.submitProof(id, PROOF, abi.encodePacked(r, s, v));
    }

    function _fRelease(uint256 id, uint256 pk) internal {
        if (!fVerifier.isVerified(id)) _fProve(id, pk);
        vm.prank(address(proxy));
        fEscrow.releaseFunds(reactiveContract, id, PROOF);
    }

    /// @notice Fees active at lock time: lock reverts (amount received != amount recorded). No
    ///         under-collateralized escrow can be created.
    function test_FeeTokenLockRejected() public {
        fee.setFee(100, false); // 1% taken from the recipient
        vm.prank(daoA);
        vm.expectRevert(DAOEscrow.TokenTransferFailed.selector);
        fEscrow.lock(beneficiary, AMOUNT, signerA, deadline);
        fee.setFee(100, true); // 1% paid on top by the sender: the received delta equals amount, lock goes through
        uint256 daoBefore = fee.balanceOf(daoA);
        uint256 id = _fLock(daoA, signerA);
        assertEq(fee.balanceOf(address(fEscrow)), AMOUNT, "amount received == amount recorded");
        assertEq(daoBefore - fee.balanceOf(daoA), AMOUNT + AMOUNT / 100, "fees paid by the DAO");
        assertEq(fEscrow.escrowCount(), id);
    }

    /// @notice Finding (low): fees enabled AFTER the lock (taken from the recipient). Release and
    ///         refund send `amount` but the recipient receives less, while FundsReleased /
    ///         FundsRefunded report `amount`. The escrow's solvency is preserved (the last escrow
    ///         is paid in full on the escrow side).
    /// @custom:finding L-1
    function test_L1_FeeAfterLockRecipientReceivesLess() public {
        uint256 id1 = _fLock(daoA, signerA);
        uint256 id2 = _fLock(daoB, signerB);
        fee.setFee(100, false);
        _fProve(id1, signerAPk);

        vm.expectEmit(true, true, false, true, address(fEscrow));
        emit DAOEscrow.FundsReleased(id1, beneficiary, AMOUNT, PROOF);
        _fRelease(id1, signerAPk);
        uint256 net = AMOUNT - AMOUNT / 100;
        assertEq(fee.balanceOf(beneficiary), net, "beneficiary receives less than the recorded amount");
        assertLt(fee.balanceOf(beneficiary), AMOUNT);

        // Refund of the last escrow: the escrow pays correctly, the DAO receives the net amount.
        vm.warp(uint256(deadline) + 1);
        uint256 daoBefore = fee.balanceOf(daoB);
        vm.prank(daoB);
        fEscrow.refund(id2);
        assertEq(fee.balanceOf(daoB) - daoBefore, net, "DAO receives less than the recorded amount");
        assertEq(fee.balanceOf(address(fEscrow)), 0, "escrow solvent: balance exactly exhausted");
    }

    /// @notice Finding (low): fees enabled AFTER the lock and paid by the sender (the escrow). The first
    ///         release consumes amount + fee: the LAST escrow becomes insolvent and its release reverts
    ///         (funds stuck until an external top-up).
    /// @custom:finding L-2
    function test_L2_SenderPaysFeeLastEscrowInsolvent() public {
        uint256 id1 = _fLock(daoA, signerA);
        uint256 id2 = _fLock(daoB, signerB);
        fee.setFee(100, true);

        _fRelease(id1, signerAPk);
        assertEq(fee.balanceOf(beneficiary), AMOUNT);
        assertEq(fee.balanceOf(address(fEscrow)), AMOUNT - AMOUNT / 100, "balance < sum of open escrows");

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerBPk, fVerifier.digest(id2, PROOF));
        fVerifier.submitProof(id2, PROOF, abi.encodePacked(r, s, v));
        vm.prank(address(proxy));
        vm.expectRevert(DAOEscrow.TokenTransferFailed.selector);
        fEscrow.releaseFunds(reactiveContract, id2, PROOF);
        (,,, uint8 st) = fEscrow.getEscrow(id2);
        assertEq(st, 1, "last escrow stuck in LOCKED");
    }
}
