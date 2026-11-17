// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {StreamEscrow} from "../src/StreamEscrow.sol";
import {StreamReactiveRelay} from "../src/reactive/StreamReactiveRelay.sol";

/// @notice Shared environment reading (an empty value counts as absent). No key in the code: the operator signs with
///         --account or --private-key on the command line (scripts/stream-deploy-testnet.sh).
abstract contract StreamDeployEnv is Script {
    error DeployStreamMissing(string name);
    error DeployStreamUnknownCron(uint256 interval);
    error DeployStreamOutOfRange(string name, uint256 value);

    function _envUint(string memory name, uint256 defaultValue) internal view returns (uint256) {
        string memory raw = vm.envOr(name, string(""));
        if (bytes(raw).length == 0) return defaultValue;
        return vm.parseUint(raw);
    }

    function _envAddress(string memory name) internal view returns (address a) {
        string memory raw = vm.envOr(name, string(""));
        if (bytes(raw).length != 0) a = vm.parseAddress(raw);
        if (a == address(0)) revert DeployStreamMissing(name);
    }

    /// @notice topic_0 of the CronN event (N = 1, 10, 100, 1000, 10000), = keccak256("CronN(uint256)").
    function cronTopicFor(uint256 interval) public pure returns (uint256) {
        if (interval == 1) return uint256(keccak256("Cron1(uint256)"));
        if (interval == 10) return uint256(keccak256("Cron10(uint256)"));
        if (interval == 100) return uint256(keccak256("Cron100(uint256)"));
        if (interval == 1000) return uint256(keccak256("Cron1000(uint256)"));
        if (interval == 10000) return uint256(keccak256("Cron10000(uint256)"));
        revert DeployStreamUnknownCron(interval);
    }
}

/// @notice Sepolia: deploys StreamEscrow, wired to the Callback Proxy and to the PREDICTED StreamReactiveRelay address.
///         USDC_ADDRESS                     (required) streamed test USDC
///         CALLBACK_PROXY_ADDR              (required) Reactive Callback Proxy of the stream chain
///         STREAM_REACTIVE_CONTRACT         (required) predicted StreamReactiveRelay address on Lasna (rvmId)
///         STREAM_RETENTION_FALLBACK_DELAY  (optional) seconds, 60..2592000; empty = contract default (1 day)
contract DeployStreamEscrow is StreamDeployEnv {
    function run() external returns (StreamEscrow s) {
        address token = _envAddress("USDC_ADDRESS");
        address proxy = _envAddress("CALLBACK_PROXY_ADDR");
        address rvm = _envAddress("STREAM_REACTIVE_CONTRACT");
        uint256 delay = _envUint("STREAM_RETENTION_FALLBACK_DELAY", 0);
        vm.startBroadcast();
        s = deploy(token, proxy, rvm, delay);
        vm.stopBroadcast();
        console2.log("StreamEscrow:", address(s));
        console2.log("retention fallback delay (s):", s.retentionFallbackDelay());
    }

    /// @notice Deployment itself (also used by the local test, without broadcast).
    function deploy(address token, address proxy, address rvm, uint256 delay) public returns (StreamEscrow s) {
        if (delay > type(uint64).max) revert DeployStreamOutOfRange("STREAM_RETENTION_FALLBACK_DELAY", delay);
        s = new StreamEscrow(token, proxy, rvm);
        if (delay != 0) s.setRetentionFallbackDelay(uint64(delay));
    }
}

/// @notice Lasna: deploys StreamReactiveRelay, which watches StreamEscrow on the stream chain.
///         STREAM_ESCROW_ADDR           (required) StreamEscrow deployed on the stream chain
///         DESTINATION_CHAIN_ID         (default 11155111, Ethereum Sepolia) stream chain
///         CALLBACK_GAS_LIMIT           (default 1000000, minimum 100000)
///         REACTIVE_CRON                (default 100: CRON interval in Lasna blocks, one of 1, 10, 100, 1000, 10000)
///         REACTIVE_MAX_PER_TICK        (default 10, 1..50)
///         REACTIVE_FUNDING_WEI         (default 0, lREACT sent at deployment)
contract DeployStreamRelay is StreamDeployEnv {
    uint256 internal constant DEFAULT_CHAIN_ID = 11155111;

    function run() external returns (StreamReactiveRelay relay) {
        address escrowAddr = _envAddress("STREAM_ESCROW_ADDR");
        uint256 chainId = _envUint("DESTINATION_CHAIN_ID", DEFAULT_CHAIN_ID);
        uint256 gasLimit = _envUint("CALLBACK_GAS_LIMIT", 1_000_000);
        uint256 cron = _envUint("REACTIVE_CRON", 100);
        uint256 maxPerTick = _envUint("REACTIVE_MAX_PER_TICK", 10);
        uint256 funding = _envUint("REACTIVE_FUNDING_WEI", 0);
        vm.startBroadcast();
        relay = deploy(chainId, escrowAddr, gasLimit, cron, maxPerTick, funding);
        vm.stopBroadcast();
        console2.log("StreamReactiveRelay:", address(relay));
        console2.log("CRON interval (blocks):", cron);
        console2.log("stream chain:", chainId);
    }

    function deploy(
        uint256 chainId,
        address escrowAddr,
        uint256 gasLimit,
        uint256 cron,
        uint256 maxPerTick,
        uint256 funding
    ) public returns (StreamReactiveRelay relay) {
        if (gasLimit > type(uint64).max) revert DeployStreamOutOfRange("CALLBACK_GAS_LIMIT", gasLimit);
        if (maxPerTick > type(uint16).max) revert DeployStreamOutOfRange("REACTIVE_MAX_PER_TICK", maxPerTick);
        relay = new StreamReactiveRelay{value: funding}(
            chainId, escrowAddr, uint64(gasLimit), cronTopicFor(cron), uint16(maxPerTick)
        );
    }
}
