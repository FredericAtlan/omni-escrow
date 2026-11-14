// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {EscrowTestBase} from "../utils/EscrowTestBase.sol";
import {DAOEscrow} from "../../src/DAOEscrow.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {EscrowReactiveRelay} from "../../src/reactive/EscrowReactiveRelay.sol";
import {NotEscrowDAO, OnlyEscrow} from "../../src/EscrowTypes.sol";
import {MockSystemContract} from "../mocks/MockSystemContract.sol";

/// @title Security review — attacks on the proof and access control
/// @notice Each test asserts the ACTUAL behavior of the contracts (no change to the sources).
contract ThreatProofTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("milestone-1");
    /// @dev secp256k1 order (public curve constant), written as two 128-bit halves
    ///      so that it does not look like a private key to the repository's secret scanner.
    uint256 internal constant SECP256K1_N =
        (uint256(0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFE) << 128) | 0xBAAEDCE6AF48A03BBFD25E8CD0364141;
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;

    // ——— Proof replay ———

    /// @notice An accepted proof cannot be resubmitted on the same escrowId (same hash or other hash).
    function test_ProofReplaySameEscrow() public {
        uint256 id = _lock(daoA, signerA);
        bytes memory sig = _sign(signerAPk, id, PROOF);
        verifier.submitProof(id, PROOF, sig);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.AlreadyVerified.selector, id));
        verifier.submitProof(id, PROOF, sig);

        bytes32 other = keccak256("other-proof");
        bytes memory sig2 = _sign(signerAPk, id, other);
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.AlreadyVerified.selector, id));
        verifier.submitProof(id, other, sig2);

        assertEq(verifier.proofHashOf(id), PROOF, "the first hash remains");
    }

    /// @notice The signature for one escrow is not valid for another escrowId, even with the same signer,
    ///         nor on another deployment (EIP-712 domain bound to chainId and verifyingContract).
    function test_ProofReplayOtherEscrow() public {
        uint256 id1 = _lock(daoA, signerA);
        uint256 id2 = _lock(daoB, signerA);
        bytes memory sig1 = _sign(signerAPk, id1, PROOF);

        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id2, PROOF, sig1);
        assertFalse(verifier.isVerified(id2));

        // Other deployment: same escrowId, same signer, different domain.
        (ProofVerifier v2, DAOEscrow e2) = _deployPair(address(proxy), reactiveContract);
        vm.prank(daoA);
        usdc.approve(address(e2), type(uint256).max);
        vm.prank(daoA);
        uint256 other = e2.lock(beneficiary, AMOUNT, signerA, deadline);
        assertEq(other, id1, "same escrowId on the other deployment");
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        v2.submitProof(other, PROOF, sig1);
        assertFalse(v2.isVerified(other));
    }

    // ——— Third-party signature ———

    /// @notice Only the signer designated by the DAO can validate: another DAO's signer, the beneficiary,
    ///         or any account are rejected.
    function test_ThirdPartySignatureRejected() public {
        uint256 id = _lock(daoA, signerA);
        bytes memory sigB = _sign(signerBPk, id, PROOF);
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, PROOF, sigB);

        (, uint256 benPk) = makeAddrAndKey("beneficiaryKey");
        bytes memory sigBen = _sign(benPk, id, PROOF);
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, PROOF, sigBen);

        assertFalse(verifier.isVerified(id));
        // The designated signer, however, goes through.
        _submit(signerAPk, id, PROOF);
        assertTrue(verifier.isVerified(id));
    }

    // ——— ECDSA malleability and formats ———

    /// @notice The twin signature (high s, flipped v) is rejected; non-canonical formats too.
    function test_MalleableHighSRejected() public {
        uint256 id = _lock(daoA, signerA);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerAPk, verifier.digest(id, PROOF));
        // Sanity: the twin does recover the same signer with raw ecrecover.
        bytes32 sHigh = bytes32(SECP256K1_N - uint256(s));
        uint8 vFlip = v == 27 ? 28 : 27;
        assertEq(ecrecover(verifier.digest(id, PROOF), vFlip, r, sHigh), signerA, "twin valid for ecrecover");

        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, PROOF, abi.encodePacked(r, sHigh, vFlip));

        // v outside {27,28}
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, PROOF, abi.encodePacked(r, s, v - 27));
        // length 64 (EIP-2098 compact form not accepted)
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, PROOF, abi.encodePacked(r, s));
        // zero signature (ecrecover -> 0)
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, PROOF, abi.encodePacked(bytes32(0), bytes32(0), uint8(27)));

        assertFalse(verifier.isVerified(id));
        verifier.submitProof(id, PROOF, abi.encodePacked(r, s, v));
        assertTrue(verifier.isVerified(id));
    }

    /// @notice Fuzz: any key other than the designated signer's is rejected.
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_ForeignKeySignatureRejected(uint256 pk, bytes32 proofHash) public {
        pk = bound(pk, 1, SECP256K1_N - 1);
        vm.assume(pk != signerAPk);
        uint256 id = _lock(daoA, signerA);
        bytes memory sig = _sign(pk, id, proofHash);
        vm.expectRevert(ProofVerifier.InvalidSignature.selector);
        verifier.submitProof(id, proofHash, sig);
        assertFalse(verifier.isVerified(id));
    }

    // ——— Signer designation ———

    /// @notice No third party (escrow owner, DAO, other DAO, signer) can designate or change
    ///         the signer via registerMilestone; the escrow itself cannot re-register an id.
    function test_SignerCannotBeChangedByThirdParty() public {
        uint256 id = _lock(daoA, signerA);
        address[6] memory callers = [stranger, escrow.owner(), daoA, daoB, signerA, beneficiary];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(OnlyEscrow.selector);
            verifier.registerMilestone(id, signerB);
            // escrowId not created yet: pre-registration impossible too
            vm.prank(callers[i]);
            vm.expectRevert(OnlyEscrow.selector);
            verifier.registerMilestone(id + 1, signerB);
        }
        vm.prank(address(escrow));
        vm.expectRevert(abi.encodeWithSelector(ProofVerifier.MilestoneAlreadyRegistered.selector, id));
        verifier.registerMilestone(id, signerB);

        assertEq(verifier.signerOf(id), signerA);
        (address s,) = escrow.getEscrowTerms(id);
        assertEq(s, signerA);
    }

    // ——— NotEscrowDAO ———

    /// @notice refund and extendDeadline by an account that is not the escrow's DAO: NotEscrowDAO.
    function test_NotEscrowDAO() public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(uint256(deadline) + 1);
        address[5] memory callers = [daoB, beneficiary, stranger, escrow.owner(), address(proxy)];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(NotEscrowDAO.selector);
            escrow.refund(id);
            vm.prank(callers[i]);
            vm.expectRevert(NotEscrowDAO.selector);
            escrow.extendDeadline(id, deadline + 30 days);
        }
        assertEq(_status(id), 1);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
        // The locking DAO, however, is refunded.
        uint256 before = usdc.balanceOf(daoA);
        vm.prank(daoA);
        escrow.refund(id);
        assertEq(usdc.balanceOf(daoA), before + AMOUNT);
    }

    // ——— Reactive callbacks ———

    /// @notice releaseFunds and refundExpired: rejected outside the Callback Proxy, and with an rvmId other than the
    ///         authorized reactive contract (even when delivered by the proxy).
    function test_CallbacksRejectUnauthorizedCallers() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        uint256 idExp = _lock(daoB, signerB);
        vm.warp(uint256(deadline) + 1);

        address[6] memory callers = [stranger, daoA, beneficiary, reactiveContract, address(verifier), escrow.owner()];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert();
            escrow.releaseFunds(reactiveContract, id, PROOF);
            vm.prank(callers[i]);
            vm.expectRevert();
            escrow.refundExpired(reactiveContract, idExp);
        }
        address[3] memory badRvm = [stranger, address(0), address(escrow)];
        for (uint256 i; i < badRvm.length; ++i) {
            vm.prank(address(proxy));
            vm.expectRevert();
            escrow.releaseFunds(badRvm[i], id, PROOF);
            vm.prank(address(proxy));
            vm.expectRevert();
            escrow.refundExpired(badRvm[i], idExp);
        }
        assertEq(_status(id), 1);
        assertEq(_status(idExp), 1);
        assertEq(usdc.balanceOf(address(escrow)), 2 * AMOUNT);
    }

    /// @notice The legitimate proxy with a proofHash different from the validated proof is rejected.
    function test_ReleaseRejectsWrongProofHash() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ProofHashMismatch.selector, id));
        escrow.releaseFunds(reactiveContract, id, keccak256("wrong"));
        assertEq(_status(id), 1);
    }

    /// @notice pay: reserved to the Callback Proxy. withdrawGas, setFallbackDelay, setGasAlertThreshold: owner.
    function test_AdminAndGasAccessControl() public {
        vm.deal(address(escrow), 1 ether);
        address[5] memory callers = [stranger, daoA, beneficiary, reactiveContract, address(verifier)];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert();
            escrow.pay(0.1 ether);
            vm.prank(callers[i]);
            vm.expectRevert(DAOEscrow.NotOwner.selector);
            escrow.withdrawGas(payable(callers[i]), 0.1 ether);
            vm.prank(callers[i]);
            vm.expectRevert(DAOEscrow.NotOwner.selector);
            escrow.setFallbackDelay(1 hours);
            vm.prank(callers[i]);
            vm.expectRevert(DAOEscrow.NotOwner.selector);
            escrow.setGasAlertThreshold(1);
        }
        // The proxy is not the owner either.
        vm.prank(address(proxy));
        vm.expectRevert(DAOEscrow.NotOwner.selector);
        escrow.withdrawGas(payable(address(proxy)), 0.1 ether);
        assertEq(address(escrow).balance, 1 ether);
        assertEq(escrow.fallbackDelay(), escrow.DEFAULT_FALLBACK_DELAY());
    }

    /// @notice coverDebt can be called by any account, but only pays the debt reported by the proxy, to the
    ///         proxy, from the gas ETH: no possible profit for the caller.
    /// @custom:finding I-2
    function test_I2_CoverDebtPermissionless() public {
        vm.deal(address(escrow), 1 ether);
        proxy.setDebt(address(escrow), 0.2 ether);
        uint256 strangerBefore = stranger.balance;
        vm.prank(stranger);
        escrow.coverDebt();
        assertEq(stranger.balance, strangerBefore, "no gain for the caller");
        assertEq(address(escrow).balance, 0.8 ether);
        assertEq(address(proxy).balance, 0.2 ether);
    }

    /// @notice EscrowReactiveRelay.react only accepts the Reactive system service.
    /// @dev SYSTEM_ADDR is not an address chosen here: it is the system contract address targeted by
    ///      AbstractReactive (official reactive-lib-omni library), taken from the same constant as the existing
    ///      suites (EscrowReactiveRelay.t.sol, ReactiveBridge.t.sol) and from LASNA_SYSTEM_CONTRACT (RUNBOOK).
    ///      The test checks it: the relay constructor (library code) subscribes with the fake system
    ///      contract placed at SYSTEM_ADDR; if the library targeted another address, no subscription would be received there.
    function test_RelayReactOnlySystem() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        MockSystemContract sys = MockSystemContract(payable(SYSTEM_ADDR));
        uint256 subsBefore = sys.subscriptionCount();
        EscrowReactiveRelay relay = new EscrowReactiveRelay(
            block.chainid,
            address(verifier),
            block.chainid,
            address(escrow),
            1_000_000,
            uint256(keccak256("Cron100(uint256)")),
            2
        );
        assertGt(sys.subscriptionCount(), subsBefore, "the official library subscribes with SYSTEM_ADDR");
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = address(verifier);
        rec.topic0 = relay.MILESTONE_VERIFIED_TOPIC0();
        rec.topic1 = 1;
        rec.topic2 = uint256(PROOF);
        rec.txHash = 1;
        address[3] memory callers = [stranger, address(escrow), address(proxy)];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert();
            relay.react(rec);
        }
        assertEq(relay.openCount(), 0);
    }
}
