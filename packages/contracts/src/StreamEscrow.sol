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
    /// @notice Retention fallback delay bounds and default: same values as DAOEscrow's claimFallback delay.
    uint64 public constant DEFAULT_RETENTION_FALLBACK_DELAY = 1 days;
    uint64 public constant MIN_RETENTION_FALLBACK_DELAY = 1 minutes;
    uint64 public constant MAX_RETENTION_FALLBACK_DELAY = 30 days;
    /// @notice Minimum flowing time an amendment must fund: extend refuses addedCap < ratePerSecond * 60 s
    ///         (ExtendTooSmall). Prevents dust amendments that would restart a CapReached stream for a few seconds.
    uint64 public constant MIN_EXTEND_SECONDS = 60;

    address public immutable token;
    /// @notice Deployer; may only tune the retention fallback delay within its bounds (no access to any fund).
    address public immutable owner;
    uint256 public streamCount;
    /// @notice Delay after the warranty end before the artisan may claim the retention itself.
    uint64 public retentionFallbackDelay = DEFAULT_RETENTION_FALLBACK_DELAY;

    mapping(uint256 => Stream) private _streams;
    /// @dev Retention fallback delay frozen in each stream at open (setRetentionFallbackDelay only affects later streams).
    mapping(uint256 => uint64) private _retentionDelay;
    /// @notice Payments that could not be pushed (recipient blocked by the token, reverting or false-returning
    ///         transfer), per recipient, all streams together. Withdrawn by the recipient with withdrawCredit().
    mapping(address => uint256) public credits;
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
        owner = msg.sender;
    }

    /// @notice Sets the retention fallback delay (owner), between MIN and MAX_RETENTION_FALLBACK_DELAY.
    function setRetentionFallbackDelay(uint64 newDelay) external {
        if (msg.sender != owner) revert NotOwner();
        if (newDelay < MIN_RETENTION_FALLBACK_DELAY || newDelay > MAX_RETENTION_FALLBACK_DELAY) {
            revert RetentionFallbackDelayOutOfRange(newDelay);
        }
        emit RetentionFallbackDelaySet(retentionFallbackDelay, newDelay);
        retentionFallbackDelay = newDelay;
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
    ///         A deposit equal to cap - retention opens the stream directly in CapReached (the warranty waits for accept).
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
            completedAt: 0,
            withdrawn: deposit,
            refunded: 0,
            state: uint8(full ? StreamState.CapReached : StreamState.Active),
            pauseReason: uint8(PauseReason.None)
        });
        _retentionDelay[streamId] = retentionFallbackDelay;

        _pull(cap);
        if (deposit > 0) _pushOrCredit(streamId, artisan, deposit);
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

    /// @notice Payer stop (Active, Paused or CapReached before accept): the artisan receives what has flowed and is
    ///         not withdrawn yet, the rest (retention included) goes back to the payer. Terminal. Never blocked by a
    ///         recipient: a payment the token refuses is credited (PaymentCredited) and withdrawn later.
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
        if (toArtisan > 0) _pushOrCredit(streamId, s.artisan, toArtisan);
        if (toPayer > 0) _pushOrCredit(streamId, s.payer, toPayer);
        emit StreamStopped(streamId, toArtisan, toPayer);
    }

    /// @notice Acceptance by the payer (Active, Paused or CapReached): the artisan receives everything except the
    ///         retention; the warranty starts now. The ONLY way into Completed.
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
        if (toArtisan > 0) _pushOrCredit(streamId, s.artisan, toArtisan);
        emit StreamAccepted(streamId, toArtisan, _warrantyEnd(s));
    }

    /// @notice Raises the cap by `addedCap` (transferred by the payer); the retention is recomputed on the new cap.
    ///         While Active, Paused or CapReached (amendment after the cap: the stream goes back to Active, accrual
    ///         and check-in window restart now). A completed (accepted) stream cannot be extended.
    function extend(uint256 streamId, uint256 addedCap) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        if (addedCap == 0) revert InvalidAmount();
        _accrue(s);
        uint8 st = s.state;
        if (st != uint8(StreamState.Active) && st != uint8(StreamState.Paused) && st != uint8(StreamState.CapReached))
        {
            revert InvalidStreamState(streamId, st);
        }
        uint256 rate = s.ratePerSecond;
        uint256 minimum =
            rate > type(uint256).max / MIN_EXTEND_SECONDS ? type(uint256).max : rate * MIN_EXTEND_SECONDS;
        if (addedCap < minimum) revert ExtendTooSmall(minimum);
        uint256 oldCap = s.cap;
        uint256 newCap = oldCap + addedCap;
        s.cap = newCap;
        s.retention = StreamTypes.retentionOf(newCap, s.retentionBps);
        bool resumed = st == uint8(StreamState.CapReached);
        if (resumed) {
            _transition(streamId, s, StreamState.Active);
            _restart(s);
        }
        _pull(addedCap);
        emit StreamExtended(streamId, oldCap, newCap);
        if (resumed) emit StreamResumed(streamId, uint64(block.timestamp));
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
        _pushOrCredit(streamId, s.artisan, amount);
        emit Withdrawn(streamId, s.artisan, amount);
    }

    // ——— any recipient ———

    /// @notice Withdraws the caller's credit (payments that could not be pushed). Checks-effects-interactions: the
    ///         credit is zeroed before the transfer; reverts (credit kept) if the transfer still fails.
    function withdrawCredit() external nonReentrant {
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NoCredit();
        credits[msg.sender] = 0;
        _push(msg.sender, amount);
        emit CreditWithdrawn(msg.sender, amount);
    }

    /// @notice The artisan checks in: restarts the check-in window; resumes a stream paused for absence.
    ///         Seconds between the missed due time and this check-in are not paid. Refused while the payer paused
    ///         the stream (PausedByPayer) and outside Active / Paused(ForAbsence).
    function checkIn(uint256 streamId) external nonReentrant {
        Stream storage s = _asArtisan(streamId);
        _accrue(s);
        uint8 st = s.state;
        uint64 nowTs = uint64(block.timestamp);
        if (st == uint8(StreamState.Paused)) {
            if (s.pauseReason != uint8(PauseReason.ForAbsence)) revert PausedByPayer(streamId);
            _transition(streamId, s, StreamState.Active);
            _restart(s);
            emit CheckedIn(streamId, s.artisan, nowTs);
            emit StreamResumed(streamId, nowTs);
            return;
        }
        if (st != uint8(StreamState.Active)) revert InvalidStreamState(streamId, st);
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
        uint256 amount = _settle(streamId, s);
        emit RetentionSettled(streamId, s.artisan, amount);
    }

    /// @notice Artisan fallback: if the relay has not settled, the artisan claims the retention (and any leftover)
    ///         once warrantyEnd + retentionDelayOf(streamId) (delay frozen at open) has passed. Settles exactly once,
    ///         whoever comes first (claimRetention or settleRetention): the second call reverts and moves no funds.
    function claimRetention(uint256 streamId) external nonReentrant {
        Stream storage s = _asArtisan(streamId);
        _accrue(s);
        if (s.state != uint8(StreamState.Completed)) revert InvalidStreamState(streamId, s.state);
        uint64 at = _claimableAt(streamId, s);
        if (block.timestamp < at) revert RetentionFallbackNotElapsed(at);
        uint256 amount = _settle(streamId, s);
        emit RetentionClaimed(streamId, s.artisan, amount);
        emit RetentionSettled(streamId, s.artisan, amount);
    }

    // ——— views ———

    /// @notice First second at which claimRetention succeeds (0 while the stream is not Completed).
    function retentionClaimableAt(uint256 streamId) external view returns (uint64) {
        Stream storage s = _known(streamId);
        return s.state == uint8(StreamState.Completed) ? _claimableAt(streamId, s) : 0;
    }

    /// @notice Retention fallback delay frozen in the stream at open.
    function retentionDelayOf(uint256 streamId) external view returns (uint64) {
        _known(streamId);
        return _retentionDelay[streamId];
    }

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

    /// @notice Derived state: CapReached as soon as time alone has reached cap - retention (never Completed: only
    ///         accept() completes a stream).
    function state(uint256 streamId) external view returns (uint8) {
        Stream storage s = _known(streamId);
        (, bool reached,) = _preview(s);
        return reached ? uint8(StreamState.CapReached) : s.state;
    }

    /// @notice End of the warranty (0 while the stream has not been accepted).
    function warrantyEndsAt(uint256 streamId) external view returns (uint64) {
        Stream storage s = _known(streamId);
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

    /// @dev Writes the streamed amount up to now; materializes CapReached when time alone reached the cap
    ///      (nothing flows any more; the warranty does not start).
    function _accrue(Stream storage s) private {
        if (s.state != uint8(StreamState.Active)) return;
        (uint256 streamed, bool reached,) = _preview(s);
        s.accruedActive = streamed;
        s.lastAccrualAt = uint64(block.timestamp);
        if (reached) {
            s.state = uint8(StreamState.CapReached);
            s.pauseReason = uint8(PauseReason.None);
        }
    }

    /// @dev Completed -> Settled; pays the retention and any leftover to the artisan. Checks-effects-interactions.
    function _settle(uint256 streamId, Stream storage s) private returns (uint256 amount) {
        _transition(streamId, s, StreamState.Settled);
        amount = s.cap - s.withdrawn;
        s.withdrawn = s.cap;
        if (amount > 0) _pushOrCredit(streamId, s.artisan, amount);
    }

    function _claimableAt(uint256 streamId, Stream storage s) private view returns (uint64) {
        return _saturatedEnd(_warrantyEnd(s), _retentionDelay[streamId]);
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

    /// @dev Strict transfer (reverts on failure): used by withdrawCredit only.
    function _push(address to, uint256 amount) private {
        _callToken(abi.encodeCall(IERC20Minimal.transfer, (to, amount)));
    }

    /// @dev Push first, credit as fallback. Never reverts: a reverting call, a false return, malformed return data
    ///      or a token without code count as a failure; the amount is then credited to `to` (PaymentCredited).
    ///      The caller has already written every effect of the payment; the reentrancy lock is held.
    function _pushOrCredit(uint256 streamId, address to, uint256 amount) internal returns (bool sent) {
        if (amount == 0) return true;
        sent = _tryTransfer(to, amount);
        if (!sent) {
            credits[to] += amount;
            emit PaymentCredited(streamId, to, amount);
        }
    }

    function _tryTransfer(address to, uint256 amount) private returns (bool) {
        if (token.code.length == 0) return false;
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20Minimal.transfer, (to, amount)));
        if (!ok) return false;
        if (ret.length == 0) return true;
        return ret.length >= 32 && abi.decode(ret, (uint256)) == 1;
    }

    /// @dev ERC20 call tolerating tokens without a return value; rejects an address without code
    ///      (same pattern as DAOEscrow._callToken).
    function _callToken(bytes memory data) private {
        if (token.code.length == 0) revert TokenTransferFailed();
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenTransferFailed();
    }
}
