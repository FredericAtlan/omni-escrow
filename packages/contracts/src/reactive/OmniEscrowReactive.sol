// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

// Official Reactive Omni library (lib/reactive-lib-omni), imported as is.
import "@reactive/src/base/AbstractReactive.sol";
import "@reactive/src/interfaces/ISystemContract.sol";

/// @title OmniEscrowReactive
/// @notice Reactive contract (Reactive Lasna). It listens to ProofVerifier.MilestoneVerified on the origin
///         chain and asks the network for a DAOEscrow.releaseFunds callback on the destination chain.
/// @dev The network replaces the first payload argument (address(0)) with the address of this contract.
///      Payment in lREACT: receive() inherited from the library, coverDebt() delegates to the library's _coverDebt().
contract OmniEscrowReactive is AbstractReactive {
    /// @notice Below this gas, the network ignores the callback request.
    uint64 public constant MIN_CALLBACK_GAS = 100_000;
    /// @notice Callback gas recommended at deployment.
    uint64 public constant DEFAULT_CALLBACK_GAS_LIMIT = 1_000_000;
    /// @notice topic0 of ProofVerifier.MilestoneVerified(uint256,bytes32,address,address).
    uint256 public constant MILESTONE_VERIFIED_TOPIC0 =
        uint256(keccak256("MilestoneVerified(uint256,bytes32,address,address)"));

    uint256 public immutable originChainId;
    address public immutable verifier;
    uint256 public immutable destinationChainId;
    address public immutable escrow;
    uint64 public immutable callbackGasLimit;

    error ReactiveGasLimitTooLow(uint64 provided, uint64 minimum);
    error ReactiveZeroVerifier();
    error ReactiveZeroEscrow();
    error ReactiveWrongChain(uint256 chainId);
    error ReactiveWrongContract(address contractAddress);
    error ReactiveWrongTopic(uint256 topic0);

    event ReleaseRequested(
        uint256 indexed escrowId, bytes32 indexed proofHash, uint256 destinationChainId, address recipient
    );

    constructor(
        uint256 originChainId_,
        address verifier_,
        uint256 destinationChainId_,
        address escrow_,
        uint64 callbackGasLimit_
    ) payable {
        if (callbackGasLimit_ < MIN_CALLBACK_GAS) {
            revert ReactiveGasLimitTooLow(callbackGasLimit_, MIN_CALLBACK_GAS);
        }
        if (verifier_ == address(0)) revert ReactiveZeroVerifier();
        if (escrow_ == address(0)) revert ReactiveZeroEscrow();

        originChainId = originChainId_;
        verifier = verifier_;
        destinationChainId = destinationChainId_;
        escrow = escrow_;
        callbackGasLimit = callbackGasLimit_;

        SYSTEM.subscribe(
            originChainId_,
            verifier_,
            MILESTONE_VERIFIED_TOPIC0,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
    }

    /// @notice Receives a MilestoneVerified log and requests the releaseFunds callback.
    /// @dev `virtual`: a richer relay (CRON, deadline registry) can extend the reaction.
    function react(LogRecord calldata log_) external virtual override onlySystem {
        if (log_.chainId != originChainId) revert ReactiveWrongChain(log_.chainId);
        if (log_.contractAddress != verifier) revert ReactiveWrongContract(log_.contractAddress);
        if (log_.topic0 != MILESTONE_VERIFIED_TOPIC0) revert ReactiveWrongTopic(log_.topic0);
        _requestRelease(log_.topic1, bytes32(log_.topic2));
    }

    /// @dev Asks the network for the releaseFunds callback on the funds chain. The first argument
    ///      (address(0)) is replaced by the network with the address of this contract.
    function _requestRelease(uint256 escrowId, bytes32 proofHash) internal {
        _requestCallback(
            abi.encodeWithSignature("releaseFunds(address,uint256,bytes32)", address(0), escrowId, proofHash)
        );
        emit ReleaseRequested(escrowId, proofHash, destinationChainId, escrow);
    }

    function _requestCallback(bytes memory payload) internal {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: destinationChainId,
                recipient: escrow,
                gasLimit: callbackGasLimit,
                payload: payload
            })
        );
    }

    /// @notice Repays the lREACT debt reported by the network, via the library.
    function coverDebt() external {
        _coverDebt();
    }

    /// @notice The library's REACTIVE_IGNORE value (subscription wildcard).
    function reactiveIgnore() external view returns (uint256) {
        return REACTIVE_IGNORE;
    }
}
