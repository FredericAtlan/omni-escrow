// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {DAOEscrow} from "../src/DAOEscrow.sol";
import {NotEscrowDAO, NotLocked, DeadlineInPast, DeadlineNotReached} from "../src/EscrowTypes.sol";
import {EscrowTestBase} from "./utils/EscrowTestBase.sol";

/// @notice v1: automatic refund (refundExpired), VERIFIED and fallback claim, deadline extension,
///         timeline views, owner settings. State codes: 1 Locked, 2 Released, 3 Refunded, 4 Verified.
contract DAOEscrowV1Test is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("merge:abc123");

    // ——— refundExpired (reactive CRON) ———

    function _refundExpiredViaProxy(uint256 id) internal {
        vm.prank(address(proxy));
        escrow.refundExpired(reactiveContract, id);
    }

    function test_RefundExpired_AfterDeadline_RefundsLockingDaoOnly() public {
        uint256 id = _lock(daoA, signerA);
        uint256 daoBefore = usdc.balanceOf(daoA);
        vm.warp(uint256(deadline) + 1);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.FundsRefunded(id, daoA, AMOUNT);
        _refundExpiredViaProxy(id);
        assertEq(usdc.balanceOf(daoA), daoBefore + AMOUNT);
        assertEq(usdc.balanceOf(beneficiary), 0);
        assertEq(_status(id), 3);
    }

    function test_RefundExpired_BeforeDeadline_IsSkipped() public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(uint256(deadline)); // exactly at the deadline: not passed yet
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(id, DAOEscrow.refundExpired.selector, 1);
        _refundExpiredViaProxy(id);
        assertEq(_status(id), 1);
    }

    function test_RefundExpired_VerifiedProof_IsSkipped_ThenReleasePays() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        vm.warp(uint256(deadline) + 1);
        _refundExpiredViaProxy(id);
        assertEq(_status(id), 4, "validated proof: never a refund (recorded as VERIFIED)");
        _releaseViaProxy(id, PROOF);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
    }

    function test_RefundExpired_TwiceOrAfterRelease_IsSkipped() public {
        uint256 id = _lock(daoA, signerA);
        uint256 id2 = _lock(daoB, signerB);
        _releaseViaProxy(id2, PROOF);
        vm.warp(uint256(deadline) + 1);
        _refundExpiredViaProxy(id);
        uint256 daoAfter = usdc.balanceOf(daoA);
        _refundExpiredViaProxy(id);
        assertEq(usdc.balanceOf(daoA), daoAfter, "a single refund");

        _refundExpiredViaProxy(id2);
        assertEq(_status(id2), 2);
    }

    function testFuzz_RefundExpired_OnlyProxyWithReactive(address caller, address rvm) public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(uint256(deadline) + 1);
        vm.assume(caller != address(proxy) || rvm != reactiveContract);
        vm.prank(caller);
        vm.expectRevert();
        escrow.refundExpired(rvm, id);
        assertEq(_status(id), 1);
    }

    // ——— release: the proof is required ———

    function test_Release_WithoutValidatedProof_Reverts() public {
        uint256 id = _lock(daoA, signerA);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ProofNotVerified.selector, id));
        escrow.releaseFunds(reactiveContract, id, PROOF);
        assertEq(usdc.balanceOf(beneficiary), 0);
    }

    function test_Release_WrongProofHash_Reverts() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ProofHashMismatch.selector, id));
        escrow.releaseFunds(reactiveContract, id, keccak256("other proof"));
        assertEq(usdc.balanceOf(beneficiary), 0);
    }

    // ——— VERIFIED and fallback claim ———

    function test_RecordVerification_RequiresValidatedProof() public {
        uint256 id = _lock(daoA, signerA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ProofNotVerified.selector, id));
        escrow.recordVerification(id);

        _submit(signerAPk, id, PROOF);
        vm.expectEmit(true, false, false, true, address(escrow));
        emit DAOEscrow.EscrowVerified(id, PROOF, uint64(block.timestamp));
        vm.prank(stranger); // anyone can record it
        escrow.recordVerification(id);
        assertEq(_status(id), 4);
        assertEq(escrow.claimableAt(id), uint64(block.timestamp) + escrow.fallbackDelay());

        vm.expectRevert(NotLocked.selector);
        escrow.recordVerification(id);
    }

    function test_ClaimFallback_BeneficiaryAfterDelay() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        escrow.recordVerification(id);
        uint64 at = escrow.claimableAt(id);

        vm.prank(stranger);
        vm.expectRevert(DAOEscrow.NotBeneficiary.selector);
        escrow.claimFallback(id);

        vm.warp(uint256(at) - 1);
        vm.prank(beneficiary);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.FallbackDelayNotElapsed.selector, at));
        escrow.claimFallback(id);

        vm.warp(uint256(at));
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.FallbackClaimed(id, beneficiary, AMOUNT, PROOF);
        vm.prank(beneficiary);
        escrow.claimFallback(id);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
        assertEq(_status(id), 2);

        // The late Reactive callback is then skipped: no second payment.
        vm.prank(address(proxy));
        escrow.releaseFunds(reactiveContract, id, PROOF);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
    }

    function test_ClaimFallback_RequiresVerified() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF); // proof validated but VERIFIED not recorded
        vm.warp(block.timestamp + 365 days);
        vm.prank(beneficiary);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.NotVerified.selector, id));
        escrow.claimFallback(id);
    }

    function test_Verified_CannotBeRefunded_EvenAfterDeadline() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        escrow.recordVerification(id);
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoA);
        vm.expectRevert(NotLocked.selector);
        escrow.refund(id);
        _refundExpiredViaProxy(id);
        assertEq(_status(id), 4);
        _releaseViaProxy(id, PROOF);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
    }

    // ——— deadline extension ———

    function test_ExtendDeadline_OnlyLockingDao_OnlyLater() public {
        uint256 id = _lock(daoA, signerA);
        uint64 later = deadline + 3 days;

        vm.prank(daoB);
        vm.expectRevert(NotEscrowDAO.selector);
        escrow.extendDeadline(id, later);

        vm.prank(daoA);
        vm.expectRevert(DAOEscrow.DeadlineNotExtended.selector);
        escrow.extendDeadline(id, deadline);

        vm.expectEmit(true, false, false, true, address(escrow));
        emit DAOEscrow.DeadlineExtended(id, deadline, later);
        vm.prank(daoA);
        escrow.extendDeadline(id, later);
        (, uint64 d) = escrow.getEscrowTerms(id);
        assertEq(d, later);

        // The old deadline no longer allows a refund, neither manually nor through the CRON.
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoA);
        vm.expectRevert(DeadlineNotReached.selector);
        escrow.refund(id);
        _refundExpiredViaProxy(id);
        assertEq(_status(id), 1);
        vm.warp(uint256(later) + 1);
        _refundExpiredViaProxy(id);
        assertEq(_status(id), 3);
    }

    function test_ExtendDeadline_AfterExpiryMustBeInFuture() public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(uint256(deadline) + 10);
        vm.prank(daoA);
        vm.expectRevert(DeadlineInPast.selector);
        escrow.extendDeadline(id, deadline + 5);
        vm.prank(daoA);
        escrow.extendDeadline(id, uint64(block.timestamp + 1 days)); // catch-up allowed while not refunded
        assertFalse(escrow.isExpired(id));
    }

    function test_ExtendDeadline_NotWhenClosed() public {
        uint256 id = _lock(daoA, signerA);
        _releaseViaProxy(id, PROOF);
        vm.prank(daoA);
        vm.expectRevert(NotLocked.selector);
        escrow.extendDeadline(id, deadline + 1 days);
    }

    // ——— views and settings ———

    function test_Timeline_TracksEachStep() public {
        uint64 t0 = uint64(block.timestamp);
        uint256 id = _lock(daoA, signerA);
        (uint64 lockedAt, uint64 d, uint64 verifiedAt, uint64 closedAt) = escrow.getEscrowTimeline(id);
        assertEq(lockedAt, t0);
        assertEq(d, deadline);
        assertEq(verifiedAt, 0);
        assertEq(closedAt, 0);
        vm.warp(t0 + 100);
        _submit(signerAPk, id, PROOF);
        escrow.recordVerification(id);
        vm.warp(t0 + 200);
        _releaseViaProxy(id, PROOF);
        (,, verifiedAt, closedAt) = escrow.getEscrowTimeline(id);
        assertEq(verifiedAt, t0 + 100);
        assertEq(closedAt, t0 + 200);
        assertEq(escrow.escrowState(id), 2);
        assertEq(escrow.claimableAt(id), 0);
    }

    function test_Views_UnknownEscrowReverts() public {
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.UnknownEscrow.selector, 99));
        escrow.escrowState(99);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.UnknownEscrow.selector, 99));
        escrow.refundExpired(reactiveContract, 99);
    }

    function test_SetFallbackDelay_OwnerAndBounds() public {
        vm.prank(stranger);
        vm.expectRevert(DAOEscrow.NotOwner.selector);
        escrow.setFallbackDelay(10 minutes);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.FallbackDelayOutOfRange.selector, uint64(30)));
        escrow.setFallbackDelay(30);
        escrow.setFallbackDelay(10 minutes); // owner = this test contract (deployer)
        assertEq(escrow.fallbackDelay(), 10 minutes);
    }

    function test_GasStatus_ReportsBalanceDebtThreshold() public {
        vm.deal(address(escrow), 1 ether);
        proxy.setDebt(address(escrow), 0.2 ether);
        escrow.setGasAlertThreshold(0.5 ether);
        (uint256 bal, uint256 debt, uint256 th) = escrow.gasStatus();
        assertEq(bal, 1 ether);
        assertEq(debt, 0.2 ether);
        assertEq(th, 0.5 ether);
    }
}
