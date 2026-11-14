// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";

/// @notice "Paid on merge": reference vector shared with tests/fixtures/proof-digest-vector.json.
/// @dev Deterministic, local context: chainId 31337 (anvil/forge default) and ProofVerifier placed at a
///      fixed test address via vm.etch (the runtime code embeds the escrow's immutable address).
///      These are neither a network address nor a network chain. Without fs_permissions in foundry.toml, the JSON is not read
///      by forge: tests/paid-on-merge.test.mjs checks that the constants below equal those of the JSON.
contract ProofDigestVectorTest is Test {
    uint256 internal constant CHAIN_ID = 31337;
    address internal constant VERIFYING_CONTRACT = address(uint160(0xB6D16E57));
    address internal constant ESCROW = address(uint160(0xE5C0));
    uint256 internal constant ESCROW_ID = 1;
    /// @dev Fictitious merge commit SHA (40 hexadecimal characters), traceable test data.
    string internal constant COMMIT_SHA = "5d1f0c3a9b7e2d4f6a8c0e1b3d5f7a9c2e4b6d8f";
    /// @dev proofHash = keccak256 of the UTF-8 bytes of the COMMIT_SHA string (convention of scripts/paid-on-merge/proof.mjs).
    bytes32 internal constant PROOF_HASH = 0xd0d0fc7b03f53453dfe5bd95ffdcd7dc7d207306ea3b29dd69e7b2fab5348c9c;
    /// @dev Read from ProofVerifier.digest(ESCROW_ID, PROOF_HASH) in this context: the contract is authoritative.
    bytes32 internal constant DIGEST = 0x8557119a271c661254aca82162360aa59a3a8ad2cc65f3f586041ea582997168;

    ProofVerifier internal verifier;

    function setUp() public {
        vm.chainId(CHAIN_ID);
        ProofVerifier impl = new ProofVerifier(ESCROW);
        vm.etch(VERIFYING_CONTRACT, address(impl).code);
        verifier = ProofVerifier(VERIFYING_CONTRACT);
        // The fictitious escrow has no code: its deadline (read by submitProof, M-1) is mocked, far in the future.
        vm.mockCall(
            ESCROW,
            abi.encodeWithSignature("getEscrowTerms(uint256)", ESCROW_ID),
            abi.encode(address(0), type(uint64).max)
        );
    }

    function test_ProofHash_IsKeccakOfCommitShaString() public pure {
        assertEq(keccak256(bytes(COMMIT_SHA)), PROOF_HASH, "vector proofHash");
    }

    function test_Digest_MatchesSharedVector() public view {
        assertEq(block.chainid, CHAIN_ID, "vector chainId");
        assertEq(address(verifier), VERIFYING_CONTRACT, "verifier address");
        assertEq(verifier.escrow(), ESCROW, "immutable escrow kept by vm.etch");
        assertEq(verifier.digest(ESCROW_ID, PROOF_HASH), DIGEST, "vector EIP-712 digest");
    }

    function test_DesignatedSignerProof_IsAcceptedBySubmitProof() public {
        (address signer, uint256 pk) = makeAddrAndKey("paid-on-merge-signer");
        vm.prank(ESCROW);
        verifier.registerMilestone(ESCROW_ID, signer);

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, DIGEST);
        address submitter = makeAddr("github-action");
        vm.expectEmit(true, true, true, true, address(verifier));
        emit ProofVerifier.MilestoneVerified(ESCROW_ID, PROOF_HASH, signer, submitter);
        vm.prank(submitter);
        verifier.submitProof(ESCROW_ID, PROOF_HASH, abi.encodePacked(r, s, v));

        assertTrue(verifier.isVerified(ESCROW_ID));
        assertEq(verifier.proofHashOf(ESCROW_ID), PROOF_HASH);
    }

    function test_OtherSignerProof_IsRejected() public {
        (address signer,) = makeAddrAndKey("paid-on-merge-signer");
        (, uint256 otherPk) = makeAddrAndKey("not-the-designated-signer");
        vm.prank(ESCROW);
        verifier.registerMilestone(ESCROW_ID, signer);

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(otherPk, DIGEST);
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(ESCROW_ID, PROOF_HASH, abi.encodePacked(r, s, v));
        assertFalse(verifier.isVerified(ESCROW_ID));
    }
}
