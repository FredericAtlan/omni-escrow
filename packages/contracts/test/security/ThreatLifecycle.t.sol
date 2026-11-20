// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "../utils/EscrowTestBase.sol";
import {DAOEscrow} from "../../src/DAOEscrow.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {NotLocked, MilestoneAlreadyVerified, AlreadyRefunded} from "../../src/EscrowTypes.sol";

/// @title Security review — lifecycle (deadline/proof race, double payment, Reactive debt)
/// @notice State codes: 1 LOCKED, 2 RELEASED, 3 REFUNDED, 4 VERIFIED.
contract ThreatLifecycleTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("milestone-1");

    function _refundExpiredViaProxy(uint256 id) internal {
        vm.prank(address(proxy));
        escrow.refundExpired(reactiveContract, id);
    }

    function _releaseOnly(uint256 id, bytes32 proofHash) internal {
        vm.prank(address(proxy));
        escrow.releaseFunds(reactiveContract, id, proofHash);
    }

    // ——— Direct transitions and permissionless callers ———

    /// @notice releaseFunds accepts an escrow still LOCKED as soon as the verifier has validated the proof:
    ///         direct LOCKED -> RELEASED transition, without going through VERIFIED (recordVerification optional).
    ///         Without a validated proof, the same delivery reverts with ProofNotVerified.
    /// @custom:finding I-3
    function test_I3_ReleaseDirectFromLockedWithoutRecord() public {
        uint256 id = _lock(daoA, signerA);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ProofNotVerified.selector, id));
        escrow.releaseFunds(reactiveContract, id, PROOF);
        assertEq(_status(id), 1);

        _submit(signerAPk, id, PROOF);
        assertEq(_status(id), 1, "still LOCKED: recordVerification not called");
        uint256 before = usdc.balanceOf(beneficiary);
        _releaseOnly(id, PROOF);
        assertEq(_status(id), 2, "direct LOCKED -> RELEASED");
        assertEq(usdc.balanceOf(beneficiary), before + AMOUNT);
        (,, uint64 verifiedAt, uint64 closedAt) = escrow.getEscrowTimeline(id);
        assertEq(verifiedAt, 0, "no VERIFIED timestamp");
        assertGt(closedAt, 0);
    }

    /// @notice recordVerification can be called by any account, but only if the verifier has validated the
    ///         designated signer's proof: without a proof, ProofNotVerified; on a non-LOCKED escrow, NotLocked.
    /// @custom:finding I-4
    function test_I4_RecordVerificationPermissionless() public {
        uint256 id = _lock(daoA, signerA);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ProofNotVerified.selector, id));
        escrow.recordVerification(id);
        assertEq(_status(id), 1);

        _submit(signerAPk, id, PROOF);
        vm.prank(stranger);
        escrow.recordVerification(id);
        assertEq(_status(id), 4, "VERIFIED recorded by a third party");
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT, "no movement of funds");

        vm.prank(stranger);
        vm.expectRevert(NotLocked.selector);
        escrow.recordVerification(id);
    }

    // ——— Deadline / proof race ———

    /// @notice Order 1: proof validated just before the deadline, then CRON refundExpired after the deadline.
    ///         The refund is skipped (the escrow records the validated proof: EscrowVerified, CallbackSkipped with
    ///         state VERIFIED) and refused to the DAO; the release goes through.
    function test_RaceProofBeforeDeadlineThenRefundExpired() public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(deadline); // last valid instant (refund requires block.timestamp > deadline)
        _submit(signerAPk, id, PROOF);
        vm.warp(uint256(deadline) + 1);

        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(id, DAOEscrow.refundExpired.selector, 4);
        _refundExpiredViaProxy(id);

        vm.prank(daoA);
        vm.expectRevert(NotLocked.selector);
        escrow.refund(id);

        uint256 daoBefore = usdc.balanceOf(daoA);
        _releaseOnly(id, PROOF);
        assertEq(_status(id), 2);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
        assertEq(usdc.balanceOf(daoA), daoBefore, "DAO not credited");
    }

    /// @notice Order 2: refundExpired executed first; the proof arriving afterwards releases nothing
    ///         (releaseFunds callback skipped with state REFUNDED, recordVerification rejected).
    function test_RaceRefundExpiredThenProof() public {
        uint256 id = _lock(daoA, signerA);
        uint256 daoBefore = usdc.balanceOf(daoA);
        vm.warp(uint256(deadline) + 1);
        _refundExpiredViaProxy(id);
        assertEq(_status(id), 3);
        assertEq(usdc.balanceOf(daoA), daoBefore + AMOUNT);

        // M-1 fixed: the late proof is rejected; a replayed release callback is skipped without paying.
        _submitLate(signerAPk, id, PROOF);
        assertFalse(verifier.isVerified(id));
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(id, DAOEscrow.releaseFunds.selector, 3);
        _releaseOnly(id, PROOF);

        vm.expectRevert(NotLocked.selector);
        escrow.recordVerification(id);
        vm.prank(beneficiary);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.NotVerified.selector, id));
        escrow.claimFallback(id);

        assertEq(usdc.balanceOf(beneficiary), 0, "beneficiary never credited");
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    /// @notice M-1 fixed: past the deadline, ProofVerifier rejects the proof (ProofAfterDeadline), even if neither the
    ///         DAO nor the CRON has refunded yet. The refund remains open.
    /// @custom:finding M-1
    function test_M1_ProofAfterDeadline_IsRejected_RefundStillWorks() public {
        uint256 id = _lock(daoA, signerA);
        uint256 daoBefore = usdc.balanceOf(daoA);
        vm.warp(uint256(deadline) + 3 days);
        assertTrue(escrow.isExpired(id), "escrow expired");

        _submitLate(signerAPk, id, PROOF);
        assertFalse(verifier.isVerified(id), "late proof rejected");

        _refundExpiredViaProxy(id);
        assertEq(_status(id), 3, "refunded by the CRON");
        assertEq(usdc.balanceOf(daoA), daoBefore + AMOUNT);
        assertEq(usdc.balanceOf(beneficiary), 0, "beneficiary never credited");
    }

    /// @notice M-1: the bound is the CURRENT deadline. A proof at the exact deadline instant goes through; an
    ///         extension by the DAO reopens the proof window.
    /// @custom:finding M-1
    function test_M1_ProofAtDeadline_Accepted_ExtensionReopensWindow() public {
        uint256 id = _lock(daoA, signerA);
        uint256 id2 = _lock(daoA, signerA);
        vm.warp(uint256(deadline));
        _submit(signerAPk, id, PROOF);
        assertTrue(verifier.isVerified(id), "proof at the exact deadline accepted");

        vm.warp(uint256(deadline) + 1);
        _submitLate(signerAPk, id2, PROOF);
        vm.prank(daoA);
        escrow.extendDeadline(id2, uint64(block.timestamp + 1 hours));
        _submit(signerAPk, id2, PROOF);
        assertTrue(verifier.isVerified(id2), "extension: proof accepted");
    }

    /// @notice L-3 fixed: a REFUNDED escrow is expired, so the verifier no longer emits MilestoneVerified.
    /// @custom:finding L-3
    function test_L3_ProofOnRefundedEscrow_IsRejected() public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoA);
        escrow.refund(id);
        _submitLate(signerAPk, id, PROOF);
        assertFalse(verifier.isVerified(id));
        assertEq(_status(id), 3, "still REFUNDED");
    }

    /// @dev Submission after the current deadline: reverts with ProofAfterDeadline(id, deadline).
    function _submitLate(uint256 pk, uint256 id, bytes32 proofHash) internal {
        bytes memory sig = _sign(pk, id, proofHash);
        (, uint64 d) = escrow.getEscrowTerms(id);
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.ProofAfterDeadline.selector, id, d));
        verifier.submitProof(id, proofHash, sig);
    }


    /// @notice VERIFIED -> REFUNDED is impossible: neither refund nor refundExpired act on a VERIFIED escrow.
    function test_VerifiedCannotBeRefunded() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        escrow.recordVerification(id);
        assertEq(_status(id), 4);
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoA);
        vm.expectRevert(NotLocked.selector);
        escrow.refund(id);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(id, DAOEscrow.refundExpired.selector, 4);
        _refundExpiredViaProxy(id);
        assertEq(_status(id), 4);
    }

    // ——— Double payment ———

    /// @notice claimFallback then late releaseFunds callback: a single credit, CallbackSkipped(state RELEASED).
    function test_FallbackThenLateCallbackPaysOnce() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        escrow.recordVerification(id);
        vm.warp(block.timestamp + escrow.fallbackDelay());

        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.FallbackClaimed(id, beneficiary, AMOUNT, PROOF);
        vm.prank(beneficiary);
        escrow.claimFallback(id);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);

        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(id, DAOEscrow.releaseFunds.selector, 2);
        _releaseOnly(id, PROOF);

        vm.prank(beneficiary);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.NotVerified.selector, id));
        escrow.claimFallback(id);

        assertEq(usdc.balanceOf(beneficiary), AMOUNT, "credited only once");
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    /// @notice Observation: claimFallback emits FundsReleased THEN FallbackClaimed for the same payment. A
    ///         consumer that added up both would count the amount twice.
    /// @custom:finding I-1
    function test_I1_FallbackEmitsReleasedAndClaimed() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        escrow.recordVerification(id);
        vm.warp(block.timestamp + escrow.fallbackDelay());
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.FundsReleased(id, beneficiary, AMOUNT, PROOF);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.FallbackClaimed(id, beneficiary, AMOUNT, PROOF);
        vm.prank(beneficiary);
        escrow.claimFallback(id);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT, "a single transfer");
    }

    /// @notice releaseFunds then claimFallback: the claim is rejected (NotVerified), a single credit.
    function test_CallbackThenFallbackPaysOnce() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        escrow.recordVerification(id);
        _releaseOnly(id, PROOF);
        vm.warp(block.timestamp + escrow.fallbackDelay() + 1);
        vm.prank(beneficiary);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.NotVerified.selector, id));
        escrow.claimFallback(id);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT, "credited only once");
    }

    /// @notice refundExpired and refund after release: CallbackSkipped / NotLocked, DAO not credited.
    function test_RefundAfterReleaseSkipped() public {
        uint256 id = _lock(daoA, signerA);
        _releaseViaProxy(id, PROOF);
        uint256 daoBefore = usdc.balanceOf(daoA);
        vm.warp(uint256(deadline) + 1);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(id, DAOEscrow.refundExpired.selector, 2);
        _refundExpiredViaProxy(id);
        vm.prank(daoA);
        vm.expectRevert(NotLocked.selector);
        escrow.refund(id);
        assertEq(usdc.balanceOf(daoA), daoBefore);
    }

    /// @notice Double refund: refundExpired then refund (AlreadyRefunded) then refundExpired (skip).
    function test_DoubleRefundRejected() public {
        uint256 id = _lock(daoA, signerA);
        uint256 daoBefore = usdc.balanceOf(daoA);
        vm.warp(uint256(deadline) + 1);
        _refundExpiredViaProxy(id);
        vm.prank(daoA);
        vm.expectRevert(AlreadyRefunded.selector);
        escrow.refund(id);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(id, DAOEscrow.refundExpired.selector, 3);
        _refundExpiredViaProxy(id);
        assertEq(usdc.balanceOf(daoA), daoBefore + AMOUNT, "refunded only once");
    }

    /// @notice Finding L-4 (fixed, audit M5): the fallback delay is frozen in each escrow at lock; a later
    ///         setFallbackDelay (up to 30 days) no longer delays the fallback claim of an existing escrow.
    /// @custom:finding L-4
    function test_L4_FallbackDelayRetroactive() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        escrow.recordVerification(id);
        uint64 initial = escrow.claimableAt(id);
        escrow.setFallbackDelay(escrow.MAX_FALLBACK_DELAY());
        assertEq(escrow.claimableAt(id), initial, "existing escrow keeps its frozen delay");
        assertEq(escrow.fallbackDelayOf(id), escrow.DEFAULT_FALLBACK_DELAY());
        vm.warp(initial);
        vm.prank(beneficiary);
        escrow.claimFallback(id);
        assertEq(_status(id), 2);
    }

    // ——— Reactive debt and gas isolation ———

    /// @notice pay(amount) by the proxy within the balance; beyond it, revert; escrowed tokens untouched.
    function test_PayWithinAndBeyondBalance() public {
        _lock(daoA, signerA);
        vm.deal(address(escrow), 1 ether);
        proxy.callPay(address(escrow), 0.4 ether);
        assertEq(address(escrow).balance, 0.6 ether);
        vm.expectRevert();
        proxy.callPay(address(escrow), 0.7 ether);
        assertEq(address(escrow).balance, 0.6 ether);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT, "escrowed tokens untouched");
    }

    /// @notice gasStatus reflects balance, debt and threshold; coverDebt with a debt above the balance reverts without
    ///         paying anything, the debt remains due. After a top-up, the debt is settled.
    function test_DebtAboveBalance() public {
        _lock(daoA, signerA);
        escrow.setGasAlertThreshold(0.5 ether);
        vm.deal(address(escrow), 0.3 ether);
        proxy.setDebt(address(escrow), 1 ether);
        (uint256 bal, uint256 debt, uint256 thr) = escrow.gasStatus();
        assertEq(bal, 0.3 ether);
        assertEq(debt, 1 ether);
        assertEq(thr, 0.5 ether);

        vm.expectRevert();
        escrow.coverDebt();
        (bal, debt,) = escrow.gasStatus();
        assertEq(bal, 0.3 ether);
        assertEq(debt, 1 ether);

        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(escrow).call{value: 0.7 ether}("");
        assertTrue(ok);
        escrow.coverDebt();
        (bal, debt,) = escrow.gasStatus();
        assertEq(bal, 0);
        assertEq(debt, 0);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT, "escrowed tokens untouched");
    }

    /// @notice withdrawGas: owner only, bounded by the ETH balance, never touches the escrowed token.
    function test_WithdrawGasIsolatedFromEscrowedTokens() public {
        _lock(daoA, signerA);
        _lock(daoB, signerB);
        vm.deal(address(escrow), 1 ether);
        address payable to = payable(makeAddr("treasury"));
        escrow.withdrawGas(to, 1 ether - escrow.gasReserve());
        assertEq(to.balance, 1 ether - escrow.gasReserve());
        vm.expectRevert(DAOEscrow.NativeTransferFailed.selector);
        escrow.withdrawGas(to, address(escrow).balance + 1);
        assertEq(usdc.balanceOf(address(escrow)), 2 * AMOUNT, "escrowed tokens untouched");
        assertEq(usdc.balanceOf(to), 0);
    }

    /// @notice Without gas (contract blocked on the Reactive side), the fallback path stays open without the proxy:
    ///         recordVerification (any account) + claimFallback (beneficiary), or refund (DAO).
    function test_NoGasFallbackPaths() public {
        assertEq(address(escrow).balance, 0);
        proxy.setDebt(address(escrow), 1 ether);
        uint256 idOk = _lock(daoA, signerA);
        uint256 idKo = _lock(daoB, signerB);
        _submit(signerAPk, idOk, PROOF);
        vm.prank(stranger);
        escrow.recordVerification(idOk);
        vm.warp(uint256(deadline) + 1);
        vm.prank(beneficiary);
        escrow.claimFallback(idOk);
        uint256 daoBBefore = usdc.balanceOf(daoB);
        vm.prank(daoB);
        escrow.refund(idKo);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
        assertEq(usdc.balanceOf(daoB), daoBBefore + AMOUNT);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }
}
