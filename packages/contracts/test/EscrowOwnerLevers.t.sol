// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "./utils/EscrowTestBase.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {StreamEscrow} from "../src/StreamEscrow.sol";
import {BlacklistToken} from "./mocks/BlacklistToken.sol";

/// @notice Audit M4 (anti-spam floor), M5 (owner levers: fallback delay frozen at lock, gas reserve) and M10 (pull
///         payment when the token refuses a recipient) on DAOEscrow.
contract EscrowOwnerLeversTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("proof");

    // ——— M4 ———

    function test_M4_FloorIsOneCentAndMatchesStreamMinCap() public {
        assertEq(escrow.MIN_LOCK_AMOUNT_FLOOR(), 10_000, "0.01 test USDC");
        StreamEscrow s = new StreamEscrow(address(usdc), address(proxy), reactiveContract);
        s.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        assertEq(s.MIN_CAP(), escrow.MIN_LOCK_AMOUNT_FLOOR());
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.AmountBelowMinimum.selector, uint256(9_999), uint256(10_000)));
        escrow.lock(beneficiary, 9_999, signerA, deadline);
    }

    // ——— M5: fallback delay ———

    function test_M5_FallbackDelayFrozenAtLock() public {
        uint256 id = _lock(daoA, signerA);
        assertEq(escrow.fallbackDelayOf(id), escrow.DEFAULT_FALLBACK_DELAY());
        escrow.setFallbackDelay(escrow.MAX_FALLBACK_DELAY());
        uint256 id2 = _lock(daoB, signerB);
        assertEq(escrow.fallbackDelayOf(id), escrow.DEFAULT_FALLBACK_DELAY(), "existing escrow unchanged");
        assertEq(escrow.fallbackDelayOf(id2), escrow.MAX_FALLBACK_DELAY(), "later escrow takes the new delay");

        _submit(signerAPk, id, PROOF);
        escrow.recordVerification(id);
        assertEq(escrow.claimableAt(id), uint64(block.timestamp) + escrow.DEFAULT_FALLBACK_DELAY());
        // Raising it again after VERIFIED changes nothing either.
        escrow.setFallbackDelay(escrow.MAX_FALLBACK_DELAY());
        vm.warp(block.timestamp + escrow.DEFAULT_FALLBACK_DELAY());
        vm.prank(beneficiary);
        escrow.claimFallback(id);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
    }

    function test_M5_FallbackDelayOf_UnknownEscrow() public {
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.UnknownEscrow.selector, uint256(42)));
        escrow.fallbackDelayOf(42);
    }

    // ——— M5: gas reserve ———

    function test_M5_WithdrawGas_KeepsReservePerOpenEscrow() public {
        vm.deal(address(escrow), 1 ether);
        assertEq(escrow.gasReserve(), 0);
        address payable to = payable(makeAddr("treasury"));
        uint256 id = _lock(daoA, signerA);
        _lock(daoB, signerB);
        assertEq(escrow.openEscrows(), 2);
        uint256 reserve = escrow.gasReserve();
        assertEq(reserve, 2 * escrow.GAS_RESERVE_PER_OPEN_ESCROW());

        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.GasReserveRequired.selector, reserve, 1 ether));
        escrow.withdrawGas(to, 1 ether);
        escrow.withdrawGas(to, 1 ether - reserve);
        assertEq(address(escrow).balance, reserve);

        // A closed escrow frees its share.
        _releaseViaProxy(id, PROOF);
        assertEq(escrow.openEscrows(), 1);
        escrow.withdrawGas(to, escrow.GAS_RESERVE_PER_OPEN_ESCROW());
        assertEq(address(escrow).balance, escrow.gasReserve());
    }

    function test_M5_OpenEscrows_CountsLockedAndVerifiedOnly() public {
        uint256 a = _lock(daoA, signerA);
        uint256 b = _lock(daoB, signerB);
        _submit(signerAPk, a, PROOF);
        escrow.recordVerification(a);
        assertEq(escrow.openEscrows(), 2, "VERIFIED still open");
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoB);
        escrow.refund(b);
        assertEq(escrow.openEscrows(), 1);
        vm.warp(block.timestamp + escrow.fallbackDelayOf(a));
        vm.prank(beneficiary);
        escrow.claimFallback(a);
        assertEq(escrow.openEscrows(), 0);
    }
}

