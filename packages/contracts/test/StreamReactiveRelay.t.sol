// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {StreamEscrow} from "../src/StreamEscrow.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState, PauseReason} from "../src/StreamTypes.sol";
import {StreamReactiveRelay} from "../src/reactive/StreamReactiveRelay.sol";
import {MockSystemContract} from "./mocks/MockSystemContract.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {MockCallbackProxy} from "./mocks/MockCallbackProxy.sol";

/// @notice Base: StreamReactiveRelay wired to a real StreamEscrow whose rvmId is the relay. The stream events are
///         forwarded to the relay as Reactive would; callback requests recorded by the fake system contract are
///         delivered through the fake Callback Proxy with the rvmId replaced by the relay address (network role).
abstract contract StreamRelayBase is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 internal constant CRON100 = uint256(keccak256("Cron100(uint256)"));
    uint64 internal constant GAS = 1_000_000;

    MockSystemContract internal sys;
    MockUSDC internal usdc;
    MockCallbackProxy internal proxy;
    StreamReactiveRelay internal relay;
    StreamEscrow internal stream;
    uint256 internal logNonce;
    uint256 internal delivered;

    function _deployRelayStack() internal {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        sys = MockSystemContract(payable(SYSTEM_ADDR));
        usdc = new MockUSDC();
        proxy = new MockCallbackProxy();
        uint64 n = vm.getNonce(address(this));
        address predStream = vm.computeCreateAddress(address(this), uint256(n) + 1);
        relay = new StreamReactiveRelay(block.chainid, predStream, GAS, CRON100, 10);
        stream = new StreamEscrow(address(usdc), address(proxy), address(relay));
        stream.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        assertEq(address(stream), predStream);
        delivered = sys.callbackCount();
    }

    function _isTracked(uint256 t0) internal view returns (bool) {
        return t0 == relay.STREAM_OPENED_TOPIC0() || t0 == relay.CHECKED_IN_TOPIC0()
            || t0 == relay.STREAM_STOPPED_TOPIC0() || t0 == relay.STREAM_PAUSED_TOPIC0()
            || t0 == relay.STREAM_RESUMED_TOPIC0() || t0 == relay.STREAM_ACCEPTED_TOPIC0()
            || t0 == relay.STREAM_EXTENDED_TOPIC0() || t0 == relay.RETENTION_SETTLED_TOPIC0()
            || t0 == relay.RETENTION_HELD_TOPIC0() || t0 == relay.GAS_TOPPED_UP_TOPIC0();
    }

    function _record(Vm.Log memory l, uint256 txHash, uint256 logIndex)
        internal
        view
        returns (IReactive.LogRecord memory rec)
    {
        rec.chainId = block.chainid;
        rec.contractAddress = l.emitter;
        rec.topic0 = uint256(l.topics[0]);
        rec.topic1 = l.topics.length > 1 ? uint256(l.topics[1]) : 0;
        rec.topic2 = l.topics.length > 2 ? uint256(l.topics[2]) : 0;
        rec.topic3 = l.topics.length > 3 ? uint256(l.topics[3]) : 0;
        rec.data = l.data;
        rec.txHash = txHash;
        rec.logIndex = logIndex;
    }

    /// @dev Forwards the stream events recorded since vm.recordLogs() to the relay.
    function _forward() internal returns (uint256 forwarded) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 txHash = uint256(keccak256(abi.encode("tx", ++logNonce)));
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(stream) || !_isTracked(uint256(logs[i].topics[0]))) continue;
            IReactive.LogRecord memory rec = _record(logs[i], txHash, i);
            vm.prank(SYSTEM_ADDR);
            relay.react(rec);
            ++forwarded;
        }
    }

    function _tick() internal {
        _tickWith(uint256(keccak256(abi.encode("cron", ++logNonce))));
    }

    function _tickWith(uint256 txHash) internal {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = relay.CRON_EMITTER();
        rec.topic0 = relay.cronTopic();
        rec.data = abi.encode(block.number);
        rec.txHash = txHash;
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
    }

    /// @dev Payload of the i-th callback request, rvmId replaced by the relay address (role of the network).
    function _payload(uint256 i) internal view returns (bytes4 sel, uint256 streamId, bytes memory call) {
        (uint256 chainId, address recipient, uint256 gasLimit, bytes memory payload) = sys.callbackAt(i);
        assertEq(chainId, block.chainid);
        assertEq(recipient, address(stream));
        assertEq(gasLimit, GAS);
        sel = bytes4(payload);
        bytes memory args = new bytes(payload.length - 4);
        for (uint256 k; k < args.length; ++k) args[k] = payload[k + 4];
        (address rvm, uint256 id) = abi.decode(args, (address, uint256));
        assertEq(rvm, address(0), "the relay leaves the rvmId to the network");
        streamId = id;
        call = abi.encodeWithSelector(sel, address(relay), id);
    }

    /// @dev Delivers every pending callback request (each one once) and forwards the resulting events.
    function _deliverPending() internal returns (uint256 n) {
        uint256 total = sys.callbackCount();
        for (; delivered < total; ++delivered) {
            (,, bytes memory call) = _payload(delivered);
            vm.recordLogs();
            (bool ok,) = address(proxy).call(abi.encodeCall(proxy.deliver, (address(stream), call)));
            if (ok) ++n;
            _forward();
        }
    }

    function _countRequests(bytes4 sel, uint256 id) internal view returns (uint256 c) {
        uint256 total = sys.callbackCount();
        for (uint256 i; i < total; ++i) {
            (bytes4 s, uint256 sid,) = _payload(i);
            if (s == sel && sid == id) ++c;
        }
    }
}

