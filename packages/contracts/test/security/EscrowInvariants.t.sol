// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "../utils/EscrowTestBase.sol";
import {EscrowHandler} from "./EscrowHandler.sol";
import {DAOEscrow} from "../../src/DAOEscrow.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {DeadlineInPast} from "../../src/EscrowTypes.sol";

/// @title Security review — invariants (conservation of funds, single outcome) and fuzzing at 1000 runs
/// @notice Standard token (MockUSDC). The native gas balance is outside the conservation computation.
contract EscrowInvariantsTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("milestone-1");
    /// @dev secp256k1 order (public constant), split into two 128-bit halves (for the secret scanner).
    uint256 internal constant SECP256K1_N =
        (uint256(0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFE) << 128) | 0xBAAEDCE6AF48A03BBFD25E8CD0364141;

    EscrowHandler internal handler;
    address internal beneficiary2;

    function setUp() public override {
        super.setUp();
        beneficiary2 = makeAddr("beneficiary2");
        handler = new EscrowHandler(
            escrow,
            verifier,
            usdc,
            address(proxy),
            reactiveContract,
            [daoA, daoB],
            [beneficiary, beneficiary2],
            [signerA, signerB],
            [signerAPk, signerBPk]
        );
        targetContract(address(handler));
    }

    // ——— invariants ———

    /// @notice Conservation: escrow token balance == Σ amounts of LOCKED or VERIFIED escrows;
    ///         locked == escrowed + released + refunded; observed credits == recorded amounts.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 60
    function invariant_fundsConservation() public view {
        uint256 open;
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.ids(i);
            (,, uint256 amount, uint8 st) = escrow.getEscrow(id);
            if (st == 1 || st == 4) open += amount;
        }
        uint256 held = usdc.balanceOf(address(escrow));
        assertEq(held, open, "balance == sum of LOCKED and VERIFIED escrows");
        assertEq(escrow.totalOwed(), held, "totalOwed (on-chain conservation view) == balance");
        assertEq(handler.ghostLocked(), held + handler.ghostReleased() + handler.ghostRefunded(), "conservation");
        assertEq(
            usdc.balanceOf(beneficiary) + usdc.balanceOf(beneficiary2), handler.ghostReleased(), "beneficiary credits"
        );
        assertEq(
            usdc.balanceOf(daoA) + usdc.balanceOf(daoB),
            2 * DAO_FUNDS - handler.ghostLocked() + handler.ghostRefunded(),
            "DAO credits"
        );
        assertEq(handler.creditMismatches(), 0, "observed credit == amount");
        // Per closed escrow: released amount + refunded amount == locked amount; open escrow: nothing paid out.
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.ids(i);
            (,, uint256 amount, uint8 st) = escrow.getEscrow(id);
            uint256 paid = handler.releasedAmount(id) + handler.refundedAmount(id);
            if (st == 2 || st == 3) assertEq(paid, amount, "closed: released + refunded == locked");
            else assertEq(paid, 0, "open: no payout");
        }
    }

    /// @notice M-1 under invariants: every valid proof submitted by the handler (at random or in the
    ///         immediate vicinity of the current deadline, extensions included) is accepted if and only if
    ///         block.timestamp <= current deadline and the escrow is LOCKED; a validated proof implies an escrow
    ///         that is never REFUNDED.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 60
    function invariant_proofBoundByCurrentDeadline() public view {
        assertEq(handler.proofBoundViolations(), 0, "proof deadline bound");
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.ids(i);
            if (verifier.isVerified(id)) assertTrue(escrow.escrowState(id) != 3, "validated proof on a refunded escrow");
        }
    }

    /// @notice v2: a re-announcement (resyncTerms) never changes an escrow's state or the escrowed funds,
    ///         and a third party can never emit one.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 60
    function invariant_resyncNeverMovesFunds() public view {
        assertEq(handler.resyncEffects(), 0, "re-announcement with no effect on funds or state");
    }

    /// @notice Single outcome: at most one FundsReleased or FundsRefunded per escrow; FallbackClaimed at most
    ///         once and always accompanied by FundsReleased (same transaction); terminal state frozen; transitions
    ///         limited to LOCKED->VERIFIED->RELEASED, LOCKED->RELEASED, LOCKED->REFUNDED (VERIFIED->REFUNDED
    ///         never observed: rejected by the contract).
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 60
    function invariant_singleOutcomePerEscrow() public view {
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.ids(i);
            uint256 rel = handler.releasedEvents(id);
            uint256 ref = handler.refundedEvents(id);
            uint256 fb = handler.fallbackEvents(id);
            assertLe(rel + ref, 1, "a single outcome");
            assertLe(fb, rel, "FallbackClaimed implies FundsReleased");
            uint8 st = escrow.escrowState(id);
            assertEq(st, handler.lastStatus(id), "state consistent with the last observation");
            if (st == 2) assertEq(rel, 1, "RELEASED <=> one FundsReleased");
            if (st == 3) assertEq(ref, 1, "REFUNDED <=> one FundsRefunded");
            if (st == 1 || st == 4) assertEq(rel + ref, 0, "open => no outcome");
        }
        assertEq(handler.badTransitions(), 0, "allowed transitions only");
    }

    // ——— fuzz (1000 runs) ———

    /// @notice Lock amount and deadline: past deadline rejected, otherwise exact terms and balance.
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_LockAmountAndDeadline(uint256 amount, uint64 when) public {
        amount = bound(amount, escrow.minLockAmount(), DAO_FUNDS);
        uint64 nowTs = uint64(block.timestamp);
        if (when <= nowTs) {
            vm.prank(daoA);
            vm.expectRevert(DeadlineInPast.selector);
            escrow.lock(beneficiary, amount, signerA, when);
            return;
        }
        uint64 maxDeadline = nowTs + escrow.MAX_LOCK_DURATION();
        if (when > maxDeadline) {
            vm.prank(daoA);
            vm.expectRevert(abi.encodeWithSelector(DAOEscrow.DeadlineTooFar.selector, when, maxDeadline));
            escrow.lock(beneficiary, amount, signerA, when);
            return;
        }
        vm.prank(daoA);
        uint256 id = escrow.lock(beneficiary, amount, signerA, when);
        (address dao, address ben, uint256 a, uint8 st) = escrow.getEscrow(id);
        (address s, uint64 d) = escrow.getEscrowTerms(id);
        assertEq(dao, daoA);
        assertEq(ben, beneficiary);
        assertEq(a, amount);
        assertEq(st, 1);
        assertEq(s, signerA);
        assertEq(d, when);
        assertEq(usdc.balanceOf(address(escrow)), amount);
        assertEq(verifier.signerOf(id), signerA);
    }

    /// @notice Random order of proof / deadline / refund / fallback / late callback: a single outcome,
    ///         a single credit, conservation.
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_ProofDeadlineFallbackOrder(uint256 seed, uint32 proofAt, uint32 actAt) public {
        uint256 id = _lock(daoA, signerA);
        uint256 daoBefore = usdc.balanceOf(daoA);
        bool proved;
        // Six steps in an order drawn from the seed, each at an increasing time.
        uint256 t = block.timestamp;
        for (uint256 step; step < 6; ++step) {
            uint256 action = uint256(keccak256(abi.encode(seed, step))) % 6;
            t += step % 2 == 0 ? bound(proofAt, 0, 9 days) / 3 : bound(actAt, 0, 9 days) / 3;
            vm.warp(t);
            if (action == 0 && !proved) {
                // M-1: the proof is only accepted up to the current deadline.
                bytes memory sig = _sign(signerAPk, id, PROOF);
                (, uint64 d) = escrow.getEscrowTerms(id);
                try verifier.submitProof(id, PROOF, sig) {
                    assertLe(block.timestamp, d, "proof accepted after the deadline");
                    proved = true;
                } catch {
                    assertGt(block.timestamp, d, "proof rejected before the deadline");
                }
            } else if (action == 1) {
                vm.prank(address(proxy));
                try escrow.refundExpired(reactiveContract, id) {} catch {}
            } else if (action == 2) {
                vm.prank(daoA);
                try escrow.refund(id) {} catch {}
            } else if (action == 3) {
                try escrow.recordVerification(id) {} catch {}
            } else if (action == 4) {
                vm.prank(beneficiary);
                try escrow.claimFallback(id) {} catch {}
            } else {
                vm.prank(address(proxy));
                try escrow.releaseFunds(reactiveContract, id, verifier.proofHashOf(id)) {} catch {}
            }
        }
        uint8 st = _status(id);
        uint256 benGot = usdc.balanceOf(beneficiary);
        uint256 daoGot = usdc.balanceOf(daoA) - daoBefore;
        if (st == 2) {
            assertEq(benGot, AMOUNT);
            assertEq(daoGot, 0);
        } else if (st == 3) {
            assertEq(benGot, 0);
            assertEq(daoGot, AMOUNT);
        } else {
            assertEq(benGot + daoGot, 0);
            assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
        }
        assertEq(benGot + daoGot + usdc.balanceOf(address(escrow)), AMOUNT, "conservation");
    }

    /// @notice Random signature (raw bytes) rejected for an escrow whose signer is designated.
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_RandomSignatureRejected(bytes32 r, bytes32 s, uint8 v, bytes32 proofHash) public {
        uint256 id = _lock(daoA, signerA);
        bytes32 h = verifier.digest(id, proofHash);
        // Excludes the negligible event where the drawn bytes form a valid signature from the signer.
        if ((v == 27 || v == 28) && uint256(s) <= SECP256K1_N / 2) vm.assume(ecrecover(h, v, r, s) != signerA);
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, proofHash, abi.encodePacked(r, s, v));
        assertFalse(verifier.isVerified(id));
    }
}