/// @notice Audit M10: a recipient refused by the token (blacklist) no longer blocks the funds.
contract EscrowBlacklistTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("proof");
    BlacklistToken internal bl;
    DAOEscrow internal bEscrow;
    ProofVerifier internal bVerifier;

    function setUp() public override {
        super.setUp();
        bl = new BlacklistToken();
        address predicted = vm.computeCreateAddress(address(this), uint256(vm.getNonce(address(this))) + 1);
        bVerifier = new ProofVerifier(predicted);
        bEscrow = new DAOEscrow(address(bVerifier), address(bl), address(proxy), reactiveContract);
        bEscrow.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol
        bl.mint(daoA, AMOUNT * 10);
        vm.prank(daoA);
        bl.approve(address(bEscrow), type(uint256).max);
    }

    function _bLock() internal returns (uint256 id) {
        vm.prank(daoA);
        id = bEscrow.lock(beneficiary, AMOUNT, signerA, deadline);
    }

    function _bProve(uint256 id) internal {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerAPk, bVerifier.digest(id, PROOF));
        bVerifier.submitProof(id, PROOF, abi.encodePacked(r, s, v));
    }

    function _check(bool returnFalse) internal {
        bl.setReturnFalse(returnFalse);
        uint256 id = _bLock();
        _bProve(id);
        bl.blockAddress(beneficiary);

        vm.expectEmit(address(bEscrow));
        emit DAOEscrow.EscrowPaymentCredited(id, beneficiary, AMOUNT);
        vm.prank(address(proxy));
        bEscrow.releaseFunds(reactiveContract, id, PROOF);
        (,,, uint8 st) = bEscrow.getEscrow(id);
        assertEq(st, 2, "released (credited)");
        assertEq(bEscrow.credits(beneficiary), AMOUNT);
        assertEq(bl.balanceOf(address(bEscrow)), AMOUNT, "funds still held for the credit");

        // Still blocked: withdrawing to itself fails and keeps the credit; withdrawing elsewhere works.
        vm.prank(beneficiary);
        vm.expectRevert(DAOEscrow.TokenTransferFailed.selector);
        bEscrow.withdrawCredit();
        assertEq(bEscrow.credits(beneficiary), AMOUNT);
        address other = makeAddr("beneficiaryOtherWallet");
        vm.expectEmit(address(bEscrow));
        emit DAOEscrow.EscrowCreditWithdrawn(beneficiary, other, AMOUNT);
        vm.prank(beneficiary);
        bEscrow.withdrawCreditTo(other);
        assertEq(bl.balanceOf(other), AMOUNT);
        assertEq(bEscrow.credits(beneficiary), 0);
        assertEq(bl.balanceOf(address(bEscrow)), 0);
    }

    function test_M10_BlacklistedBeneficiary_Reverting_CreditedThenWithdrawnElsewhere() public {
        _check(false);
    }

    function test_M10_BlacklistedBeneficiary_FalseReturn_CreditedThenWithdrawnElsewhere() public {
        _check(true);
    }

    function test_M10_BlacklistedDao_RefundCredited_ThenWithdrawnOnceUnblocked() public {
        uint256 id = _bLock();
        bl.blockAddress(daoA);
        vm.warp(uint256(deadline) + 1);
        vm.prank(address(proxy));
        bEscrow.refundExpired(reactiveContract, id);
        (,,, uint8 st) = bEscrow.getEscrow(id);
        assertEq(st, 3);
        assertEq(bEscrow.credits(daoA), AMOUNT);
        bl.unblockAddress(daoA);
        uint256 before = bl.balanceOf(daoA);
        vm.prank(daoA);
        bEscrow.withdrawCredit();
        assertEq(bl.balanceOf(daoA) - before, AMOUNT);
        vm.prank(daoA);
        vm.expectRevert(DAOEscrow.NoCredit.selector);
        bEscrow.withdrawCredit();
    }

    function test_M10_FallbackClaim_BlacklistedBeneficiary_Credited() public {
        uint256 id = _bLock();
        _bProve(id);
        bEscrow.recordVerification(id);
        bl.blockAddress(beneficiary);
        vm.warp(block.timestamp + bEscrow.fallbackDelayOf(id));
        vm.prank(beneficiary);
        bEscrow.claimFallback(id);
        assertEq(bEscrow.credits(beneficiary), AMOUNT);
    }

    function test_M10_WithdrawCreditTo_ZeroAddress() public {
        vm.prank(beneficiary);
        vm.expectRevert(DAOEscrow.ZeroAddress.selector);
        bEscrow.withdrawCreditTo(address(0));
    }
}
