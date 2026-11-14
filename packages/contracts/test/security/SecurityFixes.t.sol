// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "../utils/EscrowTestBase.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {NotEscrowDAO, DeadlineNotReached, MilestoneAlreadyVerified} from "../../src/EscrowTypes.sol";

/// @title Security fixes — regression tests for the M-1 fix
/// @notice The three named tests for M-1 / L-3 already live in ThreatLifecycle.t.sol (added with the fix):
///         they are not duplicated here. This file holds the deadline-bound fuzz and the N-7 observation.
contract SecurityFixesTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("milestone-m1-fix");

    /// @notice submitProof succeeds if and only if block.timestamp <= CURRENT deadline (getEscrowTerms) and
    ///         the escrow is LOCKED. Covers a deadline extended by extendDeadline (before or after the initial
    ///         deadline) and a prior refund by the DAO.
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_M1_ProofBoundByCurrentDeadline(
        uint32 lockDur,
        uint32 at1,
        bool extend,
        uint32 extra,
        uint32 at2,
        bool refundFirst
    ) public {
        uint64 d0 = uint64(block.timestamp + bound(lockDur, 1, 30 days));
        vm.prank(daoA);
        uint256 id = escrow.lock(beneficiary, AMOUNT, signerA, d0);

        vm.warp(block.timestamp + bound(at1, 0, 60 days));
        if (extend) {
            uint256 base = block.timestamp > d0 ? block.timestamp : d0;
            uint64 nd = uint64(base + bound(extra, 1, 30 days));
            vm.prank(daoA);
            escrow.extendDeadline(id, nd);
            (, uint64 dNow) = escrow.getEscrowTerms(id);
            assertEq(dNow, nd, "current deadline = extended deadline");
            vm.warp(block.timestamp + bound(at2, 0, 60 days));
        }

        (, uint64 d) = escrow.getEscrowTerms(id);
        if (refundFirst && block.timestamp > d) {
            vm.prank(daoA);
            escrow.refund(id);
            assertEq(_status(id), 3);
        }

        bool expected = block.timestamp <= d && _status(id) == 1;
        bytes memory sig = _sign(signerAPk, id, PROOF);
        try verifier.submitProof(id, PROOF, sig) {
            assertTrue(expected, "proof accepted outside the window");
            assertTrue(verifier.isVerified(id));
            assertEq(verifier.proofHashOf(id), PROOF);
        } catch (bytes memory reason) {
            assertFalse(expected, "proof rejected inside the window");
            assertFalse(verifier.isVerified(id));
            assertEq(verifier.proofHashOf(id), bytes32(0));
            // Only possible cause here: the deadline (valid signature, known milestone, not yet verified).
            assertEq(reason, abi.encodeWithSelector(ProofVerifier.ProofAfterDeadline.selector, id, d));
        }
    }

    /// @notice Observation (info): as long as the escrow is not refunded, the DAO (and only the DAO) can extend
    ///         a deadline that has already passed, which reopens the proof window; the refund then becomes
    ///         impossible before the new deadline, then impossible altogether once the proof is validated.
    ///         Consistent with the maintainer's decision (the deadline is set and managed by the DAO).
    /// @custom:finding-review N-7
    function test_N7_DaoExtendsAfterExpiry_ReopensProofWindow() public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(uint256(deadline) + 1 days);
        bytes memory sig = _sign(signerAPk, id, PROOF);
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.ProofAfterDeadline.selector, id, deadline));
        verifier.submitProof(id, PROOF, sig);

        // Nobody other than the locking DAO can reopen the window.
        address[3] memory others = [daoB, beneficiary, stranger];
        for (uint256 i; i < others.length; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(NotEscrowDAO.selector);
            escrow.extendDeadline(id, uint64(block.timestamp + 1 hours));
        }
        vm.expectRevert(NotEscrowDAO.selector);
        escrow.extendDeadline(id, uint64(block.timestamp + 1 hours)); // escrow owner (deployer)

        vm.prank(daoA);
        escrow.extendDeadline(id, uint64(block.timestamp + 1 hours));
        vm.prank(daoA);
        vm.expectRevert(DeadlineNotReached.selector);
        escrow.refund(id);

        verifier.submitProof(id, PROOF, sig);
        assertTrue(verifier.isVerified(id));
        vm.warp(block.timestamp + 2 hours);
        vm.prank(daoA);
        vm.expectRevert(MilestoneAlreadyVerified.selector);
        escrow.refund(id);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT, "funds still escrowed");
    }
}
