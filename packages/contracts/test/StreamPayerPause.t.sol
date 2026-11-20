// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamTestBase} from "./utils/StreamTestBase.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState, PauseReason} from "../src/StreamTypes.sol";

/// @notice Audit M2: a payer can no longer freeze the earned retention forever (bounded payer pauses, tacit-acceptance
///         delay not restarted by extend from CapReached). Audit M3: the retention is a deferred payment.
contract StreamPayerPauseTest is StreamTestBase {
    function _pause(uint256 id) internal {
        vm.prank(payer);
        stream.pause(id);
    }

    function _resume(uint256 id) internal {
        vm.prank(payer);
        stream.resume(id);
    }

    function test_M2_Constant() public view {
        assertEq(stream.MAX_PAYER_PAUSE(), 30 days);
    }

    /// @notice Endless payer pause: the artisan ends it after MAX_PAYER_PAUSE, with stop() effects; the earned
    ///         retention is then paid to the artisan after the warranty.
    function test_M2_EndlessPayerPause_ArtisanStopsAfterMax_RetentionPaidAfterWarranty() public {
        uint256 id = _openNoCheckIn();
        _warp(1_000);
        _pause(id);
        uint64 pausedAt = _now();
        assertEq(stream.payerPauseExpiresAt(id), pausedAt + stream.MAX_PAYER_PAUSE());

        // Neither checkIn nor tacit acceptance is reachable while paused by the payer.
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.PausedByPayer.selector, id));
        stream.checkIn(id);

        uint64 maxPause = stream.MAX_PAYER_PAUSE();
        _warp(maxPause - 1);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.PayerPauseNotExpired.selector, pausedAt + maxPause));
        stream.stopAfterPayerPause(id);
        vm.prank(stranger);
        vm.expectRevert(IStreamEscrow.NotArtisan.selector);
        stream.stopAfterPayerPause(id);

        _warp(1);
        uint256 earned = DEPOSIT + RATE * 1_000;
        uint256 payerBefore = usdc.balanceOf(payer);
        vm.expectEmit(address(stream));
        emit IStreamEscrow.PayerPauseExpired(id, _now());
        vm.prank(artisan);
        stream.stopAfterPayerPause(id);

        assertEq(_s(id).state, _code(StreamState.Stopped));
        assertEq(usdc.balanceOf(payer) - payerBefore, CAP - earned, "payer gets the unearned part only");
        assertEq(usdc.balanceOf(artisan), _net(earned), "artisan gets the withdrawable part");
        uint256 retained = earned - _net(earned);
        assertEq(usdc.balanceOf(address(stream)), retained, "earned retention held");
        assertEq(stream.warrantyEndsAt(id), _now() + WARRANTY);

        _warp(WARRANTY);
        _relaySettle(id);
        assertEq(usdc.balanceOf(artisan), earned, "retention paid to the artisan after the warranty");
        assertEq(usdc.balanceOf(address(stream)), 0);
    }

    /// @notice Pause / resume / pause does not reset the budget: payer pauses add up.
    function test_M2_PauseBudgetIsCumulative() public {
        uint256 id = _openNoCheckIn();
        _pause(id);
        _warp(20 days);
        _resume(id);
        assertEq(stream.payerPauseUsed(id), 20 days);
        _warp(1 hours);
        _pause(id);
        assertEq(stream.payerPauseExpiresAt(id), _now() + 10 days, "only the budget left");
        _warp(10 days);
        assertEq(stream.payerPauseUsed(id), 30 days);
        vm.prank(artisan);
        stream.stopAfterPayerPause(id);
        assertEq(_s(id).state, _code(StreamState.Stopped));
    }

    /// @notice Once the budget is used up, a new payer pause can be ended by the artisan at once.
    function test_M2_BudgetUsedUp_NextPauseEndsImmediately() public {
        uint256 id = _openNoCheckIn();
        _pause(id);
        _warp(31 days);
        _resume(id);
        _warp(1 hours);
        _pause(id);
        assertEq(stream.payerPauseExpiresAt(id), _now());
        vm.prank(artisan);
        stream.stopAfterPayerPause(id);
        assertEq(_s(id).state, _code(StreamState.Stopped));
    }

    /// @notice Only a payer pause can be ended this way (an absence pause is lifted by the artisan's check-in).
    function test_M2_OnlyPayerPause() public {
        uint256 id = _openDefault();
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(0)));
        stream.stopAfterPayerPause(id);
        _warp(WINDOW + 1);
        _relayPause(id);
        assertEq(_s(id).pauseReason, _reason(PauseReason.ForAbsence));
        _warp(60 days);
        assertEq(stream.payerPauseExpiresAt(id), 0);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(1)));
        stream.stopAfterPayerPause(id);
    }

    /// @notice An absence pause does not consume the payer budget.
    function test_M2_AbsencePauseNotCounted() public {
        uint256 id = _openDefault();
        _warp(WINDOW + 1);
        _relayPause(id);
        _warp(40 days);
        vm.prank(payer);
        stream.resume(id);
        assertEq(stream.payerPauseUsed(id), 0);
    }

    /// @notice extend from CapReached does not restart the tacit-acceptance delay: the artisan completes as soon as
    ///         the new cap is reached once TACIT_ACCEPTANCE_DELAY has passed since the first cap.
    function test_M2_ExtendFromCapReached_KeepsTacitClock() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS);
        assertEq(_state(id), _code(StreamState.CapReached));
        uint64 firstCap = _now();
        assertEq(stream.tacitAcceptanceAt(id), firstCap + stream.TACIT_ACCEPTANCE_DELAY());

        _warp(stream.TACIT_ACCEPTANCE_DELAY() - 1);
        uint256 added = RATE * stream.MIN_EXTEND_SECONDS();
        vm.prank(payer);
        stream.extend(id, added); // front-run of the tacit acceptance
        assertEq(_state(id), _code(StreamState.Active));

        _warp(stream.MIN_EXTEND_SECONDS());
        assertEq(_state(id), _code(StreamState.CapReached), "new cap reached");
        assertEq(stream.tacitAcceptanceAt(id), _now(), "delay counted from the first cap: ready now");
        vm.prank(artisan);
        stream.completeByTacitAcceptance(id);
        assertEq(_s(id).state, _code(StreamState.Completed));
    }

    /// @notice A legit early amendment: the new cap is reached before the first delay ends; readiness = first + delay.
    function test_M2_EarlyExtend_ReadyAtFirstCapPlusDelay() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS);
        uint64 firstCap = _now();
        _warp(1 days);
        vm.prank(payer);
        stream.extend(id, RATE * 1 days);
        _warp(1 days);
        assertEq(_state(id), _code(StreamState.CapReached));
        uint64 readyAt = firstCap + stream.TACIT_ACCEPTANCE_DELAY();
        assertEq(stream.tacitAcceptanceAt(id), readyAt);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.TacitAcceptanceNotReady.selector, readyAt));
        stream.completeByTacitAcceptance(id);
    }

    /// @notice A zero-rate stream in CapReached cannot be extended (it would never reach its new cap).
    function test_M2_ExtendZeroRateFromCapReached_Reverts() public {
        uint256 id = _open(CAP, 0, CAP, RET_BPS, WARRANTY, 0);
        assertEq(_state(id), _code(StreamState.CapReached));
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.ExtendTooSmall.selector, type(uint256).max));
        stream.extend(id, 1_000e6);
    }

    /// @notice M3: the retention is a deferred payment. After accept, the payer has no function to get it back; it
    ///         goes to the artisan after the warranty (relay) or warranty + fallback delay (artisan).
    function test_M3_RetentionIsDeferredPayment_NoPayerPath() public {
        uint256 id = _openNoCheckIn();
        _warp(1 hours);
        vm.prank(payer);
        stream.accept(id);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(3)));
        stream.stop(id);
        _warp(WARRANTY + stream.retentionDelayOf(id));
        vm.prank(artisan);
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), CAP, "the whole cap ends with the artisan");
        assertEq(usdc.balanceOf(payer), FUNDS - CAP);
    }

    /// @notice withdrawCreditTo: a credited account withdraws to another address.
    function test_M10_StreamWithdrawCreditTo_ZeroAddressAndNoCredit() public {
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.ZeroAddress.selector);
        stream.withdrawCreditTo(address(0));
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.NoCredit.selector);
        stream.withdrawCreditTo(stranger);
    }
}
