// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "./utils/EscrowTestBase.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {StreamEscrow} from "../src/StreamEscrow.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {BlacklistToken} from "./mocks/BlacklistToken.sol";

/// @notice v3 review (plan v2, 1.1): money conservation readable on-chain (totalOwed = open amounts + pending
///         credits, equal to the token balance), credited payments included; a payment never goes out of a
///         contract whose balance is below what it owes; a zero-rate stream that could never reach its cap is refused.
contract ConservationTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("proof");
    BlacklistToken internal bl;
    DAOEscrow internal bEscrow;
    ProofVerifier internal bVerifier;
    StreamEscrow internal bStream;
    address internal payer = makeAddr("streamPayer");
    address internal artisan = makeAddr("streamArtisan");

    function setUp() public override {
        super.setUp();
        bl = new BlacklistToken();
        address predicted = vm.computeCreateAddress(address(this), uint256(vm.getNonce(address(this))) + 1);
        bVerifier = new ProofVerifier(predicted);
        bEscrow = new DAOEscrow(address(bVerifier), address(bl), address(proxy), reactiveContract);
        bEscrow.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol
        bStream = new StreamEscrow(address(bl), address(proxy), reactiveContract);
        bStream.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        bl.mint(daoA, AMOUNT * 10);
        bl.mint(daoB, AMOUNT * 10);
        bl.mint(payer, AMOUNT * 10);
        vm.prank(daoA);
        bl.approve(address(bEscrow), type(uint256).max);
        vm.prank(daoB);
        bl.approve(address(bEscrow), type(uint256).max);
        vm.prank(payer);
        bl.approve(address(bStream), type(uint256).max);
    }

    function _lock(address dao) internal returns (uint256 id) {
        vm.prank(dao);
        id = bEscrow.lock(beneficiary, AMOUNT, signerA, deadline);
    }

    function _prove(uint256 id) internal {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerAPk, bVerifier.digest(id, PROOF));
        bVerifier.submitProof(id, PROOF, abi.encodePacked(r, s, v));
    }

    function _release(uint256 id) internal {
        vm.prank(address(proxy));
        bEscrow.releaseFunds(reactiveContract, id, PROOF);
    }

    function _escrowConserved(string memory step) internal view {
        assertEq(bEscrow.totalOwed(), bl.balanceOf(address(bEscrow)), step);
    }

    // ——— DAOEscrow ———

    function test_Escrow_TotalOwed_FollowsLockReleaseRefundCreditWithdraw() public {
        _escrowConserved("empty");
        uint256 a = _lock(daoA);
        uint256 b = _lock(daoB);
        assertEq(bEscrow.totalOwed(), 2 * AMOUNT);
        _escrowConserved("two locked");

        // Released to a refused beneficiary: credited, still owed.
        _prove(a);
        bl.blockAddress(beneficiary);
        _release(a);
        assertEq(bEscrow.totalOwed(), 2 * AMOUNT, "credited payment still owed");
        _escrowConserved("released, credited");

        // Refunded by the CRON to the DAO: pushed, no longer owed.
        vm.warp(uint256(deadline) + 1);
        vm.prank(address(proxy));
        bEscrow.refundExpired(reactiveContract, b);
        assertEq(bEscrow.totalOwed(), AMOUNT);
        _escrowConserved("refunded");

        // The credit is withdrawn elsewhere: nothing owed, nothing held.
        vm.prank(beneficiary);
        bEscrow.withdrawCreditTo(makeAddr("otherWallet"));
        assertEq(bEscrow.totalOwed(), 0);
        _escrowConserved("credit withdrawn");
    }

    function test_Escrow_FailedCreditWithdrawal_KeepsTotalOwed() public {
        uint256 id = _lock(daoA);
        _prove(id);
        bl.blockAddress(beneficiary);
        _release(id);
        vm.prank(beneficiary);
        vm.expectRevert(DAOEscrow.TokenTransferFailed.selector);
        bEscrow.withdrawCredit();
        assertEq(bEscrow.totalOwed(), AMOUNT);
        _escrowConserved("failed withdrawal rolled back");
    }

    /// @dev Insolvency: the contract lost part of its balance (e.g. a fee-on-transfer switched on after the lock).
    ///      The release reverts instead of paying one escrow with another escrow's funds.
    function test_Escrow_PaymentRefusedWhenBalanceBelowTotalOwed() public {
        uint256 a = _lock(daoA);
        _lock(daoB);
        _prove(a);
        deal(address(bl), address(bEscrow), 2 * AMOUNT - 1);
        vm.prank(address(proxy));
        vm.expectRevert(DAOEscrow.TokenTransferFailed.selector);
        bEscrow.releaseFunds(reactiveContract, a, PROOF);
        (,,, uint8 st) = bEscrow.getEscrow(a);
        assertEq(st, 1, "still LOCKED: nothing paid");
    }

    /// @dev A direct transfer to the contract is a surplus, never owed to anyone: totalOwed does not move.
    function test_Escrow_DirectTransfer_IsSurplus() public {
        _lock(daoA);
        vm.prank(daoB);
        bl.transfer(address(bEscrow), 1);
        assertEq(bEscrow.totalOwed(), AMOUNT);
        assertEq(bl.balanceOf(address(bEscrow)), AMOUNT + 1);
    }

    // ——— StreamEscrow ———

    function _streamConserved(string memory step) internal view {
        assertEq(bStream.totalOwed(), bl.balanceOf(address(bStream)), step);
    }

    function test_Stream_TotalOwed_FollowsOpenWithdrawCreditStop() public {
        uint256 cap = AMOUNT;
        vm.prank(payer);
        uint256 id = bStream.open(artisan, cap / 10, 1_000, cap, 1_000, 30 days, 0);
        _streamConserved("opened (deposit pushed)");

        vm.warp(block.timestamp + 100);
        bl.blockAddress(artisan);
        vm.prank(artisan);
        bStream.withdraw(id);
        _streamConserved("withdraw credited");
        assertGt(bStream.credits(artisan), 0);

        vm.prank(payer);
        bStream.extend(id, cap);
        _streamConserved("extended");

        vm.prank(payer);
        bStream.stop(id);
        _streamConserved("stopped (refund pushed, retention held)");

        vm.prank(artisan);
        bStream.withdrawCreditTo(makeAddr("artisanOtherWallet"));
        _streamConserved("credit withdrawn");
    }

    function test_Stream_ZeroRate_RefusedUnlessFullDeposit() public {
        vm.prank(payer);
        vm.expectRevert(IStreamEscrow.ZeroRate.selector);
        bStream.open(artisan, 0, 0, AMOUNT, 0, 0, 60);
        vm.prank(payer);
        vm.expectRevert(IStreamEscrow.ZeroRate.selector);
        bStream.open(artisan, AMOUNT - 1, 0, AMOUNT, 0, 0, 60);
        vm.prank(payer);
        uint256 id = bStream.open(artisan, AMOUNT, 0, AMOUNT, 0, 0, 0);
        assertEq(bStream.streamOf(id).state, 5, "full deposit: CapReached at open");
        _streamConserved("full deposit");
    }
}
