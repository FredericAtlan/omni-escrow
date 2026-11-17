// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title IStreamEscrow
/// @notice Continuous payment stream: a payer pays an artisan by the second, with a deposit, a cap, a retention
///         (warranty holdback) and a presence check-in. Single source of the stream names (struct, events, errors).
interface IStreamEscrow {
    /// @notice Stored stream. `accruedActive` is the streamed amount (deposit excluded) up to `lastAccrualAt`,
    ///         capped at cap - retention - deposit. `state` / `pauseReason` hold StreamState / PauseReason codes.
    ///         `state` is the stored state: state(streamId) may already report Completed before it is written.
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
    }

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

    error NotPayer();
    error NotArtisan();
    error InvalidArtisan();
    error UnknownStream(uint256 streamId);
    error InvalidStreamState(uint256 streamId, uint8 currentState);
    error RetentionTooHigh(uint16 retentionBps);
    error InvalidAmount();
    error ZeroAddress();
    error CheckInNotOverdue(uint64 dueAt);
    error WarrantyNotElapsed(uint64 endsAt);
    error TokenTransferFailed();
    error Reentrancy();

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
    ) external returns (uint256 streamId);

    function withdraw(uint256 streamId) external returns (uint256 amount);

    function checkIn(uint256 streamId) external;

    function pause(uint256 streamId) external;

    function resume(uint256 streamId) external;

    function stop(uint256 streamId) external;

    function accept(uint256 streamId) external;

    function extend(uint256 streamId, uint256 addedCap) external;

    function pauseForAbsence(address rvmId, uint256 streamId) external;

    function settleRetention(address rvmId, uint256 streamId) external;

    function streamOf(uint256 streamId) external view returns (Stream memory);

    function owedNow(uint256 streamId) external view returns (uint256);

    function state(uint256 streamId) external view returns (uint8);

    function warrantyEndsAt(uint256 streamId) external view returns (uint64);
}
