// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";

/// @notice Deploys ProofVerifier(predicted DAOEscrow address) then DAOEscrow, on Sepolia.
/// @dev Environment variables (read as strings: an empty value is treated as an absent variable):
///      - REACTIVE_CONTRACT (required): predicted address of the reactive contract on Lasna (cast compute-address).
///      - CALLBACK_PROXY_ADDR (optional): Callback Proxy; empty or absent => 0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4.
///      - USDC_ADDRESS (required): escrowed token.
///      - GAS_FUNDING_WEI (optional, 0 by default): ETH sent to DAOEscrow for callback gas.
///      No key is read here: the broadcaster is provided by forge (--account, --ledger or --private-key).
contract Deploy is Script {
    /// @notice Reactive Callback Proxy on Sepolia, as a string.
    string public constant DEFAULT_CALLBACK_PROXY_STR = "0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4";
    /// @notice Same address, as an address (numeric literal, no checksum check).
    address public constant DEFAULT_CALLBACK_PROXY = address(uint160(0x00Aa14d9Cd0f788Ca23d11805986C1d8bd035D23b4));

    error MissingReactiveContract();

    function run() external returns (ProofVerifier verifier, DAOEscrow escrow) {
        string memory reactiveRaw = vm.envOr("REACTIVE_CONTRACT", string(""));
        if (bytes(reactiveRaw).length == 0) revert MissingReactiveContract();
        address reactive = vm.parseAddress(reactiveRaw);
        if (reactive == address(0)) revert MissingReactiveContract();

        string memory proxyRaw = vm.envOr("CALLBACK_PROXY_ADDR", string(""));
        address proxy = bytes(proxyRaw).length == 0 ? DEFAULT_CALLBACK_PROXY : vm.parseAddress(proxyRaw);

        address usdc = vm.envAddress("USDC_ADDRESS");

        string memory fundingRaw = vm.envOr("GAS_FUNDING_WEI", string(""));
        uint256 funding = bytes(fundingRaw).length == 0 ? 0 : vm.parseUint(fundingRaw);

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        // ProofVerifier is created at nonce n, DAOEscrow at nonce n + 1.
        uint64 nonce = vm.getNonce(deployer);
        address predictedEscrow = vm.computeCreateAddress(deployer, uint256(nonce) + 1);
        verifier = new ProofVerifier(predictedEscrow);
        escrow = new DAOEscrow{value: funding}(address(verifier), usdc, proxy, reactive);
        vm.stopBroadcast();

        require(address(escrow) == predictedEscrow, "Deploy: DAOEscrow address != predicted address");
        require(verifier.escrow() == address(escrow), "Deploy: verifier.escrow() != DAOEscrow");
        require(escrow.callbackProxy() == proxy, "Deploy: callback proxy mismatch");
        require(escrow.reactiveRvmId() == reactive, "Deploy: reactive contract mismatch");

        console.log("deployer", deployer);
        console.log("ProofVerifier", address(verifier));
        console.log("DAOEscrow", address(escrow));
        console.log("Callback Proxy", proxy);
        console.log("Reactive contract (Lasna, predicted)", reactive);
        console.log("DAOEscrow gas funding (wei)", funding);
    }
}
