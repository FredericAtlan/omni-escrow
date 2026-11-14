// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ProofVerifier} from "../../../src/ProofVerifier.sol";

/// @title ReentrantEscrowTerms — hostile fake escrow, TEST ONLY
/// @notice Acts as the `escrow` of a test ProofVerifier (address passed to the verifier's constructor).
///         It registers milestones (the only authorized caller of registerMilestone) and answers getEscrowTerms according to
///         a configurable mode:
///         - Normal  : returns (signerOut, deadlineOut) as configured (hostile values included);
///         - Reenter : tries to call back ProofVerifier.submitProof (same escrowId, other proofHash) before answering;
///         - Revert  : reverts with TermsUnavailable();
///         - Write   : tries to write to its own storage (proves that the verifier's call is a STATICCALL).
/// @dev getEscrowTerms is not declared `view` here (it calls submitProof): same selector as the function
///      of the frozen ABI, read by the verifier through its `view` interface, hence via STATICCALL.
contract ReentrantEscrowTerms {
    enum Mode {
        Normal,
        Reenter,
        Revert,
        Write
    }

    error TermsUnavailable();

    ProofVerifier public verifier;
    Mode public mode;
    address public signerOut;
    uint64 public deadlineOut;
    uint256 public writes;

    uint256 internal _reId;
    bytes32 internal _reHash;
    bytes internal _reSig;
    /// @dev Reentrancy is only attempted above this remaining gas: bounds the recursion
    ///      (each submitProof call-back reads getEscrowTerms again).
    uint256 public constant REENTER_MIN_GAS = 300_000;

    function setVerifier(ProofVerifier v) external {
        verifier = v;
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function setTerms(address signer_, uint64 deadline_) external {
        signerOut = signer_;
        deadlineOut = deadline_;
    }

    function setReentry(uint256 escrowId, bytes32 proofHash, bytes calldata signature) external {
        _reId = escrowId;
        _reHash = proofHash;
        _reSig = signature;
    }

    /// @notice Registers a milestone with the verifier (role of DAOEscrow.lock).
    function register(uint256 escrowId, address signer) external {
        verifier.registerMilestone(escrowId, signer);
    }

    function getEscrowTerms(uint256) external returns (address signer, uint64 deadline) {
        if (mode == Mode.Revert) revert TermsUnavailable();
        if (mode == Mode.Write) writes += 1;
        if (mode == Mode.Reenter && gasleft() > REENTER_MIN_GAS) {
            try verifier.submitProof(_reId, _reHash, _reSig) {} catch {}
        }
        return (signerOut, deadlineOut);
    }
}
