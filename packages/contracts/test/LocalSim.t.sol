// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {EscrowTestBase} from "./utils/EscrowTestBase.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";

/// @notice Local simulation (LOCAL_SIM) of the lock -> proof -> Reactive callback flow.
///         The only "network" is MockCallbackProxy; the production code has no bypass.
contract LocalSimTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("github-commit-abc123");
    bytes32 internal constant MILESTONE_VERIFIED_SIG = keccak256("MilestoneVerified(uint256,bytes32,address,address)");
    uint256 internal constant CALLBACK_FEE = 0.01 ether;

    /// @dev What the reactive contract (Lasna) emits: first argument set to address(0), replaced by the network.
    function _reactivePayload(uint256 id, bytes32 proofHash) internal pure returns (bytes memory) {
        return abi.encodeWithSignature("releaseFunds(address,uint256,bytes32)", address(0), id, proofHash);
    }

    /// @dev The network replaces the first argument with the address of the emitting reactive contract.
    function _networkRewrite(bytes memory payload, address rvm) internal pure returns (bytes memory) {
        bytes memory args = new bytes(payload.length - 4);
        for (uint256 i; i < args.length; ++i) args[i] = payload[i + 4];
        (, uint256 id, bytes32 h) = abi.decode(args, (address, uint256, bytes32));
        return abi.encodeWithSignature("releaseFunds(address,uint256,bytes32)", rvm, id, h);
    }

    function _readVerified() internal returns (uint256 id, bytes32 proofHash) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(verifier) && logs[i].topics[0] == MILESTONE_VERIFIED_SIG) {
                return (uint256(logs[i].topics[1]), logs[i].topics[2]);
            }
        }
        revert("MilestoneVerified not found");
    }

    function test_FullFlow_LockProofCallbackRelease() public {
        vm.deal(address(escrow), 1 ether);
        uint256 id = _lock(daoA, signerA);

        vm.recordLogs();
        _submit(signerAPk, id, PROOF);
        (uint256 seenId, bytes32 seenProof) = _readVerified();
        assertEq(seenId, id);
        assertEq(seenProof, PROOF);

        bytes memory delivered = _networkRewrite(_reactivePayload(seenId, seenProof), reactiveContract);
        proxy.deliver(address(escrow), delivered);
        proxy.callPay(address(escrow), CALLBACK_FEE);

        assertEq(_status(id), 2);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
        assertEq(address(proxy).balance, CALLBACK_FEE);
        assertEq(address(escrow).balance, 1 ether - CALLBACK_FEE);
    }

    function test_UnrewrittenPayloadIsRejected() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        vm.expectRevert();
        proxy.deliver(address(escrow), _reactivePayload(id, PROOF));
        assertEq(_status(id), 1);
    }

    function test_CallbackFromOtherReactiveContractIsRejected() public {
        uint256 id = _lock(daoA, signerA);
        bytes memory delivered = _networkRewrite(_reactivePayload(id, PROOF), makeAddr("rogueReactive"));
        vm.expectRevert();
        proxy.deliver(address(escrow), delivered);
        assertEq(_status(id), 1);
    }

    function test_DirectCallOutsideProxyIsRejected() public {
        uint256 id = _lock(daoA, signerA);
        vm.prank(stranger);
        vm.expectRevert();
        escrow.releaseFunds(reactiveContract, id, PROOF);
    }

    function test_RefundFlow_ThenLateCallbackSkipped() public {
        uint256 id = _lock(daoA, signerA);
        uint256 before = usdc.balanceOf(daoA);
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoA);
        escrow.refund(id);
        assertEq(usdc.balanceOf(daoA), before + AMOUNT);

        bytes memory delivered = _networkRewrite(_reactivePayload(id, PROOF), reactiveContract);
        // Late callback: skipped without revert (CallbackSkipped), no transfer to the beneficiary.
        uint256 benBefore = usdc.balanceOf(beneficiary);
        proxy.deliver(address(escrow), delivered);
        assertEq(_status(id), 3);
        assertEq(usdc.balanceOf(beneficiary), benBefore);
    }
}
