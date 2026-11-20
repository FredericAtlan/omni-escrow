// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {StreamEscrow} from "../../src/StreamEscrow.sol";
import {IStreamEscrow} from "../../src/interfaces/IStreamEscrow.sol";
import {StreamState, PauseReason, StreamTypes} from "../../src/StreamTypes.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";
import {MockCallbackProxy} from "../mocks/MockCallbackProxy.sol";

/// @notice Common base: StreamEscrow wired to the fake Callback Proxy, a test reactive contract address and test USDC.
///         Default numbers are the worked example of docs/STREAM-SPEC.md (test USDC, 6 decimals).
abstract contract StreamTestBase is Test {
    uint256 internal constant FUNDS = 10_000_000e6;
    uint256 internal constant CAP = 3_600e6;
    uint256 internal constant DEPOSIT = 360e6;
    /// @dev 0.01 test USDC per second = 36 per hour.
    uint256 internal constant RATE = 10_000;
    uint16 internal constant RET_BPS = 500;
    uint256 internal constant RETENTION = 180e6;
    uint64 internal constant WARRANTY = 30 days;
    uint64 internal constant WINDOW = 1 days;
    /// @dev Seconds of active time needed to earn cap - deposit at RATE (pro-rata retention: the whole cap is earned).
    uint256 internal constant FULL_SECONDS = 324_000;

    /// @dev Withdrawable part of an earned amount with the default retention (RET_BPS), rounded down.
    function _net(uint256 earned) internal pure returns (uint256) {
        return StreamTypes.withdrawableOf(earned, RET_BPS);
    }

    MockUSDC internal usdc;
    MockCallbackProxy internal proxy;
    StreamEscrow internal stream;

    address internal reactiveContract;
    address internal payer;
    address internal artisan;
    address internal stranger;

    function setUp() public virtual {
        reactiveContract = makeAddr("reactiveContract");
        payer = makeAddr("payer");
        artisan = makeAddr("artisan");
        stranger = makeAddr("stranger");
        vm.warp(1_000_000);

        usdc = new MockUSDC();
        proxy = new MockCallbackProxy();
        stream = new StreamEscrow(address(usdc), address(proxy), reactiveContract);
        stream.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        usdc.mint(payer, FUNDS);
        vm.prank(payer);
        usdc.approve(address(stream), type(uint256).max);
    }

    function _open(uint256 deposit, uint256 rate, uint256 cap, uint16 bps, uint64 warranty, uint64 window)
        internal
        returns (uint256 id)
    {
        vm.prank(payer);
        id = stream.open(artisan, deposit, rate, cap, bps, warranty, window);
    }

    /// @dev Worked example with the check-in window enabled.
    function _openDefault() internal returns (uint256) {
        return _open(DEPOSIT, RATE, CAP, RET_BPS, WARRANTY, WINDOW);
    }

    /// @dev Worked example with check-in disabled.
    function _openNoCheckIn() internal returns (uint256) {
        return _open(DEPOSIT, RATE, CAP, RET_BPS, WARRANTY, 0);
    }

    function _warp(uint256 dt) internal {
        vm.warp(block.timestamp + dt);
    }

    function _now() internal view returns (uint64) {
        return uint64(block.timestamp);
    }

    function _relayPause(uint256 id) internal {
        vm.prank(address(proxy));
        stream.pauseForAbsence(reactiveContract, id);
    }

    function _relaySettle(uint256 id) internal {
        vm.prank(address(proxy));
        stream.settleRetention(reactiveContract, id);
    }

    function _withdraw(uint256 id) internal returns (uint256) {
        vm.prank(artisan);
        return stream.withdraw(id);
    }

    function _asPayer() internal {
        vm.prank(payer);
    }

    function _state(uint256 id) internal view returns (uint8) {
        return stream.state(id);
    }

    function _s(uint256 id) internal view returns (IStreamEscrow.Stream memory) {
        return stream.streamOf(id);
    }

    /// @dev Amount still held by the contract for a stream.
    function _held(uint256 id) internal view returns (uint256) {
        IStreamEscrow.Stream memory s = stream.streamOf(id);
        return s.cap - s.withdrawn - s.refunded;
    }

    function _code(StreamState s) internal pure returns (uint8) {
        return uint8(s);
    }

    function _reason(PauseReason r) internal pure returns (uint8) {
        return uint8(r);
    }
}