/// @title StreamReactiveRelay — absence, warranty, duplicates, attempt cap, callback authentication
contract StreamReactiveRelayTest is StreamRelayBase {
    bytes4 internal constant PAUSE_SEL = bytes4(keccak256("pauseForAbsence(address,uint256)"));
    bytes4 internal constant SETTLE_SEL = bytes4(keccak256("settleRetention(address,uint256)"));
    uint256 internal constant CAP = 3_600e6;
    uint64 internal constant WINDOW = 1 days;
    uint64 internal constant WARRANTY = 30 days;

    address internal payer = makeAddr("payer");
    address internal artisan = makeAddr("artisan");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(1_000_000);
        vm.roll(100);
        _deployRelayStack();
        usdc.mint(payer, 100 * CAP);
        vm.prank(payer);
        usdc.approve(address(stream), type(uint256).max);
    }

    function _openForwarded(uint64 window) internal returns (uint256 id) {
        vm.recordLogs();
        vm.prank(payer);
        id = stream.open(artisan, 360e6, 10_000, CAP, 500, WARRANTY, window);
        assertEq(_forward(), 1, "StreamOpened forwarded");
    }

    function _as(address who, bytes memory data) internal {
        vm.recordLogs();
        vm.prank(who);
        (bool ok, bytes memory ret) = address(stream).call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
        _forward();
    }

    function test_Constructor_SubscribesToStreamEventsAndValidates() public {
        assertEq(relay.streamEscrow(), address(stream));
        assertEq(relay.streamChainId(), block.chainid);
        assertEq(relay.STREAM_OPENED_TOPIC0(), uint256(IStreamEscrow.StreamOpened.selector));
        assertEq(relay.CHECKED_IN_TOPIC0(), uint256(IStreamEscrow.CheckedIn.selector));
        assertEq(relay.STREAM_STOPPED_TOPIC0(), uint256(IStreamEscrow.StreamStopped.selector));
        assertEq(sys.subscriptionsTo(relay.STREAM_OPENED_TOPIC0()), 1);
        assertEq(sys.subscriptionsTo(relay.CHECKED_IN_TOPIC0()), 1);
        assertEq(sys.subscriptionsTo(relay.STREAM_STOPPED_TOPIC0()), 1);
        assertFalse(relay.cronActive(), "CRON idle while no stream is watched");
        vm.expectRevert(abi.encodeWithSelector(StreamReactiveRelay.ReactiveUnknownCronTopic.selector, uint256(1)));
        new StreamReactiveRelay(block.chainid, address(stream), GAS, 1, 10);
        vm.expectRevert(StreamReactiveRelay.ReactiveZeroEscrow.selector);
        new StreamReactiveRelay(block.chainid, address(0), GAS, CRON100, 10);
        vm.expectRevert(abi.encodeWithSelector(StreamReactiveRelay.ReactiveGasLimitTooLow.selector, uint64(1), uint64(100_000)));
        new StreamReactiveRelay(block.chainid, address(stream), 1, CRON100, 10);
        vm.expectRevert(abi.encodeWithSelector(StreamReactiveRelay.ReactiveMaxPerTickOutOfRange.selector, uint16(0)));
        new StreamReactiveRelay(block.chainid, address(stream), GAS, CRON100, 0);
    }

    function test_React_OnlySystemAndRightSource() public {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = address(stream);
        rec.topic0 = relay.CHECKED_IN_TOPIC0();
        vm.expectRevert();
        relay.react(rec); // not the system contract
        rec.contractAddress = stranger;
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(abi.encodeWithSelector(StreamReactiveRelay.ReactiveWrongContract.selector, stranger));
        relay.react(rec);
        rec.contractAddress = address(stream);
        rec.chainId = block.chainid + 1;
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(abi.encodeWithSelector(StreamReactiveRelay.ReactiveWrongChain.selector, block.chainid + 1));
        relay.react(rec);
    }

    // ——— absence ———

    function test_C5_NoCheckInPastWindow_ExactlyOnePauseForAbsence() public {
        uint256 id = _openForwarded(WINDOW);
        assertTrue(relay.cronActive(), "CRON on with one watched stream");
        _warp(WINDOW);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), 0, "not overdue yet");
        _warp(1);
        _tick();
        _tick();
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), 1, "exactly one request for repeated ticks");
        assertEq(_deliverPending(), 1);
        assertEq(stream.state(id), uint8(StreamState.Paused));
        assertEq(stream.streamOf(id).pauseReason, uint8(PauseReason.ForAbsence));
        assertTrue(relay.entryOf(id).paused);
        // Paused: further ticks request nothing, even after the retry delay.
        vm.roll(block.number + relay.RETRY_BLOCKS() + 1);
        _warp(3 days);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), 1);
    }

    function test_C5_RecentCheckIn_NoPause() public {
        uint256 id = _openForwarded(WINDOW);
        _warp(WINDOW - 10);
        _as(artisan, abi.encodeCall(stream.checkIn, (id)));
        _warp(2 hours); // past the first due time, within the new window
        _tick();
        vm.roll(block.number + relay.RETRY_BLOCKS());
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), 0);
        assertEq(stream.state(id), uint8(StreamState.Active));
    }

    function test_C5_CheckInAfterAbsence_WatchedAgain() public {
        uint256 id = _openForwarded(WINDOW);
        _warp(WINDOW + 1);
        _tick();
        _deliverPending();
        _warp(1 hours);
        _as(artisan, abi.encodeCall(stream.checkIn, (id)));
        assertFalse(relay.entryOf(id).paused, "check-in lifted the absence");
        assertEq(relay.entryOf(id).absenceAttempts, 0, "attempts reset");
        _warp(WINDOW + 1);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), 2, "a new absence is detected");
    }

    function test_C5_PayerPause_NoAbsenceRequest() public {
        uint256 id = _openForwarded(WINDOW);
        _as(payer, abi.encodeCall(stream.pause, (id)));
        _warp(5 days);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), 0);
    }

    /// L3: the harness forwards RetentionHeld. A stop keeps the earned retention under warranty: the stream is no longer
    ///     watched for absence (the CRON goes off), its warranty is parked, then settled by the relay and closed.
    function test_C5_StoppedStream_NoLongerWatched() public {
        uint256 id = _openForwarded(WINDOW);
        _warp(2 hours);
        _as(payer, abi.encodeCall(stream.stop, (id)));
        assertEq(relay.openCount(), 0);
        assertFalse(relay.entryOf(id).terminal, "a held retention is still to be settled");
        assertTrue(relay.entryOf(id).parked, "warranty of the held retention parked");
        assertFalse(relay.cronActive(), "CRON switched off");
        _warp(10 days);
        _tick();
        assertEq(sys.callbackCount(), 0);
        assertEq(_countRequests(PAUSE_SEL, id), 0, "never paused for absence once stopped");
        _warp(WARRANTY);
        _tick(); // slow clock: back to the watch list
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        _deliverPending();
        assertEq(stream.state(id), uint8(StreamState.Settled));
        assertTrue(relay.entryOf(id).terminal);
    }

    function test_C5_CheckInDisabled_NeverPaused() public {
        uint256 id = _openForwarded(0);
        _warp(30 days);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), 0);
    }

    // ——— warranty ———

    function test_C5_WarrantyElapsed_ExactlyOneSettle() public {
        uint256 id = _openForwarded(WINDOW);
        _warp(1 hours);
        _as(payer, abi.encodeCall(stream.accept, (id)));
        assertTrue(relay.entryOf(id).accepted);
        _warp(WARRANTY - 1);
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 0, "warranty not over");
        assertEq(_countRequests(PAUSE_SEL, id), 0, "an accepted stream is never paused for absence");
        _warp(1);
        _tick();
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        uint256 before = usdc.balanceOf(artisan);
        assertEq(_deliverPending(), 1);
        assertEq(usdc.balanceOf(artisan) - before, 180e6, "retention paid once");
        assertEq(stream.state(id), uint8(StreamState.Settled));
        assertTrue(relay.entryOf(id).terminal, "RetentionSettled closes the stream");
        assertEq(relay.openCount(), 0);
        vm.roll(block.number + relay.RETRY_BLOCKS() + 1);
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
    }

    function test_C5_ArtisanClaimedFirst_RelayClosesAndNoFundsMove() public {
        uint256 id = _openForwarded(WINDOW);
        _as(payer, abi.encodeCall(stream.accept, (id)));
        _warp(WARRANTY + stream.retentionFallbackDelay());
        _as(artisan, abi.encodeCall(stream.claimRetention, (id)));
        assertTrue(relay.entryOf(id).terminal, "RetentionSettled emitted by claimRetention closes it");
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 0);
    }

    // ——— duplicates and attempt cap ———

    function test_C5_DuplicateLogs_Ignored() public {
        vm.recordLogs();
        vm.prank(payer);
        uint256 id = stream.open(artisan, 0, 10_000, CAP, 500, WARRANTY, WINDOW);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 k;
        for (uint256 i; i < logs.length; ++i) if (logs[i].emitter == address(stream) && uint256(logs[i].topics[0]) == relay.STREAM_OPENED_TOPIC0()) k = i;
        IReactive.LogRecord memory rec = _record(logs[k], 42, k);
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
        vm.expectEmit(true, false, false, false, address(relay));
        emit StreamReactiveRelay.DuplicateLogIgnored(keccak256(abi.encode(rec.chainId, rec.txHash, rec.logIndex)));
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
        assertEq(relay.openCount(), 1, "listed once");

        // The same CRON log delivered twice requests once, even after the retry delay.
        _warp(WINDOW + 1);
        _tickWith(7);
        vm.roll(block.number + relay.RETRY_BLOCKS() + 1);
        _tickWith(7);
        assertEq(_countRequests(PAUSE_SEL, id), 1);
    }

    function test_C5_AttemptCounter_CapsRetries() public {
        uint256 id = _openForwarded(WINDOW);
        _warp(WINDOW + 1);
        // Callbacks never delivered (network silent): bounded re-issue.
        for (uint256 i; i < 6; ++i) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
        assertEq(_countRequests(PAUSE_SEL, id), relay.MAX_ATTEMPTS());
        assertEq(relay.entryOf(id).absenceAttempts, 3);
        // Same for the settlement.
        uint256 id2 = _openForwarded(0);
        _as(payer, abi.encodeCall(stream.accept, (id2)));
        _warp(WARRANTY);
        for (uint256 i; i < 6; ++i) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
        assertEq(_countRequests(SETTLE_SEL, id2), 3);
    }

    // ——— callback authentication ———

    function test_C6_Callbacks_OnlyProxyWithRelayRvmId() public {
        uint256 id = _openForwarded(WINDOW);
        _warp(WINDOW + 1);
        bytes memory notAuth = abi.encodeWithSignature("NotAuthorized(address,address)", stranger, address(proxy));
        vm.prank(stranger);
        vm.expectRevert(notAuth);
        stream.pauseForAbsence(address(relay), id);
        vm.prank(address(relay)); // the relay itself is not the Callback Proxy
        vm.expectRevert(abi.encodeWithSignature("NotAuthorized(address,address)", address(relay), address(proxy)));
        stream.pauseForAbsence(address(relay), id);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSignature("CallbackNotAuthorized(address,address)", stranger, address(relay)));
        stream.pauseForAbsence(stranger, id);
        assertEq(stream.state(id), uint8(StreamState.Active));
        vm.prank(address(proxy));
        stream.pauseForAbsence(address(relay), id);
        assertEq(stream.state(id), uint8(StreamState.Paused));

        uint256 id2 = _openForwarded(0);
        vm.prank(payer);
        stream.accept(id2);
        _warp(WARRANTY);
        vm.prank(stranger);
        vm.expectRevert(notAuth);
        stream.settleRetention(address(relay), id2);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSignature("CallbackNotAuthorized(address,address)", payer, address(relay)));
        stream.settleRetention(payer, id2);
        uint256 before = usdc.balanceOf(artisan);
        vm.prank(address(proxy));
        stream.settleRetention(address(relay), id2);
        assertEq(usdc.balanceOf(artisan) - before, 180e6);
        assertEq(stream.state(id2), uint8(StreamState.Settled));
    }

    function _warp(uint256 dt) internal {
        vm.warp(block.timestamp + dt);
    }
}

