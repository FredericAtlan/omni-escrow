// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamTestBase} from "./utils/StreamTestBase.sol";
import {StreamEscrow} from "../src/StreamEscrow.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState} from "../src/StreamTypes.sol";
import {BlacklistToken} from "./mocks/BlacklistToken.sol";
import {ReentrantStreamToken} from "./mocks/ReentrantStreamToken.sol";

/// @notice Artisan contract that tries to withdraw its credit twice (reentrant call from the token).
contract CreditThief {
    StreamEscrow public immutable target;

    constructor(StreamEscrow target_) {
        target = target_;
    }

    function pull() external {
        target.withdrawCredit();
    }

    /// @notice Called back by the malicious token in the middle of the first withdrawCredit transfer.
    function attack() external {
        target.withdrawCredit();
    }
}

/// @notice B10 weak-point fixes of StreamEscrow: 1C push-or-credit, 2B retention delay frozen at open,
///         3B minimum extend.
contract StreamWeakFixesTest is StreamTestBase {
    event PaymentCredited(uint256 indexed streamId, address indexed to, uint256 amount);
    event CreditWithdrawn(address indexed to, uint256 amount);
    event StreamStopped(uint256 indexed streamId, uint256 paidToArtisan, uint256 refundedToPayer);

    BlacklistToken internal bl;
    StreamEscrow internal bs;

    /// @dev StreamEscrow on the blacklist token, payer funded and approved.
    function _blSetup() internal {
        bl = new BlacklistToken();
        bs = new StreamEscrow(address(bl), address(proxy), reactiveContract);
        bs.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        bl.mint(payer, FUNDS);
        vm.prank(payer);
        bl.approve(address(bs), type(uint256).max);
    }

    function _blOpen() internal returns (uint256 id) {
        vm.prank(payer);
        id = bs.open(artisan, DEPOSIT, RATE, CAP, RET_BPS, WARRANTY, 0);
    }

    /// @dev Contract balance == sum of what streams hold + pending credits of payer and artisan.
    function _blConserved(uint256[] memory streamIds) internal view {
        uint256 held;
        for (uint256 i; i < streamIds.length; ++i) {
            IStreamEscrow.Stream memory s = bs.streamOf(streamIds[i]);
            held += s.cap - s.withdrawn - s.refunded;
        }
        assertEq(bl.balanceOf(address(bs)), held + bs.credits(artisan) + bs.credits(payer), "balance == held + credits");
    }

    function _one(uint256 id) internal pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = id;
    }

    // ——— 1C: artisan blacklisted, the payer's stop still succeeds ———

    function test_C4_ArtisanBlocked_StopSucceeds_CreditThenWithdrawOnce() public {
        _blSetup();
        bl.blockAddress(artisan);
        vm.expectEmit(true, true, false, true, address(bs));
        emit PaymentCredited(1, artisan, _net(DEPOSIT));
        uint256 id = _blOpen();
        _warp(36_000);
        uint256 earned = DEPOSIT + RATE * 36_000;
        uint256 flowed = bs.owedNow(id);
        assertEq(flowed, _net(earned));

        vm.expectEmit(true, true, false, true, address(bs));
        emit PaymentCredited(id, artisan, flowed - _net(DEPOSIT));
        vm.expectEmit(true, false, false, true, address(bs));
        emit StreamStopped(id, flowed - _net(DEPOSIT), CAP - earned);
        vm.prank(payer);
        bs.stop(id);

        assertEq(uint256(bs.streamOf(id).state), uint256(StreamState.Stopped));
        assertEq(bl.balanceOf(payer), FUNDS - earned, "payer got the unearned part only");
        assertEq(bl.balanceOf(artisan), 0);
        assertEq(bs.credits(artisan), flowed, "credit == exactly the withdrawable part of what was earned");
        _blConserved(_one(id));

        // Still blocked: withdrawCredit reverts and leaves the credit untouched.
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.TokenTransferFailed.selector);
        bs.withdrawCredit();
        assertEq(bs.credits(artisan), flowed);

        bl.unblockAddress(artisan);
        vm.expectEmit(true, false, false, true, address(bs));
        emit CreditWithdrawn(artisan, flowed);
        vm.prank(artisan);
        bs.withdrawCredit();
        assertEq(bl.balanceOf(artisan), flowed);
        assertEq(bs.credits(artisan), 0);
        assertEq(bl.balanceOf(address(bs)), earned - flowed, "only the earned retention is still held");

        // No double payment.
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.NoCredit.selector);
        bs.withdrawCredit();
        assertEq(bl.balanceOf(artisan), flowed);
    }

    // ——— 1C: payer blocked on stop; artisan blocked on accept / settle / claim ———

    function test_C5_PayerBlocked_StopSucceeds_RetentionCreditedToPayer() public {
        _blSetup();
        uint256 id = _blOpen();
        _warp(1_000);
        uint256 owed = bs.owedNow(id);
        uint256 earned = DEPOSIT + RATE * 1_000;
        bl.blockAddress(payer);
        vm.expectEmit(true, true, false, true, address(bs));
        emit PaymentCredited(id, payer, CAP - earned);
        vm.prank(payer);
        bs.stop(id);
        assertEq(bl.balanceOf(artisan), owed, "artisan paid");
        assertEq(bl.balanceOf(payer), FUNDS - CAP);
        assertEq(bs.credits(payer), CAP - earned, "unearned part credited to the payer");
        _blConserved(_one(id));

        vm.prank(payer);
        vm.expectRevert(IStreamEscrow.TokenTransferFailed.selector);
        bs.withdrawCredit();
        assertEq(bs.credits(payer), CAP - earned, "failed withdrawal keeps the credit");

        bl.unblockAddress(payer);
        vm.prank(payer);
        bs.withdrawCredit();
        assertEq(bl.balanceOf(payer), FUNDS - earned);
        assertEq(bl.balanceOf(address(bs)), earned - owed, "earned retention held for the warranty");
    }

    function test_C5_ArtisanBlocked_AcceptAndSettleSucceed_Credited() public {
        _blSetup();
        uint256 id = _blOpen();
        _warp(1 hours);
        bl.blockAddress(artisan);
        vm.prank(payer);
        bs.accept(id);
        assertEq(uint256(bs.streamOf(id).state), uint256(StreamState.Completed));
        assertEq(bs.credits(artisan), CAP - RETENTION - _net(DEPOSIT));
        _blConserved(_one(id));

        _warp(WARRANTY);
        vm.expectEmit(true, true, false, true, address(bs));
        emit PaymentCredited(id, artisan, RETENTION);
        vm.prank(address(proxy));
        bs.settleRetention(reactiveContract, id);
        assertEq(uint256(bs.streamOf(id).state), uint256(StreamState.Settled));
        assertEq(bs.credits(artisan), CAP - _net(DEPOSIT));
        _blConserved(_one(id));

        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.TokenTransferFailed.selector);
        bs.withdrawCredit();
        assertEq(bs.credits(artisan), CAP - _net(DEPOSIT));

        bl.unblockAddress(artisan);
        vm.prank(artisan);
        bs.withdrawCredit();
        assertEq(bl.balanceOf(artisan), CAP);
        assertEq(bl.balanceOf(address(bs)), 0);
    }

    function test_C5_ArtisanBlocked_ClaimRetentionAndWithdraw_Credited() public {
        _blSetup();
        uint256 id = _blOpen();
        _warp(1_000);
        bl.blockAddress(artisan);
        vm.prank(artisan);
        uint256 w = bs.withdraw(id);
        assertEq(w, _net(DEPOSIT + RATE * 1_000) - _net(DEPOSIT));
        assertEq(bs.credits(artisan), w);
        vm.prank(payer);
        bs.accept(id);
        _warp(WARRANTY + bs.retentionDelayOf(id));
        vm.prank(artisan);
        bs.claimRetention(id);
        assertEq(bs.credits(artisan), CAP - _net(DEPOSIT));
        assertEq(bl.balanceOf(artisan), _net(DEPOSIT));
        _blConserved(_one(id));
    }

    function test_C5_FalseReturningToken_CountsAsFailure() public {
        _blSetup();
        bl.setReturnFalse(true);
        uint256 id = _blOpen();
        _warp(1_000);
        bl.blockAddress(artisan);
        vm.prank(payer);
        bs.stop(id);
        uint256 due = _net(DEPOSIT + RATE * 1_000) - _net(DEPOSIT);
        assertEq(bs.credits(artisan), due);
        assertEq(bl.balanceOf(artisan), _net(DEPOSIT));
        _blConserved(_one(id));
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.TokenTransferFailed.selector);
        bs.withdrawCredit();
        assertEq(bs.credits(artisan), due);
    }

    function test_C5_CreditsAddUpAcrossStreams() public {
        _blSetup();
        uint256 id1 = _blOpen();
        uint256 id2 = _blOpen();
        _warp(500);
        bl.blockAddress(artisan);
        vm.prank(payer);
        bs.stop(id1);
        vm.prank(payer);
        bs.stop(id2);
        uint256 earned = DEPOSIT + RATE * 500;
        assertEq(bs.credits(artisan), 2 * (_net(earned) - _net(DEPOSIT)));
        uint256[] memory both = new uint256[](2);
        both[0] = id1;
        both[1] = id2;
        _blConserved(both);
        bl.unblockAddress(artisan);
        vm.prank(artisan);
        bs.withdrawCredit();
        assertEq(bl.balanceOf(artisan), 2 * _net(earned));
        assertEq(bl.balanceOf(address(bs)), 2 * (earned - _net(earned)), "earned retentions held");
    }

    function test_C5_NoCredit_Reverts() public {
        vm.prank(stranger);
        vm.expectRevert(IStreamEscrow.NoCredit.selector);
        stream.withdrawCredit();
    }

    // ——— 1C: reentrancy on withdrawCredit ———

    function test_C6_ReentrantWithdrawCredit_Refused_NoDoublePayment() public {
        ReentrantStreamToken rt = new ReentrantStreamToken();
        StreamEscrow rs = new StreamEscrow(address(rt), address(proxy), reactiveContract);
        rs.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        CreditThief thief = new CreditThief(rs);
        rt.mint(payer, CAP);
        vm.prank(payer);
        rt.approve(address(rs), type(uint256).max);
        // A second stream's funds sit in the contract: a double withdrawal would have something to steal.
        rt.mint(stranger, CAP);
        vm.prank(stranger);
        rt.approve(address(rs), type(uint256).max);
        vm.prank(stranger);
        rs.open(artisan, 0, RATE, CAP, RET_BPS, WARRANTY, 0);

        rt.blockAddress(address(thief));
        vm.prank(payer);
        uint256 id = rs.open(address(thief), DEPOSIT, RATE, CAP, RET_BPS, WARRANTY, 0);
        _warp(1_000);
        vm.prank(payer);
        rs.stop(id);
        uint256 credit = rs.credits(address(thief));
        assertEq(credit, _net(DEPOSIT + RATE * 1_000));
        uint256 retained = DEPOSIT + RATE * 1_000 - credit;
        rt.unblockAddress(address(thief));

        rt.arm(address(thief), abi.encodeCall(CreditThief.attack, ()));
        thief.pull();
        assertTrue(rt.attempted(), "reentrant withdrawCredit attempted");
        assertFalse(rt.reentered(), "reentrant withdrawCredit refused");
        assertEq(rt.revertData(), abi.encodeWithSelector(IStreamEscrow.Reentrancy.selector));
        assertEq(rt.balanceOf(address(thief)), credit, "withdrawn total == credit, never more");
        assertEq(rs.credits(address(thief)), 0);
        assertEq(rt.balanceOf(address(rs)), CAP + retained, "the other stream's funds are untouched");

        vm.expectRevert(IStreamEscrow.NoCredit.selector);
        thief.pull();
    }

    // ——— 2B: retention fallback delay frozen at open ———

    function test_C1_DelayFrozenAtOpen_ChangeOnlyAffectsLaterStreams() public {
        uint64 d1 = stream.retentionFallbackDelay();
        uint64 d2 = 2 hours;
        assertEq(d1, 1 days);
        uint256 id1 = _openDefault();
        assertEq(stream.retentionDelayOf(id1), d1);

        stream.setRetentionFallbackDelay(d2);
        assertEq(stream.retentionFallbackDelay(), d2);
        assertEq(stream.retentionDelayOf(id1), d1, "existing stream keeps D1");

        uint256 id2 = _openDefault();
        assertEq(stream.retentionDelayOf(id2), d2, "stream opened after the change uses D2");

        _warp(1 hours);
        _asPayer();
        stream.accept(id1);
        _asPayer();
        stream.accept(id2);
        uint64 endsAt = _now() + WARRANTY;
        assertEq(stream.retentionClaimableAt(id1), endsAt + d1);
        assertEq(stream.retentionClaimableAt(id2), endsAt + d2);

        // At warranty end + D2: stream 2 claims, stream 1 is still refused (it uses D1).
        _warp(WARRANTY + d2);
        vm.prank(artisan);
        stream.claimRetention(id2);
        assertEq(_state(id2), uint8(StreamState.Settled));
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackNotElapsed.selector, endsAt + d1));
        stream.claimRetention(id1);

        // One second before warranty end + D1: still refused; at it: accepted.
        vm.warp(endsAt + d1 - 1);
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionFallbackNotElapsed.selector, endsAt + d1));
        stream.claimRetention(id1);
        _warp(1);
        uint256 before = usdc.balanceOf(artisan);
        vm.prank(artisan);
        stream.claimRetention(id1);
        assertEq(usdc.balanceOf(artisan) - before, RETENTION);
        assertEq(_state(id1), uint8(StreamState.Settled));
    }

    function test_C1_DelayRaisedAfterOpen_DoesNotDelayExistingStream() public {
        uint256 id = _openDefault();
        stream.setRetentionFallbackDelay(30 days);
        _asPayer();
        stream.accept(id);
        _warp(WARRANTY + 1 days);
        vm.prank(artisan);
        stream.claimRetention(id);
        assertEq(usdc.balanceOf(artisan), CAP);
    }

    function test_C1_RetentionDelayOf_UnknownStreamReverts() public {
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.UnknownStream.selector, 7));
        stream.retentionDelayOf(7);
    }

    // ——— 3B: minimum extend ———

    function test_C2_ExtendBelowMinimum_Refused_AtMinimum_Accepted() public {
        assertEq(stream.MIN_EXTEND_SECONDS(), 60);
        uint256 minimum = RATE * 60;
        uint256 id = _openNoCheckIn();
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.ExtendTooSmall.selector, minimum));
        stream.extend(id, minimum - 1);
        assertEq(_s(id).cap, CAP, "refused extend changes nothing");
        _asPayer();
        stream.extend(id, minimum);
        assertEq(_s(id).cap, CAP + minimum);
        assertEq(usdc.balanceOf(payer), FUNDS - CAP - minimum);
    }

    function test_C2_ExtendAtMinimumFromCapReached_FlowsAgain() public {
        uint256 minimum = RATE * 60;
        uint256 id = _openNoCheckIn();
        _warp(FULL_SECONDS + 1_000);
        assertEq(_state(id), uint8(StreamState.CapReached));
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.ExtendTooSmall.selector, minimum));
        stream.extend(id, minimum - 1);
        _asPayer();
        stream.extend(id, minimum);
        assertEq(_s(id).state, uint8(StreamState.Active), "back to Active");
        assertEq(_state(id), uint8(StreamState.Active));
        uint256 owed0 = stream.owedNow(id);
        _warp(10);
        uint256 owed1 = stream.owedNow(id);
        assertEq(owed0, _net(CAP));
        assertEq(owed1, _net(CAP + RATE * 10), "flows again");
        _warp(10);
        assertGt(stream.owedNow(id), owed1, "owed grows with time");
        assertLe(stream.owedNow(id), _s(id).cap - _s(id).retention);
    }

    /// @dev Translated (ZeroRate): open now refuses a zero-rate stream that could never reach its cap, so the
    ///      zero-rate case is a full deposit (CapReached at open): extend 0 is still refused (InvalidAmount), and any
    ///      amendment is refused because the stream would never reach its new cap.
    function test_C2_ZeroRateStream_RefusesZeroExtend_AcceptsPositive() public {
        vm.prank(payer);
        vm.expectRevert(IStreamEscrow.ZeroRate.selector);
        stream.open(artisan, 0, 0, CAP, RET_BPS, WARRANTY, 0);
        uint256 id = _open(CAP, 0, CAP, RET_BPS, WARRANTY, 0);
        _asPayer();
        vm.expectRevert(IStreamEscrow.InvalidAmount.selector);
        stream.extend(id, 0);
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.ExtendTooSmall.selector, type(uint256).max));
        stream.extend(id, 1);
        assertEq(_s(id).cap, CAP);
    }

    function test_C2_HugeRate_MinimumSaturates() public {
        uint256 rate = type(uint256).max / 2;
        uint256 id = _open(0, rate, CAP, RET_BPS, WARRANTY, 0);
        _asPayer();
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.ExtendTooSmall.selector, type(uint256).max));
        stream.extend(id, 1e6);
    }

    /// forge-config: default.fuzz.runs = 300
    function testFuzz_C2_ExtendMinimum(uint256 rate, uint256 added) public {
        rate = bound(rate, 1, 1e9);
        uint256 minimum = rate * 60;
        added = bound(added, 1, 2 * minimum);
        uint256 id = _open(0, rate, CAP, RET_BPS, WARRANTY, 0);
        _asPayer();
        if (added < minimum) {
            vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.ExtendTooSmall.selector, minimum));
            stream.extend(id, added);
        } else {
            stream.extend(id, added);
            assertEq(_s(id).cap, CAP + added);
        }
    }
}
