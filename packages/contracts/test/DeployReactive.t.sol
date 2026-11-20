// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {DeployReactive} from "../script/DeployReactive.s.sol";
import {EscrowReactiveRelay} from "../src/reactive/EscrowReactiveRelay.sol";
import {MockSystemContract} from "./mocks/MockSystemContract.sol";

/// @notice vm.setEnv is process-global: a single sequential test, variables reset to empty at the end.
contract DeployReactiveTest is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    bytes32 internal constant MV_TOPIC0 = keccak256("MilestoneVerified(uint256,bytes32,address,address)");

    function _clearEnv() internal {
        vm.setEnv("ORIGIN_CHAIN_ID", "");
        vm.setEnv("DESTINATION_CHAIN_ID", "");
        vm.setEnv("PROOF_VERIFIER_ADDR", "");
        vm.setEnv("ESCROW_ADDR", "");
        vm.setEnv("CALLBACK_GAS_LIMIT", "");
        vm.setEnv("REACTIVE_FUNDING_WEI", "");
        vm.setEnv("REACTIVE_CRON", "");
        vm.setEnv("REACTIVE_MAX_PER_TICK", "");
    }

    function test_ScriptDeploysConfiguredReactive() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        MockSystemContract sys = MockSystemContract(payable(SYSTEM_ADDR));
        address verifierAddr = makeAddr("proofVerifier");
        address escrowAddr = makeAddr("daoEscrow");
        DeployReactive script = new DeployReactive();

        // 1. Defaults: Sepolia chains, gas 1_000_000.
        _clearEnv();
        vm.setEnv("PROOF_VERIFIER_ADDR", vm.toString(verifierAddr));
        vm.setEnv("ESCROW_ADDR", vm.toString(escrowAddr));
        EscrowReactiveRelay r = script.run();
        assertEq(uint256(r.originChainId()), 11155111);
        assertEq(uint256(r.destinationChainId()), 11155111);
        assertEq(address(r.verifier()), verifierAddr);
        assertEq(address(r.escrow()), escrowAddr);
        assertEq(uint256(r.callbackGasLimit()), 1_000_000);
        // MilestoneVerified (verifier) + 8 escrow events (including EscrowResynced, v2, and GasToppedUp, v3 M9;
        // FundsLocked no longer followed, L4); CRON idle.
        assertEq(sys.subscriptionCount(), 9);
        (uint256 c, address k,,,,) = sys.lastSubscription();
        assertEq(c, 11155111);
        assertEq(k, escrowAddr, "escrow subscriptions come after the verifier one");
        assertEq(r.cronTopic(), uint256(keccak256("Cron1000(uint256)")), "Cron1000 by default");
        assertEq(uint256(r.maxPerTick()), 10);
        assertEq(r.MILESTONE_VERIFIED_TOPIC0(), uint256(MV_TOPIC0));

        // 2. Explicit values.
        vm.setEnv("ORIGIN_CHAIN_ID", "1");
        vm.setEnv("DESTINATION_CHAIN_ID", "2");
        vm.setEnv("CALLBACK_GAS_LIMIT", "250000");
        r = script.run();
        assertEq(uint256(r.originChainId()), 1);
        assertEq(uint256(r.destinationChainId()), 2);
        assertEq(uint256(r.callbackGasLimit()), 250_000);
        assertEq(sys.subscriptionCount(), 18); // 9 per relay (v3 GasToppedUp in, L4 FundsLocked out)

        // 2b. Demo CRON interval and batch per tick.
        vm.setEnv("REACTIVE_CRON", "100");
        vm.setEnv("REACTIVE_MAX_PER_TICK", "5");
        r = script.run();
        assertEq(r.cronTopic(), uint256(keccak256("Cron100(uint256)")));
        assertEq(uint256(r.maxPerTick()), 5);
        vm.setEnv("REACTIVE_CRON", "7");
        vm.expectRevert(abi.encodeWithSelector(DeployReactive.DeployReactiveUnknownCron.selector, uint256(7)));
        script.run();
        vm.setEnv("REACTIVE_CRON", "");
        // F4: out of range reverts instead of being truncated to uint16 (65546 used to become 10).
        vm.setEnv("REACTIVE_MAX_PER_TICK", "65546");
        vm.expectRevert(abi.encodeWithSelector(DeployReactive.DeployReactiveMaxPerTickOutOfRange.selector, uint256(65546)));
        script.run();
        vm.setEnv("REACTIVE_MAX_PER_TICK", "51");
        vm.expectRevert(abi.encodeWithSelector(DeployReactive.DeployReactiveMaxPerTickOutOfRange.selector, uint256(51)));
        script.run();
        vm.setEnv("REACTIVE_MAX_PER_TICK", "0");
        vm.expectRevert(abi.encodeWithSelector(DeployReactive.DeployReactiveMaxPerTickOutOfRange.selector, uint256(0)));
        script.run();
        vm.setEnv("REACTIVE_MAX_PER_TICK", "50");
        assertEq(uint256(script.run().maxPerTick()), 50);
        vm.setEnv("REACTIVE_MAX_PER_TICK", "");

        // 3. Gas too low.
        vm.setEnv("CALLBACK_GAS_LIMIT", "99999");
        vm.expectRevert();
        script.run();

        // 4. Required addresses.
        vm.setEnv("CALLBACK_GAS_LIMIT", "");
        vm.setEnv("PROOF_VERIFIER_ADDR", "");
        vm.expectRevert();
        script.run();
        vm.setEnv("PROOF_VERIFIER_ADDR", vm.toString(verifierAddr));
        vm.setEnv("ESCROW_ADDR", "");
        vm.expectRevert();
        script.run();

        _clearEnv();
    }
}
