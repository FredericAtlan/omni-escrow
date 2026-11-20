// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {OnlyEscrow, ZeroSigner} from "./EscrowTypes.sol";

/// @dev Current deadline of an escrow, read from DAOEscrow (extensions included).
interface IEscrowTermsReader {
    function getEscrowTerms(uint256 escrowId) external view returns (address signer, uint64 deadline);
}

/// @title ProofVerifier
/// @notice "ZKP-Lite" verification of a milestone proof: EIP-712 ECDSA signature, over (escrowId, proofHash),
///         by the signer designated by the DAO when locking its escrow.
/// @dev A milestone's signer is registered only by the DAOEscrow contract set in the constructor
///      (immutable address). No administrator can designate or change a signer.
///      EIP-712 domain: {name:"OmniEscrowProofVerifier", version:"1", chainId, verifyingContract}.
///      A proof is only accepted up to the escrow's current deadline (M-1): past that point, only the DAO
///      can recover its funds, even if the refund (DAO or CRON) is delayed.
///      v3 limit (audit L5, known as N-6): single-chain only. submitProof reads the deadline with a synchronous call
///      to DAOEscrow.getEscrowTerms, so the verifier and DAOEscrow must be on the same chain. Deployed on another
///      chain than the escrow, that call hits an address without code and every proof reverts
///      (ProofVerifierExternalCall.t.sol, test_N6_RemoteEscrow_ProofAlwaysReverts). The v3 deployment keeps both on
///      Ethereum Sepolia (ORIGIN_CHAIN_ID = DESTINATION_CHAIN_ID); a cross-chain verifier would need the deadline
///      relayed by an event instead (roadmap, docs/ESCROW-SPEC.md sections 9 and 14).
contract ProofVerifier {
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant NAME_HASH = keccak256("OmniEscrowProofVerifier");
    bytes32 private constant VERSION_HASH = keccak256("1");
    bytes32 private constant MILESTONE_TYPEHASH = keccak256("Milestone(uint256 escrowId,bytes32 proofHash)");
    /// @dev Half the secp256k1 order: above it, the signature is malleable and rejected.
    uint256 private constant HALF_ORDER = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    /// @notice Only contract allowed to register a milestone (DAOEscrow).
    address public immutable escrow;

    mapping(uint256 => address) private _signers;
    mapping(uint256 => bool) private _verified;
    /// @dev proofHash of the validated proof: the escrow reads it back to record VERIFIED and for the fallback claim.
    mapping(uint256 => bytes32) private _proofHashes;

    event MilestoneRegistered(uint256 indexed escrowId, address indexed signer);
    event MilestoneVerified(uint256 indexed escrowId, bytes32 indexed proofHash, address indexed signer, address submitter);

    error UnknownMilestone(uint256 escrowId);
    error AlreadyVerified(uint256 escrowId);
    error MilestoneAlreadyRegistered(uint256 escrowId);
    error InvalidSignature();
    error ZeroAddress();
    error ProofAfterDeadline(uint256 escrowId, uint64 deadline);
    /// @notice proofHash zero: the relay and the escrow read zero as "no proof yet" (audit 20/11 M5).
    error ZeroProofHash();

    constructor(address escrow_) {
        if (escrow_ == address(0)) revert ZeroAddress();
        escrow = escrow_;
    }

    /// @notice Registers a milestone's signer. Called by DAOEscrow.lock, once per escrowId.
    function registerMilestone(uint256 escrowId, address signer) external {
        if (msg.sender != escrow) revert OnlyEscrow();
        if (signer == address(0)) revert ZeroSigner();
        if (_signers[escrowId] != address(0)) revert MilestoneAlreadyRegistered(escrowId);
        _signers[escrowId] = signer;
        emit MilestoneRegistered(escrowId, signer);
    }

    /// @notice Submits the signed proof; emits MilestoneVerified if the signature comes from this escrow's signer.
    function submitProof(uint256 escrowId, bytes32 proofHash, bytes calldata signature) external {
        address expected = _signers[escrowId];
        if (expected == address(0)) revert UnknownMilestone(escrowId);
        if (_verified[escrowId]) revert AlreadyVerified(escrowId);
        address recovered = _recover(_digest(escrowId, proofHash), signature);
        if (recovered != expected) revert InvalidSignature();
        if (proofHash == bytes32(0)) revert ZeroProofHash();
        // M-1: same bound as refund / refundExpired (refundable when block.timestamp > deadline).
        (, uint64 deadline) = IEscrowTermsReader(escrow).getEscrowTerms(escrowId);
        if (block.timestamp > deadline) revert ProofAfterDeadline(escrowId, deadline);
        _verified[escrowId] = true;
        _proofHashes[escrowId] = proofHash;
        emit MilestoneVerified(escrowId, proofHash, recovered, msg.sender);
    }

    function digest(uint256 escrowId, bytes32 proofHash) external view returns (bytes32) {
        return _digest(escrowId, proofHash);
    }

    /// @notice proofHash of the validated proof for this escrow (zero until a proof is validated).
    function proofHashOf(uint256 escrowId) external view returns (bytes32) {
        return _proofHashes[escrowId];
    }

    function isVerified(uint256 escrowId) external view returns (bool) {
        return _verified[escrowId];
    }

    function signerOf(uint256 escrowId) external view returns (address) {
        return _signers[escrowId];
    }

    function _digest(uint256 escrowId, bytes32 proofHash) private view returns (bytes32) {
        bytes32 domainSeparator =
            keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
        bytes32 structHash = keccak256(abi.encode(MILESTONE_TYPEHASH, escrowId, proofHash));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
    }

    function _recover(bytes32 hash, bytes calldata signature) private pure returns (address signer) {
        if (signature.length != 65) revert InvalidSignature();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly ("memory-safe") {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > HALF_ORDER) revert InvalidSignature();
        if (v != 27 && v != 28) revert InvalidSignature();
        signer = ecrecover(hash, v, r, s);
        if (signer == address(0)) revert InvalidSignature();
    }
}
