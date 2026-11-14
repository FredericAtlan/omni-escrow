// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Subset of ProofVerifier used by DAOEscrow.
interface IProofVerifier {
    function escrow() external view returns (address);

    function registerMilestone(uint256 escrowId, address signer) external;

    function isVerified(uint256 escrowId) external view returns (bool);

    /// @notice proofHash of the validated proof (zero otherwise). Read by the escrow for VERIFIED and the fallback claim.
    function proofHashOf(uint256 escrowId) external view returns (bytes32);
}
