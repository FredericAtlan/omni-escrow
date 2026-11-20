// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {EscrowTestBase} from "./utils/EscrowTestBase.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {EscrowReactiveRelay} from "../src/reactive/EscrowReactiveRelay.sol";
import {MockSystemContract} from "./mocks/MockSystemContract.sol";
import {RelayCronBase} from "./security/RelayCron.t.sol";

/// @title Audit M4 restored (plan v2, 1.2): lock() charges a callback fee kept in the gas reserve
contract CallbackFeeTest is EscrowTestBase {
    function setUp() public override {
        super.setUp();
        escrow.setCallbackFee(escrow.DEFAULT_CALLBACK_FEE()); // the base turns it off for the other suites
        vm.deal(daoA, 1 ether);
    }

    function test_M4_DefaultFee_IsCharged_AndKeptAsGas() public {
        uint256 fee = escrow.callbackFee();
        assertEq(fee, 0.0005 ether);
        uint256 gasBefore = address(escrow).balance;
        vm.prank(daoA);
        escrow.lock{value: fee}(beneficiary, AMOUNT, signerA, deadline);
        assertEq(address(escrow).balance, gasBefore + fee, "fee added to the callback reserve");
    }

    function test_M4_WrongValue_Reverts() public {
        uint256 fee = escrow.callbackFee();
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.CallbackFeeMismatch.selector, fee, uint256(0)));
        escrow.lock(beneficiary, AMOUNT, signerA, deadline);
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.CallbackFeeMismatch.selector, fee, fee + 1));
        escrow.lock{value: fee + 1}(beneficiary, AMOUNT, signerA, deadline);
    }

    function test_M4_OwnerSetsFee_WithinBounds_LaterLocksOnly() public {
        uint256 max = escrow.MAX_CALLBACK_FEE();
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.CallbackFeeOutOfRange.selector, max + 1));
        escrow.setCallbackFee(max + 1);
        vm.prank(stranger);
        vm.expectRevert(DAOEscrow.NotOwner.selector);
        escrow.setCallbackFee(0);
        vm.expectEmit(address(escrow));
        emit DAOEscrow.CallbackFeeSet(escrow.DEFAULT_CALLBACK_FEE(), max);
        escrow.setCallbackFee(max);
        vm.prank(daoA);
        escrow.lock{value: max}(beneficiary, AMOUNT, signerA, deadline);
    }

    /// @dev The fee pays the callbacks: an attacker opening many escrows funds the reserve instead of draining it.
    function test_M4_ManyEscrows_FundTheReserve() public {
        uint256 fee = escrow.callbackFee();
        uint256 n = 20;
        uint256 floor = escrow.MIN_LOCK_AMOUNT_FLOOR();
        for (uint256 i; i < n; ++i) {
            vm.prank(daoA);
            escrow.lock{value: fee}(beneficiary, floor, signerA, deadline);
        }
        assertEq(address(escrow).balance, n * fee);
        assertGe(address(escrow).balance, escrow.gasReserve() / 2, "fees cover half the per-escrow reserve at least");
    }

    function test_M9_DepositGas_CoversDebt_AndEmits() public {
        proxy.setDebt(address(escrow), 0.01 ether);
        vm.deal(stranger, 1 ether);
        vm.expectEmit(address(escrow));
        emit DAOEscrow.EscrowGasToppedUp(stranger, 0.05 ether, 0.04 ether);
        vm.prank(stranger);
        escrow.depositGas{value: 0.05 ether}();
        assertEq(proxy.debt(address(escrow)), 0, "debt covered");
        vm.expectRevert(DAOEscrow.InvalidAmount.selector);
        escrow.depositGas();
    }

    function test_M9_DepositGas_DebtAboveBalance_KeepsDebt() public {
        proxy.setDebt(address(escrow), 1 ether);
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        escrow.depositGas{value: 0.1 ether}();
        assertEq(proxy.debt(address(escrow)), 1 ether, "not enough to cover: kept, no revert");
        assertEq(address(escrow).balance, 0.1 ether);
    }
}

/// @title Audit M9 restored (plan v2, 1.2): a gas top-up re-lists the escrows whose attempts ran out
contract RelayRevivalTest is RelayCronBase {
    MockSystemContract internal sys;

    function setUp() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        sys = MockSystemContract(payable(SYSTEM_ADDR));
        _deployStack();
    }

    function _exhaust() internal {
        for (uint256 i; i <= relay.MAX_ATTEMPTS(); ++i) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
    }

    function _topUp() internal {
        vm.deal(address(this), 1 ether);
        vm.recordLogs();
        escrow.depositGas{value: 0.1 ether}();
        _forward(vm.getRecordedLogs());
    }

    function test_M9_TopUp_RelistsExhausted_WithFreshAttempts() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        _exhaust(); // refunds requested, never delivered (empty reserve), then unlisted
        assertEq(relay.listedCount(), 0);
        assertEq(relay.exhaustedCount(), 1);
        assertFalse(relay.cronActive());

        vm.deal(address(this), 1 ether);
        vm.recordLogs();
        escrow.depositGas{value: 0.1 ether}();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.expectEmit(true, false, false, false, address(relay));
        emit EscrowReactiveRelay.EntryRevived(id);
        _forward(logs);
        assertEq(relay.exhaustedCount(), 0);
        assertEq(relay.listedCount(), 1);
        assertTrue(relay.cronActive(), "CRON back on without any resyncTerms");
        (,,, uint8 refundAttempts,,) = relay.entryOf(id);
        assertEq(refundAttempts, 0, "fresh attempts");

        uint256 before = sys.callbackCount();
        _tick();
        assertEq(sys.callbackCount(), before + 1, "refund requested again");
    }

    function test_M9_TopUp_WithNothingExhausted_DoesNothing() public {
        _lock(uint64(block.timestamp + 1 hours));
        _topUp();
        assertEq(relay.listedCount(), 1);
        assertFalse(relay.revivePending());
    }

    function test_M9_ClosedWhileExhausted_NeverRevived() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        _exhaust();
        assertEq(relay.exhaustedCount(), 1);
        _refundAndForward(id); // the DAO refunds itself by hand
        assertEq(relay.exhaustedCount(), 0, "closed: dropped from the waiting list");
        _topUp();
        assertEq(relay.listedCount(), 0);
        assertFalse(relay.cronActive());
    }

    function test_M9_ManyExhausted_RevivedInBatches() public {
        uint256 perTick = relay.maxPerTick();
        uint256 n = perTick * 2 + 1;
        uint64 deadline = uint64(block.timestamp + 1 hours);
        for (uint256 i; i < n; ++i) _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        // Enough ticks for every escrow to exhaust its attempts (maxPerTick examined per tick).
        for (uint256 r; r < 4 * (relay.MAX_ATTEMPTS() + 1); ++r) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
        assertEq(relay.exhaustedCount(), n);
        _topUp();
        assertEq(relay.listedCount(), perTick, "first batch on the top-up");
        assertTrue(relay.revivePending());
        _tick();
        _tick();
        assertEq(relay.exhaustedCount(), 0, "the rest on the next ticks");
        assertFalse(relay.revivePending());
    }

    function test_M9_DoesNotExhaustForeverWithoutTopUp() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        _exhaust();
        uint256 calls = sys.callbackCount();
        for (uint256 i; i < 10; ++i) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
        assertEq(sys.callbackCount(), calls, "no request while waiting for a top-up");
    }
}
