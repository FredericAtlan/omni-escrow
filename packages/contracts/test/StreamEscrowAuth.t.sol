// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamTestBase} from "./utils/StreamTestBase.sol";
import {StreamEscrow} from "../src/StreamEscrow.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState} from "../src/StreamTypes.sol";
import {ReentrantStreamToken} from "./mocks/ReentrantStreamToken.sol";
import {MockFeeToken} from "./mocks/MockFeeToken.sol";

/// @notice Forbidden calls: wrong party, wrong relay identity, direct calls to relay functions, reentrancy,
///         invalid parameters.
contract StreamEscrowAuthTest is StreamTestBase {
    function _notAuthorized(address sender) internal view returns (bytes memory) {
        return abi.encodeWithSignature("NotAuthorized(address,address)", sender, address(proxy));
    }

    function _callbackNotAuthorized(address rvmId) internal view returns (bytes memory) {
        return abi.encodeWithSignature("CallbackNotAuthorized(address,address)", rvmId, reactiveContract);
    }

    // ——— wrong party ———

    function test_ArtisanCannotPause() public {
        uint256 id = _openDefault();
        vm.prank(artisan);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.pause(id);
    }

    function test_StrangerCannotStopAcceptExtendWithdraw() public {
        uint256 id = _openDefault();
        _warp(1 hours);
        vm.startPrank(stranger);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.stop(id);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.accept(id);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.extend(id, 1e6);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.resume(id);
        vm.expectRevert(IStreamEscrow.NotArtisan.selector);
        stream.withdraw(id);
        vm.expectRevert(IStreamEscrow.NotArtisan.selector);
        stream.checkIn(id);
        vm.stopPrank();
        assertEq(usdc.balanceOf(stranger), 0);
        assertEq(_held(id), CAP - _net(DEPOSIT));
    }

    function test_ArtisanCannotStopOrAccept_PayerCannotWithdrawOrCheckIn() public {
        uint256 id = _openDefault();
        vm.startPrank(artisan);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.stop(id);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.accept(id);
        vm.expectRevert(IStreamEscrow.NotPayer.selector);
        stream.extend(id, 1e6);
        vm.stopPrank();
        vm.startPrank(payer);
        vm.expectRevert(IStreamEscrow.NotArtisan.selector);
        stream.withdraw(id);
        vm.expectRevert(IStreamEscrow.NotArtisan.selector);
        stream.checkIn(id);
        vm.stopPrank();
    }

    // ——— relay identity ———

    function test_RelayWithWrongRvmId_Reverts() public {
        uint256 id = _openDefault();
        _warp(WINDOW + 1);
        vm.prank(address(proxy));
        vm.expectRevert(_callbackNotAuthorized(stranger));
        stream.pauseForAbsence(stranger, id);
        _asPayer();
        stream.accept(id);
        _warp(WARRANTY);
        vm.prank(address(proxy));
        vm.expectRevert(_callbackNotAuthorized(payer));
        stream.settleRetention(payer, id);
        assertEq(_state(id), uint8(StreamState.Completed));
    }

    function test_DirectCallerOnRelayFunctions_Reverts() public {
        uint256 id = _openDefault();
        _warp(WINDOW + 1);
        address[3] memory callers = [stranger, payer, artisan];
        for (uint256 i; i < 3; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(_notAuthorized(callers[i]));
            stream.pauseForAbsence(reactiveContract, id);
            vm.prank(callers[i]);
            vm.expectRevert(_notAuthorized(callers[i]));
            stream.settleRetention(reactiveContract, id);
        }
        // The reactive contract address itself is not the Callback Proxy either.
        vm.prank(reactiveContract);
        vm.expectRevert(_notAuthorized(reactiveContract));
        stream.pauseForAbsence(reactiveContract, id);
        assertEq(_state(id), uint8(StreamState.Active));
    }

    // ——— reentrancy ———

    function _reentrantSetup() internal returns (ReentrantStreamToken tok, StreamEscrow s2, uint256 id) {
        tok = new ReentrantStreamToken();
        s2 = new StreamEscrow(address(tok), address(proxy), reactiveContract);
        s2.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        tok.mint(payer, CAP);
        vm.startPrank(payer);
        tok.approve(address(s2), type(uint256).max);
        id = s2.open(artisan, 0, RATE, CAP, RET_BPS, WARRANTY, 0);
        vm.stopPrank();
    }

    function test_Reentrancy_WithdrawDuringTransfer_Blocked() public {
        (ReentrantStreamToken tok, StreamEscrow s2, uint256 id) = _reentrantSetup();
        _warp(1_000);
        tok.arm(address(s2), abi.encodeCall(s2.withdraw, (id)));
        vm.prank(artisan);
        uint256 got = s2.withdraw(id);
        assertEq(got, _net(RATE * 1_000));
        assertTrue(tok.attempted());
        assertFalse(tok.reentered());
        assertEq(bytes4(tok.revertData()), IStreamEscrow.Reentrancy.selector);
        assertEq(tok.balanceOf(artisan), _net(RATE * 1_000), "paid exactly once");
        assertEq(tok.balanceOf(address(s2)), CAP - _net(RATE * 1_000));
    }

    function test_Reentrancy_StopDuringTransfer_Blocked() public {
        (ReentrantStreamToken tok, StreamEscrow s2, uint256 id) = _reentrantSetup();
        _warp(1_000);
        tok.arm(address(s2), abi.encodeCall(s2.stop, (id)));
        vm.prank(payer);
        s2.stop(id);
        assertTrue(tok.attempted());
        assertFalse(tok.reentered());
        assertEq(bytes4(tok.revertData()), IStreamEscrow.Reentrancy.selector);
        assertEq(tok.balanceOf(artisan), _net(RATE * 1_000));
        assertEq(tok.balanceOf(payer), CAP - RATE * 1_000);
        assertEq(tok.balanceOf(address(s2)), RATE * 1_000 - _net(RATE * 1_000), "earned retention held");
    }

    /// @notice A correctly authenticated relay call that WOULD succeed (stream `done` completed, warranty elapsed) is
    ///         blocked only by the lock when it re-enters during a transfer; the same call delivered afterwards succeeds.
    function test_Reentrancy_RelayDuringTransfer_Blocked() public {
        ReentrantStreamToken tok = new ReentrantStreamToken();
        StreamEscrow s2 = new StreamEscrow(address(tok), address(proxy), reactiveContract);
        s2.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        tok.mint(payer, 2 * CAP);
        vm.startPrank(payer);
        tok.approve(address(s2), type(uint256).max);
        uint256 done = s2.open(artisan, 0, RATE, CAP, RET_BPS, WARRANTY, 0);
        uint256 running = s2.open(artisan, 0, RATE, CAP, RET_BPS, WARRANTY, 0);
        s2.accept(done);
        vm.stopPrank();
        _warp(WARRANTY);
        assertEq(tok.balanceOf(artisan), CAP - RETENTION);

        bytes memory relayCall =
            abi.encodeCall(proxy.deliver, (address(s2), abi.encodeCall(s2.settleRetention, (reactiveContract, done))));
        tok.arm(address(proxy), relayCall);
        vm.prank(artisan);
        uint256 got = s2.withdraw(running);
        assertEq(got, CAP - RETENTION);
        assertTrue(tok.attempted());
        assertFalse(tok.reentered());
        assertEq(bytes4(tok.revertData()), IStreamEscrow.Reentrancy.selector, "blocked by the lock, not by another guard");
        assertEq(s2.state(done), uint8(StreamState.Completed), "settlement did not happen during the transfer");
        assertEq(tok.balanceOf(artisan), 2 * (CAP - RETENTION));

        // Mirror: the very same relay call, outside any transfer, goes through.
        (bool ok,) = address(proxy).call(relayCall);
        assertTrue(ok, "same relay call succeeds without reentrancy");
        assertEq(s2.state(done), uint8(StreamState.Settled));
        assertEq(tok.balanceOf(artisan), 2 * (CAP - RETENTION) + RETENTION);
    }

    // ——— parameters ———

    function test_Open_InvalidParameters() public {
        vm.startPrank(payer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.RetentionTooHigh.selector, uint16(2_001)));
        stream.open(artisan, 0, RATE, CAP, 2_001, WARRANTY, 0);
        vm.expectRevert(IStreamEscrow.ZeroAddress.selector);
        stream.open(address(0), 0, RATE, CAP, RET_BPS, WARRANTY, 0);
        vm.expectRevert(IStreamEscrow.InvalidArtisan.selector);
        stream.open(payer, 0, RATE, CAP, RET_BPS, WARRANTY, 0);
        vm.expectRevert(IStreamEscrow.InvalidArtisan.selector);
        stream.open(address(stream), 0, RATE, CAP, RET_BPS, WARRANTY, 0);
        vm.expectRevert(IStreamEscrow.InvalidAmount.selector);
        stream.open(artisan, 0, RATE, 0, RET_BPS, WARRANTY, 0);
        vm.expectRevert(IStreamEscrow.InvalidAmount.selector);
        stream.open(artisan, CAP + 1, RATE, CAP, RET_BPS, WARRANTY, 0);
        vm.stopPrank();
        // Upper bound accepted: 20 %.
        uint256 id = _open(0, RATE, CAP, 2_000, WARRANTY, 0);
        assertEq(_s(id).retention, 720e6);
    }

    function test_UnknownStream_Reverts() public {
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.UnknownStream.selector, 99));
        stream.owedNow(99);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.UnknownStream.selector, 99));
        stream.state(99);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.UnknownStream.selector, 99));
        stream.stop(99);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.UnknownStream.selector, 99));
        stream.pauseForAbsence(reactiveContract, 99);
    }

    function test_Constructor_ZeroAddresses() public {
        vm.expectRevert(IStreamEscrow.ZeroAddress.selector);
        new StreamEscrow(address(0), address(proxy), reactiveContract);
        vm.expectRevert(IStreamEscrow.ZeroAddress.selector);
        new StreamEscrow(address(usdc), address(proxy), address(0));
    }

    function test_FeeOnTransferToken_Refused() public {
        MockFeeToken fee = new MockFeeToken(100);
        StreamEscrow s3 = new StreamEscrow(address(fee), address(proxy), reactiveContract);
        s3.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        fee.mint(payer, CAP);
        vm.startPrank(payer);
        fee.approve(address(s3), type(uint256).max);
        vm.expectRevert(IStreamEscrow.TokenTransferFailed.selector);
        s3.open(artisan, 0, RATE, CAP, RET_BPS, WARRANTY, 0);
        vm.stopPrank();
    }

    function test_TokenWithoutCode_Refused() public {
        StreamEscrow s4 = new StreamEscrow(makeAddr("noCode"), address(proxy), reactiveContract);
        s4.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        vm.prank(payer);
        vm.expectRevert(IStreamEscrow.TokenTransferFailed.selector);
        s4.open(artisan, 0, RATE, CAP, RET_BPS, WARRANTY, 0);
    }
}
