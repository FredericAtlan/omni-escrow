// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamTestBase} from "./utils/StreamTestBase.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState, PauseReason} from "../src/StreamTypes.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";

/// @title B10 security fixes of StreamEscrow (review of 17/11)
/// @notice 1) cap reached != reception (CapReached); 2) artisan recourse on the retention (claimRetention);
///         3) amendment after the cap (extend in CapReached); 4) checkIn refused during a payer pause.
///         Every path checks conservation with REAL balances: payer + artisan + contract == initial funds.
contract StreamSecurityFixesTest is StreamTestBase {
    event RetentionClaimed(uint256 indexed streamId, address indexed artisan, uint256 amount);
    event RetentionSettled(uint256 indexed streamId, address indexed to, uint256 amount);
    event StreamResumed(uint256 indexed streamId, uint64 at);

    uint256 internal constant LIMIT = CAP - RETENTION;

    /// @dev Conservation on real balances: nothing created, nothing lost; the contract holds exactly held(id).
    function _conserved(uint256 id) internal view {
        assertEq(
            usdc.balanceOf(payer) + usdc.balanceOf(artisan) + usdc.balanceOf(address(stream)),
            FUNDS,
            "payer + artisan + contract == initial funds"
        );
        IStreamEscrow.Stream memory s = _s(id);
        assertEq(s.cap, FUNDS - usdc.balanceOf(payer) + s.refunded, "locked == sent by the payer");
        assertEq(usdc.balanceOf(artisan), s.withdrawn, "paid to the artisan (real balance)");
        assertEq(usdc.balanceOf(address(stream)), s.cap - s.withdrawn - s.refunded, "held (real balance)");
    }

    // ——— late check-in -> cap reached by time -> CapReached -> stop gives the retention back ———

    function test_C1_LateCheckIns_CapReached_ThenStop_RetentionHeld() public {
        uint256 id = _openDefault();
        // The artisan checks in late every day: the seconds past each due time are never paid.
        for (uint256 d; d < 3; ++d) {
            _warp(WINDOW + 2 hours);
            vm.prank(artisan);
            stream.checkIn(id);
        }
        assertEq(stream.owedNow(id), _net(DEPOSIT + RATE * 3 * WINDOW), "late hours unpaid");
        // Keep checking in on time until time alone reaches cap - retention.
        while (_state(id) == _code(StreamState.Active)) {
            _warp(WINDOW - 1);
            if (_state(id) != _code(StreamState.Active)) break;
            vm.prank(artisan);
            stream.checkIn(id);
        }
        assertEq(_state(id), _code(StreamState.CapReached), "time alone reached the cap");
        assertEq(stream.owedNow(id), LIMIT);
        assertEq(stream.warrantyEndsAt(id), 0, "warranty not started");

        // Nothing flows any more, even with an on-time check-in refused in CapReached.
        _warp(3 days);
        assertEq(stream.owedNow(id), LIMIT);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.CapReached)));
        stream.checkIn(id);
        // The relay cannot settle a CapReached stream.
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.CapReached)));
        stream.settleRetention(reactiveContract, id);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.CapReached)));
        stream.claimRetention(id);

        // stop (M1): the whole cap was earned; the artisan keeps cap - retention, the retention stays held for the
        // warranty counted from the stop, and the payer gets nothing back.
        _asPayer();
        stream.stop(id);
        assertEq(usdc.balanceOf(artisan), LIMIT);
        assertEq(usdc.balanceOf(payer), FUNDS - CAP);
        assertEq(usdc.balanceOf(address(stream)), RETENTION);
        assertEq(_state(id), _code(StreamState.Stopped));
        _conserved(id);
        // Before the end of the warranty the held retention is NOT payable to the artisan (relay nor fallback).
        uint64 endsAt = stream.warrantyEndsAt(id);
        assertEq(endsAt, uint64(block.timestamp) + WARRANTY, "warranty counted from the stop");
        uint64 claimAt = stream.retentionClaimableAt(id);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.WarrantyNotElapsed.selector, endsAt));
        stream.settleRetention(reactiveContract, id);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackNotElapsed.selector, claimAt));
        stream.claimRetention(id);
        _warp(WARRANTY - 1);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.WarrantyNotElapsed.selector, endsAt));
        stream.settleRetention(reactiveContract, id);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackNotElapsed.selector, claimAt));
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), LIMIT, "retention still held before the warranty end");
        assertEq(usdc.balanceOf(address(stream)), RETENTION);
        _conserved(id);
        _warp(1);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), CAP);
        assertEq(_state(id), _code(StreamState.Settled));
        _conserved(id);
    }

    function test_C1_OnlyPayerAcceptCompletes_AndStartsWarranty() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS + 10 days);
        assertEq(_state(id), _code(StreamState.CapReached));
        _withdraw(id);
        assertEq(_s(id).state, _code(StreamState.CapReached), "stored CapReached, never Completed by time");
        assertEq(_s(id).completedAt, 0);
        // Neither the artisan nor a stranger can accept.
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.accept(id);
        vm.prank(stranger);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.accept(id);
        _asPayer();
        stream.accept(id);
        assertEq(_state(id), _code(StreamState.Completed));
        assertEq(_s(id).completedAt, _now());
        uint64 endsAt = _now() + WARRANTY;
        assertEq(stream.warrantyEndsAt(id), endsAt, "warranty starts at accept, not at the cap");
        _conserved(id);
        // The warranty counts from accept: the relay cannot settle before endsAt, even though the cap was reached
        // more than 10 days earlier; it can at endsAt.
        _warp(WARRANTY - 1);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.WarrantyNotElapsed.selector, endsAt));
        stream.settleRetention(reactiveContract, id);
        _warp(1);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), CAP);
        _conserved(id);
    }

    /// @notice The fallback delay bounds and default are the ones of DAOEscrow.claimFallback (read from DAOEscrow).
    function test_C3_FallbackDelay_SameBoundsAsDAOEscrow() public {
        address predicted = vm.computeCreateAddress(address(this), uint256(vm.getNonce(address(this))) + 1);
        ProofVerifier v = new ProofVerifier(predicted);
        DAOEscrow e = new DAOEscrow(address(v), address(usdc), address(proxy), reactiveContract);
        e.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol
        assertEq(address(e), predicted, "address prediction");
        assertEq(stream.MIN_RETENTION_FALLBACK_DELAY(), e.MIN_FALLBACK_DELAY());
        assertEq(stream.MAX_RETENTION_FALLBACK_DELAY(), e.MAX_FALLBACK_DELAY());
        assertEq(stream.DEFAULT_RETENTION_FALLBACK_DELAY(), e.DEFAULT_FALLBACK_DELAY());
    }

    // ——— cap reached -> extend -> back to Active, the stream pays again ———

    function test_C2_CapReached_Extend_ResumesAndPays() public {
        uint256 id = _openDefault();
        // Keep checking in until the cap is reached.
        while (_state(id) == _code(StreamState.Active)) {
            _warp(WINDOW - 1);
            if (_state(id) != _code(StreamState.Active)) break;
            vm.prank(artisan);
            stream.checkIn(id);
        }
        assertEq(_state(id), _code(StreamState.CapReached));
        _warp(5 days); // long idle at the cap: none of it will be paid

        // A stranger or the artisan cannot extend.
        vm.prank(stranger);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.extend(id, 1_800e6);
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.extend(id, 1_800e6);

        vm.expectEmit(true, false, false, true, address(stream));
        emit StreamResumed(id, _now());
        _asPayer();
        stream.extend(id, 1_800e6);
        assertEq(_state(id), _code(StreamState.Active), "amendment: back to Active");
        IStreamEscrow.Stream memory s = _s(id);
        assertEq(s.cap, 5_400e6);
        assertEq(s.retention, 270e6);
        assertEq(s.lastCheckInAt, _now(), "check-in window restarts");
        assertEq(stream.owedNow(id), LIMIT, "idle time at the cap is not paid");

        _warp(10 hours);
        assertEq(stream.owedNow(id), _net(CAP + RATE * 10 hours), "the stream flows again");
        uint256 before = usdc.balanceOf(artisan);
        uint256 got = _withdraw(id);
        assertEq(got, _net(CAP + RATE * 10 hours) - before);
        assertEq(usdc.balanceOf(artisan), _net(CAP + RATE * 10 hours), "artisan paid beyond the former cap");
        _conserved(id);

        // Then accept and settle: the artisan ends with exactly the new cap.
        _asPayer();
        stream.accept(id);
        _warp(WARRANTY);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), 5_400e6);
        _conserved(id);
    }

    function test_C2_CheckInDuringPayerPause_Reverts() public {
        uint256 id = _openDefault();
        _warp(1 hours);
        _asPayer();
        stream.pause(id);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.PausedByPayer.selector, id));
        stream.checkIn(id);
        assertEq(_s(id).pauseReason, _reason(PauseReason.ByPayer));
        // A pause for absence is still lifted by the artisan's check-in.
        _asPayer();
        stream.resume(id);
        _warp(WINDOW + 1);
        _relayPause(id);
        vm.prank(artisan);
        stream.checkIn(id);
        assertEq(_state(id), _code(StreamState.Active));
        _conserved(id);
    }

    // ——— silent relay -> claimRetention after warranty + fallback delay; idempotent with settleRetention ———

    function test_C3_SilentRelay_ClaimRetention_RefusedBeforeThenPaysOnce() public {
        uint256 id = _openDefault();
        _warp(5 hours);
        _asPayer();
        stream.accept(id);
        uint64 delay = stream.retentionFallbackDelay();
        assertEq(delay, stream.DEFAULT_RETENTION_FALLBACK_DELAY());
        uint64 at = _now() + WARRANTY + delay;
        assertEq(stream.retentionClaimableAt(id), at);

        // Before the warranty end, and between warranty end and the fallback delay: refused.
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackNotElapsed.selector, at));
        stream.claimRetention(id);
        _warp(WARRANTY);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackNotElapsed.selector, at));
        stream.claimRetention(id);
        _warp(delay - 1);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackNotElapsed.selector, at));
        stream.claimRetention(id);
        // Only the artisan may claim.
        _warp(1);
        vm.prank(payer);
        vm.expectRevert(IStreamEscrow.NotArtisan.selector);
        stream.claimRetention(id);

        vm.expectEmit(true, true, false, true, address(stream));
        emit RetentionClaimed(id, artisan, RETENTION);
        vm.prank(artisan);
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), CAP);
        assertEq(_state(id), _code(StreamState.Settled));
        _conserved(id);

        // A late relay callback moves no funds.
        uint256 a = usdc.balanceOf(artisan);
        uint256 p = usdc.balanceOf(payer);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Settled)));
        stream.settleRetention(reactiveContract, id);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Settled)));
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), a);
        assertEq(usdc.balanceOf(payer), p);
        assertEq(usdc.balanceOf(address(stream)), 0);
    }

    function test_C3_SettleThenClaim_SecondMovesNothing() public {
        uint256 id = _openDefault();
        _asPayer();
        stream.accept(id);
        _warp(WARRANTY + stream.retentionFallbackDelay());
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), CAP);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, _code(StreamState.Settled)));
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), CAP);
        assertEq(usdc.balanceOf(address(stream)), 0);
        _conserved(id);
    }

    function test_C3_FallbackDelay_OwnerBounded() public {
        assertEq(stream.owner(), address(this));
        vm.prank(stranger);
        vm.expectRevert(IStreamEscrow.NotOwner.selector);
        stream.setRetentionFallbackDelay(2 hours);
        uint64 tooShort = stream.MIN_RETENTION_FALLBACK_DELAY() - 1;
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackDelayOutOfRange.selector, tooShort));
        stream.setRetentionFallbackDelay(tooShort);
        uint64 tooLong = stream.MAX_RETENTION_FALLBACK_DELAY() + 1;
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackDelayOutOfRange.selector, tooLong));
        stream.setRetentionFallbackDelay(tooLong);
        stream.setRetentionFallbackDelay(2 hours);
        assertEq(stream.retentionFallbackDelay(), 2 hours);
        assertEq(stream.MIN_RETENTION_FALLBACK_DELAY(), 1 minutes);
        assertEq(stream.MAX_RETENTION_FALLBACK_DELAY(), 30 days);
        assertEq(stream.DEFAULT_RETENTION_FALLBACK_DELAY(), 1 days);
    }

    // ——— conservation on every path ———

    function test_C4_Conservation_Completed() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS);
        _asPayer();
        stream.accept(id);
        _conserved(id);
        _warp(WARRANTY);
        _relaySettle(id);
        _conserved(id);
        assertEq(usdc.balanceOf(artisan), CAP);
    }

    function test_C4_Conservation_StopActive() public {
        uint256 id = _openNoCheckIn();
        _warp(50_000);
        _withdraw(id);
        _asPayer();
        stream.stop(id);
        _conserved(id);
        // Earned 360 + 500 = 860: 5 % of it (43) stays held for the warranty.
        assertEq(usdc.balanceOf(address(stream)), 43e6);
        _settleHeld(id);
    }

    function test_C4_Conservation_StopCapReached() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS + 1);
        _asPayer();
        stream.stop(id);
        _conserved(id);
        assertEq(usdc.balanceOf(payer), FUNDS - CAP, "the whole cap was earned: nothing back");
        assertEq(usdc.balanceOf(address(stream)), RETENTION);
        _settleHeld(id);
    }

    function test_C4_Conservation_Extend() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS);
        _asPayer();
        stream.extend(id, 1_000e6);
        _conserved(id);
        _warp(1 days);
        _asPayer();
        stream.stop(id);
        _conserved(id);
        _settleHeld(id);
    }

    /// @dev A stopped stream holding an earned retention: settled after the warranty, then nothing is held.
    function _settleHeld(uint256 id) internal {
        if (stream.warrantyEndsAt(id) != 0) {
            vm.warp(stream.warrantyEndsAt(id));
            _relaySettle(id);
            _conserved(id);
        }
        assertEq(usdc.balanceOf(address(stream)), 0);
    }

    function test_C4_Conservation_ClaimRetention() public {
        uint256 id = _openDefault();
        _warp(2 hours);
        _asPayer();
        stream.accept(id);
        _warp(WARRANTY + stream.retentionFallbackDelay());
        vm.prank(artisan);
        stream.claimRetention(id);
        _conserved(id);
        assertEq(usdc.balanceOf(artisan), CAP);
    }

    function test_C4_Conservation_SettleRetention() public {
        uint256 id = _openDefault();
        _warp(2 hours);
        _asPayer();
        stream.accept(id);
        _warp(WARRANTY);
        _relaySettle(id);
        _conserved(id);
        assertEq(usdc.balanceOf(address(stream)), 0);
    }

    /// forge-config: default.fuzz.runs = 500
    function testFuzz_C4_ConservationAnyPath(uint32 t1, uint256 added, uint8 path, uint32 t2) public {
        uint256 id = _openNoCheckIn();
        _warp(bound(t1, 0, 2 * FULL_SECONDS));
        uint8 p = uint8(bound(path, 0, 3));
        if (p == 0) {
            _asPayer();
            stream.stop(id);
        } else if (p == 1) {
            uint256 add = bound(added, RATE * stream.MIN_EXTEND_SECONDS(), 10_000e6);
            _asPayer();
            stream.extend(id, add);
            _warp(bound(t2, 0, FULL_SECONDS));
            _asPayer();
            stream.stop(id);
        } else {
            _asPayer();
            stream.accept(id);
            _warp(WARRANTY + stream.retentionFallbackDelay());
            if (p == 2) _relaySettle(id);
            else {
                vm.prank(artisan);
                stream.claimRetention(id);
            }
        }
        _conserved(id);
        if (p <= 1) _settleHeld(id);
        assertEq(usdc.balanceOf(address(stream)), 0, "every path ends with nothing held");
    }
}
