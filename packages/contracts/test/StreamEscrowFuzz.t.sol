// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamTestBase} from "./utils/StreamTestBase.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState, StreamTypes} from "../src/StreamTypes.sol";

/// @notice Fuzz on rate, durations, pauses, deposit, cap and retention: bounded, monotone and exact to the wei.
contract StreamEscrowFuzzTest is StreamTestBase {
    struct P {
        uint256 deposit;
        uint256 rate;
        uint256 cap;
        uint16 bps;
        uint256 ret;
        uint256 limit;
    }

    /// @dev Smallest cap accepted by open (StreamEscrow.MIN_CAP, anti-spam M7).
    uint256 internal constant MIN_CAP_ = 10_000;

    function _params(uint256 deposit, uint256 rate, uint256 cap, uint16 bps) internal pure returns (P memory p) {
        // Up to 1,000,000 test USDC per stream (payer funds: FUNDS = 10,000,000).
        p.cap = bound(cap, MIN_CAP_, 1_000_000e6);
        p.bps = uint16(bound(bps, 0, 2_000));
        p.ret = StreamTypes.retentionOf(p.cap, p.bps);
        p.limit = p.cap - p.ret;
        p.deposit = bound(deposit, 0, p.cap);
        p.rate = bound(rate, 1, 1e9); // ZeroRate: open refuses rate 0 when deposit < cap
    }

    /// @dev Earned after `secs` active seconds: min(deposit + rate * secs, cap) (M1: the whole cap can be earned).
    function _earned(P memory p, uint256 secs) internal pure returns (uint256) {
        uint256 raw = p.deposit + p.rate * secs;
        return raw < p.cap ? raw : p.cap;
    }

    /// @dev Cumulative withdrawable after `secs`: floor(earned * (10000 - bps) / 10000).
    function _expected(P memory p, uint256 secs) internal pure returns (uint256) {
        return StreamTypes.withdrawableOf(_earned(p, secs), p.bps);
    }

    /// @dev Like _params, but the stream always has room to flow (deposit < cap), so a pause is always possible right
    ///      after opening.
    function _roomyParams(uint256 deposit, uint256 rate, uint256 cap, uint16 bps) internal pure returns (P memory p) {
        p.cap = bound(cap, MIN_CAP_, 1_000_000e6);
        p.bps = uint16(bound(bps, 0, 2_000));
        p.ret = StreamTypes.retentionOf(p.cap, p.bps);
        p.limit = p.cap - p.ret;
        p.deposit = bound(deposit, 0, p.cap - 1);
        p.rate = bound(rate, 1, 1e9); // ZeroRate: open refuses rate 0 when deposit < cap
    }

    /// @dev Last active second strictly before the cap is reached (bounded at `maxSecs`).
    function _lastSecondBeforeCap(P memory p, uint256 maxSecs) internal pure returns (uint256) {
        if (p.rate == 0) return maxSecs;
        uint256 room = p.cap - p.deposit;
        uint256 need = room / p.rate + (room % p.rate == 0 ? 0 : 1);
        return need - 1 < maxSecs ? need - 1 : maxSecs;
    }

    /// @notice Stream, payer pause (ALWAYS exercised: t1 is bounded before the cap), resume, stream again, withdraw,
    ///         then stop or settle: paused seconds never paid, exact amounts, no loss.
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_StreamPauseResumeStop_ExactAndConserved(
        uint256 deposit,
        uint256 rate,
        uint256 cap,
        uint16 bps,
        uint32 d1,
        uint32 pauseLen,
        uint32 d2
    ) public {
        P memory p = _roomyParams(deposit, rate, cap, bps);
        uint256 t1 = bound(d1, 0, _lastSecondBeforeCap(p, 60 days));
        uint256 tp = bound(pauseLen, 1, 60 days);
        uint256 t2 = bound(d2, 0, 60 days);
        uint256 id = _open(p.deposit, p.rate, p.cap, p.bps, WARRANTY, 0);
        assertEq(usdc.balanceOf(artisan), StreamTypes.withdrawableOf(p.deposit, p.bps));
        assertEq(_s(id).retention, p.ret);

        _warp(t1);
        uint256 o1 = stream.owedNow(id);
        assertEq(o1, _expected(p, t1));
        assertEq(stream.earnedNow(id), StreamTypes.owed(p.deposit, p.rate, t1, p.cap, 0));
        assertEq(stream.retainedNow(id), stream.earnedNow(id) - o1, "earned == withdrawable + retained");
        assertLt(stream.earnedNow(id), p.cap, "still below the cap before the pause");
        assertEq(_state(id), uint8(StreamState.Active));

        // The pause always happens.
        _asPayer();
        stream.pause(id);
        assertEq(_s(id).state, uint8(StreamState.Paused), "pause really applied");
        assertEq(_state(id), uint8(StreamState.Paused));
        _warp(tp);
        assertEq(stream.owedNow(id), o1, "paused time not paid");
        _asPayer();
        stream.resume(id);
        assertEq(stream.owedNow(id), o1, "resume pays nothing for the pause");

        _warp(t2);
        uint256 o2 = stream.owedNow(id);
        assertGe(o2, o1, "monotone");
        assertEq(o2, _expected(p, t1 + t2));
        assertLe(o2, p.limit);

        assertEq(_withdraw(id), o2 - StreamTypes.withdrawableOf(p.deposit, p.bps));
        assertEq(usdc.balanceOf(artisan), o2);
        assertEq(_held(id), p.cap - o2);
        assertEq(usdc.balanceOf(address(stream)), p.cap - o2);

        if (_state(id) == uint8(StreamState.CapReached)) {
            _asPayer();
            stream.accept(id);
            _warp(WARRANTY);
            _settleOrAlreadySettled(id, p.ret);
            assertEq(usdc.balanceOf(artisan), p.cap);
            assertEq(usdc.balanceOf(payer), FUNDS - p.cap);
        } else {
            uint256 e2 = _earned(p, t1 + t2);
            _asPayer();
            stream.stop(id);
            assertEq(usdc.balanceOf(artisan), o2);
            assertEq(usdc.balanceOf(payer), FUNDS - e2, "cap - earned back to the payer");
            assertEq(usdc.balanceOf(address(stream)), e2 - o2, "earned retention held");
            if (stream.warrantyEndsAt(id) != 0) {
                vm.warp(stream.warrantyEndsAt(id));
                _relaySettle(id);
            }
            assertEq(usdc.balanceOf(artisan), e2, "artisan ends with exactly what was earned");
        }
        assertEq(usdc.balanceOf(address(stream)), 0);
        assertEq(usdc.balanceOf(artisan) + usdc.balanceOf(payer), FUNDS, "no wei lost");
    }

    /// @notice Check-in window: seconds past lastCheckIn + window are never paid, whatever the relay does.
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_AbsenceNeverPaysPastDue(
        uint256 deposit,
        uint256 rate,
        uint256 cap,
        uint16 bps,
        uint64 window,
        uint32 d1,
        uint32 gap,
        uint32 d2,
        bool relayPauses
    ) public {
        P memory p = _params(deposit, rate, cap, bps);
        uint64 w = uint64(bound(window, stream.MIN_CHECKIN_WINDOW(), 7 days));
        uint256 t1 = bound(d1, 0, 30 days);
        uint256 id = _open(p.deposit, p.rate, p.cap, p.bps, WARRANTY, w);
        _warp(t1);
        uint256 paidSecs = t1 < w ? t1 : w;
        assertEq(stream.owedNow(id), _expected(p, paidSecs));
        if (_state(id) != uint8(StreamState.Active)) return;

        if (t1 > w) {
            if (relayPauses) {
                _relayPause(id);
                assertEq(_s(id).pauseReason, 2);
            }
            _warp(bound(gap, 0, 10 days));
            assertEq(stream.owedNow(id), _expected(p, paidSecs), "absence time not paid");
            vm.prank(artisan);
            stream.checkIn(id);
            uint256 t2 = bound(d2, 0, w);
            _warp(t2);
            assertEq(stream.owedNow(id), _expected(p, paidSecs + t2));
        } else if (t1 > 0) {
            uint64 due = _s(id).lastCheckInAt + w;
            vm.prank(address(proxy));
            vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.CheckInNotOverdue.selector, due));
            stream.pauseForAbsence(reactiveContract, id);
        }
    }

    /// @notice Early acceptance at any time, then settlement: artisan ends with exactly the cap.
    /// forge-config: default.fuzz.runs = 1000
    /// @dev L8: a zero retention is settled by accept() itself (nothing held, no settleRetention callback needed).
    function _settleOrAlreadySettled(uint256 id, uint256 ret) internal {
        if (ret != 0) {
            _relaySettle(id);
        } else {
            assertEq(stream.streamOf(id).state, uint8(StreamState.Settled), "zero retention settled at acceptance");
            vm.prank(address(proxy));
            vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.Settled)));
            stream.settleRetention(reactiveContract, id);
        }
    }

    function testFuzz_AcceptThenSettle_Exact(
        uint256 deposit,
        uint256 rate,
        uint256 cap,
        uint16 bps,
        uint32 d1,
        uint64 warranty,
        bool withdrawFirst
    ) public {
        P memory p = _params(deposit, rate, cap, bps);
        uint64 wr = uint64(bound(warranty, 0, 365 days));
        uint256 id = _open(p.deposit, p.rate, p.cap, p.bps, wr, 0);
        _warp(bound(d1, 0, 30 days));
        if (withdrawFirst) _withdraw(id);
        if (_state(id) != uint8(StreamState.Active)) return;
        uint256 before = usdc.balanceOf(artisan);
        _asPayer();
        stream.accept(id);
        assertEq(usdc.balanceOf(artisan), p.limit);
        assertEq(usdc.balanceOf(artisan) - before, p.limit - before);
        assertEq(usdc.balanceOf(address(stream)), p.ret);
        assertEq(stream.warrantyEndsAt(id), _now() + wr);
        _warp(wr);
        _settleOrAlreadySettled(id, p.ret);
        assertEq(usdc.balanceOf(artisan), p.cap);
        assertEq(usdc.balanceOf(address(stream)), 0);
    }

    /// @notice Extension: new cap and retention exact, payable cap never shrinks, transfer exact.
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_Extend_ExactAndPayableCapGrows(uint256 cap, uint16 bps, uint256 added, uint32 d1) public {
        P memory p = _params(0, 1, cap, bps);
        uint256 minAdd = p.rate * stream.MIN_EXTEND_SECONDS();
        uint256 add = bound(added, minAdd == 0 ? 1 : minAdd, 1_000_000e6 + minAdd);
        uint256 id = _open(0, p.rate, p.cap, p.bps, WARRANTY, 0);
        _warp(bound(d1, 0, 10));
        if (_state(id) != uint8(StreamState.Active)) return;
        uint256 owedBefore = stream.owedNow(id);
        _asPayer();
        stream.extend(id, add);
        IStreamEscrow.Stream memory s = _s(id);
        assertEq(s.cap, p.cap + add);
        assertEq(s.retention, StreamTypes.retentionOf(p.cap + add, p.bps));
        assertGe(s.cap - s.retention, p.limit);
        assertEq(stream.owedNow(id), owedBefore);
        assertEq(usdc.balanceOf(address(stream)), p.cap + add);
    }
}
