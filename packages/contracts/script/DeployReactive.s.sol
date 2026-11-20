// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {EscrowReactiveRelay} from "../src/reactive/EscrowReactiveRelay.sol";

/// @notice Deploys the reactive contract (EscrowReactiveRelay, which extends OmniEscrowReactive) on Reactive Lasna.
///         All parameters come from environment variables. An empty value counts as absent.
///         No key in the code: the operator signs with --account or --private-key.
///
///         ORIGIN_CHAIN_ID        (default 11155111, Ethereum Sepolia)
///         DESTINATION_CHAIN_ID   (default 11155111, Ethereum Sepolia)
///         PROOF_VERIFIER_ADDR    (required)
///         ESCROW_ADDR            (required)
///         CALLBACK_GAS_LIMIT     (default 1000000, minimum 100000)
///         REACTIVE_FUNDING_WEI   (default 0, lREACT sent at deployment)
///         REACTIVE_CRON          (default 1000: CRON interval in blocks, one of 1, 10, 100, 1000, 10000)
///         REACTIVE_MAX_PER_TICK  (default 10, maximum escrows examined per CRON tick, 1..50; out of range reverts)
contract DeployReactive is Script {
    uint256 internal constant DEFAULT_CHAIN_ID = 11155111;
    uint256 internal constant DEFAULT_CALLBACK_GAS_LIMIT = 1_000_000;
    uint256 internal constant MIN_CALLBACK_GAS_LIMIT = 100_000;
    /// @dev Default CRON interval: Cron1000 (~18 min on Lasna). Demo: REACTIVE_CRON=100 (~2 min).
    uint256 internal constant DEFAULT_CRON = 1000;
    uint256 internal constant DEFAULT_MAX_PER_TICK = 10;
    /// @dev Mirror of EscrowReactiveRelay.MAX_PER_TICK_LIMIT (checked by the relay constructor too).
    uint256 internal constant MAX_PER_TICK = 50;

    error DeployReactiveMissingAddress(string name);
    error DeployReactiveGasTooLow(uint256 gasLimit);
    error DeployReactiveGasTooHigh(uint256 gasLimit);
    error DeployReactiveUnknownCron(uint256 interval);
    /// @notice F4: REACTIVE_MAX_PER_TICK outside 1..MAX_PER_TICK (= EscrowReactiveRelay.MAX_PER_TICK_LIMIT) (was truncated to uint16).
    error DeployReactiveMaxPerTickOutOfRange(uint256 maxPerTick);

    function run() external returns (EscrowReactiveRelay reactive) {
        uint256 originChainId = _envUint("ORIGIN_CHAIN_ID", DEFAULT_CHAIN_ID);
        uint256 destinationChainId = _envUint("DESTINATION_CHAIN_ID", DEFAULT_CHAIN_ID);
        address verifierAddr = _envAddress("PROOF_VERIFIER_ADDR");
        address escrowAddr = _envAddress("ESCROW_ADDR");
        uint256 gasLimit = _envUint("CALLBACK_GAS_LIMIT", DEFAULT_CALLBACK_GAS_LIMIT);
        uint256 funding = _envUint("REACTIVE_FUNDING_WEI", 0);
        uint256 cron = _envUint("REACTIVE_CRON", DEFAULT_CRON);
        uint256 maxPerTick = _envUint("REACTIVE_MAX_PER_TICK", DEFAULT_MAX_PER_TICK);
        uint256 cronTopic = cronTopicFor(cron);

        if (verifierAddr == address(0)) revert DeployReactiveMissingAddress("PROOF_VERIFIER_ADDR");
        if (escrowAddr == address(0)) revert DeployReactiveMissingAddress("ESCROW_ADDR");
        if (gasLimit < MIN_CALLBACK_GAS_LIMIT) revert DeployReactiveGasTooLow(gasLimit);
        if (gasLimit > type(uint64).max) revert DeployReactiveGasTooHigh(gasLimit);
        // F4: checked before the uint16 cast (65546 used to become 10 silently).
        if (maxPerTick == 0 || maxPerTick > MAX_PER_TICK) {
            revert DeployReactiveMaxPerTickOutOfRange(maxPerTick);
        }

        vm.startBroadcast();
        reactive = new EscrowReactiveRelay{value: funding}(
            originChainId, verifierAddr, destinationChainId, escrowAddr, uint64(gasLimit), cronTopic, uint16(maxPerTick)
        );
        vm.stopBroadcast();

        console2.log("EscrowReactiveRelay:", address(reactive));
        console2.log("CRON interval (blocks):", cron);
        console2.log("origin chain:", originChainId);
        console2.log("destination chain:", destinationChainId);
        console2.log("callback gas limit:", gasLimit);
    }

    /// @notice topic_0 of the CronN event (N = 1, 10, 100, 1000, 10000), = keccak256("CronN(uint256)").
    function cronTopicFor(uint256 interval) public pure returns (uint256) {
        if (interval == 1) return uint256(keccak256("Cron1(uint256)"));
        if (interval == 10) return uint256(keccak256("Cron10(uint256)"));
        if (interval == 100) return uint256(keccak256("Cron100(uint256)"));
        if (interval == 1000) return uint256(keccak256("Cron1000(uint256)"));
        if (interval == 10000) return uint256(keccak256("Cron10000(uint256)"));
        revert DeployReactiveUnknownCron(interval);
    }

    function _envUint(string memory name, uint256 defaultValue) internal view returns (uint256) {
        string memory raw = vm.envOr(name, string(""));
        if (bytes(raw).length == 0) return defaultValue;
        return vm.parseUint(raw);
    }

    function _envAddress(string memory name) internal view returns (address) {
        string memory raw = vm.envOr(name, string(""));
        if (bytes(raw).length == 0) return address(0);
        return vm.parseAddress(raw);
    }
}
