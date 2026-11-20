// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IERC20Minimal} from "./interfaces/IERC20Minimal.sol";
import {IStreamEscrow} from "./interfaces/IStreamEscrow.sol";
import {StreamState, PauseReason, StreamTypes} from "./StreamTypes.sol";

/// @title StreamEscrow
/// @notice Generic continuous payment: a payer locks a cap, the artisan earns by the second.
///         earned = deposit + ratePerSecond * active seconds, capped at cap. Paused seconds and seconds past the
///         check-in due time do not count. Pro-rata retention (audit fix M1): the artisan may withdraw
///         floor(earned * (10000 - retentionBps) / 10000); the rest of what is earned is retained until the end of the
///         warranty. Nothing runs per second: amounts are computed on each write or read.
///         The retention is a DEFERRED PAYMENT, not an on-chain guarantee: no function returns it to the payer once
///         it is earned. Whatever the outcome (accept, tacit acceptance, stop, payer pause expiry), the earned
///         retention is paid to the artisan after the warranty. During the warranty the payer's only leverage is
///         time (the artisan waits) and off-chain recourse; there is no dispute or withhold path in this contract.
/// @dev Separate from DAOEscrow (milestone escrow). The relay callbacks (pauseForAbsence, settleRetention) use the
///      same guard as DAOEscrow.releaseFunds / refundExpired: the official reactive-lib-omni AbstractCallback
///      (onlyServiceProvider + onlyCallbackSender(rvmId)). Checks-effects-interactions everywhere, plus a reentrancy
///      lock. Retention rounding always favours the retention (never the withdrawal).
contract StreamEscrow is AbstractCallback, IStreamEscrow {
    /// @notice Retention fallback delay bounds and default: same values as DAOEscrow's claimFallback delay.
    uint64 public constant DEFAULT_RETENTION_FALLBACK_DELAY = 1 days;
    uint64 public constant MIN_RETENTION_FALLBACK_DELAY = 1 minutes;
    uint64 public constant MAX_RETENTION_FALLBACK_DELAY = 30 days;
    /// @notice Minimum flowing time an amendment must fund: extend refuses addedCap < ratePerSecond * 60 s
    ///         (ExtendTooSmall). Prevents dust amendments that would restart a CapReached stream for a few seconds.
    uint64 public constant MIN_EXTEND_SECONDS = 60;
    /// @notice Smallest cap accepted by open (token base units: 0.01 test USDC with 6 decimals). Anti-spam: each
    ///         stream may cost the relay CRON work and billed callbacks, so a stream must lock a meaningful amount.
    uint256 public constant MIN_CAP = 10_000;
    /// @notice Shortest non-zero check-in window accepted by open (M2). 0 still disables check-in.
    uint64 public constant MIN_CHECKIN_WINDOW = 60;
    /// @notice Longest warranty accepted by open (M4).
    uint64 public constant MAX_WARRANTY = 730 days;
    /// @notice Delay after CapReached after which the artisan may complete the stream by tacit acceptance (M1).
    ///         Counted from the FIRST time the cap was reached: an extend() from CapReached does not restart it.
    uint64 public constant TACIT_ACCEPTANCE_DELAY = 7 days;
    /// @notice Total time a payer may keep a stream paused (all its payer pauses together). Once it is used up, the
    ///         artisan may end a payer-paused stream with stopAfterPayerPause (same effects as stop()), so a payer
    ///         cannot freeze the earned retention forever.
    uint64 public constant MAX_PAYER_PAUSE = 30 days;
    /// @notice Smallest depositGas top-up (audit M3). Every top-up event costs the relay a billed reaction and may
    ///         restart billed callbacks for the exhausted entries, so a top-up must at least fund what it can trigger:
    ///         0.001 ETH = two default callback fees (DEFAULT_CALLBACK_FEE, 0.0005 ETH: one callback and a
    ///         retry each), far below the deployment top-ups (0.02 to 0.05 ETH). A plain transfer (receive) still adds
    ///         any amount but emits nothing, so it never wakes the relay.
    uint256 public constant MIN_GAS_DEPOSIT = 0.001 ether;
    /// @notice Callback fee charged by open() by default (msg.value), kept in the gas reserve that pays the relay
    ///         callbacks (audit M4, same value and bounds as DAOEscrow.lock): whoever opens a stream pays for the
    ///         callbacks it may cost (absence pauses, retention settlement), so mass-produced small streams fund the
    ///         shared reserve instead of draining it. Never refunded.
    uint256 public constant DEFAULT_CALLBACK_FEE = 0.0005 ether;
    /// @notice Highest callback fee the owner may set.
    uint256 public constant MAX_CALLBACK_FEE = 0.01 ether;

    address public immutable token;
    /// @notice Deployer; may only tune the retention fallback delay and the callback fee within their bounds (no access
    ///         to any fund).
    address public immutable owner;
    uint256 public streamCount;
    /// @notice Delay after the warranty end before the artisan may claim the retention itself.
    uint64 public retentionFallbackDelay = DEFAULT_RETENTION_FALLBACK_DELAY;
    /// @notice Exact msg.value open() requires (audit M4). Set by the owner within [0, MAX_CALLBACK_FEE]; a change
    ///         only applies to later opens.
    uint256 public callbackFee = DEFAULT_CALLBACK_FEE;

    mapping(uint256 => Stream) private _streams;
    /// @dev Retention fallback delay frozen in each stream at open (setRetentionFallbackDelay only affects later streams).
    mapping(uint256 => uint64) private _retentionDelay;
    /// @dev Start of the current payer pause (0 while the stream is not paused by its payer).
    mapping(uint256 => uint64) private _payerPausedAt;
    /// @dev Seconds of payer pause already ended (resumed), all pauses of the stream together.
    mapping(uint256 => uint64) private _payerPausedFor;
    /// @dev First time the stream reached its cap, kept across extend() (start of the tacit-acceptance delay).
    mapping(uint256 => uint64) private _firstCapReachedAt;
    /// @notice Payments that could not be pushed (recipient blocked by the token, reverting or false-returning
    ///         transfer), per recipient, all streams together. Withdrawn by the recipient with withdrawCredit().
    mapping(address => uint256) public credits;
    /// @inheritdoc IStreamEscrow
    uint256 public totalOwed;
    uint256 private _entered = 1;

    /// @notice The owner changed the callback fee of open() (audit M4).
    event CallbackFeeSet(uint256 oldFee, uint256 newFee);
    /// @notice open() with msg.value different from callbackFee.
    error CallbackFeeMismatch(uint256 required, uint256 sent);
    /// @notice setCallbackFee above MAX_CALLBACK_FEE.
    error CallbackFeeOutOfRange(uint256 fee);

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

    /// @notice Sets the callback fee charged by open() (owner), within [0, MAX_CALLBACK_FEE]; later opens only.
    function setCallbackFee(uint256 newFee) external {
        if (msg.sender != owner) revert NotOwner();
        if (newFee > MAX_CALLBACK_FEE) revert CallbackFeeOutOfRange(newFee);
        emit CallbackFeeSet(callbackFee, newFee);
        callbackFee = newFee;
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

    /// @notice Tops up the callback gas reserve (anyone). Settles the Callback Proxy debt first when the balance allows
    ///         it, then emits GasToppedUp: the relay then watches again the streams whose attempts ran out (audit M9).
    ///         A plain transfer (receive) also adds gas but emits nothing. At least MIN_GAS_DEPOSIT (audit M3).
    function depositGas() external payable {
        if (msg.value == 0) revert InvalidAmount();
        if (msg.value < MIN_GAS_DEPOSIT) revert GasDepositTooSmall(msg.value, MIN_GAS_DEPOSIT);
        uint256 debt = _SERVICE_PROVIDER.debt(address(this));
        if (debt != 0 && address(this).balance >= debt) _coverDebt();
        emit GasToppedUp(msg.sender, msg.value, address(this).balance);
    }

    // ——— payer ———

    /// @notice Opens a stream. The payer transfers exactly `cap` (deposit included). The deposit counts as earned at
    ///         once: its withdrawable part (deposit minus its pro-rata retention) goes to the artisan now.
    ///         Bounds: MIN_CAP <= cap, deposit <= cap, retentionBps <= 2000, warranty <= MAX_WARRANTY,
    ///         checkInWindow == 0 or >= MIN_CHECKIN_WINDOW, ratePerSecond > 0 unless deposit == cap (ZeroRate). A
    ///         deposit equal to cap opens directly in CapReached. msg.value must equal callbackFee (audit M4): the fee
    ///         stays in the callback gas reserve.
    function open(
        address artisan,
        uint256 deposit,
        uint256 ratePerSecond,
        uint256 cap,
        uint16 retentionBps,
        uint64 warranty,
        uint64 checkInWindow
    ) external payable nonReentrant returns (uint256 streamId) {
        if (msg.value != callbackFee) revert CallbackFeeMismatch(callbackFee, msg.value);
        if (artisan == address(0)) revert ZeroAddress();
        if (artisan == msg.sender || artisan == address(this)) revert InvalidArtisan();
        if (retentionBps > StreamTypes.MAX_RETENTION_BPS) revert RetentionTooHigh(retentionBps);
        if (cap == 0) revert InvalidAmount();
        if (cap < MIN_CAP) revert CapTooSmall(cap, MIN_CAP);
        if (ratePerSecond == 0 && deposit < cap) revert ZeroRate();
        if (deposit > cap) revert InvalidAmount();
        if (warranty > MAX_WARRANTY) revert WarrantyTooLong(warranty, MAX_WARRANTY);
        if (checkInWindow != 0 && checkInWindow < MIN_CHECKIN_WINDOW) {
            revert CheckInWindowTooShort(checkInWindow, MIN_CHECKIN_WINDOW);
        }
        uint256 retention = StreamTypes.retentionOf(cap, retentionBps);
        uint256 paidNow = StreamTypes.withdrawableOf(deposit, retentionBps);

        uint64 nowTs = uint64(block.timestamp);
        bool full = deposit == cap;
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
            withdrawn: paidNow,
            refunded: 0,
            state: uint8(full ? StreamState.CapReached : StreamState.Active),
            pauseReason: uint8(PauseReason.None),
            capReachedAt: full ? nowTs : 0
        });
        _retentionDelay[streamId] = retentionFallbackDelay;

        _pull(cap);
        // F2: StreamOpened first, so that an indexer knows the stream before any payment event (PaymentCredited).
        emit StreamOpened(
            streamId, msg.sender, artisan, cap, deposit, ratePerSecond, retention, warranty, checkInWindow
        );
        if (paidNow > 0) {
            _pushOrCredit(streamId, artisan, paidNow);
            emit Withdrawn(streamId, artisan, paidNow);
        }
    }

    /// @notice Payer pause: Active -> Paused(ByPayer). Paused seconds are not paid. Payer pauses are bounded: once
    ///         they add up to MAX_PAYER_PAUSE, the artisan may end the stream (stopAfterPayerPause).
    function pause(uint256 streamId) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        _accrue(s);
        _transition(streamId, s, StreamState.Paused);
        s.pauseReason = uint8(PauseReason.ByPayer);
        _payerPausedAt[streamId] = uint64(block.timestamp);
        emit StreamPaused(streamId, uint8(PauseReason.ByPayer), uint64(block.timestamp));
    }

    /// @notice Payer resume, whatever the pause reason: Paused -> Active. Restarts the check-in window.
    ///         Paused only (audit v3 control): from CapReached it would put back to Active a stream whose cap is
    ///         earned, and the payer could repeat it to push tacit acceptance back for ever. Only extend() leaves
    ///         CapReached for Active.
    function resume(uint256 streamId) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        if (s.state != uint8(StreamState.Paused)) revert InvalidStreamState(streamId, s.state);
        _endPayerPause(streamId, s);
        _transition(streamId, s, StreamState.Active);
        _restart(s);
        emit StreamResumed(streamId, uint64(block.timestamp));
    }

    /// @notice Payer stop (Active, Paused or CapReached before acceptance). The payer gets back only the unearned
    ///         part (cap - earned). The artisan receives the withdrawable part of what was earned and not withdrawn
    ///         yet. The retention already earned stays held for the warranty, counted from now (RetentionHeld), and is
    ///         then paid to the artisan by settleRetention / claimRetention. Never blocked by a recipient: a payment
    ///         the token refuses is credited (PaymentCredited) and withdrawn later.
    function stop(uint256 streamId) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        _stop(streamId, s);
    }

    /// @notice Artisan exit from a payer pause that lasted too long: once the payer pauses of the stream add up to
    ///         MAX_PAYER_PAUSE, the artisan may stop a stream paused by its payer. Same effects as the payer's stop():
    ///         the payer gets back the unearned part, the artisan gets the withdrawable part, and the earned
    ///         retention is held for the warranty (RetentionHeld) and then paid to the artisan.
    function stopAfterPayerPause(uint256 streamId) external nonReentrant {
        Stream storage s = _asArtisan(streamId);
        if (s.state != uint8(StreamState.Paused) || s.pauseReason != uint8(PauseReason.ByPayer)) {
            revert InvalidStreamState(streamId, s.state);
        }
        uint64 at = _payerPauseExpiry(streamId);
        if (block.timestamp < at) revert PayerPauseNotExpired(at);
        emit PayerPauseExpired(streamId, uint64(block.timestamp));
        _stop(streamId, s);
    }

    /// @dev stop() body, shared with stopAfterPayerPause.
    function _stop(uint256 streamId, Stream storage s) private {
        _accrue(s);
        _transition(streamId, s, StreamState.Stopped);
        uint256 earned = s.deposit + s.accruedActive;
        uint256 payableTotal = StreamTypes.withdrawableOf(earned, s.retentionBps);
        uint256 toArtisan = payableTotal - s.withdrawn;
        uint256 toPayer = s.cap - earned;
        uint256 retained = earned - payableTotal;
        s.withdrawn = payableTotal;
        s.refunded = toPayer;
        s.pauseReason = uint8(PauseReason.None);
        if (retained > 0) s.completedAt = uint64(block.timestamp);
        if (toArtisan > 0) _pushOrCredit(streamId, s.artisan, toArtisan);
        if (toPayer > 0) _pushOrCredit(streamId, s.payer, toPayer);
        if (retained > 0) emit RetentionHeld(streamId, retained, _warrantyEnd(s));
        emit StreamStopped(streamId, toArtisan, toPayer);
    }

    /// @notice Acceptance by the payer (Active, Paused or CapReached): the artisan receives everything except the
    ///         retention; the warranty starts now. With a zero retention (retentionBps = 0) nothing is held: the
    ///         stream is settled at once (StreamAccepted then RetentionSettled with amount 0), no warranty is watched
    ///         and no settleRetention callback is needed (audit L8).
    function accept(uint256 streamId) external nonReentrant {
        Stream storage s = _asPayer(streamId);
        _accrue(s);
        uint256 toArtisan = _complete(streamId, s);
        emit StreamAccepted(streamId, toArtisan, _warrantyEnd(s));
        _settleIfNothingHeld(streamId, s);
    }

    /// @notice Tacit acceptance: once a stream has stayed in CapReached for TACIT_ACCEPTANCE_DELAY with neither
    ///         accept() nor stop(), the artisan completes it. Same effects as accept() (warranty starts now).
    function completeByTacitAcceptance(uint256 streamId) external nonReentrant {
        Stream storage s = _asArtisan(streamId);
        _accrue(s);
        if (s.state != uint8(StreamState.CapReached)) revert InvalidStreamState(streamId, s.state);
        uint64 readyAt = _tacitReadyAt(streamId, s);
        if (block.timestamp < readyAt) revert TacitAcceptanceNotReady(readyAt);
        uint256 toArtisan = _complete(streamId, s);
        emit TacitlyAccepted(streamId, uint64(block.timestamp));
        emit StreamAccepted(streamId, toArtisan, _warrantyEnd(s));
        _settleIfNothingHeld(streamId, s);
    }

    /// @notice Raises the cap by `addedCap` (transferred by the payer); the retention is recomputed on the new cap.
    ///         While Active, Paused or CapReached (amendment after the cap: the stream goes back to Active, accrual
    ///         and check-in window restart now). A completed (accepted) stream cannot be extended.
    ///         An amendment from CapReached does not restart the tacit-acceptance delay: it stays counted from the
    ///         first time the cap was reached (the artisan completes as soon as the new cap is reached, if that delay
    ///         has passed). It needs a non-zero rate, otherwise the stream would never reach its new cap.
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
        if (st == uint8(StreamState.CapReached) && rate == 0) revert ExtendTooSmall(type(uint256).max);
        uint256 minimum =
            rate > type(uint256).max / MIN_EXTEND_SECONDS ? type(uint256).max : rate * MIN_EXTEND_SECONDS;
        if (addedCap < minimum) revert ExtendTooSmall(minimum);
        uint256 oldCap = s.cap;
        uint256 newCap = oldCap + addedCap;
        s.cap = newCap;
        s.retention = StreamTypes.retentionOf(newCap, s.retentionBps);
        bool resumed = st == uint8(StreamState.CapReached);
        if (resumed) {
            if (_firstCapReachedAt[streamId] == 0) _firstCapReachedAt[streamId] = s.capReachedAt;
            s.state = uint8(StreamState.Active); // the one way out of CapReached to Active (see _transition)
            _restart(s);
            s.capReachedAt = 0;
        }
        _pull(addedCap);
        emit StreamExtended(streamId, oldCap, newCap);
        if (resumed) emit StreamResumed(streamId, uint64(block.timestamp));
    }

    // ——— artisan ———

    /// @notice The artisan withdraws floor(earned * (10000 - retentionBps) / 10000) minus what was already withdrawn.
    ///         Returns 0 when nothing is due.
    function withdraw(uint256 streamId) external nonReentrant returns (uint256 amount) {
        Stream storage s = _asArtisan(streamId);
        _accrue(s);
        uint8 st = s.state;
        if (st == uint8(StreamState.Stopped) || st == uint8(StreamState.Settled)) {
            revert InvalidStreamState(streamId, st);
        }
        uint256 payableTotal = StreamTypes.withdrawableOf(s.deposit + s.accruedActive, s.retentionBps);
        amount = payableTotal - s.withdrawn;
        if (amount == 0) return 0;
        s.withdrawn = payableTotal;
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

    /// @notice Same as withdrawCredit, to another address chosen by the credited account (useful when the token
    ///         refuses the account itself, e.g. a blacklisted address).
    function withdrawCreditTo(address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NoCredit();
        credits[msg.sender] = 0;
        _push(to, amount);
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

    /// @notice Relay: after the warranty of a completed stream (or of a stopped stream holding a retention), pays the
    ///         held retention to the artisan.
    function settleRetention(address rvmId, uint256 streamId)
        external
        nonReentrant
        onlyServiceProvider
        onlyCallbackSender(rvmId)
    {
        Stream storage s = _known(streamId);
        _accrue(s);
        if (!_settleable(s)) revert InvalidStreamState(streamId, s.state);
        uint64 endsAt = _warrantyEnd(s);
        if (block.timestamp < endsAt) revert WarrantyNotElapsed(endsAt);
        uint256 amount = _settle(streamId, s);
        emit RetentionSettled(streamId, s.artisan, amount);
    }

    /// @notice Artisan fallback: if the relay has not settled, the artisan claims the held retention once
    ///         warrantyEnd + retentionDelayOf(streamId) (delay frozen at open) has passed. Settles exactly once,
    ///         whoever comes first (claimRetention or settleRetention): the second call reverts and moves no funds.
    function claimRetention(uint256 streamId) external nonReentrant {
        Stream storage s = _asArtisan(streamId);
        _accrue(s);
        if (!_settleable(s)) revert InvalidStreamState(streamId, s.state);
        uint64 at = _claimableAt(streamId, s);
        if (block.timestamp < at) revert RetentionFallbackNotElapsed(at);
        uint256 amount = _settle(streamId, s);
        emit RetentionClaimed(streamId, s.artisan, amount);
        emit RetentionSettled(streamId, s.artisan, amount);
    }

    // ——— views ———

    /// @notice First second at which claimRetention succeeds (0 while no retention is under warranty).
    function retentionClaimableAt(uint256 streamId) external view returns (uint64) {
        Stream storage s = _known(streamId);
        return _settleable(s) ? _claimableAt(streamId, s) : 0;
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

    /// @notice Cumulative amount the artisan may have withdrawn by now (withdrawn part included):
    ///         floor(earned * (10000 - retentionBps) / 10000). Stopped: frozen at the stop; Settled: all paid.
    function owedNow(uint256 streamId) external view returns (uint256) {
        Stream storage s = _known(streamId);
        if (s.state == uint8(StreamState.Settled)) return s.withdrawn;
        return StreamTypes.withdrawableOf(_earned(s), s.retentionBps);
    }

    /// @notice Cumulative amount earned by the artisan now (deposit included, retention included), capped at cap.
    function earnedNow(uint256 streamId) external view returns (uint256) {
        Stream storage s = _known(streamId);
        if (s.state == uint8(StreamState.Settled)) return s.withdrawn;
        return _earned(s);
    }

    /// @notice Earned amount currently retained (earned - withdrawable); 0 once settled.
    function retainedNow(uint256 streamId) external view returns (uint256) {
        Stream storage s = _known(streamId);
        if (s.state == uint8(StreamState.Settled)) return 0;
        uint256 earned = _earned(s);
        return earned - StreamTypes.withdrawableOf(earned, s.retentionBps);
    }

    /// @notice First second at which completeByTacitAcceptance succeeds (0 while the stream is not in CapReached).
    function tacitAcceptanceAt(uint256 streamId) external view returns (uint64) {
        Stream storage s = _known(streamId);
        if (s.state == uint8(StreamState.CapReached)) return _tacitReadyAt(streamId, s);
        (, bool reached, uint64 at) = _preview(s);
        return reached ? _tacitReadyFrom(streamId, at) : 0;
    }

    /// @notice First second at which stopAfterPayerPause succeeds (0 while the stream is not paused by its payer).
    function payerPauseExpiresAt(uint256 streamId) external view returns (uint64) {
        Stream storage s = _known(streamId);
        if (s.state != uint8(StreamState.Paused) || s.pauseReason != uint8(PauseReason.ByPayer)) return 0;
        return _payerPauseExpiry(streamId);
    }

    /// @notice Payer pause time already used (ended pauses plus the current one), against MAX_PAYER_PAUSE.
    function payerPauseUsed(uint256 streamId) external view returns (uint64) {
        Stream storage s = _known(streamId);
        uint64 used = _payerPausedFor[streamId];
        uint64 since = _payerPausedAt[streamId];
        if (since != 0 && s.state == uint8(StreamState.Paused)) used += uint64(block.timestamp) - since;
        return used;
    }

    /// @notice Derived state: CapReached as soon as time alone has earned the whole cap (never Completed: only
    ///         accept() or tacit acceptance complete a stream).
    function state(uint256 streamId) external view returns (uint8) {
        Stream storage s = _known(streamId);
        (, bool reached,) = _preview(s);
        return reached ? uint8(StreamState.CapReached) : s.state;
    }

    /// @notice End of the warranty (0 while no warranty runs: not accepted, or stopped with nothing retained).
    function warrantyEndsAt(uint256 streamId) external view returns (uint64) {
        Stream storage s = _known(streamId);
        if (s.completedAt != 0) return _warrantyEnd(s);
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

    /// @dev CapReached -> Active is refused here: only extend() takes it (it raises the cap first, so the stream has
    ///      something left to earn), by writing the state itself. No other path can reopen a capped stream.
    function _transition(uint256 streamId, Stream storage s, StreamState to) private {
        if (!StreamTypes.canTransition(StreamState(s.state), to)) revert InvalidStreamState(streamId, s.state);
        if (s.state == uint8(StreamState.CapReached) && to == StreamState.Active) {
            revert InvalidStreamState(streamId, s.state);
        }
        s.state = uint8(to);
    }

    /// @dev Closes the current payer pause (if any) into the pause budget used by stopAfterPayerPause.
    function _endPayerPause(uint256 streamId, Stream storage s) private {
        uint64 since = _payerPausedAt[streamId];
        if (since == 0) return;
        if (s.pauseReason == uint8(PauseReason.ByPayer)) {
            _payerPausedFor[streamId] += uint64(block.timestamp) - since;
        }
        _payerPausedAt[streamId] = 0;
    }

    /// @dev First second at which the current payer pause exhausts MAX_PAYER_PAUSE (current pause start + budget left).
    function _payerPauseExpiry(uint256 streamId) private view returns (uint64) {
        uint64 used = _payerPausedFor[streamId];
        uint64 left = used >= MAX_PAYER_PAUSE ? 0 : MAX_PAYER_PAUSE - used;
        return _saturatedEnd(_payerPausedAt[streamId], left);
    }

    /// @dev Tacit acceptance readiness of a stream stored in CapReached.
    function _tacitReadyAt(uint256 streamId, Stream storage s) private view returns (uint64) {
        return _tacitReadyFrom(streamId, s.capReachedAt);
    }

    /// @dev capReachedAt + TACIT_ACCEPTANCE_DELAY, or, after an amendment from CapReached, the later of the delay
    ///      counted from the first cap and the current cap time (the delay is never restarted by extend()).
    function _tacitReadyFrom(uint256 streamId, uint64 capAt) private view returns (uint64) {
        uint64 first = _firstCapReachedAt[streamId];
        if (first == 0) return _saturatedEnd(capAt, TACIT_ACCEPTANCE_DELAY);
        uint64 fromFirst = _saturatedEnd(first, TACIT_ACCEPTANCE_DELAY);
        return fromFirst > capAt ? fromFirst : capAt;
    }

    /// @dev Back to Active: no pause reason, accrual and check-in window restart now.
    function _restart(Stream storage s) private {
        uint64 nowTs = uint64(block.timestamp);
        s.pauseReason = uint8(PauseReason.None);
        s.lastAccrualAt = nowTs;
        s.lastCheckInAt = nowTs;
    }

    /// @dev Room left to stream (deposit excluded): the whole cap can be earned.
    function _room(Stream storage s) private view returns (uint256) {
        return s.cap - s.deposit;
    }

    function _earned(Stream storage s) private view returns (uint256) {
        (uint256 streamed,,) = _preview(s);
        return s.deposit + streamed;
    }

    /// @dev Streamed amount at this instant, without writing.
    function _preview(Stream storage s) private view returns (uint256 streamed, bool reached, uint64 reachedAt) {
        if (s.state != uint8(StreamState.Active)) return (s.accruedActive, false, 0);
        uint64 end = StreamTypes.activeEnd(uint64(block.timestamp), s.lastCheckInAt, s.checkInWindow);
        return StreamTypes.accrued(s.accruedActive, _room(s), s.ratePerSecond, s.lastAccrualAt, end);
    }

    /// @dev Writes the streamed amount up to now; materializes CapReached (and its time) when time alone earned the
    ///      whole cap (nothing flows any more; the warranty does not start).
    function _accrue(Stream storage s) private {
        if (s.state != uint8(StreamState.Active)) return;
        (uint256 streamed, bool reached, uint64 reachedAt) = _preview(s);
        s.accruedActive = streamed;
        s.lastAccrualAt = uint64(block.timestamp);
        if (reached) {
            s.state = uint8(StreamState.CapReached);
            s.pauseReason = uint8(PauseReason.None);
            s.capReachedAt = reachedAt;
        }
    }

    /// @dev Moves to Completed (accept or tacit acceptance): the whole cap counts as earned, everything but the
    ///      retention is paid, the warranty starts now.
    function _complete(uint256 streamId, Stream storage s) private returns (uint256 toArtisan) {
        _transition(streamId, s, StreamState.Completed);
        uint256 limit = s.cap - s.retention;
        toArtisan = limit - s.withdrawn;
        s.accruedActive = s.cap - s.deposit;
        s.withdrawn = limit;
        s.completedAt = uint64(block.timestamp);
        s.pauseReason = uint8(PauseReason.None);
        if (toArtisan > 0) _pushOrCredit(streamId, s.artisan, toArtisan);
    }

    /// @dev L8: a completed stream that holds nothing (zero retention) goes to Settled at once (no fund moves).
    function _settleIfNothingHeld(uint256 streamId, Stream storage s) private {
        if (s.cap - s.refunded - s.withdrawn != 0) return;
        _transition(streamId, s, StreamState.Settled);
        emit RetentionSettled(streamId, s.artisan, 0);
    }

    /// @dev A retention is under warranty: Completed, or Stopped with an earned retention held.
    function _settleable(Stream storage s) private view returns (bool) {
        return s.state == uint8(StreamState.Completed) || (s.state == uint8(StreamState.Stopped) && s.completedAt != 0);
    }

    /// @dev -> Settled; pays the held retention (cap - refunded - withdrawn) to the artisan. Checks-effects-interactions.
    function _settle(uint256 streamId, Stream storage s) private returns (uint256 amount) {
        _transition(streamId, s, StreamState.Settled);
        amount = s.cap - s.refunded - s.withdrawn;
        s.withdrawn += amount;
        if (amount > 0) _pushOrCredit(streamId, s.artisan, amount);
    }

    function _claimableAt(uint256 streamId, Stream storage s) private view returns (uint64) {
        return _saturatedEnd(_warrantyEnd(s), _retentionDelay[streamId]);
    }

    function _warrantyEnd(Stream storage s) private view returns (uint64) {
        return _saturatedEnd(s.completedAt, s.warranty);
    }

    function _saturatedEnd(uint64 from, uint64 delay) private pure returns (uint64) {
        uint256 end = uint256(from) + delay;
        return end > type(uint64).max ? type(uint64).max : uint64(end);
    }

    /// @dev Pulls `amount` from the payer; rejects fee-on-transfer tokens (exact balance variation).
    function _pull(uint256 amount) private {
        if (token.code.length == 0) revert TokenTransferFailed();
        uint256 before = IERC20Minimal(token).balanceOf(address(this));
        _callToken(abi.encodeCall(IERC20Minimal.transferFrom, (msg.sender, address(this), amount)));
        if (IERC20Minimal(token).balanceOf(address(this)) - before != amount) revert TokenTransferFailed();
        totalOwed += amount;
    }

    /// @dev Strict transfer (reverts on failure): used by withdrawCredit only.
    function _push(address to, uint256 amount) private {
        totalOwed -= amount;
        _callToken(abi.encodeCall(IERC20Minimal.transfer, (to, amount)));
    }

    /// @dev Push first, credit as fallback. Never reverts: a reverting call, a false return, malformed return data
    ///      or a token without code count as a failure; the amount is then credited to `to` (PaymentCredited).
    ///      The caller has already written every effect of the payment; the reentrancy lock is held.
    function _pushOrCredit(uint256 streamId, address to, uint256 amount) internal returns (bool sent) {
        if (amount == 0) return true;
        sent = _tryTransfer(to, amount);
        if (sent) {
            totalOwed -= amount;
        } else {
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
