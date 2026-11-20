// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {StreamTestBase} from "./utils/StreamTestBase.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState, StreamTypes} from "../src/StreamTypes.sol";

/// @title Audit v3 M7: on stop, the retention is pro rata of what was earned and held like on accept.
/// @notice Before the pro-rata retention, stop() returned the retention to the payer, so stopping just before the cap
///         was strictly better for the payer than accepting. Now stop() holds retentionOf(earned, retentionBps) (the
///         same rate in bps as accept, which holds retentionOf(cap, retentionBps)), for the same warranty counted from
///         the stop, paid to the artisan by settleRetention / claimRetention. The payer only gets the unearned part.
///         Checked here with totalOwed (conservation) and the edge cases: zero retention, stop at 0, stop just
///         before the cap, stop from CapReached (resume refused there), stop after a payer pause that lasted too long.
contract StreamStopRetentionTest is StreamTestBase {
    event RetentionHeld(uint256 indexed streamId, uint256 amount, uint64 warrantyEndsAt);
    event StreamStopped(uint256 indexed streamId, uint256 paidToArtisan, uint256 refundedToPayer);

    /// @dev Conservation of the whole contract: the token balance equals totalOwed (standard token, no credit).
    function _conserved() internal view {
        assertEq(usdc.balanceOf(address(stream)), stream.totalOwed(), "balance == totalOwed");
    }

    function _settleAfterWarranty(uint256 id) internal {
        vm.warp(stream.warrantyEndsAt(id));
        _relaySettle(id);
        assertEq(_state(id), uint8(StreamState.Settled));
    }

    // ——— rate: same bps as accept ———

    function test_M7_Stop_RetentionProRata_SameRateAsAccept() public {
        uint256 stopped = _openNoCheckIn();
        uint256 accepted = _openNoCheckIn();
        _warp(100_000);
        uint256 earned = DEPOSIT + RATE * 100_000;
        uint256 retained = StreamTypes.retentionOf(earned, RET_BPS);
        uint64 endsAt = _now() + WARRANTY;

        vm.expectEmit(true, false, false, true, address(stream));
        emit RetentionHeld(stopped, retained, endsAt);
        _asPayer();
        stream.stop(stopped);
        _asPayer();
        stream.accept(accepted);

        // Same rate in bps: retained / earned on stop == retention / cap on accept (5 % exactly here).
        assertEq(retained * 10_000, earned * RET_BPS, "stop: 5 % of what was earned");
        assertEq(_held(accepted) * 10_000, CAP * RET_BPS, "accept: 5 % of the cap");
        assertEq(_held(stopped), retained, "held in the contract");
        assertEq(_s(stopped).refunded, CAP - earned, "payer: only the unearned part");
        // Same guarantee: warranty counted from the stop / the acceptance, same fallback delay.
        assertEq(stream.warrantyEndsAt(stopped), stream.warrantyEndsAt(accepted));
        assertEq(stream.retentionClaimableAt(stopped), stream.retentionClaimableAt(accepted));
        assertEq(stream.totalOwed(), retained + RETENTION);
        _conserved();

        _settleAfterWarranty(stopped);
        _relaySettle(accepted);
        assertEq(usdc.balanceOf(artisan), earned + CAP, "the artisan gets all it earned, on both streams");
        assertEq(stream.totalOwed(), 0);
        _conserved();
    }

    // ——— edge cases ———

    function test_M7_Stop_JustBeforeCap_PayerGainsOnlyTheUnearnedPart() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS - 1);
        uint256 earned = CAP - RATE;
        assertEq(stream.earnedNow(id), earned);
        uint256 retained = StreamTypes.retentionOf(earned, RET_BPS);
        _asPayer();
        stream.stop(id);
        assertEq(usdc.balanceOf(payer), FUNDS - earned, "the payer gets back one second of pay, nothing more");
        assertEq(_held(id), retained, "almost the whole retention of the cap stays held");
        assertGe(retained + StreamTypes.retentionOf(RATE, RET_BPS), RETENTION, "within one second of the accept retention");
        assertEq(stream.totalOwed(), retained);
        _conserved();

        // Stopping is no better than accepting for the payer, by more than the unearned second.
        _settleAfterWarranty(id);
        assertEq(usdc.balanceOf(artisan), earned);
        assertEq(usdc.balanceOf(payer) + usdc.balanceOf(artisan), FUNDS, "no wei lost");
        assertEq(stream.totalOwed(), 0);
        _conserved();
    }

    function test_M7_Stop_AtZero_NothingHeld_StoppedIsFinal() public {
        uint256 id = _open(0, RATE, CAP, RET_BPS, WARRANTY, 0);
        vm.recordLogs();
        _asPayer();
        stream.stop(id);
        assertEq(_countRetentionHeld(), 0, "no RetentionHeld when nothing was earned");
        assertEq(usdc.balanceOf(payer), FUNDS, "the whole cap goes back");
        assertEq(_held(id), 0);
        assertEq(stream.warrantyEndsAt(id), 0, "no warranty runs");
        assertEq(stream.retentionClaimableAt(id), 0);
        assertEq(stream.totalOwed(), 0);
        _conserved();
        vm.warp(block.timestamp + WARRANTY + 30 days);
        uint8 st = uint8(StreamState.Stopped);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, st));
        stream.settleRetention(reactiveContract, id);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, st));
        stream.claimRetention(id);
    }

    /// Stop in the second of the open: the deposit counts as earned, so its retention is held.
    function test_M7_Stop_AtZero_WithDeposit_HoldsTheDepositRetention() public {
        uint256 id = _openNoCheckIn();
        _asPayer();
        stream.stop(id);
        uint256 retained = StreamTypes.retentionOf(DEPOSIT, RET_BPS);
        assertEq(_held(id), retained);
        assertEq(usdc.balanceOf(artisan), DEPOSIT - retained);
        assertEq(usdc.balanceOf(payer), FUNDS - DEPOSIT);
        assertEq(stream.totalOwed(), retained);
        _conserved();
        _settleAfterWarranty(id);
        assertEq(usdc.balanceOf(artisan), DEPOSIT);
        assertEq(stream.totalOwed(), 0);
    }

    function test_M7_Stop_ZeroRetention_NothingHeld_NoWarranty() public {
        uint256 id = _open(DEPOSIT, RATE, CAP, 0, WARRANTY, 0);
        _warp(50_000);
        uint256 earned = DEPOSIT + RATE * 50_000;
        vm.recordLogs();
        _asPayer();
        stream.stop(id);
        assertEq(_countRetentionHeld(), 0);
        assertEq(usdc.balanceOf(artisan), earned, "everything earned is paid at once");
        assertEq(usdc.balanceOf(payer), FUNDS - earned);
        assertEq(stream.warrantyEndsAt(id), 0);
        assertEq(_state(id), uint8(StreamState.Stopped));
        assertEq(stream.totalOwed(), 0);
        _conserved();
    }

    // ——— interactions: CapReached (M2), payer pause ———

    function test_M7_Stop_FromCapReached_HoldsTheAcceptRetention_ResumeRefused() public {
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS + 1 days);
        _withdraw(id); // writes CapReached
        assertEq(_s(id).state, uint8(StreamState.CapReached));
        _asPayer();
        vm.expectRevert(
            abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.CapReached))
        );
        stream.resume(id);
        _asPayer();
        stream.stop(id);
        assertEq(_held(id), RETENTION, "the whole cap was earned: same retention as accept");
        assertEq(usdc.balanceOf(payer), FUNDS - CAP, "nothing back to the payer");
        assertEq(stream.totalOwed(), RETENTION);
        _conserved();
        vm.warp(stream.retentionClaimableAt(id));
        vm.prank(artisan);
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), CAP);
        assertEq(stream.totalOwed(), 0);
        _conserved();
    }

    function test_M7_StopAfterPayerPause_HoldsProRata() public {
        uint256 id = _openNoCheckIn();
        _warp(40_000);
        _asPayer();
        stream.pause(id);
        vm.warp(stream.payerPauseExpiresAt(id));
        vm.prank(artisan);
        stream.stopAfterPayerPause(id);
        uint256 earned = DEPOSIT + RATE * 40_000;
        assertEq(_held(id), StreamTypes.retentionOf(earned, RET_BPS));
        assertEq(usdc.balanceOf(payer), FUNDS - earned);
        _conserved();
        _settleAfterWarranty(id);
        assertEq(usdc.balanceOf(artisan), earned);
        assertEq(stream.totalOwed(), 0);
    }

    /// A settled stopped stream holds nothing more; a second settlement moves no funds.
    function test_M7_StoppedRetention_SettlesExactlyOnce() public {
        uint256 id = _openNoCheckIn();
        _warp(10_000);
        _asPayer();
        stream.stop(id);
        vm.warp(stream.retentionClaimableAt(id));
        _relaySettle(id);
        uint256 bal = usdc.balanceOf(artisan);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.Settled)));
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), bal);
        assertEq(stream.totalOwed(), 0);
    }

    // ——— conservation, any stop ———

    /// forge-config: default.fuzz.runs = 500
    function testFuzz_M7_Stop_ConservesTotalOwed(uint256 deposit, uint16 bps, uint32 secs, uint256 cap) public {
        cap = bound(cap, stream.MIN_CAP(), 1_000_000e6);
        deposit = bound(deposit, 0, cap - 1);
        bps = uint16(bound(bps, 0, StreamTypes.MAX_RETENTION_BPS));
        uint256 id = _open(deposit, RATE, cap, bps, WARRANTY, 0);
        _warp(bound(secs, 0, 400 days));
        uint256 earned = stream.earnedNow(id);
        _asPayer();
        stream.stop(id);
        uint256 retained = StreamTypes.retentionOf(earned, bps);
        assertEq(_held(id), retained, "held = pro-rata retention of what was earned");
        assertEq(usdc.balanceOf(payer), FUNDS - earned, "payer: only the unearned part");
        assertEq(usdc.balanceOf(artisan), earned - retained);
        assertEq(stream.totalOwed(), retained);
        _conserved();
        if (retained == 0) {
            assertEq(stream.warrantyEndsAt(id), 0);
            return;
        }
        vm.warp(stream.retentionClaimableAt(id));
        vm.prank(artisan);
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), earned, "the artisan ends with everything it earned");
        assertEq(stream.totalOwed(), 0);
        _conserved();
    }

    function _countRetentionHeld() internal returns (uint256 n) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length != 0 && logs[i].topics[0] == RetentionHeld.selector) ++n;
        }
    }
}
