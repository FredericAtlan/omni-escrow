// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "./utils/EscrowTestBase.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";

/// @notice B13 fix 2 (audit M7) on DAOEscrow: lock minimum adjustable by the owner within hard-coded bounds, maximum
///         deadline on lock and extendDeadline. (StreamEscrow open bounds: StreamRetention.t.sol.)
contract AntiSpamTest is EscrowTestBase {
    event MinLockAmountSet(uint256 oldMin, uint256 newMin);

    function test_Constants() public view {
        assertEq(escrow.MIN_LOCK_AMOUNT_FLOOR(), 10_000);
        assertEq(escrow.MIN_LOCK_AMOUNT_CEILING(), 1_000_000e6);
        assertEq(escrow.MAX_LOCK_DURATION(), 365 days);
        assertEq(escrow.minLockAmount(), escrow.MIN_LOCK_AMOUNT_FLOOR(), "initial minimum = floor");
    }

    function test_Lock_ZeroAmountStillInvalidAmount() public {
        vm.prank(daoA);
        vm.expectRevert(DAOEscrow.InvalidAmount.selector);
        escrow.lock(beneficiary, 0, signerA, deadline);
    }

    function test_Lock_BelowMinimumReverts() public {
        uint256 minimum = escrow.minLockAmount();
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.AmountBelowMinimum.selector, minimum - 1, minimum));
        escrow.lock(beneficiary, minimum - 1, signerA, deadline);
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.AmountBelowMinimum.selector, 1, minimum));
        escrow.lock(beneficiary, 1, signerA, deadline);
    }

    function test_Lock_ExactMinimumAccepted() public {
        uint256 minimum = escrow.minLockAmount();
        vm.prank(daoA);
        uint256 id = escrow.lock(beneficiary, minimum, signerA, deadline);
        (,, uint256 amount, uint8 st) = escrow.getEscrow(id);
        assertEq(amount, minimum);
        assertEq(st, 1);
    }

    function test_Lock_RaisedMinimumApplies() public {
        escrow.setMinLockAmount(10_000);
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.AmountBelowMinimum.selector, 9_999, 10_000));
        escrow.lock(beneficiary, 9_999, signerA, deadline);
        vm.prank(daoA);
        escrow.lock(beneficiary, 10_000, signerA, deadline);
    }

    function test_Lock_DeadlineTooFarReverts() public {
        uint64 maxDeadline = uint64(block.timestamp) + escrow.MAX_LOCK_DURATION();
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.DeadlineTooFar.selector, maxDeadline + 1, maxDeadline));
        escrow.lock(beneficiary, AMOUNT, signerA, maxDeadline + 1);
        vm.prank(daoA);
        vm.expectRevert(
            abi.encodeWithSelector(DAOEscrow.DeadlineTooFar.selector, type(uint64).max, maxDeadline)
        );
        escrow.lock(beneficiary, AMOUNT, signerA, type(uint64).max);
    }

    function test_Lock_ExactMaxDeadlineAccepted() public {
        uint64 maxDeadline = uint64(block.timestamp) + escrow.MAX_LOCK_DURATION();
        vm.prank(daoA);
        uint256 id = escrow.lock(beneficiary, AMOUNT, signerA, maxDeadline);
        (, uint64 d) = escrow.getEscrowTerms(id);
        assertEq(d, maxDeadline);
    }

    function test_ExtendDeadline_TooFarReverts() public {
        uint256 id = _lock(daoA, signerA);
        uint64 maxDeadline = uint64(block.timestamp) + escrow.MAX_LOCK_DURATION();
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.DeadlineTooFar.selector, maxDeadline + 1, maxDeadline));
        escrow.extendDeadline(id, maxDeadline + 1);
        vm.prank(daoA);
        escrow.extendDeadline(id, maxDeadline);
        (, uint64 d) = escrow.getEscrowTerms(id);
        assertEq(d, maxDeadline);
    }

    function test_SetMinLockAmount_EmitsAndStores() public {
        uint256 oldMin = escrow.minLockAmount();
        vm.expectEmit(address(escrow));
        emit MinLockAmountSet(oldMin, 50_000);
        escrow.setMinLockAmount(50_000);
        assertEq(escrow.minLockAmount(), 50_000);
    }

    function test_SetMinLockAmount_BoundsInclusive() public {
        uint256 floor = escrow.MIN_LOCK_AMOUNT_FLOOR();
        uint256 ceiling = escrow.MIN_LOCK_AMOUNT_CEILING();
        escrow.setMinLockAmount(ceiling);
        assertEq(escrow.minLockAmount(), ceiling);
        escrow.setMinLockAmount(floor);
        assertEq(escrow.minLockAmount(), floor);
    }

    function test_SetMinLockAmount_OutOfRangeReverts() public {
        uint256 floor = escrow.MIN_LOCK_AMOUNT_FLOOR();
        uint256 ceiling = escrow.MIN_LOCK_AMOUNT_CEILING();
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.MinLockAmountOutOfRange.selector, floor - 1));
        escrow.setMinLockAmount(floor - 1);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.MinLockAmountOutOfRange.selector, 0));
        escrow.setMinLockAmount(0);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.MinLockAmountOutOfRange.selector, ceiling + 1));
        escrow.setMinLockAmount(ceiling + 1);
        assertEq(escrow.minLockAmount(), floor, "unchanged");
    }

    function test_SetMinLockAmount_NotOwnerReverts() public {
        vm.prank(stranger);
        vm.expectRevert(DAOEscrow.NotOwner.selector);
        escrow.setMinLockAmount(5_000);
        vm.prank(daoA);
        vm.expectRevert(DAOEscrow.NotOwner.selector);
        escrow.setMinLockAmount(5_000);
    }

    /// forge-config: default.fuzz.runs = 500
    function testFuzz_SetMinLockAmount(uint256 newMin) public {
        uint256 floor = escrow.MIN_LOCK_AMOUNT_FLOOR();
        uint256 ceiling = escrow.MIN_LOCK_AMOUNT_CEILING();
        if (newMin < floor || newMin > ceiling) {
            vm.expectRevert(abi.encodeWithSelector(DAOEscrow.MinLockAmountOutOfRange.selector, newMin));
            escrow.setMinLockAmount(newMin);
            return;
        }
        escrow.setMinLockAmount(newMin);
        assertEq(escrow.minLockAmount(), newMin);
    }
}
