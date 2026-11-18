// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamTestBase} from "./utils/StreamTestBase.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState, PauseReason} from "../src/StreamTypes.sol";

/// @notice Stream flows: up to the cap, pause and resume, stop, early acceptance, extension, absence, retention.
contract StreamEscrowTest is StreamTestBase {
    event StreamOpened(
        uint256 indexed streamId,
        address indexed payer,
        address indexed artisan,
        uint256 cap,
        uint256 deposit,
        uint256 ratePerSecond,
        uint256 retention,
        uint64 warranty,
        uint64 checkInWindow
    );
    event CheckedIn(uint256 indexed streamId, address indexed artisan, uint64 at);
    event StreamPaused(uint256 indexed streamId, uint8 reason, uint64 at);
    event StreamResumed(uint256 indexed streamId, uint64 at);
    event Withdrawn(uint256 indexed streamId, address indexed artisan, uint256 amount);
    event StreamStopped(uint256 indexed streamId, uint256 paidToArtisan, uint256 refundedToPayer);
    event StreamAccepted(uint256 indexed streamId, uint256 paidToArtisan, uint64 warrantyEndsAt);
    event StreamExtended(uint256 indexed streamId, uint256 oldCap, uint256 newCap);
    event RetentionSettled(uint256 indexed streamId, address indexed to, uint256 amount);

    // ——— setup ———

    function test_Constructor_WiresTokenAndRelay() public view {
        assertEq(stream.token(), address(usdc));
        assertEq(stream.callbackProxy(), address(proxy));
        assertEq(stream.reactiveRvmId(), reactiveContract);
        assertEq(stream.streamCount(), 0);
    }

    function test_Open_LocksCapAndPaysDeposit() public {
        vm.expectEmit(true, true, true, true, address(stream));
        emit StreamOpened(1, payer, artisan, CAP, DEPOSIT, RATE, RETENTION, WARRANTY, WINDOW);
        // M1: the deposit is earned at once, its pro-rata retention is held (360 -> 342 paid, 18 retained).
        vm.expectEmit(true, true, false, true, address(stream));
        emit Withdrawn(1, artisan, 342e6);
        uint256 id = _openDefault();
        assertEq(id, 1);
        assertEq(stream.streamCount(), 1);
        assertEq(usdc.balanceOf(payer), FUNDS - CAP);
        assertEq(usdc.balanceOf(artisan), _net(DEPOSIT));
        assertEq(usdc.balanceOf(address(stream)), CAP - _net(DEPOSIT));
        IStreamEscrow.Stream memory s = _s(id);
        assertEq(s.payer, payer);
        assertEq(s.artisan, artisan);
        assertEq(s.retention, RETENTION);
        assertEq(s.withdrawn, _net(DEPOSIT));
        assertEq(s.startedAt, _now());
        assertEq(s.lastCheckInAt, _now());
        assertEq(s.state, _code(StreamState.Active));
        assertEq(stream.owedNow(id), _net(DEPOSIT));
        assertEq(stream.earnedNow(id), DEPOSIT);
        assertEq(stream.retainedNow(id), 18e6);
    }

    /// @notice A deposit equal to the cap opens in CapReached; the warranty waits for accept.
    function test_Open_DepositEqualToCap_IsCapReachedAtOnce() public {
        uint256 id = _open(CAP, RATE, CAP, RET_BPS, WARRANTY, 0);
        assertEq(_state(id), _code(StreamState.CapReached));
        assertEq(_s(id).capReachedAt, _now());
        assertEq(_s(id).completedAt, 0, "warranty not started");
        assertEq(stream.warrantyEndsAt(id), 0);
        assertEq(usdc.balanceOf(artisan), CAP - RETENTION);
        _asPayer();
        stream.accept(id);
        assertEq(_s(id).completedAt, _now());
        _warp(WARRANTY);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), CAP);
    }

    // ——— (1) stream up to the cap ———

    function test_Flow1_StreamsUpToCap() public {
        uint256 id = _openNoCheckIn();
        uint64 start = _now();
        assertEq(usdc.balanceOf(artisan), _net(DEPOSIT));

        _warp(1_000);
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * 1_000));
        assertEq(_withdraw(id), _net(DEPOSIT + RATE * 1_000) - _net(DEPOSIT));
        _warp(500);
        assertEq(_withdraw(id), _net(DEPOSIT + RATE * 1_500) - _net(DEPOSIT + RATE * 1_000));
        assertEq(usdc.balanceOf(artisan), _net(DEPOSIT + RATE * 1_500));
        assertEq(_withdraw(id), 0, "nothing new in the same second");

        // Beyond the cap: owed stays at cap - retention, the derived state is CapReached (not a reception).
        _warp(400_000);
        assertEq(stream.owedNow(id), CAP - RETENTION);
        assertEq(_state(id), _code(StreamState.CapReached));
        assertEq(_s(id).state, _code(StreamState.Active), "stored state lags until the next write");
        assertEq(stream.warrantyEndsAt(id), 0, "the warranty does not start on the cap");
        assertTrue(start + FULL_SECONDS > 0);

        assertEq(_withdraw(id), CAP - RETENTION - _net(DEPOSIT + RATE * 1_500));
        assertEq(usdc.balanceOf(artisan), CAP - RETENTION);
        assertEq(usdc.balanceOf(address(stream)), RETENTION);
        IStreamEscrow.Stream memory s = _s(id);
        assertEq(s.state, _code(StreamState.CapReached));
        assertEq(s.completedAt, 0);

        _warp(10 days);
        assertEq(stream.owedNow(id), CAP - RETENTION);
        assertEq(_withdraw(id), 0);
        // Only the payer's acceptance completes the stream and starts the warranty.
        _asPayer();
        stream.accept(id);
        assertEq(stream.warrantyEndsAt(id), _now() + WARRANTY);
    }

    // ——— (2) pause and resume ———

    function test_Flow2_PauseResume_PausedSecondsNotPaid() public {
        uint256 id = _openNoCheckIn();
        _warp(100);
        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamPaused(id, _reason(PauseReason.ByPayer), _now());
        _asPayer();
        stream.pause(id);
        assertEq(_state(id), _code(StreamState.Paused));
        assertEq(_s(id).pauseReason, _reason(PauseReason.ByPayer));
        uint256 atPause = stream.owedNow(id);
        assertEq(atPause, _net(DEPOSIT + RATE * 100));

        _warp(5_000);
        assertEq(stream.owedNow(id), atPause, "paused seconds do not count");
        assertEq(_withdraw(id), _net(DEPOSIT + RATE * 100) - _net(DEPOSIT));

        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamResumed(id, _now());
        _asPayer();
        stream.resume(id);
        assertEq(_state(id), _code(StreamState.Active));
        assertEq(_s(id).pauseReason, _reason(PauseReason.None));

        _warp(200);
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * 300));
    }

    function test_Flow2_OnlyPayerPausesAndResumes() public {
        uint256 id = _openNoCheckIn();
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.pause(id);
        _asPayer();
        stream.pause(id);
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.resume(id);
        vm.prank(stranger);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.resume(id);
        // Double pause / resume of an active stream are refused by the transition table.
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Paused)));
        stream.pause(id);
        _asPayer();
        stream.resume(id);
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Active)));
        stream.resume(id);
    }

    // ——— (3) stop midway ———

    function test_Flow3_StopMidway_ExactSplit() public {
        uint256 id = _openNoCheckIn();
        _warp(36_000);
        assertEq(_withdraw(id), 342e6);
        _warp(18_000);
        uint256 owed = stream.owedNow(id);
        assertEq(owed, 855e6, "95 % of the 900 earned");

        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamStopped(id, owed - 684e6, CAP - 900e6);
        _asPayer();
        stream.stop(id);

        assertEq(usdc.balanceOf(artisan), 855e6);
        assertEq(usdc.balanceOf(payer), FUNDS - 900e6, "payer gets back only cap - earned");
        assertEq(usdc.balanceOf(address(stream)), 45e6, "earned retention held for the warranty");
        assertEq(_held(id), 45e6);
        assertEq(_state(id), _code(StreamState.Stopped));
        IStreamEscrow.Stream memory s = _s(id);
        assertEq(s.withdrawn, 855e6);
        assertEq(s.refunded, CAP - 900e6);

        _warp(1 days);
        assertEq(stream.owedNow(id), 855e6, "frozen after stop");
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Stopped)));
        stream.withdraw(id);
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Stopped)));
        stream.stop(id);
    }

    function test_Flow3_StopWhilePaused() public {
        uint256 id = _openNoCheckIn();
        _warp(1_000);
        _asPayer();
        stream.pause(id);
        _warp(9_000);
        _asPayer();
        stream.stop(id);
        assertEq(usdc.balanceOf(artisan), _net(DEPOSIT + RATE * 1_000));
        assertEq(usdc.balanceOf(payer), FUNDS - DEPOSIT - RATE * 1_000);
    }

    /// @notice The cap reached by time is not a reception: stop stays possible before accept. M1: the whole cap is
    ///         earned, so the payer gets nothing back and the retention stays held for the warranty.
    ///         After accept, stop is refused.
    function test_Flow3_StopAfterCapReached_RetentionHeld() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS);
        _asPayer();
        stream.stop(id);
        assertEq(usdc.balanceOf(artisan), CAP - RETENTION);
        assertEq(usdc.balanceOf(payer), FUNDS - CAP);
        assertEq(usdc.balanceOf(address(stream)), RETENTION);
        uint256 id2 = _openNoCheckIn();
        _asPayer();
        stream.accept(id2);
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id2, _code(StreamState.Completed)));
        stream.stop(id2);
    }

    // ——— (4) early acceptance ———

    function test_Flow4_AcceptEarly_PaysAllButRetention() public {
        uint256 id = _openDefault();
        _warp(36_000);
        assertEq(_withdraw(id), 342e6);
        uint64 endsAt = _now() + WARRANTY;

        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamAccepted(id, 3_420e6 - 684e6, endsAt);
        _asPayer();
        stream.accept(id);

        assertEq(usdc.balanceOf(artisan), 3_420e6);
        assertEq(usdc.balanceOf(address(stream)), RETENTION);
        IStreamEscrow.Stream memory s = _s(id);
        assertEq(s.state, _code(StreamState.Completed));
        assertEq(s.completedAt, _now());
        assertEq(stream.warrantyEndsAt(id), endsAt);
        assertEq(stream.owedNow(id), CAP - RETENTION);
        assertEq(_withdraw(id), 0);

        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Completed)));
        stream.accept(id);
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Completed)));
        stream.stop(id);
    }

    function test_Flow4_AcceptWhilePaused() public {
        uint256 id = _openNoCheckIn();
        _asPayer();
        stream.pause(id);
        _asPayer();
        stream.accept(id);
        assertEq(usdc.balanceOf(artisan), CAP - RETENTION);
    }

    // ——— (5) extension ———

    function test_Flow5_Extend_RaisesCapAndKeepsStreaming() public {
        uint256 id = _openNoCheckIn();
        _warp(100_000);
        assertEq(stream.owedNow(id), _net(1_360e6));

        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamExtended(id, CAP, CAP + 1_800e6);
        _asPayer();
        stream.extend(id, 1_800e6);

        IStreamEscrow.Stream memory s = _s(id);
        assertEq(s.cap, 5_400e6);
        assertEq(s.retention, 270e6, "retention recomputed on the new cap");
        assertEq(usdc.balanceOf(address(stream)), 5_400e6 - _net(DEPOSIT));
        assertEq(usdc.balanceOf(payer), FUNDS - 5_400e6);

        // Beyond the former limit (3,420) the stream keeps flowing.
        _warp(300_000);
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * 400_000));
        assertGt(stream.owedNow(id), 3_420e6);
        assertEq(_state(id), _code(StreamState.Active));

        _warp(1_000_000);
        assertEq(stream.owedNow(id), 5_400e6 - 270e6);
        assertEq(_state(id), _code(StreamState.CapReached));
        // An accepted (completed) stream can no longer be extended.
        _asPayer();
        stream.accept(id);
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Completed)));
        stream.extend(id, 1e6);
    }

    function test_Flow5_Extend_ZeroRefused() public {
        uint256 id = _openNoCheckIn();
        _asPayer();
        vm.expectRevert(IStreamEscrow.InvalidAmount.selector);
        stream.extend(id, 0);
    }

    // ——— (6) absence ———

    function test_Flow6_Absence_RelayPausesThenCheckInResumes() public {
        uint256 id = _openDefault();
        uint64 due = _now() + WINDOW;

        _warp(WINDOW);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.CheckInNotOverdue.selector, due));
        stream.pauseForAbsence(reactiveContract, id);

        _warp(6 hours);
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * WINDOW), "seconds past the check-in due time are not paid");

        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamPaused(id, _reason(PauseReason.ForAbsence), _now());
        _relayPause(id);
        assertEq(_state(id), _code(StreamState.Paused));
        assertEq(_s(id).pauseReason, _reason(PauseReason.ForAbsence));

        _warp(2 hours);
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * WINDOW));

        vm.expectEmit(true, true, false, true, address(stream));
        emit CheckedIn(id, artisan, _now());
        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamResumed(id, _now());
        vm.prank(artisan);
        stream.checkIn(id);
        assertEq(_state(id), _code(StreamState.Active));
        assertEq(_s(id).lastCheckInAt, _now());

        _warp(100);
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * (WINDOW + 100)));
    }

    function test_Flow6_CheckInBeforeDue_KeepsStreaming() public {
        uint256 id = _openDefault();
        _warp(WINDOW - 1);
        vm.prank(artisan);
        stream.checkIn(id);
        _warp(WINDOW);
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * (2 * WINDOW - 1)));
        vm.prank(address(proxy));
        vm.expectRevert();
        stream.pauseForAbsence(reactiveContract, id);
    }

    function test_Flow6_LateCheckInWithoutRelay_UnpaidGap() public {
        uint256 id = _openDefault();
        _warp(WINDOW + 5 hours);
        vm.prank(artisan);
        stream.checkIn(id);
        _warp(1 hours);
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * (WINDOW + 1 hours)));
    }

    /// @notice B10: checkIn is refused while the payer paused the stream (and does not lift the pause).
    function test_Flow6_CheckInDoesNotLiftPayerPause() public {
        uint256 id = _openDefault();
        _asPayer();
        stream.pause(id);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.PausedByPayer.selector, id));
        stream.checkIn(id);
        assertEq(_state(id), _code(StreamState.Paused));
        assertEq(_s(id).pauseReason, _reason(PauseReason.ByPayer));
    }

    function test_Flow6_PayerResumeLiftsAbsenceAndRestartsWindow() public {
        uint256 id = _openDefault();
        _warp(WINDOW + 1);
        _relayPause(id);
        _warp(1 hours);
        _asPayer();
        stream.resume(id);
        assertEq(_s(id).lastCheckInAt, _now());
        _warp(100);
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * (WINDOW + 100)));
    }

    /// @notice Check-in disabled (checkInWindow = 0) on a stream still Active and far from its cap: there is no due
    ///         time, the relay is refused with CheckInNotOverdue(0) (0 = "no due time", documented in STREAM-SPEC).
    function test_Flow6_CheckInDisabled_RelayRefused() public {
        uint256 id = _open(0, 1, CAP, 0, 0, 0);
        _warp(30 days);
        assertEq(_state(id), _code(StreamState.Active), "still active: only the disabled check-in is tested");
        assertEq(stream.owedNow(id), 30 days, "time keeps flowing without check-in");
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.CheckInNotOverdue.selector, uint64(0)));
        stream.pauseForAbsence(reactiveContract, id);
        assertEq(_state(id), _code(StreamState.Active));
    }

    /// @notice Check-in enabled and overdue, but the stream is already Completed (accepted): refused by state.
    function test_Flow6_CompletedStream_RelayRefused() public {
        uint256 id = _openDefault();
        _warp(1 hours);
        _asPayer();
        stream.accept(id);
        _warp(WINDOW + 1);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Completed)));
        stream.pauseForAbsence(reactiveContract, id);
    }

    function test_Flow6_RelayThroughProxyDeliver() public {
        uint256 id = _openDefault();
        _warp(WINDOW + 1);
        proxy.deliver(address(stream), abi.encodeCall(stream.pauseForAbsence, (reactiveContract, id)));
        assertEq(_state(id), _code(StreamState.Paused));
    }

    // ——— (7) retention ———

    function test_Flow7_RetentionSettledAfterWarranty() public {
        uint256 id = _openDefault();
        _warp(1 hours);
        _asPayer();
        stream.accept(id);
        uint64 endsAt = _now() + WARRANTY;

        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.WarrantyNotElapsed.selector, endsAt));
        stream.settleRetention(reactiveContract, id);
        _warp(WARRANTY - 1);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.WarrantyNotElapsed.selector, endsAt));
        stream.settleRetention(reactiveContract, id);

        _warp(1);
        vm.expectEmit(true, true, false, true, address(stream));
        emit RetentionSettled(id, artisan, RETENTION);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), CAP);
        assertEq(usdc.balanceOf(address(stream)), 0);
        assertEq(_state(id), _code(StreamState.Settled));
        assertEq(stream.owedNow(id), CAP);

        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Settled)));
        stream.settleRetention(reactiveContract, id);
    }

    /// @notice B10: the cap reached by time does not start the warranty: the relay cannot settle a CapReached
    ///         stream, however long it waits. After accept, settlement pays the retention.
    function test_Flow7_CapReached_SettleRefusedUntilAccept() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS + WARRANTY + 1);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.CapReached)));
        stream.settleRetention(reactiveContract, id);
        // Nothing withdrawn since the deposit: accept pays the leftover (cap - retention - deposit).
        uint256 leftover = CAP - RETENTION - DEPOSIT;
        _asPayer();
        stream.accept(id);
        assertEq(usdc.balanceOf(artisan), DEPOSIT + leftover);
        uint64 endsAt = _now() + WARRANTY;
        _warp(WARRANTY - 1);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.WarrantyNotElapsed.selector, endsAt));
        stream.settleRetention(reactiveContract, id);
        _warp(1);
        vm.expectEmit(true, true, false, true, address(stream));
        emit RetentionSettled(id, artisan, RETENTION);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), CAP);
        assertEq(usdc.balanceOf(address(stream)), 0);
    }

    /// @notice Retention isolated: the artisan withdraws everything streamed first, settlement then pays exactly the
    ///         retention and nothing else.
    function test_Flow7_WithdrawThenSettle_PaysExactlyTheRetention() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS);
        assertEq(_withdraw(id), CAP - RETENTION - _net(DEPOSIT));
        assertEq(usdc.balanceOf(artisan), CAP - RETENTION);
        assertEq(usdc.balanceOf(address(stream)), RETENTION, "only the retention remains");
        _asPayer();
        stream.accept(id);
        _warp(WARRANTY);
        vm.expectEmit(true, true, false, true, address(stream));
        emit RetentionSettled(id, artisan, RETENTION);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), CAP);
        assertEq(usdc.balanceOf(address(stream)), 0);
    }

    /// @notice M1: stop keeps the earned retention; it is settled to the artisan after the warranty counted from stop.
    function test_Flow7_StoppedStream_RetentionHeld_SettledAfterWarranty() public {
        uint256 id = _openDefault();
        _warp(10 hours);
        _asPayer();
        stream.stop(id);
        assertEq(usdc.balanceOf(payer), FUNDS - 720e6, "only the unearned part back to the payer");
        assertEq(usdc.balanceOf(artisan), 684e6);
        assertEq(usdc.balanceOf(address(stream)), 36e6);
        uint64 endsAt = _now() + WARRANTY;
        assertEq(stream.warrantyEndsAt(id), endsAt);
        _warp(WARRANTY - 1);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.WarrantyNotElapsed.selector, endsAt));
        stream.settleRetention(reactiveContract, id);
        _warp(1);
        vm.expectEmit(true, true, false, true, address(stream));
        emit RetentionSettled(id, artisan, 36e6);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), 720e6);
        assertEq(usdc.balanceOf(address(stream)), 0);
        assertEq(_state(id), _code(StreamState.Settled));
    }

    /// @notice Stopped with nothing retained (retention 0): no warranty, settlement refused, nothing held.
    function test_Flow7_StoppedWithoutRetention_SettleRefused() public {
        uint256 id = _open(DEPOSIT, RATE, CAP, 0, WARRANTY, 0);
        _warp(10 hours);
        _asPayer();
        stream.stop(id);
        assertEq(usdc.balanceOf(address(stream)), 0);
        assertEq(stream.warrantyEndsAt(id), 0);
        _warp(WARRANTY + 1);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Stopped)));
        stream.settleRetention(reactiveContract, id);
    }

    function test_Flow7_SettleBeforeCompletion_Refused() public {
        uint256 id = _openDefault();
        _warp(1 hours);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Active)));
        stream.settleRetention(reactiveContract, id);
    }

    // ——— worked example of docs/STREAM-SPEC.md (P4) ———

    function test_P4Example_NumbersFromSpec() public {
        uint256 id = _openDefault();
        assertEq(usdc.balanceOf(artisan), 342e6);
        _warp(10 hours);
        assertEq(stream.earnedNow(id), 720e6);
        assertEq(stream.owedNow(id), 684e6);
        assertEq(_withdraw(id), 342e6);
        _asPayer();
        stream.pause(id);
        _warp(2 hours);
        assertEq(stream.owedNow(id), 684e6);
        _asPayer();
        stream.resume(id);
        _warp(5 hours);
        assertEq(stream.earnedNow(id), 900e6);
        assertEq(stream.owedNow(id), 855e6);
        _warp(25 hours);
        assertEq(stream.earnedNow(id), 1_584e6, "earned up to resume + 24 h only");
        assertEq(stream.owedNow(id), 1_504_800_000);
        _relayPause(id);
        _warp(2 hours);
        vm.prank(artisan);
        stream.checkIn(id);
        assertEq(stream.owedNow(id), 1_504_800_000);
        assertEq(stream.retainedNow(id), 79_200_000);

        uint256 snap = vm.snapshotState();
        // Outcome A: stop right after the check-in; the earned retention is held for the warranty.
        _asPayer();
        stream.stop(id);
        assertEq(usdc.balanceOf(artisan), 1_504_800_000);
        assertEq(usdc.balanceOf(payer), FUNDS - CAP + 2_016e6);
        assertEq(usdc.balanceOf(address(stream)), 79_200_000);
        _warp(WARRANTY);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), 1_584e6);
        vm.revertToState(snap);

        // Outcome B: acceptance, then retention after the warranty.
        _asPayer();
        stream.accept(id);
        assertEq(usdc.balanceOf(artisan), 3_420e6);
        _warp(WARRANTY);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), 3_600e6);
    }
}
