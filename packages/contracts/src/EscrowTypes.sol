// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice States of an escrow, in lifecycle order: Locked -> Proof submitted -> Released,
///         or Locked -> Refunded (deadline passed without a verified proof).
/// @dev The numeric values (0, 1, 2, 3) are indexed by the subgraph: do not reorder.
///      Refunded is appended at the end of the enum to stay backward compatible.
enum EscrowState {
    Locked,
    ProofSubmitted,
    Released,
    Refunded
}

/// @notice Data of a DAO grant escrow (model shared by the subgraph / interface).
/// @dev signer and deadline are set by the DAO on lock, for its own escrow only.
struct Escrow {
    address dao;
    address beneficiary;
    address token;
    uint256 amount;
    bytes32 milestoneId;
    EscrowState state;
    address signer;
    uint64 deadline;
}

/// @notice The deadline provided on lock is not strictly in the future.
error DeadlineInPast();
/// @notice The signer designated on lock is the zero address.
error ZeroSigner();
/// @notice The caller is not the DAO that locked the escrow.
error NotEscrowDAO();
/// @notice Refund requested before or at the deadline.
error DeadlineNotReached();
/// @notice The escrow is not in the Locked state (released or unknown).
error NotLocked();
/// @notice The escrow has already been refunded.
error AlreadyRefunded();
/// @notice The milestone proof is already verified: the refund is rejected.
error MilestoneAlreadyVerified();
/// @notice Only the DAOEscrow contract set at deployment can register a milestone.
error OnlyEscrow();

/// @title EscrowTypes
/// @notice Pure utilities shared by DAOEscrow, ProofVerifier and the tests.
library EscrowTypes {
    /// @notice Stable label of the state, used by the subgraph and the interface.
    function label(EscrowState s) internal pure returns (string memory) {
        if (s == EscrowState.Locked) return "LOCKED";
        if (s == EscrowState.ProofSubmitted) return "PROOF_SUBMITTED";
        if (s == EscrowState.Released) return "RELEASED";
        return "REFUNDED";
    }

    /// @notice Allowed transitions: Locked -> ProofSubmitted -> Released, or Locked -> Refunded.
    ///         Released and Refunded are terminal: release and refund are mutually exclusive.
    function canTransition(EscrowState from, EscrowState to) internal pure returns (bool) {
        if (from == EscrowState.Locked) return to == EscrowState.ProofSubmitted || to == EscrowState.Refunded;
        if (from == EscrowState.ProofSubmitted) return to == EscrowState.Released;
        return false;
    }

    /// @notice True for final states (Released, Refunded).
    function isTerminal(EscrowState s) internal pure returns (bool) {
        return s == EscrowState.Released || s == EscrowState.Refunded;
    }
}
