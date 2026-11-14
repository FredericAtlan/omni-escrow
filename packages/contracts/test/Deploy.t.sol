// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";

/// @notice The deployment script reads REACTIVE_CONTRACT and CALLBACK_PROXY_ADDR from the environment.
/// @dev All environment manipulations (vm.setEnv) are grouped in a single test function,
///      executed sequentially, to avoid any race between parallel tests.
contract DeployTest is Test {
    string internal constant SEPOLIA_PROXY = "0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4";
    string internal constant ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

    Deploy internal script;

    function setUp() public {
        script = new Deploy();
        vm.deal(DEFAULT_SENDER, 100 ether);
        vm.deal(tx.origin, 100 ether);
    }

    function test_DefaultProxyConstant_IsSepoliaCallbackProxy() public view {
        assertEq(script.DEFAULT_CALLBACK_PROXY_STR(), SEPOLIA_PROXY);
        assertEq(script.DEFAULT_CALLBACK_PROXY(), vm.parseAddress(SEPOLIA_PROXY));
    }

    function test_EnvDrivenDeployment_DefaultProxy_AndMissingReactiveReverts() public {
        address usdc = makeAddr("usdc");
        address reactive = makeAddr("reactiveContractLasna");
        address proxy = makeAddr("callbackProxyFromEnv");
        uint256 funding = 0.05 ether;

        vm.setEnv("USDC_ADDRESS", vm.toString(usdc));

        // 1) REACTIVE_CONTRACT and CALLBACK_PROXY_ADDR read from the environment, gas funded.
        vm.setEnv("REACTIVE_CONTRACT", vm.toString(reactive));
        vm.setEnv("CALLBACK_PROXY_ADDR", vm.toString(proxy));
        vm.setEnv("GAS_FUNDING_WEI", vm.toString(funding));
        (ProofVerifier verifier, DAOEscrow escrow) = script.run();
        assertEq(escrow.callbackProxy(), proxy, "proxy read from the environment");
        assertEq(escrow.reactiveRvmId(), reactive, "reactive contract read from the environment");
        assertEq(verifier.escrow(), address(escrow), "verifier.escrow() == escrow");
        assertEq(escrow.verifier(), address(verifier), "escrow.verifier() == verifier");
        assertEq(escrow.token(), usdc, "token read from the environment");
        assertEq(address(escrow).balance, funding, "gas funded at deployment");

        // 2) CALLBACK_PROXY_ADDR undefined (empty) => default Sepolia proxy; GAS_FUNDING_WEI empty => 0.
        vm.setEnv("CALLBACK_PROXY_ADDR", "");
        vm.setEnv("GAS_FUNDING_WEI", "");
        (ProofVerifier verifier2, DAOEscrow escrow2) = script.run();
        assertEq(escrow2.callbackProxy(), vm.parseAddress(SEPOLIA_PROXY), "default proxy");
        assertEq(escrow2.reactiveRvmId(), reactive);
        assertEq(verifier2.escrow(), address(escrow2));
        assertEq(address(escrow2).balance, 0, "no funding by default");

        // 3) REACTIVE_CONTRACT absent (empty) => explicit revert.
        vm.setEnv("REACTIVE_CONTRACT", "");
        vm.expectRevert(Deploy.MissingReactiveContract.selector);
        script.run();

        // 4) REACTIVE_CONTRACT zero => explicit revert.
        vm.setEnv("REACTIVE_CONTRACT", ZERO_ADDRESS);
        vm.expectRevert(Deploy.MissingReactiveContract.selector);
        script.run();
    }
}
