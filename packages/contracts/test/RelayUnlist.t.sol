// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {StreamReactiveRelay} from "../src/reactive/StreamReactiveRelay.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {OmniEscrowReactive} from "../src/reactive/OmniEscrowReactive.sol";
import {EscrowReactiveRelay} from "../src/reactive/EscrowReactiveRelay.sol";
import {MockSystemContract} from "./mocks/MockSystemContract.sol";
import {StreamRelayBase} from "./StreamReactiveRelay.t.sol";
import {RelayCronBase} from "./security/RelayCron.t.sol";

/// @title Audit fixes M3 / M7 — StreamReactiveRelay: exhausted streams unlisted, CRON off, re-listed on event, dust ignored
contract StreamRelayUnlistTest is StreamRelayBase {
    bytes4 internal constant PAUSE_SEL = bytes4(keccak256("pauseForAbsence(address,uint256)"));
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

    function _open() internal returns (uint256 id) {
        vm.recordLogs();
        vm.prank(payer);
        id = stream.open(artisan, 360e6, 10_000, CAP, 500, 30 days, WINDOW);
        _forward();
    }

    /// @dev Silent network: callbacks are requested but never delivered, until the attempts are exhausted.
    function _exhaust() internal {
        for (uint256 i; i < relay.MAX_ATTEMPTS(); ++i) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
    }

    function test_DustThreshold_MirrorsMinCap() public view {
        assertEq(relay.DUST_THRESHOLD(), stream.MIN_CAP());
    }

    function test_ExhaustedStream_Unlisted_CronOff_ThenRelistedOnCheckIn() public {
        uint256 cronTopic = relay.cronTopic();
        uint256 id = _open();
        assertEq(relay.listedCount(), 1);
        assertTrue(relay.cronActive());
        assertEq(sys.subscriptionsTo(cronTopic), 1);

        vm.warp(block.timestamp + WINDOW + 1);
        _exhaust();
        assertEq(_countRequests(PAUSE_SEL, id), relay.MAX_ATTEMPTS());
        assertEq(relay.listedCount(), 1, "the last attempt still has RETRY_BLOCKS to show an effect");

        vm.expectEmit(true, false, false, true, address(relay));
        emit StreamReactiveRelay.EntryUnlisted(id, relay.MAX_ATTEMPTS());
        vm.expectEmit(false, false, false, true, address(relay));
        emit StreamReactiveRelay.CronSubscriptionChanged(false);
        _tick();
        assertEq(relay.listedCount(), 0, "exhausted stream unlisted");
        assertFalse(relay.entryOf(id).listed);
        assertFalse(relay.entryOf(id).terminal, "unlisted, not closed");
        assertFalse(relay.cronActive(), "CRON off when nothing is listed");
        assertEq(sys.unsubscriptionsTo(cronTopic), 1, "unsubscribe recorded by the system contract");

        // Further ticks: no request, no second unsubscription.
        vm.roll(block.number + relay.RETRY_BLOCKS());
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), relay.MAX_ATTEMPTS());
        assertEq(sys.unsubscriptionsTo(cronTopic), 1);

        // Relevant event: the artisan checks in -> re-listed, CRON back on exactly once.
        vm.recordLogs();
        vm.prank(artisan);
        stream.checkIn(id);
        _forward();
        assertEq(relay.listedCount(), 1, "re-listed");
        assertTrue(relay.entryOf(id).listed);
        assertTrue(relay.cronActive());
        assertEq(sys.subscriptionsTo(cronTopic), 2, "resubscribed exactly once");

        // A second relevant event does not subscribe again.
        vm.recordLogs();
        vm.prank(artisan);
        stream.checkIn(id);
        _forward();
        assertEq(relay.listedCount(), 1);
        assertEq(sys.subscriptionsTo(cronTopic), 2);
    }

    function test_ExhaustedStream_NewStreamTurnsCronBackOn() public {
        uint256 cronTopic = relay.cronTopic();
        _open();
        vm.warp(block.timestamp + WINDOW + 1);
        _exhaust();
        _tick();
        assertFalse(relay.cronActive());
        uint256 id2 = _open();
        assertTrue(relay.entryOf(id2).listed);
        assertEq(relay.listedCount(), 1);
        assertTrue(relay.cronActive());
        assertEq(sys.subscriptionsTo(cronTopic), 2);
    }

    function test_ExhaustedSettlement_Unlisted() public {
        uint256 cronTopic = relay.cronTopic();
        uint256 id = _open();
        vm.recordLogs();
        vm.prank(payer);
        stream.accept(id);
        _forward();
        vm.warp(block.timestamp + 30 days);
        _exhaust();
        vm.expectEmit(true, false, false, true, address(relay));
        emit StreamReactiveRelay.EntryUnlisted(id, relay.MAX_ATTEMPTS());
        _tick();
        assertEq(relay.listedCount(), 0);
        assertFalse(relay.cronActive());
        // Audit M1: the 30-day warranty is parked at acceptance (first unsubscription), listed again near its end.
        assertEq(sys.unsubscriptionsTo(cronTopic), 2);
    }

    /// @notice A StreamOpened below the dust threshold (cannot be produced by StreamEscrow, which rejects it: built by
    ///         hand) is neither listed nor followed by a callback, and its later events are ignored.
    function test_DustStream_NeitherListedNorCalledBack() public {
        uint256 dustId = 77;
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = address(stream);
        rec.topic0 = relay.STREAM_OPENED_TOPIC0();
        rec.topic1 = dustId;
        rec.data = abi.encode(uint256(999), uint256(0), uint256(1), uint256(0), uint64(0), WINDOW);
        rec.txHash = 1;
        vm.recordLogs();
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != StreamReactiveRelay.EntryListed.selector, "no EntryListed");
        }
        assertTrue(relay.entryOf(dustId).dust);
        assertEq(relay.listedCount(), 0);
        assertFalse(relay.cronActive());

        rec.topic0 = relay.CHECKED_IN_TOPIC0();
        rec.data = abi.encode(uint64(block.timestamp));
        rec.txHash = 2;
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
        assertEq(relay.listedCount(), 0, "later events ignored");

        vm.warp(block.timestamp + 10 days);
        _tick();
        assertEq(sys.callbackCount(), 0, "no callback for dust");
    }
}

