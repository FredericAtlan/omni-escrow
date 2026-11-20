// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {DAOEscrow} from "../../src/DAOEscrow.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";

/// @title EscrowHandler — actor for the security-review invariants
/// @notice Drives lock, submitProof, recordVerification, releaseFunds (via the simulated Callback Proxy), refund,
///         refundExpired, claimFallback, extendDeadline and time jumps, with 2 DAOs, 2 beneficiaries and
///         2 signers. Keeps ghost accounting: released / refunded amounts, outcome events per
///         escrow, observed state transitions.
contract EscrowHandler is Test {
    uint8 internal constant LOCKED = 1;
    uint8 internal constant RELEASED = 2;
    uint8 internal constant REFUNDED = 3;
    uint8 internal constant VERIFIED = 4;

    bytes32 internal constant RELEASED_T0 = keccak256("FundsReleased(uint256,address,uint256,bytes32)");
    bytes32 internal constant REFUNDED_T0 = keccak256("FundsRefunded(uint256,address,uint256)");
    bytes32 internal constant FALLBACK_T0 = keccak256("FallbackClaimed(uint256,address,uint256,bytes32)");

    DAOEscrow public escrow;
    ProofVerifier public verifier;
    MockUSDC public usdc;
    address public proxy;
    address public rvm;

    address[2] public daos;
    address[2] public bens;
    address[2] public signers;
    uint256[2] internal signerPks;

    uint256[] public ids;

    // ——— ghost accounting ———
    uint256 public ghostLocked;
    uint256 public ghostReleased;
    uint256 public ghostRefunded;
    /// @dev Credit observed on the beneficiary / the DAO that differs from the escrow amount.
    uint256 public creditMismatches;
    /// @dev State transition outside LOCKED->VERIFIED->RELEASED, LOCKED->RELEASED (proof already validated, I-3),
    ///      LOCKED->REFUNDED (without a validated proof).
    uint256 public badTransitions;
    mapping(uint256 => uint8) public lastStatus;
    mapping(uint256 => uint256) public releasedEvents;
    mapping(uint256 => uint256) public refundedEvents;
    mapping(uint256 => uint256) public fallbackEvents;
    mapping(bytes32 => uint256) public calls;
    /// @dev Amounts actually credited per escrow (beneficiary / DAO), for per-escrow conservation.
    mapping(uint256 => uint256) public releasedAmount;
    mapping(uint256 => uint256) public refundedAmount;
    /// @dev M-1: proof accepted outside the window, or rejected inside the window (must stay at 0).
    uint256 public proofBoundViolations;
    uint256 public proofsAccepted;
    uint256 public proofsRejected;

    constructor(
        DAOEscrow escrow_,
        ProofVerifier verifier_,
        MockUSDC usdc_,
        address proxy_,
        address rvm_,
        address[2] memory daos_,
        address[2] memory bens_,
        address[2] memory signers_,
        uint256[2] memory signerPks_
    ) {
        escrow = escrow_;
        verifier = verifier_;
        usdc = usdc_;
        proxy = proxy_;
        rvm = rvm_;
        daos = daos_;
        bens = bens_;
        signers = signers_;
        signerPks = signerPks_;
    }

    function idsLength() external view returns (uint256) {
        return ids.length;
    }

    // ——— actions ———

    function lock(uint256 daoSeed, uint256 benSeed, uint256 signerSeed, uint256 amount, uint256 duration) external {
        address dao = daos[daoSeed % 2];
        uint256 bal = usdc.balanceOf(dao);
        uint256 minimum = escrow.minLockAmount(); // B13 (M7): no lock below the minimum
        if (bal < minimum) return;
        amount = bound(amount, minimum, bal < 50_000e6 ? bal : 50_000e6);
        duration = bound(duration, 1, 30 days);
        vm.prank(dao);
        uint256 id = escrow.lock(bens[benSeed % 2], amount, signers[signerSeed % 2], uint64(block.timestamp + duration));
        ids.push(id);
        ghostLocked += amount;
        lastStatus[id] = LOCKED;
        calls["lock"]++;
    }

    function submitProof(uint256 idSeed, bytes32 proofHash) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok || verifier.isVerified(id)) return;
        _submitBounded(id, proofHash);
        calls["submitProof"]++;
    }

    /// @dev Proof submitted in the immediate vicinity of the CURRENT deadline (deadline - 1 .. deadline + 1), never
    ///      backwards in time: explores the M-1 bound, extensions included.
    function submitProofAroundDeadline(uint256 idSeed, uint256 offset, bytes32 proofHash) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok || verifier.isVerified(id)) return;
        (, uint64 d) = escrow.getEscrowTerms(id);
        uint256 target = uint256(d) + bound(offset, 0, 2) - 1;
        if (target > block.timestamp) vm.warp(target);
        _submitBounded(id, proofHash);
        calls["submitProofAroundDeadline"]++;
    }

    /// @dev Submits a valid proof from the designated signer and checks the bound: accepted if and only if
    ///      block.timestamp <= current deadline, escrow LOCKED and proofHash non-zero (a zero proofHash is always
    ///      refused, audit 20/11 M5).
    function _submitBounded(uint256 id, bytes32 proofHash) internal {
        uint256 pk = verifier.signerOf(id) == signers[0] ? signerPks[0] : signerPks[1];
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, verifier.digest(id, proofHash));
        (, uint64 d) = escrow.getEscrowTerms(id);
        bool inWindow = block.timestamp <= d && escrow.escrowState(id) == LOCKED && proofHash != bytes32(0);
        try verifier.submitProof(id, proofHash, abi.encodePacked(r, s, v)) {
            if (!inWindow) proofBoundViolations++;
            proofsAccepted++;
        } catch {
            if (inWindow) proofBoundViolations++;
            proofsRejected++;
        }
    }

    function recordVerification(uint256 idSeed) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        _observe(id, address(escrow), abi.encodeCall(DAOEscrow.recordVerification, (id)), address(this));
        calls["recordVerification"]++;
    }

    function releaseViaProxy(uint256 idSeed) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        bytes32 h = verifier.proofHashOf(id);
        _observe(id, address(escrow), abi.encodeCall(DAOEscrow.releaseFunds, (rvm, id, h)), proxy);
        calls["releaseFunds"]++;
    }

    function refundExpiredViaProxy(uint256 idSeed) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        _observe(id, address(escrow), abi.encodeCall(DAOEscrow.refundExpired, (rvm, id)), proxy);
        calls["refundExpired"]++;
    }

    function refund(uint256 idSeed, bool asOtherDao) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        (address dao,,,) = escrow.getEscrow(id);
        address caller = asOtherDao ? (dao == daos[0] ? daos[1] : daos[0]) : dao;
        _observe(id, address(escrow), abi.encodeCall(DAOEscrow.refund, (id)), caller);
        calls["refund"]++;
    }

    function claimFallback(uint256 idSeed, bool asStranger) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        (, address ben,,) = escrow.getEscrow(id);
        address caller = asStranger ? (ben == bens[0] ? bens[1] : bens[0]) : ben;
        _observe(id, address(escrow), abi.encodeCall(DAOEscrow.claimFallback, (id)), caller);
        calls["claimFallback"]++;
    }

    function extendDeadline(uint256 idSeed, uint256 extra) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        (address dao,,,) = escrow.getEscrow(id);
        (, uint64 d) = escrow.getEscrowTerms(id);
        // Deadline already passed: the DAO can still extend (while LOCKED), which reopens the proof window.
        uint256 base = block.timestamp > d ? block.timestamp : d;
        uint64 nd = uint64(base + bound(extra, 1, 7 days));
        _observe(id, address(escrow), abi.encodeCall(DAOEscrow.extendDeadline, (id, nd)), dao);
        calls["extendDeadline"]++;
    }

    /// @notice v2: observed re-announcements that changed a state or a balance (must stay 0).
    uint256 public resyncEffects;

    /// @dev v2: re-announcement by a party (DAO, beneficiary, signer) or by a third party (must fail).
    function resyncTerms(uint256 idSeed, uint256 who) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        (address dao, address ben,, uint8 before) = escrow.getEscrow(id);
        (address sig,) = escrow.getEscrowTerms(id);
        address[4] memory callers = [dao, ben, sig, address(0xBAD)];
        address caller = callers[who % 4];
        uint256 held = usdc.balanceOf(address(escrow));
        vm.prank(caller);
        (bool success,) = address(escrow).call(abi.encodeCall(DAOEscrow.resyncTerms, (id)));
        if (success && caller == address(0xBAD)) resyncEffects++;
        if (escrow.escrowState(id) != before || usdc.balanceOf(address(escrow)) != held) resyncEffects++;
        calls["resyncTerms"]++;
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 0, 10 days));
        calls["warp"]++;
    }

    /// @dev Jump to the immediate vicinity of a deadline (deadline - 2 .. deadline + 2), never backwards.
    function warpAroundDeadline(uint256 idSeed, uint256 offset) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        (, uint64 d) = escrow.getEscrowTerms(id);
        uint256 target = uint256(d) + bound(offset, 0, 4) - 2;
        if (target > block.timestamp) vm.warp(target);
        calls["warpAroundDeadline"]++;
    }

    // ——— internal ———

    function _pick(uint256 seed) internal view returns (bool, uint256) {
        if (ids.length == 0) return (false, 0);
        return (true, ids[seed % ids.length]);
    }

    /// @dev Executes the call (revert tolerated), counts outcome events, checks the transition and the credits.
    function _observe(uint256 id, address target, bytes memory data, address caller) internal {
        (address dao, address ben, uint256 amount, uint8 before) = escrow.getEscrow(id);
        uint256 benBefore = usdc.balanceOf(ben);
        uint256 daoBefore = usdc.balanceOf(dao);
        bool provedBefore = verifier.isVerified(id);

        vm.recordLogs();
        vm.prank(caller);
        (bool success,) = target.call(data);
        if (!success) return;
        _countOutcomeEvents(id, vm.getRecordedLogs());

        uint8 afterStatus = escrow.escrowState(id);
        if (afterStatus != before) {
            if (!_allowedTransition(before, afterStatus, provedBefore)) badTransitions++;
            if (afterStatus == RELEASED) {
                ghostReleased += amount;
                releasedAmount[id] += usdc.balanceOf(ben) - benBefore;
                if (usdc.balanceOf(ben) - benBefore != amount) creditMismatches++;
            } else if (afterStatus == REFUNDED) {
                ghostRefunded += amount;
                refundedAmount[id] += usdc.balanceOf(dao) - daoBefore;
                if (usdc.balanceOf(dao) - daoBefore != amount) creditMismatches++;
            }
        }
        lastStatus[id] = afterStatus;
    }

    /// @dev Counts FundsReleased / FundsRefunded / FallbackClaimed emitted by the escrow for this id.
    function _countOutcomeEvents(uint256 id, Vm.Log[] memory logs) internal {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(escrow) || logs[i].topics.length < 2) continue;
            if (uint256(logs[i].topics[1]) != id) continue;
            bytes32 t0 = logs[i].topics[0];
            if (t0 == RELEASED_T0) releasedEvents[id]++;
            else if (t0 == REFUNDED_T0) refundedEvents[id]++;
            else if (t0 == FALLBACK_T0) fallbackEvents[id]++;
        }
    }

    /// @dev Direct LOCKED->RELEASED (without recordVerification) is observed and documented (I-3): it is only
    ///      allowed if the verifier had already validated the proof; LOCKED->REFUNDED only without a proof.
    function _allowedTransition(uint8 before, uint8 afterStatus, bool provedBefore) internal pure returns (bool) {
        return (before == LOCKED && provedBefore && (afterStatus == VERIFIED || afterStatus == RELEASED))
            || (before == LOCKED && !provedBefore && afterStatus == REFUNDED)
            || (before == VERIFIED && afterStatus == RELEASED);
    }
}
