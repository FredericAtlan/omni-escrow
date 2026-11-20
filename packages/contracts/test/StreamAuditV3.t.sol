// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {StreamRelayBase} from "./StreamReactiveRelay.t.sol";
import {StreamReactiveRelay} from "../src/reactive/StreamReactiveRelay.sol";
import {StreamEscrow} from "../src/StreamEscrow.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState} from "../src/StreamTypes.sol";

/// @title Audit v3 of the stream module: the high finding (unknown stream moves the relay clock), M2 (CapReached never accepted),
///        M3 (dust gas top-ups), M4 (open without callback fee, unbounded absence callbacks).
contract StreamAuditV3Test is StreamRelayBase {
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
        usdc.mint(payer, 1_000 * CAP);
        vm.prank(payer);
        usdc.approve(address(stream), type(uint256).max);
    }

    // ——— helpers ———

    function _call(address who, bytes memory data) internal {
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

    /// @dev Opens a stream and forwards its StreamOpened to the relay (or not, `forwarded` = false: the relay never
    ///      hears of it, as for a stream opened before the relay was deployed).
    function _open(uint256 deposit, uint256 rate, uint256 cap, uint64 warranty, uint64 window, bool forwarded)
        internal
        returns (uint256 id)
    {
        vm.recordLogs();
        uint256 fee = stream.callbackFee();
        vm.deal(payer, payer.balance + fee);
        vm.prank(payer);
        id = stream.open{value: fee}(artisan, deposit, rate, cap, 500, warranty, window);
        if (forwarded) _forward();
        else vm.getRecordedLogs();
    }

    function _warp(uint256 dt) internal {
        vm.warp(block.timestamp + dt);
        vm.roll(block.number + 1);
    }

    function _countLogs(Vm.Log[] memory logs, bytes32 topic0) internal pure returns (uint256 c) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == topic0) ++c;
        }
    }

    // ——— High finding: per-stream events of an unknown stream are ignored ———

    /// The stream was opened before the relay heard of it; its acceptance (warranty 30 days) reaches the relay. Before
    /// the fix the relay read the warranty end as the acceptance time and moved originClock 30 days ahead for good.
    function test_H1_AcceptedWithoutStreamOpened_ClockUnchanged() public {
        uint256 known = _open(0, 10, CAP, 2 hours, WINDOW, true); // a watched stream
        uint256 lost = _open(0, 10, CAP, 30 days, WINDOW, false);
        _warp(1 hours);
        _call(artisan, abi.encodeCall(stream.checkIn, (known)));
        uint64 clockBefore = relay.originClock();
        assertEq(clockBefore, block.timestamp);

        vm.recordLogs();
        vm.prank(payer);
        stream.accept(lost);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.expectEmit(true, false, false, true, address(relay));
        emit StreamReactiveRelay.UnknownStreamIgnored(lost, relay.STREAM_ACCEPTED_TOPIC0());
        vm.prank(SYSTEM_ADDR);
        relay.react(_record(logs[_indexOf(logs, IStreamEscrow.StreamAccepted.selector)], 777, 0));

        assertEq(relay.originClock(), clockBefore, "originClock not moved by an unknown stream");
        assertEq(relay.originNow(), block.timestamp);
        StreamReactiveRelay.Entry memory e = relay.entryOf(lost);
        assertFalse(e.listed || e.parked || e.accepted, "nothing recorded for the unknown stream");

        // The known stream is still paused on time (not judged late by a clock 30 days ahead).
        _warp(WINDOW - 10);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, known), 0, "not overdue yet");
        _warp(11);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, known), 1);
        assertEq(_deliverPending(), 1, "the escrow accepts it: on time");
    }

    /// The guard alone (independent of the clock bound): a warranty shorter than MAX_ORIGIN_LEAD would still have
    /// moved the clock by the whole warranty.
    function test_H1_ShortWarranty_UnknownStream_ClockUnchanged() public {
        uint256 lost = _open(0, 10, CAP, 1 hours, WINDOW, false);
        _warp(10 minutes);
        _call(payer, abi.encodeCall(stream.accept, (lost)));
        assertEq(relay.originClock(), 0, "no clock reading from an unknown stream");
        assertEq(relay.originNow(), block.timestamp, "reactive clock used as is");
    }

    /// RetentionHeld, CheckedIn, StreamPaused / StreamResumed of an unknown stream: all ignored, nothing listed.
    function test_H1_EveryPerStreamEventOfUnknownStream_Ignored() public {
        uint256 lost = _open(0, 10, CAP, 30 days, WINDOW, false);
        _warp(1 hours);
        _call(artisan, abi.encodeCall(stream.checkIn, (lost)));
        _call(payer, abi.encodeCall(stream.pause, (lost)));
        _call(payer, abi.encodeCall(stream.resume, (lost)));
        _warp(1 hours);
        _call(payer, abi.encodeCall(stream.stop, (lost))); // RetentionHeld + StreamStopped
        assertEq(relay.originClock(), 0);
        assertEq(relay.listedCount(), 0);
        assertEq(relay.parkedCount(), 0);
        assertFalse(relay.cronActive(), "an unknown stream never turns the CRON on");
        assertFalse(relay.flowOf(lost).known);
    }

    /// A known stream still follows the usual path (control): its acceptance moves the clock to the acceptance time.
    function test_H1_KnownStream_AcceptanceStillReadsClock() public {
        uint256 id = _open(0, 10, CAP, 30 days, WINDOW, true);
        assertTrue(relay.flowOf(id).known);
        _warp(1 hours);
        _call(payer, abi.encodeCall(stream.accept, (id)));
        assertEq(relay.originClock(), block.timestamp);
        assertTrue(relay.entryOf(id).parked, "30-day warranty parked");
    }

    /// Clock bound: an origin time more than MAX_ORIGIN_LEAD ahead of the reactive clock is not used.
    function test_H1_ObserveJumpBounded() public {
        uint256 id = _open(0, 10, CAP, 2 hours, WINDOW, true);
        _warp(1 hours);
        _call(artisan, abi.encodeCall(stream.checkIn, (id)));
        uint64 clock = relay.originClock();
        uint64 far = uint64(block.timestamp) + relay.MAX_ORIGIN_LEAD() + 1;
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = address(stream);
        rec.topic0 = relay.CHECKED_IN_TOPIC0();
        rec.topic1 = id;
        rec.topic2 = uint256(uint160(artisan));
        rec.data = abi.encode(far);
        rec.txHash = 4242;
        vm.expectEmit(false, false, false, true, address(relay));
        emit StreamReactiveRelay.OriginClockReadingIgnored(far, uint64(block.timestamp));
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
        assertEq(relay.originClock(), clock, "reading beyond the bound ignored");

        rec.data = abi.encode(uint64(block.timestamp) + relay.MAX_ORIGIN_LEAD());
        rec.txHash = 4243;
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
        assertEq(relay.originClock(), block.timestamp + relay.MAX_ORIGIN_LEAD(), "a lead up to the bound is read");
    }

    // ——— M3: gas top-ups have a minimum, the relay re-arms only when it is worth it ———

    function test_M3_Stream_DepositGas_BelowMinimum_Reverts() public {
        uint256 min = stream.MIN_GAS_DEPOSIT();
        assertEq(min, 0.001 ether);
        vm.deal(address(this), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.GasDepositTooSmall.selector, 1, min));
        stream.depositGas{value: 1}();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.GasDepositTooSmall.selector, min - 1, min));
        stream.depositGas{value: min - 1}();
        vm.expectRevert(IStreamEscrow.InvalidAmount.selector);
        stream.depositGas();
        stream.depositGas{value: min}();
        assertEq(address(stream).balance, min);
    }

    function _topUpRecord(uint256 amount, uint256 txHash) internal view returns (IReactive.LogRecord memory rec) {
        rec.chainId = block.chainid;
        rec.contractAddress = address(stream);
        rec.topic0 = relay.GAS_TOPPED_UP_TOPIC0();
        rec.topic1 = uint256(uint160(address(this)));
        rec.data = abi.encode(amount, address(stream).balance);
        rec.txHash = txHash;
    }

    function test_M3_StreamRelay_DustTopUp_DoesNotRearm() public {
        uint256 id = _open(0, 10, CAP, 2 hours, WINDOW, true);
        vm.warp(block.timestamp + WINDOW + 1);
        for (uint256 i; i <= relay.MAX_ATTEMPTS(); ++i) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
        assertEq(relay.exhaustedCount(), 1);
        assertFalse(relay.cronActive());

        vm.expectEmit(false, false, false, true, address(relay));
        emit StreamReactiveRelay.GasTopUpIgnored(1, 1);
        IReactive.LogRecord memory dust = _topUpRecord(1, 501);
        vm.prank(SYSTEM_ADDR);
        relay.react(dust);
        assertEq(relay.exhaustedCount(), 1, "still waiting");
        assertEq(relay.entryOf(id).absenceAttempts, relay.MAX_ATTEMPTS(), "attempts not re-armed");
        assertFalse(relay.cronActive());

        IReactive.LogRecord memory enough = _topUpRecord(relay.MIN_GAS_DEPOSIT(), 502);
        vm.prank(SYSTEM_ADDR);
        relay.react(enough);
        assertEq(relay.exhaustedCount(), 0, "a sufficient top-up re-arms");
        assertTrue(relay.cronActive());
    }

    function test_M3_StreamRelay_TopUpWithNothingExhausted_Ignored() public {
        _open(0, 10, CAP, 2 hours, WINDOW, true);
        uint256 subs = sys.subscriptionsTo(relay.cronTopic());
        uint256 unsubs = sys.unsubscriptionsTo(relay.cronTopic());
        vm.deal(address(this), 1 ether);
        vm.recordLogs();
        stream.depositGas{value: 0.1 ether}();
        vm.expectEmit(false, false, false, true, address(relay));
        emit StreamReactiveRelay.GasTopUpIgnored(0.1 ether, 0);
        _forward();
        assertFalse(relay.revivePending());
        assertEq(sys.subscriptionsTo(relay.cronTopic()), subs, "CRON untouched");
        assertEq(sys.unsubscriptionsTo(relay.cronTopic()), unsubs);
    }

    // ——— M2: a stream left in CapReached by a silent payer ———

    /// The scenario of the audit: the cap is reached by time, the payer never calls accept() nor stop(). After
    /// TACIT_ACCEPTANCE_DELAY the artisan completes the stream, the warranty starts, and the retention is paid
    /// (by the relay, or by claimRetention): nothing stays blocked.
    function test_M2_CapReachedNeverAccepted_ArtisanCompletes_RelaySettles() public {
        uint256 cap = 600e6;
        uint256 id = _open(0, 1e6, cap, 2 hours, 0, true); // 600 s to the cap, no check-in
        _warp(600);
        assertEq(stream.state(id), uint8(StreamState.CapReached));
        uint64 readyAt = stream.tacitAcceptanceAt(id);
        assertEq(readyAt, block.timestamp + stream.TACIT_ACCEPTANCE_DELAY());
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.CapReached)));
        stream.claimRetention(id); // the finding: claimRetention alone cannot end it
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.TacitAcceptanceNotReady.selector, readyAt));
        stream.completeByTacitAcceptance(id);

        _warp(stream.TACIT_ACCEPTANCE_DELAY());
        uint256 before = usdc.balanceOf(artisan);
        _call(artisan, abi.encodeCall(stream.completeByTacitAcceptance, (id)));
        uint256 retention = stream.streamOf(id).retention;
        assertGt(retention, 0);
        assertEq(usdc.balanceOf(artisan) - before, cap - retention, "everything but the retention, at once");
        assertTrue(relay.entryOf(id).listed, "warranty watched by the relay");

        _warp(2 hours);
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        assertEq(_deliverPending(), 1);
        assertEq(usdc.balanceOf(artisan) - before, cap, "retention paid");
        assertEq(stream.streamOf(id).state, uint8(StreamState.Settled));
    }

    /// Same, relay silent: the artisan's own fallback ends it (tacit acceptance, then claimRetention).
    function test_M2_CapReachedNeverAccepted_RelaySilent_ArtisanClaims() public {
        uint256 cap = 600e6;
        uint256 id = _open(cap, 0, cap, 2 hours, 0, false); // full deposit: CapReached at open
        assertEq(stream.streamOf(id).state, uint8(StreamState.CapReached));
        _warp(stream.TACIT_ACCEPTANCE_DELAY());
        vm.prank(artisan);
        stream.completeByTacitAcceptance(id);
        _warp(2 hours + stream.retentionDelayOf(id));
        vm.prank(artisan);
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), cap);
        assertEq(stream.streamOf(id).state, uint8(StreamState.Settled));
    }

    /// Control audit: resume() was accepted from CapReached (the transition table allows CapReached -> Active for
    /// extend). The payer let withdraw() write CapReached, then resume() put the stream back to Active with the cap
    /// earned, again and again: tacit acceptance never became reachable and the retention stayed frozen. resume()
    /// now requires Paused; the artisan's recourse goes through.
    function test_M2_ResumeFromCapReached_Reverts_ArtisanRecourseIntact() public {
        uint256 cap = 600e6;
        uint256 id = _open(0, 1e6, cap, 2 hours, 0, true); // 600 s to the cap, no check-in
        _warp(600);
        _call(artisan, abi.encodeCall(stream.withdraw, (id))); // writes CapReached
        assertEq(stream.streamOf(id).state, uint8(StreamState.CapReached));
        uint64 readyAt = stream.tacitAcceptanceAt(id);

        vm.prank(payer);
        vm.expectRevert(
            abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.CapReached))
        );
        stream.resume(id);
        vm.prank(payer);
        vm.expectRevert(
            abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.CapReached))
        );
        stream.pause(id); // no other way back to a pausable / resumable state
        assertEq(stream.tacitAcceptanceAt(id), readyAt, "tacit acceptance not pushed back");

        _warp(stream.TACIT_ACCEPTANCE_DELAY());
        vm.prank(payer);
        vm.expectRevert(
            abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.CapReached))
        );
        stream.resume(id); // still refused just before the artisan acts
        _call(artisan, abi.encodeCall(stream.completeByTacitAcceptance, (id)));
        assertEq(stream.streamOf(id).state, uint8(StreamState.Completed));
        _warp(2 hours);
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        assertEq(_deliverPending(), 1);
        assertEq(usdc.balanceOf(artisan), cap, "cap paid, retention included");
        assertEq(stream.streamOf(id).state, uint8(StreamState.Settled));
    }

    /// Same without the withdraw: the stored state is still Active while time earned the cap. resume() is refused
    /// too (not Paused), and so is every other call that could reopen the stream; only extend() does, and it does not
    /// restart the tacit-acceptance clock.
    function test_M2_CappedStream_OnlyExtendReopens() public {
        uint256 cap = 600e6;
        uint256 id = _open(0, 1e6, cap, 2 hours, 0, true);
        _warp(600);
        assertEq(stream.streamOf(id).state, uint8(StreamState.Active), "stored state lags");
        assertEq(stream.state(id), uint8(StreamState.CapReached));
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.Active)));
        stream.resume(id);
        vm.prank(artisan);
        vm.expectRevert(
            abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.CapReached))
        );
        stream.checkIn(id);
        uint64 readyAt = stream.tacitAcceptanceAt(id);

        _call(payer, abi.encodeCall(stream.extend, (id, 60e6))); // the one way out of CapReached
        assertEq(stream.streamOf(id).state, uint8(StreamState.Active));
        _warp(60);
        assertEq(stream.state(id), uint8(StreamState.CapReached));
        assertEq(stream.tacitAcceptanceAt(id), readyAt, "extend keeps the first tacit clock");
    }

    // ——— M4: open() pays a callback fee, absence callbacks are capped per stream ———

    function test_M4_Open_DefaultFee_IsCharged_AndKeptAsGas() public {
        stream.setCallbackFee(stream.DEFAULT_CALLBACK_FEE()); // the test stacks turn it off for the other suites
        uint256 fee = stream.callbackFee();
        assertEq(fee, 0.0005 ether);
        assertEq(stream.MAX_CALLBACK_FEE(), 0.01 ether);
        uint256 gasBefore = address(stream).balance;
        _open(0, 10, CAP, 2 hours, WINDOW, true);
        assertEq(address(stream).balance, gasBefore + fee, "fee added to the callback reserve");
    }

    function test_M4_Open_WrongValue_Reverts() public {
        stream.setCallbackFee(stream.DEFAULT_CALLBACK_FEE());
        uint256 fee = stream.callbackFee();
        vm.deal(payer, 1 ether);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(StreamEscrow.CallbackFeeMismatch.selector, fee, uint256(0)));
        stream.open(artisan, 0, 10, CAP, 500, 2 hours, WINDOW);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(StreamEscrow.CallbackFeeMismatch.selector, fee, fee + 1));
        stream.open{value: fee + 1}(artisan, 0, 10, CAP, 500, 2 hours, WINDOW);
    }

    function test_M4_OwnerSetsFee_WithinBounds_LaterOpensOnly() public {
        uint256 max = stream.MAX_CALLBACK_FEE();
        vm.expectRevert(abi.encodeWithSelector(StreamEscrow.CallbackFeeOutOfRange.selector, max + 1));
        stream.setCallbackFee(max + 1);
        vm.prank(payer);
        vm.expectRevert(IStreamEscrow.NotOwner.selector);
        stream.setCallbackFee(0);
        vm.expectEmit(address(stream));
        emit StreamEscrow.CallbackFeeSet(0, max);
        stream.setCallbackFee(max);
        uint256 gasBefore = address(stream).balance;
        _open(0, 10, CAP, 2 hours, WINDOW, true);
        assertEq(address(stream).balance, gasBefore + max);
    }

    /// The scenario of the audit: payer and artisan collude, the artisan never shows up then checks in right after
    /// each absence pause, which reset the per-absence attempts and re-listed the stream (about 166 billed callbacks
    /// per stream). The lifetime budget stops it at MAX_ABSENCE_REQUESTS, check-ins included.
    function test_M4_AbsenceCallbacks_CappedPerStream_CheckInsIncluded() public {
        uint64 window = 60;
        uint256 id = _open(0, 1, CAP, 2 hours, window, true);
        uint8 budget = relay.MAX_ABSENCE_REQUESTS();
        assertEq(budget, 6);
        for (uint256 i; i < budget - 1; ++i) {
            _warp(window + 1);
            _tick();
            assertEq(_countRequests(PAUSE_SEL, id), i + 1);
            assertEq(_deliverPending(), 1, "absence recorded");
            _call(artisan, abi.encodeCall(stream.checkIn, (id))); // resets the attempts, re-lists
            assertEq(relay.entryOf(id).absenceAttempts, 0);
            assertTrue(relay.entryOf(id).listed);
        }
        _warp(window + 1);
        _tick();
        assertEq(_deliverPending(), 1, "last absence within the budget");
        // The check-in after the last budgeted absence no longer re-lists the stream.
        _call(artisan, abi.encodeCall(stream.checkIn, (id))); // AbsenceBudgetSpent from the re-listing
        assertEq(relay.entryOf(id).absenceRequests, budget);
        assertFalse(relay.entryOf(id).listed);
        assertFalse(relay.cronActive(), "nothing left to watch: CRON off");
        _warp(window + 1);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), budget, "no request beyond the budget");

        // The escrow still stops paying at the missed due time on its own.
        _call(artisan, abi.encodeCall(stream.checkIn, (id)));
        assertFalse(relay.entryOf(id).listed);
        uint256 earned = stream.earnedNow(id);
        _warp(10 * window);
        assertEq(stream.earnedNow(id), earned + window, "accrual stops at the missed due time without a pause");

        // The warranty is still watched after acceptance, and settled by the relay.
        _call(payer, abi.encodeCall(stream.accept, (id)));
        assertTrue(relay.entryOf(id).listed, "warranty watched");
        _warp(2 hours);
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        assertEq(_deliverPending(), 1);
        assertEq(stream.streamOf(id).state, uint8(StreamState.Settled));
    }

    /// Budget used up while the stream is still listed (requests not delivered, retries): the tick stops it.
    function test_M4_AbsenceBudget_SpentOnTick_Unlisted() public {
        uint64 window = 60;
        uint256 id = _open(0, 1, CAP, 2 hours, window, true);
        uint8 budget = relay.MAX_ABSENCE_REQUESTS();
        for (uint256 i; i < budget - 1; ++i) {
            _warp(window + 1);
            _tick();
            _deliverPending();
            _call(artisan, abi.encodeCall(stream.checkIn, (id)));
        }
        _warp(window + 1);
        _tick(); // request number `budget`, never delivered (attempt 1 of this absence)
        assertEq(_countRequests(PAUSE_SEL, id), budget);
        assertTrue(relay.entryOf(id).listed);
        vm.roll(block.number + relay.RETRY_BLOCKS());
        vm.recordLogs();
        _tick(); // attempt 2 would exceed the budget
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, StreamReactiveRelay.AbsenceBudgetSpent.selector), 1);
        assertEq(_countRequests(PAUSE_SEL, id), budget, "no request beyond the budget");
        assertFalse(relay.entryOf(id).listed);
        assertFalse(relay.cronActive());
    }

    /// A revival after a gas top-up does not reset the lifetime budget either.
    function test_M4_AbsenceBudget_NotResetByRevival() public {
        uint64 window = 60;
        uint256 id = _open(0, 1, CAP, 2 hours, window, true);
        uint8 budget = relay.MAX_ABSENCE_REQUESTS();
        for (uint256 i; i < budget; ++i) {
            _warp(window + 1);
            _tick();
            _deliverPending();
            _call(artisan, abi.encodeCall(stream.checkIn, (id)));
        }
        assertEq(relay.entryOf(id).absenceRequests, budget);
        vm.deal(address(this), 1 ether);
        vm.recordLogs();
        stream.depositGas{value: 0.1 ether}();
        _forward();
        _warp(window + 1);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), budget);
    }

    function _indexOf(Vm.Log[] memory logs, bytes32 topic0) internal pure returns (uint256) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == topic0) return i;
        }
        revert("log not found");
    }
}
