// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {EscrowTestBase} from "../utils/EscrowTestBase.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {OnlyEscrow, NotEscrowDAO} from "../../src/EscrowTypes.sol";
import {ReentrantEscrowTerms} from "./mocks/ReentrantEscrowTerms.sol";

/// @title Security review — external getEscrowTerms call added in ProofVerifier.submitProof (M-1 fix)
/// @notice Reentrancy, escrow that reverts or returns hostile values, non-substitutable escrow address.
contract ProofVerifierExternalCallTest is EscrowTestBase {
    bytes32 internal constant PROOF_1 = keccak256("proof-1");
    bytes32 internal constant PROOF_2 = keccak256("proof-2");
    bytes32 internal constant MILESTONE_VERIFIED_T0 = keccak256("MilestoneVerified(uint256,bytes32,address,address)");

    ReentrantEscrowTerms internal fake;
    ProofVerifier internal fakeVerifier;
    uint256 internal constant FID = 7;

    function setUp() public override {
        super.setUp();
        fake = new ReentrantEscrowTerms();
        fakeVerifier = new ProofVerifier(address(fake));
        fake.setVerifier(fakeVerifier);
        fake.register(FID, signerA);
        fake.setTerms(signerA, uint64(block.timestamp + 1 days));
    }

    function _fakeSig(uint256 pk, uint256 id, bytes32 h) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, fakeVerifier.digest(id, h));
        return abi.encodePacked(r, s, v);
    }

    function _countVerified(Vm.Log[] memory logs, address emitter, uint256 id) internal pure returns (uint256 c) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == emitter && logs[i].topics[0] == MILESTONE_VERIFIED_T0 && uint256(logs[i].topics[1]) == id) {
                c++;
            }
        }
    }

    // ——— 1) reentrancy ———

    /// @notice An escrow whose getEscrowTerms calls back submitProof (same escrowId, other proofHash, valid
    ///         signature) gets neither two MilestoneVerified nor a second proofHash: the verifier's call is a
    ///         STATICCALL (`view` interface), any reentrant write fails.
    /// @custom:finding-review N-4
    function test_N4_ReentrantEscrow_CannotVerifyTwice() public {
        fake.setReentry(FID, PROOF_2, _fakeSig(signerAPk, FID, PROOF_2));
        fake.setMode(ReentrantEscrowTerms.Mode.Reenter);

        vm.recordLogs();
        fakeVerifier.submitProof{gas: 3_000_000}(FID, PROOF_1, _fakeSig(signerAPk, FID, PROOF_1));
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(_countVerified(logs, address(fakeVerifier), FID), 1, "a single MilestoneVerified");
        assertEq(fakeVerifier.proofHashOf(FID), PROOF_1, "proofHash from the outer call only");
        assertTrue(fakeVerifier.isVerified(FID));

        // Afterwards, the second proof is rejected normally.
        fake.setMode(ReentrantEscrowTerms.Mode.Normal);
        bytes memory sig2 = _fakeSig(signerAPk, FID, PROOF_2);
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.AlreadyVerified.selector, FID));
        fakeVerifier.submitProof(FID, PROOF_2, sig2);
    }

    /// @notice Proof that the call is a STATICCALL: an escrow that tries to write in getEscrowTerms makes
    ///         submitProof fail, with no state change on the verifier side nor on the escrow side.
    /// @custom:finding-review N-4
    function test_N4_TermsCallIsStatic_WriteAttemptReverts() public {
        fake.setMode(ReentrantEscrowTerms.Mode.Write);
        bytes memory sig = _fakeSig(signerAPk, FID, PROOF_1);
        vm.expectRevert();
        fakeVerifier.submitProof(FID, PROOF_1, sig);
        assertFalse(fakeVerifier.isVerified(FID));
        assertEq(fake.writes(), 0, "no write possible");
    }

    // ——— 2) getEscrowTerms that reverts or returns hostile values ———

    /// @notice getEscrowTerms that reverts: submitProof reverts (error bubbled up as is), no state changed,
    ///         no event. Once the escrow is restored, the same proof goes through.
    /// @custom:finding-review N-5
    function test_N5_TermsRevert_SubmitProofRevertsWithoutStateChange() public {
        fake.setMode(ReentrantEscrowTerms.Mode.Revert);
        bytes memory sig = _fakeSig(signerAPk, FID, PROOF_1);
        vm.recordLogs();
        vm.expectRevert(ReentrantEscrowTerms.TermsUnavailable.selector);
        fakeVerifier.submitProof(FID, PROOF_1, sig);
        assertEq(vm.getRecordedLogs().length, 0, "no event");
        assertFalse(fakeVerifier.isVerified(FID));
        assertEq(fakeVerifier.proofHashOf(FID), bytes32(0));
        assertEq(fakeVerifier.signerOf(FID), signerA);

        fake.setMode(ReentrantEscrowTerms.Mode.Normal);
        fakeVerifier.submitProof(FID, PROOF_1, sig);
        assertTrue(fakeVerifier.isVerified(FID));
    }

    /// @notice Hostile values: the signer returned by getEscrowTerms is ignored (the verifier only accepts
    ///         the signer registered on lock); the returned deadline opens (max) or closes (0) the
    ///         window. The bound therefore depends entirely on the escrow set in the constructor (immutable).
    /// @custom:finding-review N-5
    function test_N5_HostileTerms_SignerIgnored_DeadlineTrusted() public {
        address attacker;
        uint256 attackerPk;
        (attacker, attackerPk) = makeAddrAndKey("attacker");

        fake.setTerms(attacker, 0);
        bytes memory sig = _fakeSig(signerAPk, FID, PROOF_1);
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.ProofAfterDeadline.selector, FID, uint64(0)));
        fakeVerifier.submitProof(FID, PROOF_1, sig);

        fake.setTerms(attacker, type(uint64).max);
        bytes memory attackerSig = _fakeSig(attackerPk, FID, PROOF_1);
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        fakeVerifier.submitProof(FID, PROOF_1, attackerSig);

        vm.warp(block.timestamp + 3650 days);
        fakeVerifier.submitProof(FID, PROOF_1, sig);
        assertTrue(fakeVerifier.isVerified(FID), "maximal hostile deadline: window always open");
        assertEq(fakeVerifier.signerOf(FID), signerA);
    }

    // ——— 3) non-substitutable escrow and signer ———

    /// @notice No account (including the deployer and owner of the escrow, another DAO, the beneficiary, a third party) can change
    ///         the escrow read by ProofVerifier.escrow(): there is neither a setter nor a fallback.
    function test_EscrowAddressNotSubstitutable() public {
        address[5] memory callers = [address(this), escrow.owner(), daoB, beneficiary, stranger];
        bytes[4] memory attempts = [
            abi.encodeWithSignature("setEscrow(address)", stranger),
            abi.encodeWithSignature("transferOwnership(address)", stranger),
            abi.encodeWithSignature("initialize(address)", stranger),
            abi.encodePacked(bytes4(0xdeadbeef))
        ];
        for (uint256 i; i < callers.length; ++i) {
            for (uint256 j; j < attempts.length; ++j) {
                vm.prank(callers[i]);
                (bool ok,) = address(verifier).call(attempts[j]);
                assertFalse(ok, "no substitution function");
            }
        }
        assertEq(verifier.escrow(), address(escrow), "immutable escrow");
    }

    /// @notice The signer of DAO A's escrow can be neither designated nor changed by another account
    ///         (owner included, another DAO, beneficiary, third party); even the escrow cannot re-register it;
    ///         DAO B cannot move the deadline (hence the proof window) of A's escrow either.
    function test_ForeignDaoCannotChangeSignerOrWindow() public {
        uint256 id = _lock(daoA, signerA);
        address[5] memory callers = [address(this), escrow.owner(), daoB, beneficiary, stranger];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(OnlyEscrow.selector);
            verifier.registerMilestone(id, signerB);
        }
        vm.prank(address(escrow));
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.MilestoneAlreadyRegistered.selector, id));
        verifier.registerMilestone(id, signerB);

        vm.prank(daoB);
        vm.expectRevert(NotEscrowDAO.selector);
        escrow.extendDeadline(id, deadline + 1 days);

        assertEq(verifier.signerOf(id), signerA);
        (address s, uint64 d) = escrow.getEscrowTerms(id);
        assertEq(s, signerA);
        assertEq(d, deadline);

        bytes memory sigB = _sign(signerBPk, id, PROOF_1);
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, PROOF_1, sigB);
    }

    /// @notice Fuzz: any caller other than the escrow is rejected by registerMilestone (OnlyEscrow).
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_RegisterMilestoneOnlyEscrow(address caller, uint256 id, address signer) public {
        vm.assume(caller != address(escrow));
        vm.assume(signer != address(0));
        vm.prank(caller);
        vm.expectRevert(OnlyEscrow.selector);
        verifier.registerMilestone(id, signer);
    }

    // ——— 4) dependency on an escrow on the same chain (v3 cross-chain) ———

    /// @notice Since the M-1 fix, submitProof reads the deadline from `escrow` on ITS chain. If the escrow is on another
    ///         chain (v3 cross-chain: no code at this address on the verifier's chain), every
    ///         valid proof reverts: the verifier becomes unusable cross-chain.
    ///         To be inverted once the proposed N-6 fix is applied.
    /// @custom:finding-review N-6
    function test_N6_RemoteEscrow_ProofAlwaysReverts() public {
        address remoteEscrow = makeAddr("escrowOnDestinationChain");
        assertEq(remoteEscrow.code.length, 0);
        ProofVerifier v = new ProofVerifier(remoteEscrow);
        vm.prank(remoteEscrow); // simulated remote registration (relay)
        v.registerMilestone(1, signerA);
        (uint8 sv, bytes32 r, bytes32 s) = vm.sign(signerAPk, v.digest(1, PROOF_1));
        bytes memory sig = abi.encodePacked(r, s, sv);
        vm.expectRevert();
        v.submitProof(1, PROOF_1, sig);
        assertFalse(v.isVerified(1), "valid proof never accepted");
    }
}
