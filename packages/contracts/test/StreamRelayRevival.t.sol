// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamRelayBase} from "./StreamReactiveRelay.t.sol";
import {StreamReactiveRelay} from "../src/reactive/StreamReactiveRelay.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState} from "../src/StreamTypes.sol";

/// @title Audit M9 restored (plan v2, 1.2), stream side: a gas top-up re-lists the streams whose attempts ran out
contract StreamRelayRevivalTest is StreamRelayBase {
    bytes4 internal constant PAUSE_SEL = bytes4(keccak256("pauseForAbsence(address,uint256)"));
    bytes4 internal constant SETTLE_SEL = bytes4(keccak256("settleRetention(address,uint256)"));
    uint256 internal constant CAP = 3_600e6;
    uint64 internal constant WINDOW = 1 days;

    address internal payer = makeAddr("payer");
    address internal artisan = makeAddr("artisan");

    function setUp() public {
        vm.warp(1_000_000);
        vm.roll(100);
        _deployRelayStack();
        usdc.mint(payer, 100 * CAP);
        vm.prank(payer);
        usdc.approve(address(stream), type(uint256).max);
    }

    function _open(uint64 warranty) internal returns (uint256 id) {
        vm.recordLogs();
        vm.prank(payer);
        id = stream.open(artisan, 360e6, 10_000, CAP, 500, warranty, WINDOW);
        _forward();
    }

    function _exhaustAndUnlist() internal {
        for (uint256 i; i <= relay.MAX_ATTEMPTS(); ++i) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
    }

    function _topUp() internal {
        vm.deal(address(this), 1 ether);
        vm.recordLogs();
        stream.depositGas{value: 0.1 ether}();
        _forward();
    }

    function test_M9_Stream_DepositGas_Emits() public {
        vm.deal(address(this), 1 ether);
        vm.expectEmit(address(stream));
        emit IStreamEscrow.GasToppedUp(address(this), 0.1 ether, 0.1 ether);
        stream.depositGas{value: 0.1 ether}();
        vm.expectRevert(IStreamEscrow.InvalidAmount.selector);
        stream.depositGas();
        assertEq(sys.subscriptionsTo(relay.GAS_TOPPED_UP_TOPIC0()), 1, "relay follows the top-ups");
    }

    function test_M9_Stream_AbsenceExhausted_RevivedByTopUp() public {
        uint256 id = _open(30 days);
        vm.warp(block.timestamp + WINDOW + 1);
        _exhaustAndUnlist();
        assertEq(relay.listedCount(), 0);
        assertEq(relay.exhaustedCount(), 1);
        assertFalse(relay.cronActive());

        _topUp();
        assertEq(relay.exhaustedCount(), 0);
        assertEq(relay.listedCount(), 1);
        assertTrue(relay.cronActive(), "CRON back on after the top-up");
        assertEq(relay.entryOf(id).absenceAttempts, 0, "fresh attempts");
        uint256 before = _countRequests(PAUSE_SEL, id);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), before + 1, "absence pause requested again");
    }

    function test_M9_Stream_SettlementExhausted_RevivedByTopUp() public {
        uint256 id = _open(1 hours);
        vm.recordLogs();
        vm.prank(payer);
        stream.accept(id);
        _forward();
        vm.warp(block.timestamp + 1 hours);
        _exhaustAndUnlist();
        assertEq(relay.exhaustedCount(), 1);
        assertFalse(relay.cronActive());

        _topUp();
        assertTrue(relay.entryOf(id).listed, "warranty over: watched again at once");
        assertEq(relay.entryOf(id).settleAttempts, 0);
        uint256 before = _countRequests(SETTLE_SEL, id);
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), before + 1, "settlement requested again");
    }

    function test_M9_Stream_PausedWhileExhausted_LeavesListWithoutListing() public {
        uint256 id = _open(30 days);
        vm.warp(block.timestamp + WINDOW + 1);
        _exhaustAndUnlist();
        vm.recordLogs();
        vm.prank(payer);
        stream.pause(id);
        _forward();
        _topUp();
        assertEq(relay.exhaustedCount(), 0);
        assertFalse(relay.entryOf(id).listed, "paused: nothing to watch until it resumes");
        vm.recordLogs();
        vm.prank(payer);
        stream.resume(id);
        _forward();
        assertTrue(relay.entryOf(id).listed, "re-listed by its own event, as before");
    }

    function test_M9_Stream_ClosedWhileExhausted_Dropped() public {
        uint256 id = _open(0);
        vm.warp(block.timestamp + WINDOW + 1);
        _exhaustAndUnlist();
        assertEq(relay.exhaustedCount(), 1);
        vm.recordLogs();
        vm.prank(payer);
        stream.stop(id);
        _forward();
        assertEq(relay.exhaustedCount(), 0, "closed: dropped from the waiting list");
        _topUp();
        // L3: the harness now forwards RetentionHeld. The stop held an earned retention (warranty 0): the stream is
        // listed again for its settlement only, never for absence, and leaves the list once settled.
        assertEq(relay.listedCount(), 1, "watched for the held retention only");
        assertTrue(relay.entryOf(id).accepted);
        vm.roll(block.number + relay.RETRY_BLOCKS());
        _tick();
        _deliverPending();
        assertEq(stream.streamOf(id).state, uint8(StreamState.Settled));
        assertEq(relay.listedCount(), 0);
    }
}
