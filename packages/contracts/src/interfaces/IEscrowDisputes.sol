// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IEscrowMilestones} from "./IEscrowMilestones.sol";

/// @title IEscrowDisputes
/// @notice Target v2 ABI: dispute within a window after VERIFIED, and simple arbitration.
/// @dev A dispute is an attribute of the milestone (open or not), not an escrow state. During a
///      dispute, release and claim are blocked. The arbiter is designated by the DAO on lock.
interface IEscrowDisputes is IEscrowMilestones {
    /// @notice Disputes disabled (no arbiter).
    error DisputeNotEnabled();
    /// @notice Dispute window closed.
    error DisputeWindowClosed();
    /// @notice Dispute already opened or already resolved.
    error DisputeAlreadyOpened();
    /// @notice No open dispute.
    error DisputeNotOpen();
    /// @notice The caller is not the escrow's arbiter.
    error NotArbiter();

    /// @notice A dispute was opened.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param dao locking DAO
    /// @param reasonHash hash of the reason
    event DisputeOpened(uint256 indexed escrowId, uint256 indexed milestoneIndex, address indexed dao, bytes32 reasonHash);
    /// @notice Arbiter's decision.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param arbiter arbiter
    /// @param releasedToBeneficiary true = RELEASED, false = REFUNDED
    /// @param rulingHash hash of the ruling
    event DisputeResolved(
        uint256 indexed escrowId,
        uint256 indexed milestoneIndex,
        address indexed arbiter,
        bool releasedToBeneficiary,
        bytes32 rulingHash
    );

    /// @notice Opens a dispute. Caller: the locking DAO, milestone VERIFIED, within the window.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param reasonHash hash of the reason
    function openDispute(uint256 escrowId, uint256 milestoneIndex, bytes32 reasonHash) external;

    /// @notice Resolves a dispute. Caller: the arbiter designated on lock.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param releaseToBeneficiary true = release, false = refund the locking DAO
    /// @param rulingHash hash of the ruling
    function resolveDispute(uint256 escrowId, uint256 milestoneIndex, bool releaseToBeneficiary, bytes32 rulingHash)
        external;

    /// @notice State of a dispute.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @return open dispute open
    /// @return resolved dispute resolved
    /// @return openedAt opening timestamp
    /// @return reasonHash hash of the reason
    function getDispute(uint256 escrowId, uint256 milestoneIndex)
        external
        view
        returns (bool open, bool resolved, uint64 openedAt, bytes32 reasonHash);

    /// @notice End of the dispute window (verifiedAt + disputeWindow).
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @return endsAt timestamp
    function disputeWindowEnd(uint256 escrowId, uint256 milestoneIndex) external view returns (uint64 endsAt);

    /// @notice Arbiter of the escrow.
    /// @param escrowId identifier
    /// @return arbiter address (zero = disputes disabled)
    function arbiterOf(uint256 escrowId) external view returns (address arbiter);
}
