// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IEscrowCore} from "./IEscrowCore.sol";

/// @title IEscrowMilestones
/// @notice Target v2 ABI: escrow with N milestones, partial release, signer replacement.
/// @dev A milestone has the same four states: LOCKED, VERIFIED, RELEASED, REFUNDED. The escrow becomes RELEASED
///      when all its milestones are RELEASED. Only the locking DAO can designate or replace the
///      signer of a milestone of its escrow, never the owner of the verifier nor another DAO.
interface IEscrowMilestones is IEscrowCore {
    /// @notice Empty milestone list.
    error EmptyMilestones();
    /// @notice Amount and signer arrays have different lengths.
    error MilestoneLengthMismatch();
    /// @notice Number of milestones above the deployment maximum.
    error TooManyMilestones();
    /// @notice Milestone index out of range.
    error MilestoneIndexOutOfRange();
    /// @notice The milestone is not LOCKED.
    error MilestoneNotLocked();
    /// @notice The milestone is not VERIFIED.
    error MilestoneNotVerified();
    /// @notice The new signer is identical to the current one.
    error SignerUnchanged();
    /// @notice The arbiter can be neither the DAO nor the beneficiary.
    error ArbiterIsParty();

    /// @notice Multi-milestone lock.
    /// @param escrowId identifier
    /// @param dao locking DAO
    /// @param beneficiary beneficiary
    /// @param milestoneCount number of milestones
    /// @param totalAmount sum of the amounts
    /// @param deadline deadline
    event MilestonesLocked(
        uint256 indexed escrowId,
        address indexed dao,
        address indexed beneficiary,
        uint256 milestoneCount,
        uint256 totalAmount,
        uint64 deadline
    );
    /// @notice Signer designated by the DAO for a milestone.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param signer signer
    event MilestoneSignerSet(uint256 indexed escrowId, uint256 indexed milestoneIndex, address indexed signer);
    /// @notice Milestone moved to VERIFIED.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param proofHash proof hash
    /// @param verifiedAt timestamp
    event MilestoneVerificationRecorded(
        uint256 indexed escrowId, uint256 indexed milestoneIndex, bytes32 proofHash, uint64 verifiedAt
    );
    /// @notice Partial payment of a milestone.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param beneficiary beneficiary
    /// @param amount milestone amount
    /// @param proofHash proof hash
    event MilestoneReleased(
        uint256 indexed escrowId,
        uint256 indexed milestoneIndex,
        address indexed beneficiary,
        uint256 amount,
        bytes32 proofHash
    );
    /// @notice Refund of a milestone to the locking DAO.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param dao locking DAO
    /// @param amount milestone amount
    event MilestoneRefunded(
        uint256 indexed escrowId, uint256 indexed milestoneIndex, address indexed dao, uint256 amount
    );
    /// @notice Replacement of a signer by the locking DAO.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param oldSigner previous signer
    /// @param newSigner new signer
    event SignerReplaced(
        uint256 indexed escrowId, uint256 indexed milestoneIndex, address indexed oldSigner, address newSigner
    );

    /// @notice Creates an escrow with N milestones. Caller: the DAO, recorded as owner.
    /// @param beneficiary beneficiary
    /// @param deadline shared deadline
    /// @param arbiter dispute arbiter (zero = disputes disabled)
    /// @param amounts amounts per milestone
    /// @param signers signers per milestone, designated by the DAO, never the DAO itself (IEscrowCore.SignerIsPayer)
    /// @return escrowId assigned identifier
    function lockMilestones(
        address beneficiary,
        uint64 deadline,
        address arbiter,
        uint256[] calldata amounts,
        address[] calldata signers
    ) external returns (uint256 escrowId);

    /// @notice Release callback for a milestone. Reserved to the Callback Proxy with the authorized RVM id. Idempotent.
    /// @param rvmId RVM identifier written by the proxy
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param proofHash proof hash
    function releaseMilestone(address rvmId, uint256 escrowId, uint256 milestoneIndex, bytes32 proofHash) external;

    /// @notice Records LOCKED to VERIFIED for a milestone from the local verifier. Caller: any account.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    function recordMilestoneVerification(uint256 escrowId, uint256 milestoneIndex) external;

    /// @notice Fallback claim of a milestone by the beneficiary only.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    function claimMilestoneFallback(uint256 escrowId, uint256 milestoneIndex) external;

    /// @notice Replaces the signer of a single-milestone escrow. Locking DAO only, milestone LOCKED; the new signer
    ///         is never the locking DAO itself (IEscrowCore.SignerIsPayer).
    /// @param escrowId identifier
    /// @param newSigner new signer
    function replaceSigner(uint256 escrowId, address newSigner) external;

    /// @notice Replaces the signer of a milestone. Locking DAO only, milestone LOCKED; the new signer is never the
    ///         locking DAO itself (IEscrowCore.SignerIsPayer).
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param newSigner new signer
    function replaceMilestoneSigner(uint256 escrowId, uint256 milestoneIndex, address newSigner) external;

    /// @notice Number of milestones.
    /// @param escrowId identifier
    /// @return count count
    function milestoneCount(uint256 escrowId) external view returns (uint256 count);

    /// @notice Details of a milestone.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @return amount amount
    /// @return signer signer
    /// @return proofHash proof hash (zero until verified)
    /// @return state state (uint8 of EscrowState)
    /// @return verifiedAt verification timestamp
    function getMilestone(uint256 escrowId, uint256 milestoneIndex)
        external
        view
        returns (uint256 amount, address signer, bytes32 proofHash, uint8 state, uint64 verifiedAt);

    /// @notice Amount already released.
    /// @param escrowId identifier
    /// @return amount amount
    function releasedAmount(uint256 escrowId) external view returns (uint256 amount);
}
