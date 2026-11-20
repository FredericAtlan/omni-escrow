// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "./utils/EscrowTestBase.sol";
import {SignerIsPayer} from "../src/EscrowTypes.sol";
import {IEscrowCore} from "../src/interfaces/IEscrowCore.sol";

/// @title Control audit (high findings on the trust model): Who approves is never the payer.
/// @notice DAOEscrow.lock refuses a signer equal to msg.sender (SignerIsPayer). Before the fix a payer could designate
///         itself, never sign, and take everything back at the deadline: the trade had worked without any approval
///         being possible from someone else. StreamEscrow has no approver (the payer accepts, the trade's recourse is
///         tacit acceptance), so the rule only applies to the milestone escrow.
contract DistinctApproverTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("distinct-approver");

    function test_Lock_SignerEqualsPayer_Reverts_NothingMoves() public {
        uint256 countBefore = escrow.escrowCount();
        uint256 balBefore = usdc.balanceOf(daoA);
        vm.prank(daoA);
        vm.expectRevert(SignerIsPayer.selector);
        escrow.lock(beneficiary, AMOUNT, daoA, deadline);
        assertEq(escrow.escrowCount(), countBefore, "no escrow created");
        assertEq(usdc.balanceOf(daoA), balBefore, "no token pulled");
        assertEq(escrow.totalOwed(), 0);
        assertEq(escrow.openEscrows(), 0);
    }

    /// The check runs before the deadline checks: the error names the trust problem, whatever else is wrong.
    function test_Lock_SignerEqualsPayer_RevertsBeforeDeadlineChecks() public {
        vm.prank(daoA);
        vm.expectRevert(SignerIsPayer.selector);
        escrow.lock(beneficiary, AMOUNT, daoA, uint64(block.timestamp));
    }

    /// A contract payer (multisig) is treated the same way: msg.sender is the payer.
    function test_Lock_ContractPayerAsSigner_Reverts() public {
        address multisig = address(new PayerWallet());
        _fund(multisig);
        vm.prank(multisig);
        vm.expectRevert(SignerIsPayer.selector);
        escrow.lock(beneficiary, AMOUNT, multisig, deadline);
    }

    /// The nominal path with a distinct Who approves is unchanged: lock, signature, release.
    function test_Lock_DistinctSigner_ReleasesAsBefore() public {
        uint256 id = _lock(daoA, signerA);
        (address s,) = escrow.getEscrowTerms(id);
        assertEq(s, signerA);
        _releaseViaProxy(id, PROOF);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
    }

    /// The payer's key cannot validate a proof: only the designated signer's can (unchanged, checked here because
    /// the payer is now always someone else than the signer).
    function test_PayerSignature_NotAccepted() public {
        (address payer, uint256 payerPk) = makeAddrAndKey("payer-with-key");
        _fund(payer);
        vm.prank(payer);
        uint256 id = escrow.lock(beneficiary, AMOUNT, signerA, deadline);
        bytes memory sig = _sign(payerPk, id, PROOF);
        vm.expectRevert();
        verifier.submitProof(id, PROOF, sig);
        assertFalse(verifier.isVerified(id));
    }

    /// forge-config: default.fuzz.runs = 256
    function testFuzz_Lock_AnySignerButPayer(address signer) public {
        vm.assume(signer != address(0));
        vm.prank(daoA);
        if (signer == daoA) {
            vm.expectRevert(SignerIsPayer.selector);
            escrow.lock(beneficiary, AMOUNT, signer, deadline);
        } else {
            uint256 id = escrow.lock(beneficiary, AMOUNT, signer, deadline);
            (address s,) = escrow.getEscrowTerms(id);
            assertEq(s, signer);
        }
    }

    function test_SignerIsPayer_Selector_SameInTargetAbi() public pure {
        assertEq(SignerIsPayer.selector, bytes4(keccak256("SignerIsPayer()")));
        assertEq(IEscrowCore.SignerIsPayer.selector, SignerIsPayer.selector);
    }
}

/// @dev Contract payer with code (stands for a multisig); the test drives it with vm.prank.
contract PayerWallet {}
