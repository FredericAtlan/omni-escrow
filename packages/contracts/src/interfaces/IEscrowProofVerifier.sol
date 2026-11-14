// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IProofVerifier} from "./IProofVerifier.sol";

/// @title IEscrowProofVerifier
/// @notice Target ABI of the proof verifier, superset of IProofVerifier (v1, unmodified):
///         multiple milestones and cross-chain proof (funds destination chain bound to the proof).
/// @dev Key of a milestone: (destinationChainId, destinationEscrow, escrowId, milestoneIndex). The signed digest
///      also binds block.chainid and the verifier's address(this), which prevents cross-chain replay.
///      The signer is always the one designated by the escrow's locking DAO: locally via
///      the escrow, remotely via a callback relaying the lock event. The verifier has no owner.
interface IEscrowProofVerifier is IProofVerifier {
    /// @notice Unauthorized caller (neither the local escrow nor the proxy with the authorized RVM id).
    error VerifierUnauthorizedCaller();
    /// @notice Zero signer.
    error VerifierZeroSigner();
    /// @notice Milestone already registered.
    error VerifierMilestoneAlreadyRegistered();
    /// @notice Unknown milestone.
    error VerifierUnknownMilestone();
    /// @notice Milestone already verified.
    error VerifierMilestoneAlreadyVerified();
    /// @notice Invalid signature for the designated signer.
    error VerifierInvalidSignature();

    // ——— v1 surface kept as is (frozen ProofVerifier ABI) ———

    /// @notice Signer registered for an escrow (v1).
    event MilestoneRegistered(uint256 indexed escrowId, address indexed signer);
    /// @notice Proof validated for an escrow (v1): the event the reactive contract listens to.
    event MilestoneVerified(uint256 indexed escrowId, bytes32 indexed proofHash, address indexed signer, address submitter);

    /// @notice Submits the signed (EIP-712) proof of an escrow (v1).
    function submitProof(uint256 escrowId, bytes32 proofHash, bytes calldata signature) external;
    /// @notice EIP-712 digest to sign for an escrow (v1).
    function digest(uint256 escrowId, bytes32 proofHash) external view returns (bytes32);
    /// @notice Designated signer for an escrow (v1).
    function signerOf(uint256 escrowId) external view returns (address);

    /// @notice Milestone registered.
    /// @param destinationChainId funds chain
    /// @param destinationEscrow escrow holding the funds
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param signer signer designated by the DAO
    event RemoteMilestoneRegistered(
        uint256 indexed destinationChainId,
        address indexed destinationEscrow,
        uint256 indexed escrowId,
        uint256 milestoneIndex,
        address signer
    );
    /// @notice Milestone signer updated at the request of the locking DAO.
    /// @param destinationChainId funds chain
    /// @param destinationEscrow escrow holding the funds
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param oldSigner previous signer
    /// @param newSigner new signer
    event MilestoneSignerUpdated(
        uint256 indexed destinationChainId,
        address indexed destinationEscrow,
        uint256 indexed escrowId,
        uint256 milestoneIndex,
        address oldSigner,
        address newSigner
    );
    /// @notice Milestone proof verified, with the funds destination chain.
    /// @param destinationChainId funds chain
    /// @param destinationEscrow escrow holding the funds
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param proofHash proof hash
    /// @param signer signer who signed
    event MilestoneProofVerified(
        uint256 indexed destinationChainId,
        address indexed destinationEscrow,
        uint256 indexed escrowId,
        uint256 milestoneIndex,
        bytes32 proofHash,
        address signer
    );

    /// @notice Callback registration of a milestone whose funds are on another chain.
    /// @param rvmId RVM identifier written by the proxy
    /// @param destinationChainId funds chain
    /// @param destinationEscrow escrow holding the funds
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param signer signer designated by the DAO on lock
    function registerRemoteMilestone(
        address rvmId,
        uint256 destinationChainId,
        address destinationEscrow,
        uint256 escrowId,
        uint256 milestoneIndex,
        address signer
    ) external;

    /// @notice Callback replacement of a remote signer, relayed from SignerReplaced.
    /// @param rvmId RVM identifier written by the proxy
    /// @param destinationChainId funds chain
    /// @param destinationEscrow escrow holding the funds
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param newSigner new signer
    function replaceRemoteSigner(
        address rvmId,
        uint256 destinationChainId,
        address destinationEscrow,
        uint256 escrowId,
        uint256 milestoneIndex,
        address newSigner
    ) external;

    /// @notice Registration of a local milestone. Caller: the local escrow only.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param signer signer designated by the DAO
    function registerLocalMilestone(uint256 escrowId, uint256 milestoneIndex, address signer) external;

    /// @notice Replacement of a local signer. Caller: the local escrow only.
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param newSigner new signer
    function replaceLocalSigner(uint256 escrowId, uint256 milestoneIndex, address newSigner) external;

    /// @notice Submission of a milestone proof. Caller: any account holding a valid signature.
    /// @param destinationChainId funds chain
    /// @param destinationEscrow escrow holding the funds
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param proofHash proof hash (for example the merge commit of a PR)
    /// @param signature ECDSA signature of the digest
    function submitMilestoneProof(
        uint256 destinationChainId,
        address destinationEscrow,
        uint256 escrowId,
        uint256 milestoneIndex,
        bytes32 proofHash,
        bytes calldata signature
    ) external;

    /// @notice Digest to sign.
    /// @param destinationChainId funds chain
    /// @param destinationEscrow escrow holding the funds
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @param proofHash proof hash
    /// @return value digest
    function milestoneDigest(
        uint256 destinationChainId,
        address destinationEscrow,
        uint256 escrowId,
        uint256 milestoneIndex,
        bytes32 proofHash
    ) external view returns (bytes32 value);

    /// @notice State of a milestone.
    /// @param destinationChainId funds chain
    /// @param destinationEscrow escrow holding the funds
    /// @param escrowId identifier
    /// @param milestoneIndex milestone index
    /// @return signer signer
    /// @return proofHash verified hash
    /// @return verified true if verified
    /// @return verifiedAt timestamp
    function milestoneProof(
        uint256 destinationChainId,
        address destinationEscrow,
        uint256 escrowId,
        uint256 milestoneIndex
    ) external view returns (address signer, bytes32 proofHash, bool verified, uint64 verifiedAt);

    /// @notice Proxy authorized for remote registrations.
    /// @return proxy address
    function remoteCallbackProxy() external view returns (address proxy);

    /// @notice RVM id authorized for remote registrations.
    /// @return rvmId address
    function remoteRvmId() external view returns (address rvmId);
}
