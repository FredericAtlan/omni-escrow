// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";

import {DAOEscrow} from "../src/DAOEscrow.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {IEscrowCore} from "../src/interfaces/IEscrowCore.sol";
import {IEscrowMilestones} from "../src/interfaces/IEscrowMilestones.sol";
import {IEscrowDisputes} from "../src/interfaces/IEscrowDisputes.sol";
import {IEscrowAdmin} from "../src/interfaces/IEscrowAdmin.sol";
import {IEscrowProofVerifier} from "../src/interfaces/IEscrowProofVerifier.sol";
import {IProofVerifier} from "../src/interfaces/IProofVerifier.sol";

/// @notice Target ABI: the interfaces compile, and the v1 surface (frozen ABI) is kept in them EXACTLY.
/// @dev Each selector and each topic is recomputed from its canonical v1 signature: if the target ABI
///      renames or changes a type, the test fails. The comparison with the frozen ABI files themselves
///      is done by tests/escrow-spec.test.mjs.
contract EscrowInterfacesTest is Test {
    function _sel(string memory signature) internal pure returns (bytes4) {
        return bytes4(keccak256(bytes(signature)));
    }

    // All target interfaces compile.
    function test_InterfacesCompile() public pure {
        assertEq(type(IEscrowCore).name, "IEscrowCore");
        assertEq(type(IEscrowMilestones).name, "IEscrowMilestones");
        assertEq(type(IEscrowDisputes).name, "IEscrowDisputes");
        assertEq(type(IEscrowAdmin).name, "IEscrowAdmin");
        assertEq(type(IEscrowProofVerifier).name, "IEscrowProofVerifier");
    }

    // v1 escrow functions, identical in the implementation and in the target.
    function test_EscrowV1FunctionsKept() public pure {
        assertEq(IEscrowCore.lock.selector, _sel("lock(address,uint256,address,uint64)"));
        assertEq(DAOEscrow.lock.selector, IEscrowCore.lock.selector);
        assertEq(IEscrowCore.refund.selector, _sel("refund(uint256)"));
        assertEq(DAOEscrow.refund.selector, IEscrowCore.refund.selector);
        assertEq(IEscrowCore.releaseFunds.selector, _sel("releaseFunds(address,uint256,bytes32)"));
        assertEq(DAOEscrow.releaseFunds.selector, IEscrowCore.releaseFunds.selector);
        assertEq(IEscrowCore.coverDebt.selector, _sel("coverDebt()"));
        assertEq(DAOEscrow.coverDebt.selector, IEscrowCore.coverDebt.selector);
        // pay(uint256) comes from the Reactive library (AbstractPayer): checked by its canonical signature.
        assertEq(IEscrowCore.pay.selector, _sel("pay(uint256)"));
        assertEq(IEscrowCore.getEscrow.selector, _sel("getEscrow(uint256)"));
        assertEq(DAOEscrow.getEscrow.selector, IEscrowCore.getEscrow.selector);
        assertEq(IEscrowCore.getEscrowTerms.selector, _sel("getEscrowTerms(uint256)"));
        // token() is the getter of a public DAOEscrow variable: checked by its canonical signature.
        assertEq(IEscrowCore.token.selector, _sel("token()"));
        assertEq(IEscrowAdmin.withdrawGas.selector, _sel("withdrawGas(address,uint256)"));
        assertEq(DAOEscrow.withdrawGas.selector, IEscrowAdmin.withdrawGas.selector);
    }

    // v1 escrow events, same names and same types.
    function test_EscrowV1EventsKept() public pure {
        assertEq(IEscrowCore.FundsLocked.selector, DAOEscrow.FundsLocked.selector);
        assertEq(IEscrowCore.FundsLocked.selector, keccak256("FundsLocked(uint256,address,address,uint256)"));
        assertEq(IEscrowCore.EscrowTermsSet.selector, DAOEscrow.EscrowTermsSet.selector);
        assertEq(IEscrowCore.FundsReleased.selector, DAOEscrow.FundsReleased.selector);
        assertEq(IEscrowCore.FundsRefunded.selector, DAOEscrow.FundsRefunded.selector);
        assertEq(IEscrowAdmin.GasFunded.selector, DAOEscrow.GasFunded.selector);
        assertEq(IEscrowAdmin.GasWithdrawn.selector, DAOEscrow.GasWithdrawn.selector);
    }

    // v1 verifier surface kept in IEscrowProofVerifier.
    function test_VerifierV1Kept() public pure {
        assertEq(IEscrowProofVerifier.submitProof.selector, _sel("submitProof(uint256,bytes32,bytes)"));
        assertEq(ProofVerifier.submitProof.selector, IEscrowProofVerifier.submitProof.selector);
        assertEq(ProofVerifier.digest.selector, IEscrowProofVerifier.digest.selector);
        assertEq(ProofVerifier.signerOf.selector, IEscrowProofVerifier.signerOf.selector);
        // registerMilestone and isVerified are inherited from IProofVerifier (base of IEscrowProofVerifier).
        assertEq(ProofVerifier.registerMilestone.selector, IProofVerifier.registerMilestone.selector);
        assertEq(ProofVerifier.isVerified.selector, IProofVerifier.isVerified.selector);
        // The event the reactive contract listens to must never change.
        assertEq(IEscrowProofVerifier.MilestoneVerified.selector, ProofVerifier.MilestoneVerified.selector);
        assertEq(
            IEscrowProofVerifier.MilestoneVerified.selector,
            keccak256("MilestoneVerified(uint256,bytes32,address,address)")
        );
        assertEq(IEscrowProofVerifier.MilestoneRegistered.selector, ProofVerifier.MilestoneRegistered.selector);
    }

    // v1 additions of the target (CRON, release safety net, extension).
    function test_V1AdditionsCanonical() public pure {
        assertEq(IEscrowCore.refundExpired.selector, _sel("refundExpired(address,uint256)"));
        assertEq(IEscrowCore.claimFallback.selector, _sel("claimFallback(uint256)"));
        assertEq(IEscrowCore.extendDeadline.selector, _sel("extendDeadline(uint256,uint64)"));
    }
}
