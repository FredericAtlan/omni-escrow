// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {StreamEscrow} from "../../src/StreamEscrow.sol";
import {StreamTypes} from "../../src/StreamTypes.sol";
import {IStreamEscrow} from "../../src/interfaces/IStreamEscrow.sol";
import {BlacklistToken} from "../mocks/BlacklistToken.sol";

/// @notice Invariant handler: random bounded actions on StreamEscrow, the token blacklist included.
/// @dev Every stream has its OWN payer and artisan (fresh addresses, funded once with FUND_EACH), so a balance seen on
///      those addresses, or a credit owed to them, can only come from that stream. The locked amount is measured
///      independently of the contract: the `cap` argument of `open` plus the `addedCap` argument of each successful
///      `extend`. Credits are measured from the PaymentCredited / CreditWithdrawn logs, never from storage.
contract StreamHandler is Test {
    uint256 public constant FUND_EACH = 1e30;
    uint256 public constant MAX_STREAMS = 12;

    StreamEscrow internal stream;
    BlacklistToken internal usdc;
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
    /// @notice Payments credited instead of pushed (coverage report).
    uint256 public creditEvents;
    mapping(uint256 => uint256) internal _lastOwed;
    /// @notice Independent ledger of what the contract holds because of each stream (credits of its dedicated payer
    ///         and artisan included), measured from the REAL token balance of the contract: every action touches
    ///         one stream only, so the balance variation around it belongs to that stream.
    mapping(uint256 => uint256) public heldLedger;
    mapping(uint256 => uint256) public inLedger;
    mapping(uint256 => uint256) public outLedger;
    /// @notice Pending credits of the stream's artisan / payer, from the logs only.
    mapping(uint256 => uint256) public creditArtisanLedger;
    mapping(uint256 => uint256) public creditPayerLedger;

    constructor(StreamEscrow stream_, BlacklistToken usdc_, address proxy_, address reactive_) {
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
        cap = bound(cap, stream.MIN_CAP(), 1_000_000e6);
        bps = uint16(bound(bps, 0, StreamTypes.MAX_RETENTION_BPS));
        // Mostly partial deposits; a deposit equal to the cap (opens in CapReached) now and then.
        deposit = seed % 7 == 1 ? cap : bound(deposit, 0, cap);
        rate = deposit == cap ? bound(rate, 0, 100e6) : bound(rate, 1, 100e6); // rate 0 only on a full deposit (ZeroRate)
        warranty = uint64(bound(warranty, 0, 30 days));
        window = seed % 3 == 0 ? 0 : uint64(bound(window, stream.MIN_CHECKIN_WINDOW(), 3 days));
        usdc.mint(p, FUND_EACH);
        vm.prank(p);
        usdc.approve(address(stream), type(uint256).max);
        uint256 before = usdc.balanceOf(address(stream));
        vm.recordLogs();
        vm.prank(p);
        uint256 id = stream.open(a, deposit, rate, cap, bps, warranty, window);
        ids.push(id);
        indexOf[id] = n;
        lockedArgs[id] = cap;
        _book(id, before);
        _readCredits(id, n);
        ++okCalls[StreamEscrow.open.selector];
        _observe(id);
    }

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 2 days));
    }

    /// @notice Long jump (up to 10 days) so the tacit-acceptance delay and warranties can elapse.
    function warpLong(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1 days, 10 days));
    }

    /// @notice M1: the artisan completes a stream left in CapReached past TACIT_ACCEPTANCE_DELAY.
    function completeByTacitAcceptance(uint256 i) external {
        (bool has, uint256 id,, address a) = _pick(i);
        if (has) _act(id, a, abi.encodeCall(stream.completeByTacitAcceptance, (id)));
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
        // At least the minimum amendment (ratePerSecond * MIN_EXTEND_SECONDS), so most extensions are accepted.
        uint256 minAdd = stream.streamOf(id).ratePerSecond * stream.MIN_EXTEND_SECONDS();
        uint256 add = bound(amount, minAdd == 0 ? 1 : minAdd, minAdd + 100_000e6);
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

    /// @notice Artisan fallback on the retention (relay silent).
    function claimRetention(uint256 i) external {
        (bool has, uint256 id,, address a) = _pick(i);
        if (has) _act(id, a, abi.encodeCall(stream.claimRetention, (id)));
    }

    /// @notice The token blacklists / unblacklists the artisan or the payer of a stream.
    function setBlocked(uint256 i, bool artisanSide, bool on) external {
        (bool has,, address p, address a) = _pick(i);
        if (!has) return;
        address who = artisanSide ? a : p;
        if (on) usdc.blockAddress(who);
        else usdc.unblockAddress(who);
    }

    /// @notice The artisan or the payer of a stream withdraws its credit.
    function withdrawCredit(uint256 i, bool artisanSide) external {
        (bool has, uint256 id, address p, address a) = _pick(i);
        if (has) _act(id, artisanSide ? a : p, abi.encodeCall(stream.withdrawCredit, ()));
    }

    // ——— internals ———

    function _pick(uint256 i) internal view returns (bool, uint256, address, address) {
        if (ids.length == 0) return (false, 0, address(0), address(0));
        uint256 n = bound(i, 0, ids.length - 1);
        return (true, ids[n], payerAt(n), artisanAt(n));
    }

    function _act(uint256 id, address caller, bytes memory data) internal returns (bool ok) {
        uint256 before = usdc.balanceOf(address(stream));
        vm.recordLogs();
        vm.prank(caller);
        (ok,) = address(stream).call(data);
        if (ok) ++okCalls[bytes4(data)];
        _book(id, before);
        _readCredits(id, indexOf[id]);
        _observe(id);
    }

    /// @dev Books the real contract balance variation of one action on the stream it touched.
    function _book(uint256 id, uint256 before) internal {
        uint256 afterBal = usdc.balanceOf(address(stream));
        if (afterBal >= before) {
            heldLedger[id] += afterBal - before;
            inLedger[id] += afterBal - before;
        } else {
            heldLedger[id] -= before - afterBal;
            outLedger[id] += before - afterBal;
        }
    }

    /// @dev Credit ledger from the recorded logs of the last action (dedicated addresses: one stream each).
    function _readCredits(uint256 id, uint256 n) internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        address a = artisanAt(n);
        for (uint256 k; k < logs.length; ++k) {
            Vm.Log memory l = logs[k];
            if (l.emitter != address(stream) || l.topics.length == 0) continue;
            if (l.topics[0] == IStreamEscrow.PaymentCredited.selector) {
                address to = address(uint160(uint256(l.topics[2])));
                uint256 amount = abi.decode(l.data, (uint256));
                if (to == a) creditArtisanLedger[id] += amount;
                else creditPayerLedger[id] += amount;
                ++creditEvents;
            } else if (l.topics[0] == IStreamEscrow.CreditWithdrawn.selector) {
                address to = address(uint160(uint256(l.topics[1])));
                uint256 amount = abi.decode(l.data, (uint256));
                if (to == a) creditArtisanLedger[id] -= amount;
                else creditPayerLedger[id] -= amount;
            }
        }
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
