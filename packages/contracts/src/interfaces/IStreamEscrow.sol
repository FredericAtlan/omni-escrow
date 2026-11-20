// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title IStreamEscrow
/// @notice Continuous payment stream: a payer pays an artisan by the second, with a deposit, a cap, a retention
///         (deferred payment held until the end of the warranty, always paid to the artisan in the end: it is not a
///         refundable guarantee) and a presence check-in. Single source of the stream names (struct, events, errors).
interface IStreamEscrow {
    /// @notice Stored stream. `accruedActive` is the streamed amount (deposit excluded) up to `lastAccrualAt`,
    ///         capped at cap - deposit (time earns the whole cap; the retention is a pro-rata share of what is earned).
    ///         `state` / `pauseReason` hold StreamState / PauseReason codes.
    ///         `state` is the stored state: state(streamId) may already report CapReached before it is written.
    ///         `completedAt` is the start of the warranty: set by accept() or tacit acceptance, and by stop() when it
    ///         holds an earned retention (RetentionHeld); 0 otherwise.
    struct Stream {
        address payer;
        address artisan;
        uint256 deposit;
        uint256 ratePerSecond;
        uint256 cap;
        uint256 retention;
        uint16 retentionBps;
        uint64 warranty;
        uint64 checkInWindow;
        uint64 startedAt;
        uint64 lastAccrualAt;
        uint256 accruedActive;
        uint64 lastCheckInAt;
        uint64 completedAt;
        uint256 withdrawn;
        uint256 refunded;
        uint8 state;
        uint8 pauseReason;
        /// @notice Second at which time alone earned the whole cap (start of the tacit-acceptance delay); 0 otherwise.
        uint64 capReachedAt;
    }

    /// @notice The stream reached CapReached TACIT_ACCEPTANCE_DELAY ago and the artisan completed it (M1).
    event TacitlyAccepted(uint256 indexed streamId, uint64 acceptedAt);
    /// @notice stop() kept the earned retention: `amount` stays held until `warrantyEndsAt`, then goes to the artisan.
    ///         `amount` = retentionOf(earned, retentionBps), the same rate as on accept (audit v3 M7: never returned to
    ///         the payer). Emitted just before StreamStopped, only when the held amount is non-zero.
    event RetentionHeld(uint256 indexed streamId, uint256 amount, uint64 warrantyEndsAt);

    /// @notice The artisan ended a stream whose payer pauses used up MAX_PAYER_PAUSE (stopAfterPayerPause).
    ///         Followed by the same events as stop() (RetentionHeld if any, StreamStopped).
    event PayerPauseExpired(uint256 indexed streamId, uint64 at);

    /// @notice completeByTacitAcceptance before capReachedAt + TACIT_ACCEPTANCE_DELAY.
    error TacitAcceptanceNotReady(uint64 readyAt);
    /// @notice stopAfterPayerPause before the payer pauses add up to MAX_PAYER_PAUSE.
    error PayerPauseNotExpired(uint64 expiresAt);
    /// @notice open with 0 < cap < MIN_CAP (anti-spam, M7).
    error CapTooSmall(uint256 cap, uint256 minCap);
    /// @notice open with ratePerSecond == 0 and deposit < cap: the stream could never reach its cap (it would stay
    ///         Active, and watched, forever).
    error ZeroRate();
    /// @notice open with 0 < checkInWindow < MIN_CHECKIN_WINDOW (M2).
    error CheckInWindowTooShort(uint64 window, uint64 minWindow);
    /// @notice open with warranty > MAX_WARRANTY (M4).
    error WarrantyTooLong(uint64 warranty, uint64 maxWarranty);

    function MIN_CAP() external view returns (uint256);

    function MIN_CHECKIN_WINDOW() external view returns (uint64);

    function MAX_WARRANTY() external view returns (uint64);

    function TACIT_ACCEPTANCE_DELAY() external view returns (uint64);

    function MAX_PAYER_PAUSE() external view returns (uint64);

    /// @notice Artisan only, stream paused by its payer whose payer pauses add up to MAX_PAYER_PAUSE: same effects
    ///         as stop() (unearned part to the payer, withdrawable part to the artisan, earned retention held).
    function stopAfterPayerPause(uint256 streamId) external;

    /// @notice First second at which stopAfterPayerPause succeeds (0 while the stream is not paused by its payer).
    function payerPauseExpiresAt(uint256 streamId) external view returns (uint64);

    /// @notice Payer pause time already used by the stream (ended pauses plus the current one).
    function payerPauseUsed(uint256 streamId) external view returns (uint64);

    /// @notice Artisan only, CapReached for at least TACIT_ACCEPTANCE_DELAY: completes the stream like accept().
    function completeByTacitAcceptance(uint256 streamId) external;

    /// @notice First second at which completeByTacitAcceptance succeeds (0 outside CapReached).
    function tacitAcceptanceAt(uint256 streamId) external view returns (uint64);

    /// @notice Gross amount earned now (deposit and retention included), capped at cap.
    function earnedNow(uint256 streamId) external view returns (uint256);

    /// @notice Earned amount currently retained (earned - withdrawable).
    function retainedNow(uint256 streamId) external view returns (uint256);