/// @title Audit fixes M3 / M7 / L4 — EscrowReactiveRelay: exhausted escrows unlisted, CRON off, re-listed on event; dust
///        refused at the source (no FundsLocked subscription, L4)
contract EscrowRelayUnlistTest is RelayCronBase {
    MockSystemContract internal sys;

    function setUp() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        sys = MockSystemContract(payable(SYSTEM_ADDR));
        _deployStack();
    }

    function _exhaust() internal {
        for (uint256 i; i < relay.MAX_ATTEMPTS(); ++i) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
    }

    uint256 internal constant FUNDS_LOCKED = uint256(keccak256("FundsLocked(uint256,address,address,uint256)"));

    /// @notice Audit L4: the relay no longer pays one reaction per lock for a dust test that could never be true.
    ///         Replaces test_DustThreshold_MirrorsLockFloor (which asserted the subscription now removed).
    function test_L4_FundsLockedNotFollowed() public view {
        assertEq(sys.subscriptionsTo(FUNDS_LOCKED), 0, "no billed reaction per lock");
    }

    /// @notice Audit L4: dust cannot exist on the funds chain, whatever the owner does: lock below the floor reverts,
    ///         and minLockAmount can never be set below the floor.
    function test_L4_DustRefusedAtSource() public {
        uint256 floor = escrow.MIN_LOCK_AMOUNT_FLOOR();
        uint256 fee = escrow.callbackFee();
        vm.deal(dao, fee);
        vm.prank(dao);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.AmountBelowMinimum.selector, floor - 1, floor));
        escrow.lock{value: fee}(beneficiary, floor - 1, signer, uint64(block.timestamp + 1 hours));

        vm.prank(escrow.owner());
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.MinLockAmountOutOfRange.selector, floor - 1));
        escrow.setMinLockAmount(floor - 1);
    }

    function test_ExhaustedRefund_Unlisted_CronOff_ThenRelistedOnExtension() public {
        uint256 cronTopic = relay.cronTopic();
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        assertEq(relay.listedCount(), 1);
        assertTrue(relay.cronActive());

        vm.warp(uint256(deadline) + 1);
        _exhaust(); // refundExpired requested MAX_ATTEMPTS times, never delivered
        (,,, uint8 refundAttempts,,) = relay.entryOf(id);
        assertEq(refundAttempts, relay.MAX_ATTEMPTS());
        assertEq(sys.callbackCount(), relay.MAX_ATTEMPTS());

        vm.expectEmit(true, false, false, true, address(relay));
        emit EscrowReactiveRelay.EntryUnlisted(id, relay.MAX_ATTEMPTS());
        vm.expectEmit(false, false, false, true, address(relay));
        emit EscrowReactiveRelay.CronSubscriptionChanged(false);
        _tick();
        assertEq(relay.listedCount(), 0);
        assertFalse(relay.cronActive());
        assertEq(sys.unsubscriptionsTo(cronTopic), 1, "unsubscribe recorded");
        (,, bool terminal,,,) = relay.entryOf(id);
        assertFalse(terminal, "unlisted, not closed");

        // Relevant event: the DAO extends the deadline -> re-listed, CRON back on exactly once.
        uint64 nd = uint64(block.timestamp + 1 hours);
        _extendAndForward(id, nd);
        assertEq(relay.listedCount(), 1);
        assertTrue(relay.cronActive());
        assertEq(sys.subscriptionsTo(cronTopic), 2, "resubscribed exactly once");
        (,,, refundAttempts,,) = relay.entryOf(id);
        assertEq(refundAttempts, 0, "attempts start again");

        vm.warp(uint256(nd) + 1);
        uint256 before = sys.callbackCount();
        _tick();
        assertEq(sys.callbackCount(), before + 1, "refund requested again");
    }

    function test_ExhaustedEscrow_NewLockTurnsCronBackOn() public {
        uint256 cronTopic = relay.cronTopic();
        uint64 deadline = uint64(block.timestamp + 1 hours);
        _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        _exhaust();
        _tick();
        assertFalse(relay.cronActive());
        _lock(uint64(block.timestamp + 1 hours));
        assertEq(relay.listedCount(), 1);
        assertTrue(relay.cronActive());
        assertEq(sys.subscriptionsTo(cronTopic), 2);
    }

    /// @notice Audit L4: a FundsLocked log (never subscribed) is not a topic the relay handles: it is refused, and
    ///         the escrow's lifecycle still goes through EscrowTermsSet. Replaces test_DustEscrow_NeitherListedNorCalledBack
    ///         (which fed a hand-built FundsLocked below the floor, impossible on chain).
    function test_L4_FundsLockedLog_Refused() public {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = address(escrow);
        rec.topic0 = FUNDS_LOCKED;
        rec.topic1 = 99;
        rec.data = abi.encode(uint256(999));
        rec.txHash = 1;
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(abi.encodeWithSelector(OmniEscrowReactive.ReactiveWrongTopic.selector, FUNDS_LOCKED));
        relay.react(rec);
        assertEq(relay.listedCount(), 0);
        assertEq(sys.callbackCount(), 0);
    }

    /// @notice A real lock at the floor amount is listed (through EscrowTermsSet only), and its refund goes out.
    function test_LockAtFloor_IsListed() public {
        uint256 floor = escrow.MIN_LOCK_AMOUNT_FLOOR();
        vm.recordLogs();
        vm.prank(dao);
        uint256 id = escrow.lock(beneficiary, floor, signer, uint64(block.timestamp + 1 hours));
        _forward(vm.getRecordedLogs());
        assertEq(relay.listedCount(), 1);
        assertEq(relay.openAt(0), id);
        vm.warp(block.timestamp + 2 hours);
        uint256 before = sys.callbackCount();
        _tick();
        assertEq(sys.callbackCount(), before + 1, "refund requested for the smallest real escrow");
    }
}
