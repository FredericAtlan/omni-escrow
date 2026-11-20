// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamTestBase} from "./utils/StreamTestBase.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState, StreamTypes} from "../src/StreamTypes.sol";

/// @title Audit fixes M1 (pro-rata retention, retention kept on stop, tacit acceptance) and M4 / M2 / M7 (open bounds)
contract StreamRetentionTest is StreamTestBase {
    event TacitlyAccepted(uint256 indexed streamId, uint64 acceptedAt);
    event StreamAccepted(uint256 indexed streamId, uint256 paidToArtisan, uint64 warrantyEndsAt);
    event RetentionHeld(uint256 indexed streamId, uint256 amount, uint64 warrantyEndsAt);
    event StreamStopped(uint256 indexed streamId, uint256 paidToArtisan, uint256 refundedToPayer);

    // ——— pro-rata withdrawable amount ———

    function test_C1_Withdrawable_IsEarnedTimesOneMinusR_RoundedDown() public {
        // R = 3.33 % on odd amounts: rounding must favour the retention.
        uint16 r = 333;
        uint256 id = _open(0, 7, 1_000_003, r, WARRANTY, 0);
        _warp(12_345);
        uint256 earned = 7 * 12_345;
        assertEq(stream.earnedNow(id), earned);
        uint256 expected = earned * (10_000 - r) / 10_000;
        assertEq(stream.owedNow(id), expected, "floor(E * (10000 - R) / 10000)");
        assertEq(stream.retainedNow(id), earned - expected);
        vm.prank(artisan);
        assertEq(stream.withdraw(id), expected);
        assertEq(usdc.balanceOf(artisan), expected);
        // Nothing more in the same second: a larger withdrawal is impossible.
        vm.prank(artisan);
        assertEq(stream.withdraw(id), 0);
        assertEq(usdc.balanceOf(artisan), expected, "never more than the withdrawable part");
    }

    /// forge-config: default.fuzz.runs = 500
    function testFuzz_C1_WithdrawableFormula(uint256 cap, uint16 r, uint256 rate, uint32 secs) public {
        cap = bound(cap, stream.MIN_CAP(), 1_000_000e6);
        r = uint16(bound(r, 0, StreamTypes.MAX_RETENTION_BPS));
        rate = bound(rate, 1, 1e9); // ZeroRate: open refuses rate 0 when deposit < cap
        uint256 id = _open(0, rate, cap, r, WARRANTY, 0);
        _warp(bound(secs, 0, 30 days));
        uint256 e = stream.earnedNow(id);
        uint256 w = e * (10_000 - r) / 10_000;
        assertEq(stream.owedNow(id), w);
        vm.prank(artisan);
        assertEq(stream.withdraw(id), w);
        assertEq(stream.retainedNow(id), e - w);
        assertEq(usdc.balanceOf(address(stream)), cap - w);
    }

    // ——— stop keeps the earned retention for the warranty ———

    function test_C1_Stop_PayerGetsDepositedMinusEarned_RetentionHeldUntilWarranty() public {
        uint256 id = _openNoCheckIn();
        _warp(20_000);
        uint256 earned = DEPOSIT + RATE * 20_000; // 560
        uint256 retained = earned - _net(earned); // 28
        uint64 endsAt = _now() + WARRANTY;
        vm.expectEmit(true, false, false, true, address(stream));
        emit RetentionHeld(id, retained, endsAt);
        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamStopped(id, _net(earned) - _net(DEPOSIT), CAP - earned);
        _asPayer();
        stream.stop(id);
        assertEq(usdc.balanceOf(payer), FUNDS - earned, "payer receives exactly deposited - E");
        assertEq(usdc.balanceOf(address(stream)), retained, "earned retention stays in the contract");
        assertEq(stream.warrantyEndsAt(id), endsAt, "warranty counted from stop");
        assertEq(stream.retentionClaimableAt(id), endsAt + stream.retentionDelayOf(id));

        // Before the warranty end: neither the relay nor the artisan can take it.
        _warp(WARRANTY - 1);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.WarrantyNotElapsed.selector, endsAt));
        stream.settleRetention(reactiveContract, id);
        uint64 claimAt = endsAt + stream.retentionDelayOf(id);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackNotElapsed.selector, claimAt));
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), _net(earned));

        // After the warranty: the artisan's fallback claim pays exactly the retention, once.
        vm.warp(endsAt + stream.retentionDelayOf(id));
        vm.prank(artisan);
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), earned);
        assertEq(usdc.balanceOf(payer) + usdc.balanceOf(artisan), FUNDS, "no wei lost");
        assertEq(_state(id), uint8(StreamState.Settled));
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.Settled)));
        stream.settleRetention(reactiveContract, id);
    }

    // ——— open bounds ———

    function test_C2_Open_WarrantyBound() public {
        uint64 maxW = stream.MAX_WARRANTY();
        assertEq(maxW, 730 days);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.WarrantyTooLong.selector, maxW + 1, maxW));
        stream.open(artisan, 0, RATE, CAP, RET_BPS, maxW + 1, 0);
        uint256 id = _open(0, RATE, CAP, RET_BPS, maxW, 0);
        assertEq(_s(id).warranty, maxW, "exact bound accepted");
    }

    function test_C2_Open_CapBound() public {
        uint256 minCap = stream.MIN_CAP();
        assertEq(minCap, 10_000);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.CapTooSmall.selector, minCap - 1, minCap));
        stream.open(artisan, 0, RATE, minCap - 1, RET_BPS, WARRANTY, 0);
        vm.prank(payer);
        vm.expectRevert(IStreamEscrow.InvalidAmount.selector);
        stream.open(artisan, 0, RATE, 0, RET_BPS, WARRANTY, 0);
        uint256 id = _open(0, RATE, minCap, RET_BPS, WARRANTY, 0);
        assertEq(_s(id).cap, minCap, "exact bound accepted");
    }

    function test_C2_Open_CheckInWindowBound() public {
        uint64 minW = stream.MIN_CHECKIN_WINDOW();
        assertEq(minW, 60);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.CheckInWindowTooShort.selector, minW - 1, minW));
        stream.open(artisan, 0, RATE, CAP, RET_BPS, WARRANTY, minW - 1);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.CheckInWindowTooShort.selector, uint64(1), minW));
        stream.open(artisan, 0, RATE, CAP, RET_BPS, WARRANTY, 1);
        uint256 a = _open(0, RATE, CAP, RET_BPS, WARRANTY, 0);
        assertEq(_s(a).checkInWindow, 0, "0 still disables check-in");
        uint256 b = _open(0, RATE, CAP, RET_BPS, WARRANTY, minW);
        assertEq(_s(b).checkInWindow, minW, "exact bound accepted");
    }

    // ——— tacit acceptance ———

    function _toCapReached() internal returns (uint256 id, uint64 reachedAt) {
        id = _openNoCheckIn();
        reachedAt = _now() + uint64(FULL_SECONDS);
        _warp(FULL_SECONDS + 3 hours);
        assertEq(_state(id), uint8(StreamState.CapReached));
        assertEq(stream.tacitAcceptanceAt(id), reachedAt + stream.TACIT_ACCEPTANCE_DELAY());
    }

    function test_C4_TacitAcceptance_NotReadyBeforeDelay() public {
        (uint256 id, uint64 reachedAt) = _toCapReached();
        uint64 readyAt = reachedAt + stream.TACIT_ACCEPTANCE_DELAY();
        assertEq(stream.TACIT_ACCEPTANCE_DELAY(), 7 days);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.TacitAcceptanceNotReady.selector, readyAt));
        stream.completeByTacitAcceptance(id);
        vm.warp(readyAt - 1);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.TacitAcceptanceNotReady.selector, readyAt));
        stream.completeByTacitAcceptance(id);
        // Once written (any write, here a withdraw), the stored time is when the cap was reached, not the write time.
        _withdraw(id);
        assertEq(_s(id).capReachedAt, reachedAt, "time the cap was reached, not the time it was written");
        assertEq(stream.tacitAcceptanceAt(id), readyAt);
    }

    function test_C4_TacitAcceptance_OnlyArtisan_OnlyCapReached() public {
        (uint256 id, uint64 reachedAt) = _toCapReached();
        vm.warp(reachedAt + stream.TACIT_ACCEPTANCE_DELAY());
        vm.prank(payer);
        vm.expectRevert(IStreamEscrow.NotArtisan.selector);
        stream.completeByTacitAcceptance(id);
        vm.prank(stranger);
        vm.expectRevert(IStreamEscrow.NotArtisan.selector);
        stream.completeByTacitAcceptance(id);
        // Outside CapReached: an active stream is refused.
        uint256 active = _open(0, 1, CAP, RET_BPS, WARRANTY, 0);
        _warp(10 days);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, active, uint8(StreamState.Active)));
        stream.completeByTacitAcceptance(active);
        assertEq(stream.tacitAcceptanceAt(active), 0);
    }

    function test_C4_TacitAcceptance_AfterDelay_CompletesAndStartsWarranty() public {
        (uint256 id, uint64 reachedAt) = _toCapReached();
        vm.warp(reachedAt + stream.TACIT_ACCEPTANCE_DELAY());
        uint64 endsAt = _now() + WARRANTY;
        vm.expectEmit(true, false, false, true, address(stream));
        emit TacitlyAccepted(id, _now());
        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamAccepted(id, CAP - RETENTION - _net(DEPOSIT), endsAt);
        vm.prank(artisan);
        stream.completeByTacitAcceptance(id);
        assertEq(_state(id), uint8(StreamState.Completed));
        assertEq(_s(id).completedAt, _now());
        assertEq(stream.warrantyEndsAt(id), endsAt);
        assertEq(usdc.balanceOf(artisan), CAP - RETENTION);
        assertEq(usdc.balanceOf(address(stream)), RETENTION);
        // Second call: no longer CapReached.
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.Completed)));
        stream.completeByTacitAcceptance(id);
        _warp(WARRANTY);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), CAP);
    }

    function test_C4_AcceptAndStop_StillPossibleBeforeDelay() public {
        (uint256 id,) = _toCapReached();
        uint256 snap = vm.snapshotState();
        _asPayer();
        stream.accept(id);
        assertEq(_state(id), uint8(StreamState.Completed));
        vm.revertToState(snap);
        _asPayer();
        stream.stop(id);
        assertEq(_state(id), uint8(StreamState.Stopped));
        assertEq(usdc.balanceOf(address(stream)), RETENTION, "retention held after a stop at the cap");
    }

    function test_C4_Extend_ResetsCapReachedAt() public {
        (uint256 id,) = _toCapReached();
        _asPayer();
        stream.extend(id, 1_000e6);
        assertEq(_s(id).capReachedAt, 0);
        assertEq(stream.tacitAcceptanceAt(id), 0);
    }
}
