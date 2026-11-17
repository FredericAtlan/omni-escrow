// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {DeployStreamEscrow, DeployStreamRelay, StreamDeployEnv} from "../script/DeployStream.s.sol";
import {StreamEscrow} from "../src/StreamEscrow.sol";
import {StreamReactiveRelay} from "../src/reactive/StreamReactiveRelay.sol";
import {MockSystemContract} from "./mocks/MockSystemContract.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {MockCallbackProxy} from "./mocks/MockCallbackProxy.sol";

/// @notice Local test of the stream deployment scripts: no network, no key, no broadcast.
contract DeployStreamTest is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;

    function test_DeployEscrow_WiresTokenProxyRelayAndDelay() public {
        DeployStreamEscrow d = new DeployStreamEscrow();
        MockUSDC usdc = new MockUSDC();
        MockCallbackProxy proxy = new MockCallbackProxy();
        address rvm = makeAddr("predicted relay");
        StreamEscrow s = d.deploy(address(usdc), address(proxy), rvm, 300);
        assertEq(s.token(), address(usdc));
        assertEq(s.callbackProxy(), address(proxy));
        assertEq(s.reactiveRvmId(), rvm);
        assertEq(s.retentionFallbackDelay(), 300);
        assertEq(s.owner(), address(d), "owner = the broadcaster (here the script contract)");
        StreamEscrow s2 = d.deploy(address(usdc), address(proxy), rvm, 0);
        assertEq(s2.retentionFallbackDelay(), s2.DEFAULT_RETENTION_FALLBACK_DELAY(), "empty = default");
        vm.expectRevert();
        d.deploy(address(usdc), address(proxy), rvm, 1); // below the minimum bound
    }

    function test_DeployRelay_SubscribesToTheEscrow() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        DeployStreamRelay d = new DeployStreamRelay();
        address escrowAddr = makeAddr("stream escrow");
        StreamReactiveRelay r = d.deploy(11155111, escrowAddr, 1_000_000, 100, 10, 0);
        assertEq(r.streamEscrow(), escrowAddr);
        assertEq(r.streamChainId(), 11155111);
        assertEq(r.cronTopic(), r.CRON100_TOPIC0());
        assertEq(r.maxPerTick(), 10);
        assertEq(MockSystemContract(payable(SYSTEM_ADDR)).subscriptionsTo(r.CHECKED_IN_TOPIC0()), 1);
        vm.expectRevert(abi.encodeWithSelector(StreamDeployEnv.DeployStreamUnknownCron.selector, uint256(7)));
        d.deploy(11155111, escrowAddr, 1_000_000, 7, 10, 0);
    }

    function test_CronTopics_MatchTheRelayConstants() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        DeployStreamRelay d = new DeployStreamRelay();
        StreamReactiveRelay r = d.deploy(1, makeAddr("e"), 1_000_000, 1000, 5, 0);
        assertEq(d.cronTopicFor(1), r.CRON1_TOPIC0());
        assertEq(d.cronTopicFor(10), r.CRON10_TOPIC0());
        assertEq(d.cronTopicFor(100), r.CRON100_TOPIC0());
        assertEq(d.cronTopicFor(1000), r.CRON1000_TOPIC0());
        assertEq(d.cronTopicFor(10000), r.CRON10000_TOPIC0());
    }
}
