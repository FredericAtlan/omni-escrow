// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {StreamEscrow} from "../../src/StreamEscrow.sol";
import {StreamTypes} from "../../src/StreamTypes.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";

/// @notice Invariant handler: random bounded actions on StreamEscrow.
/// @dev Every stream has its OWN payer and artisan (fresh addresses, funded once with FUND_EACH), so a balance seen on
///      those addresses can only come from that stream. The locked amount is measured independently of the contract:
///      the `cap` argument of `open` plus the `addedCap` argument of each successful `extend`.
contract StreamHandler is Test {
    uint256 public constant FUND_EACH = 1e30;
    uint256 public constant MAX_STREAMS = 12;

    StreamEscrow internal stream;
    MockUSDC internal usdc;
    address internal proxy;
    address internal reactive;

    uint256[] public ids;
    /// @notice Amounts the payer asked to lock (open cap + successful extensions), from call arguments only.
    mapping(uint256 => uint256) public lockedArgs;
    mapping(uint256 => uint256) public indexOf;
    /// @notice Observations where owedNow decreased while the stream stayed open (must stay 0).
    uint256 public owedDecreased;
    /// @notice Successful actions per kind (coverage report).
    mapping(bytes4 => uint256) public okCalls;
    mapping(uint256 => uint256) internal _lastOwed;

    constructor(StreamEscrow stream_, MockUSDC usdc_, address proxy_, address reactive_) {
        stream = stream_;
        usdc = usdc_;
        proxy = proxy_;
        reactive = reactive_;
    }

    function idsLength() external view returns (uint256) {
        return ids.length;
    }

    /// @notice Dedicated payer of the n-th stream opened by this handler.
    function payerAt(uint256 n) public pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encode("stream-handler.payer", n)))));
    }

    /// @notice Dedicated artisan of the n-th stream opened by this handler.
    function artisanAt(uint256 n) public pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encode("stream-handler.artisan", n)))));
    }

    // ——— actions ———

    function open(uint256 seed, uint256 deposit, uint256 rate, uint256 cap, uint16 bps, uint64 warranty, uint64 window)
        external
    {
        uint256 n = ids.length;
        if (n >= MAX_STREAMS) return;
        address p = payerAt(n);
        address a = artisanAt(n);
        cap = bound(cap, 1, 1_000_000e6);
        bps = uint16(bound(bps, 0, 2_000));
        deposit = bound(deposit, 0, cap - StreamTypes.retentionOf(cap, bps));
        rate = bound(rate, 0, 100e6);
        warranty = uint64(bound(warranty, 0, 30 days));
        window = seed % 3 == 0 ? 0 : uint64(bound(window, 1 hours, 3 days));
        usdc.mint(p, FUND_EACH);
        vm.prank(p);
        usdc.approve(address(stream), type(uint256).max);
        vm.prank(p);
        uint256 id = stream.open(a, deposit, rate, cap, bps, warranty, window);
        ids.push(id);
        indexOf[id] = n;
        lockedArgs[id] = cap;
        ++okCalls[StreamEscrow.open.selector];
        _observe(id);
    }

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 2 days));
    }

    function withdraw(uint256 i) external {
        (bool has, uint256 id,, address a) = _pick(i);
        if (has) _act(id, a, abi.encodeCall(stream.withdraw, (id)));
    }

    function checkIn(uint256 i) external {
        (bool has, uint256 id,, address a) = _pick(i);
        if (has) _act(id, a, abi.encodeCall(stream.checkIn, (id)));
    }

    function pause(uint256 i) external {
        (bool has, uint256 id, address p,) = _pick(i);
        if (has) _act(id, p, abi.encodeCall(stream.pause, (id)));
    }

    function resume(uint256 i) external {
        (bool has, uint256 id, address p,) = _pick(i);
        if (has) _act(id, p, abi.encodeCall(stream.resume, (id)));
    }

    function stop(uint256 i) external {
        (bool has, uint256 id, address p,) = _pick(i);
        if (has) _act(id, p, abi.encodeCall(stream.stop, (id)));
    }

    function accept(uint256 i) external {
        (bool has, uint256 id, address p,) = _pick(i);
        if (has) _act(id, p, abi.encodeCall(stream.accept, (id)));
    }

    function extend(uint256 i, uint256 amount) external {
        (bool has, uint256 id, address p,) = _pick(i);
        if (!has) return;
        uint256 add = bound(amount, 1, 100_000e6);
        if (_act(id, p, abi.encodeCall(stream.extend, (id, add)))) lockedArgs[id] += add;
    }

    function pauseForAbsence(uint256 i) external {
        (bool has, uint256 id,,) = _pick(i);
        if (has) _act(id, proxy, abi.encodeCall(stream.pauseForAbsence, (reactive, id)));
    }

    function settleRetention(uint256 i) external {
        (bool has, uint256 id,,) = _pick(i);
        if (has) _act(id, proxy, abi.encodeCall(stream.settleRetention, (reactive, id)));
    }

    // ——— internals ———

    function _pick(uint256 i) internal view returns (bool, uint256, address, address) {
        if (ids.length == 0) return (false, 0, address(0), address(0));
        uint256 n = bound(i, 0, ids.length - 1);
        return (true, ids[n], payerAt(n), artisanAt(n));
    }

    function _act(uint256 id, address caller, bytes memory data) internal returns (bool ok) {
        vm.prank(caller);
        (ok,) = address(stream).call(data);
        if (ok) ++okCalls[bytes4(data)];
        _observe(id);
    }

    function _observe(uint256 id) internal {
        uint8 st = stream.state(id);
        if (st != 2 && st != 4) {
            uint256 o = stream.owedNow(id);
            if (o < _lastOwed[id]) ++owedDecreased;
            _lastOwed[id] = o;
        }
    }
}
