// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "./utils/EscrowTestBase.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {OnlyEscrow, ZeroSigner} from "../src/EscrowTypes.sol";

contract ProofVerifierTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("milestone-1");

    function test_Constructor_RevertsOnZeroEscrow() public {
        vm.expectRevert(ProofVerifier.ZeroAddress.selector);
        new ProofVerifier(address(0));
    }

    function test_Escrow_IsDAOEscrow() public view {
        assertEq(verifier.escrow(), address(escrow));
    }

    function test_RegisterMilestone_DirectCallsRevert() public {
        address[4] memory callers = [stranger, address(this), daoA, address(proxy)];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(OnlyEscrow.selector);
            verifier.registerMilestone(7, signerA);
        }
        assertEq(verifier.signerOf(7), address(0));
    }

    function testFuzz_RegisterMilestone_OnlyEscrow(address caller, uint256 id) public {
        vm.assume(caller != address(escrow));
        vm.prank(caller);
        vm.expectRevert(OnlyEscrow.selector);
        verifier.registerMilestone(id, signerA);
    }

    function test_RegisterMilestone_ReRegisterReverts() public {
        uint256 id = _lock(daoA, signerA);
        vm.prank(address(escrow));
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.MilestoneAlreadyRegistered.selector, id));
        verifier.registerMilestone(id, signerB);
        assertEq(verifier.signerOf(id), signerA);
    }

    function test_RegisterMilestone_ZeroSignerReverts() public {
        vm.prank(address(escrow));
        vm.expectRevert(ZeroSigner.selector);
        verifier.registerMilestone(500, address(0));
    }

    function test_SignerOfOtherDaoIsRejected() public {
        _lock(daoA, signerA);
        uint256 idB = _lock(daoB, signerB);
        bytes memory sigA = _sign(signerAPk, idB, PROOF);
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(idB, PROOF, sigA);
        assertFalse(verifier.isVerified(idB));
    }

    function test_DesignatedSignerIsAcceptedAndEmits() public {
        uint256 idB = _lock(daoB, signerB);
        bytes memory sigB = _sign(signerBPk, idB, PROOF);
        vm.expectEmit(true, true, true, true, address(verifier));
        emit ProofVerifier.MilestoneVerified(idB, PROOF, signerB, stranger);
        vm.prank(stranger);
        verifier.submitProof(idB, PROOF, sigB);
        assertTrue(verifier.isVerified(idB));
    }

    function test_UnknownMilestoneReverts() public {
        bytes memory sig = _sign(signerAPk, 77, PROOF);
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.UnknownMilestone.selector, 77));
        verifier.submitProof(77, PROOF, sig);
    }

    function test_AlreadyVerifiedReverts() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        bytes memory sig = _sign(signerAPk, id, PROOF);
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.AlreadyVerified.selector, id));
        verifier.submitProof(id, PROOF, sig);
    }

    function test_MalformedSignatureReverts() public {
        uint256 id = _lock(daoA, signerA);
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, PROOF, hex"1234");
    }

    /// Audit 20/11 M5: a zero proofHash is refused, even with a valid signature from the designated signer (the relay
    /// and the escrow read zero as "no proof yet", so a zero hash would leave the escrow without retry).
    function test_ZeroProofHashReverts() public {
        uint256 id = _lock(daoA, signerA);
        bytes memory sig = _sign(signerAPk, id, bytes32(0));
        vm.expectRevert(ProofVerifier.ZeroProofHash.selector);
        verifier.submitProof(id, bytes32(0), sig);
        assertFalse(verifier.isVerified(id));
    }
}
