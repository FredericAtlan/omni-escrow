// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "./utils/EscrowTestBase.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";

/// @title Control audit M10: extendDeadline is bounded like resyncTerms (cooldown and lifetime cap).
/// @notice Each DeadlineExtended is a reaction billed to the relay and resets its refund attempts. Before the fix a DAO
///         could call extendDeadline(id, deadline + 1) every block on one minimal escrow and drain the relay.
contract EscrowExtendBoundsTest is EscrowTestBase {
    event DeadlineExtended(uint256 indexed escrowId, uint64 oldDeadline, uint64 newDeadline);

    function _extend(uint256 id, uint64 newDeadline) internal {
        vm.prank(daoA);
        escrow.extendDeadline(id, newDeadline);
    }

    function _deadlineOf(uint256 id) internal view returns (uint64 d) {
        (, d) = escrow.getEscrowTerms(id);
    }

    function test_M10_Bounds_Values() public view {
        assertEq(escrow.EXTEND_COOLDOWN(), 10 minutes);
        assertEq(escrow.MAX_EXTENSIONS(), 5);
    }

    function test_M10_SecondExtension_InsideCooldown_Reverts() public {
        uint256 id = _lock(daoA, signerA);
        _extend(id, deadline + 1);
        assertEq(escrow.extendCount(id), 1);
        assertEq(escrow.lastExtendAt(id), block.timestamp);
        uint64 nextAt = uint64(block.timestamp) + escrow.EXTEND_COOLDOWN();

        vm.warp(nextAt - 1);
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ExtendCooldown.selector, nextAt));
        escrow.extendDeadline(id, deadline + 2);
        assertEq(_deadlineOf(id), deadline + 1, "deadline unchanged by the refused call");

        vm.warp(nextAt);
        vm.expectEmit(true, false, false, true, address(escrow));
        emit DeadlineExtended(id, deadline + 1, deadline + 2);
        _extend(id, deadline + 2);
        assertEq(escrow.extendCount(id), 2);
    }

    function test_M10_LifetimeCap_ThenRefundStillWorks() public {
        uint256 id = _lock(daoA, signerA);
        uint64 cd = escrow.EXTEND_COOLDOWN();
        uint64 d = deadline;
        for (uint256 i; i < escrow.MAX_EXTENSIONS(); ++i) {
            d += 1 hours;
            _extend(id, d);
            vm.warp(block.timestamp + cd);
        }
        assertEq(escrow.extendCount(id), escrow.MAX_EXTENSIONS());
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ExtendLimit.selector, id));
        escrow.extendDeadline(id, d + 1 hours);
        assertEq(_deadlineOf(id), d);

        // The cap never traps the funds: the deadline passes, the DAO is refunded as before.
        vm.warp(uint256(d) + 1);
        uint256 before = usdc.balanceOf(daoA);
        vm.prank(daoA);
        escrow.refund(id);
        assertEq(usdc.balanceOf(daoA) - before, AMOUNT);
    }

    /// The bounds are per escrow: a capped escrow does not block another one, and a refused call (bad deadline) does
    /// not consume the budget.
    function test_M10_PerEscrow_AndRefusedCallsDoNotCount() public {
        uint256 a = _lock(daoA, signerA);
        uint256 b = _lock(daoA, signerA);
        _extend(a, deadline + 1);
        _extend(b, deadline + 1); // same block, other escrow: allowed
        vm.prank(daoA);
        vm.expectRevert(DAOEscrow.DeadlineNotExtended.selector);
        escrow.extendDeadline(a, deadline);
        assertEq(escrow.extendCount(a), 1);
        assertEq(escrow.extendCount(b), 1);
    }

    /// Drain scenario of the audit: one extension per block on one escrow now yields at most MAX_EXTENSIONS events.
    function test_M10_ExtensionEveryBlock_BoundedEvents() public {
        uint256 id = _lock(daoA, signerA);
        uint256 ok;
        uint64 d = deadline;
        for (uint256 i; i < 200; ++i) {
            vm.roll(block.number + 1);
            vm.warp(block.timestamp + 12);
            vm.prank(daoA);
            (bool success,) = address(escrow).call(abi.encodeCall(DAOEscrow.extendDeadline, (id, d + 1)));
            if (success) {
                ++ok;
                ++d;
            }
        }
        // 200 blocks x 12 s = 40 min: at most one extension per 10 min, i.e. 4, below the lifetime cap.
        assertEq(ok, 4);
        assertLe(ok, escrow.MAX_EXTENSIONS());
    }
}