    event StreamOpened(
        uint256 indexed streamId,
        address indexed payer,
        address indexed artisan,
        uint256 cap,
        uint256 deposit,
        uint256 ratePerSecond,
        uint256 retention,
        uint64 warranty,
        uint64 checkInWindow
    );
    event CheckedIn(uint256 indexed streamId, address indexed artisan, uint64 at);
    event StreamPaused(uint256 indexed streamId, uint8 reason, uint64 at);
    event StreamResumed(uint256 indexed streamId, uint64 at);
    event Withdrawn(uint256 indexed streamId, address indexed artisan, uint256 amount);
    event StreamStopped(uint256 indexed streamId, uint256 paidToArtisan, uint256 refundedToPayer);
    event StreamAccepted(uint256 indexed streamId, uint256 paidToArtisan, uint64 warrantyEndsAt);
    event StreamExtended(uint256 indexed streamId, uint256 oldCap, uint256 newCap);
    event RetentionSettled(uint256 indexed streamId, address indexed to, uint256 amount);
    /// @notice The artisan claimed the retention itself (relay silent after warranty end + fallback delay).
    event RetentionClaimed(uint256 indexed streamId, address indexed artisan, uint256 amount);
    /// @notice The owner changed the retention fallback delay.
    event RetentionFallbackDelaySet(uint64 oldDelay, uint64 newDelay);
    /// @notice An outgoing payment of a stream could not be pushed: `amount` is credited to `to` (withdrawCredit).
    event PaymentCredited(uint256 indexed streamId, address indexed to, uint256 amount);
    /// @notice `to` withdrew its whole credit.
    event CreditWithdrawn(address indexed to, uint256 amount);
    /// @notice Gas ETH deposited with depositGas (debt covered first when possible). The relay listens to it to watch
    ///         again the streams whose attempts ran out while the reserve was empty (audit M9).
    event GasToppedUp(address indexed from, uint256 amount, uint256 balance);

    error NotPayer();
    error NotArtisan();
    error InvalidArtisan();
    error UnknownStream(uint256 streamId);
    error InvalidStreamState(uint256 streamId, uint8 currentState);
    error RetentionTooHigh(uint16 retentionBps);
    error InvalidAmount();
    /// @notice depositGas below MIN_GAS_DEPOSIT (audit M3).
    error GasDepositTooSmall(uint256 amount, uint256 minimum);
    error ZeroAddress();
    error CheckInNotOverdue(uint64 dueAt);
    error WarrantyNotElapsed(uint64 endsAt);
    error TokenTransferFailed();
    error Reentrancy();
    /// @notice checkIn refused while the payer paused the stream.
    error PausedByPayer(uint256 streamId);
    /// @notice claimRetention before warranty end + fallback delay.
    error RetentionFallbackNotElapsed(uint64 claimableAt);
    error RetentionFallbackDelayOutOfRange(uint64 delay);
    error NotOwner();
    /// @notice extend with addedCap < ratePerSecond * MIN_EXTEND_SECONDS (the minimum is carried). Also raised with
    ///         minimum = type(uint256).max by an extend from CapReached on a zero-rate stream (it could never reach
    ///         its new cap).
    error ExtendTooSmall(uint256 minimum);
    /// @notice withdrawCredit with no credit.
    error NoCredit();

    function token() external view returns (address);

    function streamCount() external view returns (uint256);

    function open(
        address artisan,
        uint256 deposit,
        uint256 ratePerSecond,
        uint256 cap,
        uint16 retentionBps,
        uint64 warranty,
        uint64 checkInWindow
    ) external payable returns (uint256 streamId);

    function withdraw(uint256 streamId) external returns (uint256 amount);

    function checkIn(uint256 streamId) external;

    function pause(uint256 streamId) external;

    function resume(uint256 streamId) external;

    function stop(uint256 streamId) external;

    function accept(uint256 streamId) external;

    function extend(uint256 streamId, uint256 addedCap) external;

    function pauseForAbsence(address rvmId, uint256 streamId) external;

    function settleRetention(address rvmId, uint256 streamId) external;

    /// @notice Artisan fallback when the relay did not settle: Completed -> Settled after warranty end + delay.
    function claimRetention(uint256 streamId) external;

    /// @notice First second at which claimRetention succeeds (0 while the stream is not Completed).
    function retentionClaimableAt(uint256 streamId) external view returns (uint64);

    function retentionFallbackDelay() external view returns (uint64);

    /// @notice Retention fallback delay frozen in the stream at open; setRetentionFallbackDelay only affects streams
    ///         opened afterwards.
    function retentionDelayOf(uint256 streamId) external view returns (uint64);

    /// @notice Minimum flowing time (seconds) an extend must fund: addedCap >= ratePerSecond * MIN_EXTEND_SECONDS.
    function MIN_EXTEND_SECONDS() external view returns (uint64);

    /// @notice Pending credit of `account` (payments the token refused to push), all streams together.
    function credits(address account) external view returns (uint256);

    /// @notice Tokens the contract owes: what each stream still holds plus every pending credit. Conservation,
    ///         checkable on-chain by anyone: token.balanceOf(this) >= totalOwed (equal with a standard token and no
    ///         direct transfer to the contract).
    function totalOwed() external view returns (uint256);

    /// @notice Withdraws the caller's whole credit; reverts with NoCredit when none, or if the transfer still fails.
    function withdrawCredit() external;

    /// @notice Withdraws the caller's whole credit to `to` (e.g. when the token refuses the caller's address).
    function withdrawCreditTo(address to) external;

    function setRetentionFallbackDelay(uint64 newDelay) external;

    function streamOf(uint256 streamId) external view returns (Stream memory);

    function owedNow(uint256 streamId) external view returns (uint256);

    function state(uint256 streamId) external view returns (uint8);

    function warrantyEndsAt(uint256 streamId) external view returns (uint64);
}
