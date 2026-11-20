// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice States of a continuous payment stream.
/// @dev Numeric values (0..5) are meant to be indexed: append only, never reorder.
///      Active     : time flows and is paid to the artisan.
///      Paused     : time does not count (see PauseReason).
///      Stopped    : the payer stopped the stream (or the artisan did, after MAX_PAYER_PAUSE of payer pauses): the
///                   unearned part went back to the payer; an earned retention stays held until the end of the
///                   warranty and then goes to the artisan (Stopped -> Settled).
///      Completed  : the payer accepted the work (accept, or tacit acceptance); everything except the retention is
///                   paid; the warranty runs.
///      Settled    : terminal; the retention and any leftover were paid to the artisan after the warranty (at once,
///                   at acceptance, when the retention is zero: audit L8).
///      CapReached : time alone earned the whole cap; nothing flows any more, the warranty has NOT started.
///                   Only accept / tacit acceptance (Completed), stop (Stopped) or extend (back to Active) leave it.
///      Retention  : a deferred payment, not a refundable guarantee: no transition returns an earned retention to
///                   the payer. The warranty only delays its payment to the artisan.
enum StreamState {
    Active,
    Paused,
    Stopped,
    Completed,
    Settled,
    CapReached
}

/// @notice Why a stream is paused. None while not paused.
enum PauseReason {
    None,
    ByPayer,
    ForAbsence
}

/// @title StreamTypes
/// @notice Pure rules of a continuous payment stream: allowed transitions and amount formulas.
///         Roundings: the retention is rounded up (withdrawable part rounded down), the time of CapReached is
///         rounded up; StreamEscrow lets time earn the whole cap (deposit + accrued up to cap).
library StreamTypes {
    uint16 internal constant BPS = 10_000;
    /// @notice Highest retention allowed: 20 % of the cap.
    uint16 internal constant MAX_RETENTION_BPS = 2_000;

    /// @notice Allowed transitions: Active <-> Paused, Active|Paused -> Stopped, Active|Paused -> Completed (accept),
    ///         Active -> CapReached (time alone), CapReached -> Completed (accept), CapReached -> Stopped (stop),
    ///         CapReached -> Active (extend), Completed -> Settled, Stopped -> Settled (a stop that held an earned
    ///         retention). Settled is terminal; Stopped only moves on to Settled.
    function canTransition(StreamState from, StreamState to) internal pure returns (bool) {
        if (from == StreamState.Active) {
            return to == StreamState.Paused || to == StreamState.Stopped || to == StreamState.Completed
                || to == StreamState.CapReached;
        }
        if (from == StreamState.Paused) {
            return to == StreamState.Active || to == StreamState.Stopped || to == StreamState.Completed;
        }
        if (from == StreamState.CapReached) {
            return to == StreamState.Completed || to == StreamState.Stopped || to == StreamState.Active;
        }
        if (from == StreamState.Completed) return to == StreamState.Settled;
        // M1: a stopped stream that holds an earned retention is settled after the warranty.
        if (from == StreamState.Stopped) return to == StreamState.Settled;
        return false;
    }

    /// @notice Cumulative withdrawable part of `earned`: floor(earned * (10000 - retentionBps) / 10000)
    ///         = earned - retentionOf(earned, retentionBps). Rounding favours the retention.
    function withdrawableOf(uint256 earned, uint16 retentionBps) internal pure returns (uint256) {
        return earned - retentionOf(earned, retentionBps);
    }

    /// @notice True for final states of the flow (Stopped, Settled): nothing streams any more. A Stopped stream that
    ///         holds an earned retention still moves to Settled after the warranty.
    function isTerminal(StreamState s) internal pure returns (bool) {
        return s == StreamState.Stopped || s == StreamState.Settled;
    }

    /// @notice retention = ceil(cap * retentionBps / 10000): rounded up, so the larger part is deferred (it is
    ///         still paid to the artisan after the warranty; the rounding only delays it).
    function retentionOf(uint256 cap, uint16 retentionBps) internal pure returns (uint256) {
        uint256 p = cap * retentionBps;
        return p / BPS + (p % BPS == 0 ? 0 : 1);
    }

    /// @notice owed = min(deposit + ratePerSecond * activeSeconds, cap - retention), without overflow.
    /// @dev Legacy helper (audit F1): rule before the pro-rata retention (M1), when earning stopped at cap - retention.
    ///      StreamEscrow does not call it any more: time earns the whole cap and the withdrawable part is
    ///      withdrawableOf(earned, retentionBps). Kept for its unit tests; do not use it to compute a stream amount.
    function owed(uint256 deposit, uint256 ratePerSecond, uint256 activeSeconds, uint256 cap, uint256 retention)
        internal
        pure
        returns (uint256)
    {
        uint256 limit = cap - retention;
        if (deposit >= limit) return limit;
        uint256 room = limit - deposit;
        if (ratePerSecond != 0 && activeSeconds > room / ratePerSecond) return limit;
        return deposit + ratePerSecond * activeSeconds;
    }

    /// @notice End of the counted interval: now, or the check-in due time if it has already passed
    ///         (lastCheckInAt + checkInWindow). checkInWindow = 0 disables check-in.
    function activeEnd(uint64 nowTs, uint64 lastCheckInAt, uint64 checkInWindow) internal pure returns (uint64) {
        if (checkInWindow == 0) return nowTs;
        uint256 due = uint256(lastCheckInAt) + checkInWindow;
        return due < nowTs ? uint64(due) : nowTs;
    }

    /// @notice Streamed amount (deposit excluded) after the active interval [from, to), capped at `room`.
    /// @return streamed new streamed amount.
    /// @return reached true when `room` is reached inside the interval.
    /// @return reachedAt first second at which the streamed amount covers `room` (rounded up: later, payer side).
    function accrued(uint256 streamedSoFar, uint256 room, uint256 ratePerSecond, uint64 from, uint64 to)
        internal
        pure
        returns (uint256 streamed, bool reached, uint64 reachedAt)
    {
        if (to <= from || ratePerSecond == 0 || streamedSoFar >= room) return (streamedSoFar, false, 0);
        uint256 remaining = room - streamedSoFar;
        uint256 need = remaining / ratePerSecond + (remaining % ratePerSecond == 0 ? 0 : 1);
        uint256 dt = uint256(to) - from;
        if (dt >= need) return (room, true, uint64(uint256(from) + need));
        return (streamedSoFar + ratePerSecond * dt, false, 0);
    }
}
