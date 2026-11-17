// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IERC20Minimal} from "./interfaces/IERC20Minimal.sol";
import {IStreamEscrow} from "./interfaces/IStreamEscrow.sol";
import {StreamState, PauseReason, StreamTypes} from "./StreamTypes.sol";

/// @title StreamEscrow
/// @notice Generic continuous payment: a payer locks a cap, the artisan is paid by the second.
///         Owed = deposit + ratePerSecond * active seconds, capped at cap - retention. Paused seconds and seconds past
///         the check-in due time do not count. Nothing runs per second: amounts are computed on each write or read.
/// @dev Separate from DAOEscrow (milestone escrow), which is unchanged. The relay callbacks (pauseForAbsence,
///      settleRetention) use the same guard as DAOEscrow.releaseFunds / refundExpired: the official reactive-lib-omni
///      AbstractCallback (onlyServiceProvider + onlyCallbackSender(rvmId)). Checks-effects-interactions everywhere,
///      plus a reentrancy lock. Every rounding favours the payer.
contract StreamEscrow is AbstractCallback, IStreamEscrow {
    address public immutable token;
    uint256 public streamCount;

    mapping(uint256 => Stream) private _streams;
    uint256 private _entered = 1;

    modifier nonReentrant() {
        if (_entered != 1) revert Reentrancy();
        _entered = 2;
        _;
        _entered = 1;
    }

    /// @param token_ Streamed ERC20 token (test USDC), unique and immutable for this deployment.
    /// @param callbackProxy_ Reactive Callback Proxy of the destination chain.
    /// @param reactiveContract_ Reactive contract allowed to request pauseForAbsence / settleRetention.
    constructor(address token_, address callbackProxy_, address reactiveContract_)
        payable
        AbstractCallback(IPayable(payable(callbackProxy_)), reactiveContract_)
    {
        if (token_ == address(0) || callbackProxy_ == address(0) || reactiveContract_ == address(0)) {
            revert ZeroAddress();
        }
        token = token_;
    }

    /// @notice Callback Proxy address (library state).
    function callbackProxy() external view returns (address) {
        return address(this._SERVICE_PROVIDER());
    }

    /// @notice Reactive contract address allowed as rvmId (library state).
    function reactiveRvmId() external view returns (address) {
        return this._CALLBACK_SENDER();
    }

    /// @notice Settles the debt reported by the Callback Proxy with the gas ETH held.
    function coverDebt() external {
        _coverDebt();
    }

    // ——— payer ———

    /// @notice Opens a stream. The payer transfers exactly `cap` (deposit included); the deposit goes to the artisan
    ///         at once. retention = ceil(cap * retentionBps / 10000), retentionBps <= 2000, deposit <= cap - retention.
    function open(
        address artisan,
        uint256 deposit,
        uint256 ratePerSecond,
        uint256 cap,
        uint16 retentionBps,
        uint64 warranty,
        uint64 checkInWindow
    ) external nonReentrant returns (uint256 streamId) {
        if (artisan == address(0)) revert ZeroAddress();
        if (artisan == msg.sender || artisan == address(this)) revert InvalidArtisan();
        if (retentionBps > StreamTypes.MAX_RETENTION_BPS) revert RetentionTooHigh(retentionBps);
        if (cap == 0) revert InvalidAmount();
        uint256 retention = StreamTypes.retentionOf(cap, retentionBps);
        if (deposit > cap - retention) revert InvalidAmount();

        uint64 nowTs = uint64(block.timestamp);
        bool full = deposit == cap - retention;
        streamId = ++streamCount;
        _streams[streamId] = Stream({
            payer: msg.sender,
            artisan: artisan,
            deposit: deposit,
            ratePerSecond: ratePerSecond,
            cap: cap,
            retention: retention,
            retentionBps: retentionBps,
            warranty: warranty,
            checkInWindow: checkInWindow,
            startedAt: nowTs,
            lastAccrualAt: nowTs,
            accruedActive: 0,
            lastCheckInAt: nowTs,
            completedAt: full ? nowTs : 0,
            withdrawn: deposit,
            refunded: 0,
            state: uint8(full ? StreamState.Completed : StreamState.Active),
            pauseReason: uint8(PauseReason.None)
        });

        _pull(cap);
        if (deposit > 0) _push(artisan, deposit);
        emit StreamOpened(
            streamId, msg.sender, artisan, cap, deposit, ratePerSecond, retention, warranty, checkInWindow
        );
        if (deposit > 0) emit Withdrawn(streamId, artisan, deposit);
    }

    /// @notice Payer pause: Active -> Paused(ByPayer). Paused seconds are not paid.
    function pause(uint256 streamId) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        _accrue(s);
        _transition(streamId, s, StreamState.Paused);
        s.pauseReason = uint8(PauseReason.ByPayer);
        emit StreamPaused(streamId, uint8(PauseReason.ByPayer), uint64(block.timestamp));
    }

    /// @notice Payer resume, whatever the pause reason: Paused -> Active. Restarts the check-in window.
    function resume(uint256 streamId) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        _transition(streamId, s, StreamState.Active);
        _restart(s);
        emit StreamResumed(streamId, uint64(block.timestamp));
    }

    /// @notice Payer stop: the artisan receives what has flowed and is not withdrawn yet, the rest (retention
    ///         included) goes back to the payer. Terminal.
    function stop(uint256 streamId) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        _accrue(s);
        _transition(streamId, s, StreamState.Stopped);
        uint256 owedAmount = s.deposit + s.accruedActive;
        uint256 toArtisan = owedAmount - s.withdrawn;
        uint256 toPayer = s.cap - owedAmount;
        s.withdrawn = owedAmount;
        s.refunded = toPayer;
        s.pauseReason = uint8(PauseReason.None);
        if (toArtisan > 0) _push(s.artisan, toArtisan);
        if (toPayer > 0) _push(s.payer, toPayer);
        emit StreamStopped(streamId, toArtisan, toPayer);
    }

    /// @notice Early acceptance: the artisan receives everything except the retention; the warranty starts now.
    function accept(uint256 streamId) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        _accrue(s);
        _transition(streamId, s, StreamState.Completed);
        uint256 limit = s.cap - s.retention;
        uint256 toArtisan = limit - s.withdrawn;
        s.accruedActive = limit - s.deposit;
        s.withdrawn = limit;
        s.completedAt = uint64(block.timestamp);
        s.pauseReason = uint8(PauseReason.None);
        if (toArtisan > 0) _push(s.artisan, toArtisan);
        emit StreamAccepted(streamId, toArtisan, _warrantyEnd(s));
    }

    /// @notice Raises the cap by `addedCap` (transferred by the payer); the retention is recomputed on the new cap.
    ///         Only while Active or Paused (a completed stream cannot be extended).
    function extend(uint256 streamId, uint256 addedCap) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        if (addedCap == 0) revert InvalidAmount();
        _accrue(s);
        uint8 st = s.state;
        if (st != uint8(StreamState.Active) && st != uint8(StreamState.Paused)) revert InvalidStreamState(streamId, st);
        uint256 oldCap = s.cap;
        uint256 newCap = oldCap + addedCap;
        s.cap = newCap;
        s.retention = StreamTypes.retentionOf(newCap, s.retentionBps);
        _pull(addedCap);
        emit StreamExtended(streamId, oldCap, newCap);
    }

    // ——— artisan ———

    /// @notice The artisan withdraws what has flowed and is not withdrawn yet. Returns 0 when nothing is due.
    function withdraw(uint256 streamId) external nonReentrant returns (uint256 amount) {
        Stream storage s = _asArtisan(streamId);
        _accrue(s);
        uint8 st = s.state;
        if (st == uint8(StreamState.Stopped) || st == uint8(StreamState.Settled)) {
            revert InvalidStreamState(streamId, st);
        }
        uint256 owedAmount = s.deposit + s.accruedActive;
        amount = owedAmount - s.withdrawn;
        if (amount == 0) return 0;
        s.withdrawn = owedAmount;
        _push(s.artisan, amount);
        emit Withdrawn(streamId, s.artisan, amount);
    }

    /// @notice The artisan checks in: restarts the check-in window; resumes a stream paused for absence.
    ///         Seconds between the missed due time and this check-in are not paid.
    function checkIn(uint256 streamId) external nonReentrant {
        Stream storage s = _asArtisan(streamId);
        _accrue(s);
        uint8 st = s.state;
        uint64 nowTs = uint64(block.timestamp);
        if (st == uint8(StreamState.Paused) && s.pauseReason == uint8(PauseReason.ForAbsence)) {
            _transition(streamId, s, StreamState.Active);
            _restart(s);
            emit CheckedIn(streamId, s.artisan, nowTs);
            emit StreamResumed(streamId, nowTs);
            return;
        }
        if (st != uint8(StreamState.Active) && st != uint8(StreamState.Paused)) revert InvalidStreamState(streamId, st);
        s.lastCheckInAt = nowTs;
        s.lastAccrualAt = nowTs;
        emit CheckedIn(streamId, s.artisan, nowTs);
    }

    // ——— relay (Reactive callbacks) ———

    /// @notice Relay: records an absence (Active -> Paused(ForAbsence)) once the check-in due time has passed.
    /// @param rvmId replaced by the network with the reactive contract that requested the callback.
    function pauseForAbsence(address rvmId, uint256 streamId)
        external
        nonReentrant
        onlyServiceProvider
        onlyCallbackSender(rvmId)
    {
        Stream storage s = _known(streamId);
        _accrue(s);
        if (s.state != uint8(StreamState.Active)) revert InvalidStreamState(streamId, s.state);
        if (s.checkInWindow == 0) revert CheckInNotOverdue(0);
        uint256 due = uint256(s.lastCheckInAt) + s.checkInWindow;
        if (block.timestamp <= due) revert CheckInNotOverdue(uint64(due));
        _transition(streamId, s, StreamState.Paused);
        s.pauseReason = uint8(PauseReason.ForAbsence);
        emit StreamPaused(streamId, uint8(PauseReason.ForAbsence), uint64(block.timestamp));
    }

    /// @notice Relay: after the warranty of a completed stream, pays the retention and any leftover to the artisan.
    function settleRetention(address rvmId, uint256 streamId)
        external
        nonReentrant
        onlyServiceProvider
        onlyCallbackSender(rvmId)
    {
        Stream storage s = _known(streamId);
        _accrue(s);
        if (s.state != uint8(StreamState.Completed)) revert InvalidStreamState(streamId, s.state);
        uint64 endsAt = _warrantyEnd(s);
        if (block.timestamp < endsAt) revert WarrantyNotElapsed(endsAt);
        _transition(streamId, s, StreamState.Settled);
        uint256 amount = s.cap - s.withdrawn;
        s.withdrawn = s.cap;
        address artisan = s.artisan;
        if (amount > 0) _push(artisan, amount);
        emit RetentionSettled(streamId, artisan, amount);
    }

    // ——— views ———

    /// @notice Stored stream (state may lag behind state(streamId) until the next write).
    function streamOf(uint256 streamId) external view returns (Stream memory) {
        return _known(streamId);
    }

    /// @notice Cumulative amount due to the artisan now (withdrawn part included). Stopped: frozen at the stop;
    ///         Settled: the whole cap.
    function owedNow(uint256 streamId) external view returns (uint256) {
        Stream storage s = _known(streamId);
        uint8 st = s.state;
        if (st == uint8(StreamState.Stopped)) return s.withdrawn;
        if (st == uint8(StreamState.Settled)) return s.cap;
        (uint256 streamed,,) = _preview(s);
        return s.deposit + streamed;
    }

    /// @notice Derived state: Completed as soon as time alone has reached cap - retention.
    function state(uint256 streamId) external view returns (uint8) {
        Stream storage s = _known(streamId);
        (, bool reached,) = _preview(s);
        return reached ? uint8(StreamState.Completed) : s.state;
    }

    /// @notice End of the warranty (0 while the stream is not completed).
    function warrantyEndsAt(uint256 streamId) external view returns (uint64) {
        Stream storage s = _known(streamId);
        (, bool reached, uint64 reachedAt) = _preview(s);
        if (reached) return _saturatedEnd(reachedAt, s.warranty);
        if (s.state == uint8(StreamState.Completed) || s.state == uint8(StreamState.Settled)) return _warrantyEnd(s);
        return 0;
    }

    // ——— internals ———

    function _known(uint256 streamId) private view returns (Stream storage s) {
        s = _streams[streamId];
        if (s.payer == address(0)) revert UnknownStream(streamId);
    }

    function _asPayer(uint256 streamId) private view returns (Stream storage s) {
        s = _known(streamId);
        if (msg.sender != s.payer) revert NotPayer();
    }

    function _asArtisan(uint256 streamId) private view returns (Stream storage s) {
        s = _known(streamId);
        if (msg.sender != s.artisan) revert NotArtisan();
    }

    function _transition(uint256 streamId, Stream storage s, StreamState to) private {
        if (!StreamTypes.canTransition(StreamState(s.state), to)) revert InvalidStreamState(streamId, s.state);
        s.state = uint8(to);
    }

    /// @dev Back to Active: no pause reason, accrual and check-in window restart now.
    function _restart(Stream storage s) private {
        uint64 nowTs = uint64(block.timestamp);
        s.pauseReason = uint8(PauseReason.None);
        s.lastAccrualAt = nowTs;
        s.lastCheckInAt = nowTs;
    }

    function _room(Stream storage s) private view returns (uint256) {
        return s.cap - s.retention - s.deposit;
    }

    /// @dev Streamed amount at this instant, without writing.
    function _preview(Stream storage s) private view returns (uint256 streamed, bool reached, uint64 reachedAt) {
        if (s.state != uint8(StreamState.Active)) return (s.accruedActive, false, 0);
        uint64 end = StreamTypes.activeEnd(uint64(block.timestamp), s.lastCheckInAt, s.checkInWindow);
        return StreamTypes.accrued(s.accruedActive, _room(s), s.ratePerSecond, s.lastAccrualAt, end);
    }

    /// @dev Writes the streamed amount up to now; materializes Completed when time alone reached the cap.
    function _accrue(Stream storage s) private {
        if (s.state != uint8(StreamState.Active)) return;
        (uint256 streamed, bool reached, uint64 reachedAt) = _preview(s);
        s.accruedActive = streamed;
        s.lastAccrualAt = uint64(block.timestamp);
        if (reached) {
            s.state = uint8(StreamState.Completed);
            s.completedAt = reachedAt;
            s.pauseReason = uint8(PauseReason.None);
        }
    }

    function _warrantyEnd(Stream storage s) private view returns (uint64) {
        return _saturatedEnd(s.completedAt, s.warranty);
    }

    function _saturatedEnd(uint64 from, uint64 warranty) private pure returns (uint64) {
        uint256 end = uint256(from) + warranty;
        return end > type(uint64).max ? type(uint64).max : uint64(end);
    }

    /// @dev Pulls `amount` from the payer; rejects fee-on-transfer tokens (exact balance variation).
    function _pull(uint256 amount) private {
        if (token.code.length == 0) revert TokenTransferFailed();
        uint256 before = IERC20Minimal(token).balanceOf(address(this));
        _callToken(abi.encodeCall(IERC20Minimal.transferFrom, (msg.sender, address(this), amount)));
        if (IERC20Minimal(token).balanceOf(address(this)) - before != amount) revert TokenTransferFailed();
    }

    function _push(address to, uint256 amount) private {
        _callToken(abi.encodeCall(IERC20Minimal.transfer, (to, amount)));
    }

    /// @dev ERC20 call tolerating tokens without a return value; rejects an address without code
    ///      (same pattern as DAOEscrow._callToken).
    function _callToken(bytes memory data) private {
        if (token.code.length == 0) revert TokenTransferFailed();
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenTransferFailed();
    }
}