/// @title StreamEscrow security review (docs/security/STREAM-SECURITY-REVIEW.md) — proof tests of the relay observations.
///        Each test asserts the observed behavior (GREEN); it is inverted if the observation is fixed.
contract StreamReviewRelayTest is StreamRelayBase {
    bytes4 internal constant PAUSE_SEL = bytes4(keccak256("pauseForAbsence(address,uint256)"));
    uint256 internal constant CAP = 3_600e6;

    address internal payer = makeAddr("payer");
    address internal artisan = makeAddr("artisan");

    function setUp() public {
        vm.warp(1_000_000);
        vm.roll(100);
        _deployRelayStack();
        usdc.mint(payer, CAP);
        vm.prank(payer);
        usdc.approve(address(stream), type(uint256).max);
    }

    function _send(address who, bytes memory data) internal {
        vm.recordLogs();
        vm.prank(who);
        (bool ok,) = address(stream).call(data);
        assertTrue(ok);
        _forward();
    }

    /// S-13 (fixed): a stream has no deadline. A smallest stream without check-in window (cap MIN_CAP, rate 0) is not
    ///      watched before its acceptance: the CRON never turns on for it, however long it stays open.
    ///      M7: a cap below MIN_CAP (1 unit) is refused by open.
    function test_S13_DustStreamWithoutCheckIn_NeverTurnsCronOn() public {
        address griefer = makeAddr("griefer");
        uint256 minCap = stream.MIN_CAP();
        usdc.mint(griefer, minCap);
        vm.prank(griefer);
        usdc.approve(address(stream), minCap);
        vm.prank(griefer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.CapTooSmall.selector, uint256(1), minCap));
        stream.open(artisan, 0, 0, 1, 0, 0, 0);
        vm.recordLogs();
        vm.prank(griefer);
        stream.open(artisan, 0, 1, minCap, 0, 0, 0);
        assertEq(_forward(), 1);
        assertFalse(relay.cronActive(), "nothing to watch: the CRON stays off");
        assertEq(relay.openCount(), 0);
        vm.warp(block.timestamp + 5 * 365 days);
        assertFalse(relay.cronActive());
    }

    /// S-13 (fixed): a stream without check-in is watched from its acceptance, settled after its warranty, then dropped.
    ///      M1: a warranty ending beyond PARK_HORIZON is first parked (slow clock only), then listed near its end.
    function test_S13_NoCheckInStream_WatchedFromAcceptance_ThenSettledAndDropped() public {
        vm.recordLogs();
        vm.prank(payer);
        uint256 id = stream.open(artisan, 360e6, 10_000, CAP, 500, 30 days, 0);
        _forward();
        assertFalse(relay.cronActive());
        vm.warp(block.timestamp + 1 hours);
        _send(payer, abi.encodeCall(stream.accept, (id)));
        assertTrue(relay.slowCronActive(), "the warranty is now watched (parked: slow clock)");
        assertEq(relay.parkedCount(), 1);
        vm.warp(block.timestamp + 30 days);
        _tick();
        assertEq(_deliverPending(), 1, "retention settled by the relay");
        assertEq(stream.streamOf(id).state, uint8(StreamState.Settled));
        _tick();
        assertFalse(relay.cronActive(), "nothing left to watch: the CRON goes off");
    }

    /// S-10 (fixed, audit L1): the relay mirrors the accrual from the events and knows when time alone earned the
    ///      whole cap. Once the check-in is overdue on a stream whose cap was reached before its due time, it requests
    ///      no pauseForAbsence (it would revert on the escrow, billed) and unlists the stream (EntryCapReached).
    ///      Before the fix: MAX_ATTEMPTS reverting requests per check-in cycle.
    function test_S2_CapReachedOverdue_NoPauseRequest() public {
        vm.recordLogs();
        vm.prank(payer);
        // room = 3600 - 360 = 3240 USDC at 0.01 USDC/s: reached after 324,000 s (3.75 days) < 10-day window
        uint256 id = stream.open(artisan, 360e6, 10_000, CAP, 500, 30 days, 10 days);
        _forward();
        vm.warp(block.timestamp + 4 days);
        assertEq(stream.state(id), uint8(StreamState.CapReached), "cap reached by time alone");
        vm.warp(block.timestamp + 7 days);
        uint256 balBefore = usdc.balanceOf(address(stream));
        for (uint256 i; i < 6; ++i) {
            vm.roll(block.number + relay.RETRY_BLOCKS());
            _tick();
            assertEq(_deliverPending(), 0, "nothing requested, nothing delivered");
        }
        assertEq(_countRequests(PAUSE_SEL, id), 0, "no pauseForAbsence on a CapReached stream");
        assertTrue(relay.flowOf(id).capReached, "the relay knows the cap is reached");
        assertFalse(relay.entryOf(id).listed, "unlisted until extend, accept or stop");
        assertFalse(relay.cronActive(), "nothing left to watch: the CRON goes off");
        assertEq(stream.streamOf(id).state, uint8(StreamState.Active), "stored state unchanged");
        assertEq(usdc.balanceOf(address(stream)), balBefore, "no fund moved");
    }
}
