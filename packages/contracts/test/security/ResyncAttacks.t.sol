// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {DAOEscrow} from "../../src/DAOEscrow.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {EscrowReactiveRelay} from "../../src/reactive/EscrowReactiveRelay.sol";
import {OmniEscrowReactive} from "../../src/reactive/OmniEscrowReactive.sol";
import {MockSystemContract} from "../mocks/MockSystemContract.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";
import {MockCallbackProxy} from "../mocks/MockCallbackProxy.sol";

/// @title Resync review (v2 "re-announcement") — shared harness
/// @notice Full local stack: DAOEscrow + ProofVerifier + EscrowReactiveRelay, simulated Reactive system contract
///         (MockSystemContract placed via vm.etch at the address used by the library, as in RelayCron.t.sol) and simulated
///         Callback Proxy (MockCallbackProxy). Escrow and verifier events are forwarded to the relay as
///         LogRecords from the official library (reactive-lib-omni), topics read via `.selector` on the shipped contracts.
///         Callback requests recorded by the system contract are delivered by the simulated proxy, with the
///         rvmId replaced by the relay's address (role of the network). No network, no real key.
abstract contract ResyncHarness is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    /// @dev Same computation as RelayCron.t.sol; checked against relay.CRON100_TOPIC0() in the tests.
    uint256 internal constant CRON100 = uint256(keccak256("Cron100(uint256)"));
    uint64 internal constant CB_GAS = 1_000_000;
    uint16 internal constant MAX_PER_TICK = 5;
    uint256 internal constant MAX_DELIVERIES = 64;

    uint8 internal constant LOCKED = 1;
    uint8 internal constant RELEASED = 2;
    uint8 internal constant REFUNDED = 3;
    uint8 internal constant VERIFIED = 4;

    MockSystemContract internal sys;
    MockUSDC internal usdc;
    MockCallbackProxy internal proxy;
    EscrowReactiveRelay internal relay;
    ProofVerifier internal verifier;
    DAOEscrow internal escrow;
    address internal signer;
    uint256 internal signerPk;

    uint256 internal logNonce;
    uint256 internal delivered;
    /// @dev EscrowResynced reactions forwarded to the relay (each one is a billed reaction on Lasna) and local gas.
    uint256 internal resyncReactions;
    uint256 internal resyncReactGas;
    /// @dev Last authentic EscrowResynced LogRecord forwarded (used for replays and forged logs).
    IReactive.LogRecord internal lastResyncRec;
    mapping(uint256 => uint256) internal releasedEvents;
    mapping(uint256 => uint256) internal refundedEvents;
    mapping(uint256 => uint256) internal fallbackEvents;

    function _deployStack() internal {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        sys = MockSystemContract(payable(SYSTEM_ADDR));
        usdc = new MockUSDC();
        proxy = new MockCallbackProxy();
        uint64 n = vm.getNonce(address(this));
        address predVerifier = vm.computeCreateAddress(address(this), uint256(n) + 1);
        address predEscrow = vm.computeCreateAddress(address(this), uint256(n) + 2);
        relay = new EscrowReactiveRelay(block.chainid, predVerifier, block.chainid, predEscrow, CB_GAS, CRON100, MAX_PER_TICK);
        verifier = new ProofVerifier(predEscrow);
        escrow = new DAOEscrow(address(verifier), address(usdc), address(proxy), address(relay));
        escrow.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol
        require(address(escrow) == predEscrow && address(verifier) == predVerifier, "address prediction");
        (signer, signerPk) = makeAddrAndKey("resync-signer");
    }

    function _fund(address who, uint256 amount) internal {
        usdc.mint(who, amount);
        vm.prank(who);
        usdc.approve(address(escrow), type(uint256).max);
    }

    // ——— forwarding events to the relay ———

    function _tracked(bytes32 t0) internal pure returns (bool) {
        return t0 == DAOEscrow.EscrowTermsSet.selector || t0 == DAOEscrow.DeadlineExtended.selector
            || t0 == DAOEscrow.EscrowVerified.selector || t0 == DAOEscrow.FundsReleased.selector
            || t0 == DAOEscrow.FundsRefunded.selector || t0 == DAOEscrow.CallbackSkipped.selector
            || t0 == DAOEscrow.EscrowResynced.selector;
    }

    function _rec(Vm.Log memory l) internal returns (IReactive.LogRecord memory rec) {
        rec.chainId = block.chainid;
        rec.contractAddress = l.emitter;
        rec.topic0 = uint256(l.topics[0]);
        rec.topic1 = l.topics.length > 1 ? uint256(l.topics[1]) : 0;
        rec.topic2 = l.topics.length > 2 ? uint256(l.topics[2]) : 0;
        rec.topic3 = l.topics.length > 3 ? uint256(l.topics[3]) : 0;
        rec.data = l.data;
        rec.txHash = _freshTx();
        rec.logIndex = 0;
    }

    function _freshTx() internal returns (uint256) {
        return uint256(keccak256(abi.encode("resync-tx", ++logNonce)));
    }

    function _react(IReactive.LogRecord memory rec) internal {
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
    }

    function _forward(Vm.Log[] memory logs) internal {
        _forwardExcept(logs, bytes32(0));
    }

    /// @dev Forwards the tracked events, except topic `dropped` (event "missed" by an out-of-funds relay).
    ///      Outcomes (FundsReleased / FundsRefunded / FallbackClaimed) are counted even when missed.
    function _forwardExcept(Vm.Log[] memory logs, bytes32 dropped) internal {
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory l = logs[i];
            if (l.topics.length == 0) continue;
            bytes32 t0 = l.topics[0];
            if (l.emitter == address(escrow)) {
                if (l.topics.length > 1) _countOutcome(t0, uint256(l.topics[1]));
                if (!_tracked(t0) || t0 == dropped) continue;
            } else if (l.emitter == address(verifier)) {
                if (t0 != ProofVerifier.MilestoneVerified.selector || t0 == dropped) continue;
            } else {
                continue;
            }
            IReactive.LogRecord memory rec = _rec(l);
            if (t0 == DAOEscrow.EscrowResynced.selector) {
                lastResyncRec = rec;
                uint256 g = gasleft();
                _react(rec);
                resyncReactGas += g - gasleft();
                resyncReactions++;
            } else {
                _react(rec);
            }
        }
    }

    function _countOutcome(bytes32 t0, uint256 id) internal {
        if (t0 == DAOEscrow.FundsReleased.selector) releasedEvents[id]++;
        else if (t0 == DAOEscrow.FundsRefunded.selector) refundedEvents[id]++;
        else if (t0 == DAOEscrow.FallbackClaimed.selector) fallbackEvents[id]++;
    }

    function _tick() internal {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = relay.CRON_EMITTER();
        rec.topic0 = relay.cronTopic();
        rec.data = abi.encode(block.number);
        rec.txHash = _freshTx();
        _react(rec);
    }

    /// @dev Delivers, through the simulated Callback Proxy, all callback requests not yet delivered (rvmId replaced
    ///      by the relay's address); a failing callback is tolerated (it would be billed on the real network).
    function _deliverPending() internal {
        uint256 guard;
        while (delivered < sys.callbackCount() && guard < MAX_DELIVERIES) {
            (,,, bytes memory payload) = sys.callbackAt(delivered);
            delivered++;
            guard++;
            bytes memory fixedPayload = this.withRvm(payload, address(relay));
            vm.recordLogs();
            try proxy.deliver(address(escrow), fixedPayload) {} catch {}
            _forward(vm.getRecordedLogs());
        }
    }

    function withRvm(bytes calldata p, address rvm) external pure returns (bytes memory) {
        bytes memory head = p[:4];
        bytes memory tail = p[36:];
        return abi.encodePacked(head, abi.encode(rvm), tail);
    }

    function idOf(bytes calldata p) external pure returns (uint256 id) {
        (, id) = abi.decode(p[4:], (address, uint256));
    }

    function releaseArgs(bytes calldata p) external pure returns (uint256 id, bytes32 proofHash) {
        (, id, proofHash) = abi.decode(p[4:], (address, uint256, bytes32));
    }

    /// @dev Number of `sel` callback requests emitted by the relay for escrow `id`.
    function _requests(bytes4 sel, uint256 id) internal view returns (uint256 c) {
        uint256 n = sys.callbackCount();
        for (uint256 i; i < n; ++i) {
            (,,, bytes memory payload) = sys.callbackAt(i);
            if (bytes4(payload) != sel) continue;
            if (this.idOf(payload) == id) c++;
        }
    }

    // ——— actions ———

    function _exec(address caller, address target, bytes memory data) internal returns (bool ok, bytes memory ret) {
        vm.recordLogs();
        vm.prank(caller);
        (ok, ret) = target.call(data);
        _forward(vm.getRecordedLogs());
    }

    function _lockAs(address dao_, address ben_, uint256 amount, uint64 deadline_, bool forwardTerms)
        internal
        returns (uint256 id)
    {
        vm.recordLogs();
        vm.prank(dao_);
        id = escrow.lock(ben_, amount, signer, deadline_);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (forwardTerms) _forward(logs);
        else _forwardExcept(logs, DAOEscrow.EscrowTermsSet.selector);
    }

    function _sign(uint256 id, bytes32 h) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, verifier.digest(id, h));
        return abi.encodePacked(r, s, v);
    }

    /// @dev Valid proof from the designated signer; MilestoneVerified is forwarded (the relay requests the release).
    function _prove(uint256 id, bytes32 h) internal returns (bool ok) {
        (ok,) = _exec(signer, address(verifier), abi.encodeCall(ProofVerifier.submitProof, (id, h, _sign(id, h))));
    }

    function _resync(address caller, uint256 id) internal {
        vm.recordLogs();
        vm.prank(caller);
        escrow.resyncTerms(id);
        _forward(vm.getRecordedLogs());
    }
}

/// @notice Third-party attack contract: calls resyncTerms; can also itself be the DAO of an escrow (multisig).
contract ResyncCaller {
    DAOEscrow internal immutable escrow;

    constructor(DAOEscrow escrow_) {
        escrow = escrow_;
    }

    function lockAsDao(MockUSDC token, address beneficiary, uint256 amount, address signer, uint64 deadline)
        external
        returns (uint256)
    {
        token.approve(address(escrow), amount);
        return escrow.lock(beneficiary, amount, signer, deadline);
    }

    function resync(uint256 id) external {
        escrow.resyncTerms(id);
    }

    function resyncTwice(uint256 id) external {
        escrow.resyncTerms(id);
        escrow.resyncTerms(id);
    }
}

/// @title Resync review — attacks on the re-announcement (resyncTerms / EscrowResynced / _onResynced / DeadlineExtended)
/// @notice test_Defense_*: the defense is proven. test_Finding_*: the test PASSES by observing the current
///         vulnerable behavior; the assertion of the fixed behavior is left as a comment (see
///         docs/security/RESYNC-REVIEW.md). No contract is fixed in this review.
contract ResyncAttacksTest is ResyncHarness {
    uint256 internal constant AMOUNT = 1_000e6;

    address internal dao;
    address internal dao2;
    address internal beneficiary;
    address internal stranger;
    uint64 internal cd;

    function setUp() public {
        _deployStack();
        dao = makeAddr("resync-dao");
        dao2 = makeAddr("resync-dao2");
        beneficiary = makeAddr("resync-beneficiary");
        stranger = makeAddr("resync-stranger");
        _fund(dao, 1_000 * AMOUNT);
        _fund(dao2, 1_000 * AMOUNT);
        cd = escrow.RESYNC_COOLDOWN();
    }

    function _parties() internal view returns (address[3] memory p) {
        p = [dao, beneficiary, signer];
    }

    // ═════════════════════════════ base ═════════════════════════════

    /// @notice The topics tracked by the relay are those of the shipped events (no diverging copied signature),
    ///         and the cooldown equals the specified value (10 minutes).
    function test_Defense_TopicsAlignedWithDeliveredEvents() public view {
        assertEq(relay.ESCROW_RESYNCED_TOPIC0(), uint256(DAOEscrow.EscrowResynced.selector));
        assertEq(relay.TERMS_SET_TOPIC0(), uint256(DAOEscrow.EscrowTermsSet.selector));
        assertEq(relay.DEADLINE_EXTENDED_TOPIC0(), uint256(DAOEscrow.DeadlineExtended.selector));
        assertEq(relay.ESCROW_VERIFIED_TOPIC0(), uint256(DAOEscrow.EscrowVerified.selector));
        assertEq(relay.FUNDS_RELEASED_TOPIC0(), uint256(DAOEscrow.FundsReleased.selector));
        assertEq(relay.FUNDS_REFUNDED_TOPIC0(), uint256(DAOEscrow.FundsRefunded.selector));
        assertEq(relay.CALLBACK_SKIPPED_TOPIC0(), uint256(DAOEscrow.CallbackSkipped.selector));
        assertEq(relay.MILESTONE_VERIFIED_TOPIC0(), uint256(ProofVerifier.MilestoneVerified.selector));
        assertEq(relay.cronTopic(), relay.CRON100_TOPIC0());
        assertEq(escrow.RESYNC_COOLDOWN(), 10 minutes);
    }

    // ═════════════════════════════ Batch 1 — draining the reactive gas ═════════════════════════════

    /// @notice Repeated re-announcements of the same escrow by its three parties, one attempt per minute per party
    ///         for 6 h: the cooldown spaces out the re-announcements (one per RESYNC_COOLDOWN) and MAX_RESYNCS caps them over
    ///         the escrow's lifetime (F1/F2 fix); no callback request (LOCKED escrow not expired); the escrow's gas and debt
    ///         (gasStatus) unchanged.
    function test_Defense_GasDrain_RepeatedResyncSameEscrow() public {
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 30 days), true);
        (uint256 bal0, uint256 debt0,) = escrow.gasStatus();
        uint256 cb0 = sys.callbackCount();
        address[3] memory parties = _parties();
        uint256 start = block.timestamp;
        uint256 horizon = 6 hours;
        uint256 accepted;
        uint256 refused;
        for (uint256 t; t < horizon; t += 60) {
            vm.warp(start + t);
            for (uint256 p; p < 3; ++p) {
                vm.recordLogs();
                vm.prank(parties[p]);
                try escrow.resyncTerms(id) {
                    accepted++;
                } catch (bytes memory err) {
                    bytes4 sel = bytes4(err);
                    assertTrue(
                        sel == DAOEscrow.ResyncCooldown.selector || sel == DAOEscrow.ResyncLimit.selector,
                        "only the cooldown and the cap reject a party"
                    );
                    refused++;
                }
                _forward(vm.getRecordedLogs());
            }
        }
        assertEq(accepted, escrow.MAX_RESYNCS(), "cap on re-announcements over the escrow's lifetime (F1/F2)");
        assertEq(escrow.resyncCount(id), escrow.MAX_RESYNCS());
        assertEq(refused, (horizon / 60) * 3 - accepted);
        assertEq(resyncReactions, accepted, "one reaction per accepted re-announcement");
        assertEq(sys.callbackCount(), cb0, "no callback requested for a non-expired LOCKED escrow");
        (uint256 bal1, uint256 debt1,) = escrow.gasStatus();
        assertEq(bal1, bal0, "escrow gas intact");
        assertEq(debt1, debt0, "no debt created");
        emit log_named_uint("local react() gas for the re-announcements (6 h)", resyncReactGas);
    }

    /// @notice The cooldown is shared by the parties: after the DAO, neither the beneficiary nor the signer can retry
    ///         before nextAt; at nextAt the beneficiary goes through, then the DAO is rejected until the following nextAt.
    function test_Defense_GasDrain_PartiesShareCooldown() public {
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 30 days), true);
        uint64 t0 = uint64(block.timestamp);
        _resync(dao, id);
        vm.warp(t0 + cd - 1);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncCooldown.selector, t0 + cd));
        vm.prank(beneficiary);
        escrow.resyncTerms(id);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncCooldown.selector, t0 + cd));
        vm.prank(signer);
        escrow.resyncTerms(id);
        vm.warp(t0 + cd);
        _resync(beneficiary, id);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncCooldown.selector, t0 + 2 * cd));
        vm.prank(dao);
        escrow.resyncTerms(id);
        assertEq(resyncReactions, 2);
    }

    /// @notice A third party (EOA, other DAO, contract) cannot make anyone pay for a reaction: NotEscrowParty, zero reactions.
    function test_Defense_GasDrain_ThirdPartiesRejected() public {
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 30 days), true);
        ResyncCaller c = new ResyncCaller(escrow);
        address[2] memory eoas = [stranger, dao2];
        for (uint256 k; k < 20; ++k) {
            vm.warp(block.timestamp + cd);
            for (uint256 i; i < 2; ++i) {
                vm.expectRevert(DAOEscrow.NotEscrowParty.selector);
                vm.prank(eoas[i]);
                escrow.resyncTerms(id);
            }
            vm.expectRevert(DAOEscrow.NotEscrowParty.selector);
            c.resync(id);
        }
        assertEq(resyncReactions, 0);
        assertEq(escrow.lastResyncAt(id), 0);
    }

    /// @notice F1 fix — an account that opens N escrows of 1 unit (as DAO and beneficiary, with a second address it
    ///         controls as signer, since the signer cannot be the DAO itself) now only
    ///         makes the relay pay for MAX_RESYNCS re-announcements per escrow over its whole lifetime: the cost for the relay
    ///         is bounded per open escrow (like the registration itself), and no longer proportional to time.
    function test_Defense_GasDrain_SybilEscrowsBounded() public {
        address sybil = makeAddr("resync-sybil");
        address sybilSigner = makeAddr("resync-sybil-signer");
        uint256 unit = escrow.MIN_LOCK_AMOUNT_FLOOR(); // B13 (M7): the smallest escrow lock() still accepts
        _fund(sybil, 100 * unit);
        uint256 n = 20;
        uint256 periods = 6;
        uint256[] memory ids = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            vm.recordLogs();
            vm.prank(sybil);
            ids[i] = escrow.lock(sybil, unit, sybilSigner, uint64(block.timestamp + 365 days));
            _forward(vm.getRecordedLogs());
        }
        (uint256 bal0, uint256 debt0,) = escrow.gasStatus();
        uint256 limit = escrow.MAX_RESYNCS();
        for (uint256 k; k < periods; ++k) {
            for (uint256 i; i < n; ++i) {
                if (k < limit) {
                    _resync(sybil, ids[i]);
                } else {
                    vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncLimit.selector, ids[i]));
                    vm.prank(sybil);
                    escrow.resyncTerms(ids[i]);
                }
            }
            vm.warp(block.timestamp + cd);
        }
        assertEq(resyncReactions, n * limit, "at most MAX_RESYNCS reactions per escrow, regardless of time");
        (uint256 bal1, uint256 debt1,) = escrow.gasStatus();
        assertEq(bal1, bal0);
        assertEq(debt1, debt0, "no cost for the escrow");
        emit log_named_uint("reactions billed to the relay (20 escrows x 1 h)", resyncReactions);
    }

    /// @notice F2 fix — a re-announcement of a VERIFIED escrow always re-arms its release requests (that is its
    ///         purpose when callbacks were missed), but MAX_RESYNCS bounds the total: at most
    ///         MAX_ATTEMPTS × (1 + MAX_RESYNCS) requests over the escrow's lifetime, then the fallback claim.
    function test_Defense_GasDrain_VerifiedResyncRearmBounded() public {
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 7 days), true);
        proxy.setDebt(address(escrow), 1 ether); // indebted escrow: the network no longer delivers callbacks to it
        bytes32 h = keccak256("f2-proof");
        assertTrue(_prove(id, h));
        _exec(stranger, address(escrow), abi.encodeCall(DAOEscrow.recordVerification, (id)));
        uint256 retry = relay.RETRY_BLOCKS();
        for (uint256 r; r < 4; ++r) {
            vm.roll(block.number + retry);
            _tick();
        }
        uint8 maxAttempts = relay.MAX_ATTEMPTS();
        uint8 limit = escrow.MAX_RESYNCS();
        assertEq(_requests(DAOEscrow.releaseFunds.selector, id), maxAttempts, "v1 bound: MAX_ATTEMPTS requests");
        for (uint256 j; j < uint256(limit) + 2; ++j) {
            vm.warp(block.timestamp + cd);
            if (j < limit) {
                _resync(beneficiary, id);
            } else {
                vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncLimit.selector, id));
                vm.prank(beneficiary);
                escrow.resyncTerms(id);
            }
            for (uint256 r; r < 4; ++r) {
                vm.roll(block.number + retry);
                _tick();
            }
        }
        assertEq(
            _requests(DAOEscrow.releaseFunds.selector, id),
            uint256(maxAttempts) * (uint256(limit) + 1),
            "total bounded: MAX_ATTEMPTS x (1 + MAX_RESYNCS)"
        );
        (, uint256 debt,) = escrow.gasStatus();
        assertEq(debt, 1 ether, "the re-announcement neither settles nor worsens the escrow's debt");
        assertEq(escrow.escrowState(id), VERIFIED);

        // The beneficiary is not stuck: fallback claim.
        vm.warp(block.timestamp + escrow.fallbackDelay());
        _exec(beneficiary, address(escrow), abi.encodeCall(DAOEscrow.claimFallback, (id)));
        assertEq(escrow.escrowState(id), RELEASED);
    }

    // ═════════════════════════════ Batch 1 — cooldown at the exact boundary ═════════════════════════════

    /// @notice nextAt - 1: ResyncCooldown(nextAt) (selector and argument); exactly nextAt: accepted
    ///         ("ResyncCooldown(uint64) gives the next possible time"); the following boundary is nextAt + cooldown.
    function test_Defense_CooldownExactBoundary() public {
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 30 days), true);
        assertEq(escrow.lastResyncAt(id), 0, "never re-announced");
        uint64 t0 = uint64(block.timestamp);
        _resync(dao, id);
        assertEq(escrow.lastResyncAt(id), t0);
        uint64 nextAt = t0 + cd;
        vm.warp(nextAt - 1);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncCooldown.selector, nextAt));
        vm.prank(beneficiary);
        escrow.resyncTerms(id);
        vm.warp(nextAt);
        _resync(beneficiary, id);
        assertEq(escrow.lastResyncAt(id), nextAt);
        uint64 next2 = nextAt + cd;
        vm.warp(next2 - 1);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncCooldown.selector, next2));
        vm.prank(signer);
        escrow.resyncTerms(id);
        assertEq(resyncReactions, 2);
    }

    /// @notice Offsets around the boundary (0 .. 3 cooldowns) and caller among the three parties: rejected if and
    ///         only if the offset is < RESYNC_COOLDOWN, with ResyncCooldown(t0 + cooldown).
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_CooldownBoundary(uint256 delta, uint8 who) public {
        delta = bound(delta, 0, 3 * uint256(cd));
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 30 days), true);
        uint64 t0 = uint64(block.timestamp);
        _resync(dao, id);
        vm.warp(uint256(t0) + delta);
        address caller = _parties()[who % 3];
        if (delta < cd) {
            vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncCooldown.selector, t0 + cd));
            vm.prank(caller);
            escrow.resyncTerms(id);
            assertEq(escrow.lastResyncAt(id), t0);
            assertEq(resyncReactions, 1);
        } else {
            _resync(caller, id);
            assertEq(escrow.lastResyncAt(id), uint64(uint256(t0) + delta));
            assertEq(resyncReactions, 2);
        }
    }

    // ═════════════════════════════ Batch 1 — illegitimate caller ═════════════════════════════

    /// @notice The escrow itself, the relay, the verifier, the proxy and the system address are not parties:
    ///         NotEscrowParty. Unknown escrow: UnknownEscrow.
    function test_Defense_IllegitimateCaller_EscrowItselfAndInfra() public {
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 30 days), true);
        address[5] memory callers = [address(escrow), address(relay), address(verifier), address(proxy), SYSTEM_ADDR];
        for (uint256 i; i < callers.length; ++i) {
            vm.expectRevert(DAOEscrow.NotEscrowParty.selector);
            vm.prank(callers[i]);
            escrow.resyncTerms(id);
        }
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.UnknownEscrow.selector, id + 1));
        vm.prank(dao);
        escrow.resyncTerms(id + 1);
        assertEq(escrow.lastResyncAt(id), 0);
    }

    /// @notice Third-party contract and non-party account: NotEscrowParty.
    function test_Defense_IllegitimateCaller_ThirdPartyContractAndAccount() public {
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 30 days), true);
        ResyncCaller c = new ResyncCaller(escrow);
        vm.expectRevert(DAOEscrow.NotEscrowParty.selector);
        c.resync(id);
        vm.expectRevert(DAOEscrow.NotEscrowParty.selector);
        vm.prank(stranger);
        escrow.resyncTerms(id);
        assertEq(resyncReactions, 0);
    }

    /// @notice A contract that is legitimately the DAO (multisig) can re-announce, but not twice in the same transaction:
    ///         the second re-announcement reverts with ResyncCooldown and rolls back the whole transaction (no event).
    function test_Defense_ContractParty_BatchInSameTxBounded() public {
        ResyncCaller c = new ResyncCaller(escrow);
        usdc.mint(address(c), AMOUNT);
        uint256 id = c.lockAsDao(usdc, beneficiary, AMOUNT, signer, uint64(block.timestamp + 30 days));
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncCooldown.selector, uint64(block.timestamp) + cd));
        c.resyncTwice(id);
        assertEq(escrow.lastResyncAt(id), 0, "whole transaction rolled back");
        c.resync(id);
        assertEq(escrow.lastResyncAt(id), uint64(block.timestamp));
    }

    /// @notice F4 fix — lock rejects the escrow itself as beneficiary (InvalidBeneficiary): funds
    ///         "released" to the escrow would remain stuck there, and the escrow would nominally become a "party".
    function test_Defense_EscrowAsBeneficiary_Refused() public {
        uint64 dl = uint64(block.timestamp + 30 days);
        uint256 before = escrow.escrowCount();
        vm.expectRevert(DAOEscrow.InvalidBeneficiary.selector);
        vm.prank(dao);
        escrow.lock(address(escrow), AMOUNT, signer, dl);
        assertEq(escrow.escrowCount(), before, "no escrow created");
    }

    // ═════════════════════════════ Batch 2 — reopening a closed escrow ═════════════════════════════

    /// @notice RELEASED: legitimate re-announcement rejected (EscrowNotOpen), replayed log ignored, forged log (emitter, chain,
    ///         verifier contract) rejected, authentic log redelivered out of order with no effect, CRON silent.
    function test_Defense_ReleasedNotReopened() public {
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 7 days), true);
        assertTrue(_prove(id, keccak256("release-proof")));
        _exec(stranger, address(escrow), abi.encodeCall(DAOEscrow.recordVerification, (id)));
        _resync(beneficiary, id); // captured while open (VERIFIED): used for the replay
        _deliverPending();
        assertEq(escrow.escrowState(id), RELEASED);
        assertEq(releasedEvents[id], 1);
        _assertTerminalCannotReopen(id);
    }

    /// @notice REFUNDED: same attacks after an automatic refund (CRON → refundExpired).
    function test_Defense_RefundedNotReopened() public {
        uint64 dl = uint64(block.timestamp + 1 hours);
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, dl, true);
        _resync(dao, id); // captured while open (LOCKED)
        vm.warp(uint256(dl) + 1);
        _tick();
        _deliverPending();
        assertEq(escrow.escrowState(id), REFUNDED);
        assertEq(refundedEvents[id], 1);
        _assertTerminalCannotReopen(id);
    }

    function _fingerprint(uint256 id) internal view returns (bytes32) {
        (bool ok, bytes memory entry) = address(relay).staticcall(abi.encodeCall(EscrowReactiveRelay.entryOf, (id)));
        require(ok, "entryOf");
        return keccak256(
            abi.encode(
                escrow.escrowState(id),
                usdc.balanceOf(address(escrow)),
                usdc.balanceOf(dao),
                usdc.balanceOf(beneficiary),
                relay.openCount(),
                relay.cursor(),
                sys.callbackCount(),
                keccak256(abi.encode(relay.cronActive(), entry))
            )
        );
    }

    function _assertTerminalCannotReopen(uint256 id) internal {
        bytes32 fp = _fingerprint(id);
        (,, bool terminal,,,) = relay.entryOf(id);
        assertTrue(terminal, "the relay saw the outcome");

        // 1. Legitimate re-announcement by each party, even after the cooldown: EscrowNotOpen.
        vm.warp(block.timestamp + cd);
        address[3] memory parties = _parties();
        for (uint256 p; p < 3; ++p) {
            vm.expectRevert(abi.encodeWithSelector(DAOEscrow.EscrowNotOpen.selector, id));
            vm.prank(parties[p]);
            escrow.resyncTerms(id);
        }

        // 2. Log replayed identically (same chainId, txHash, logIndex): ignored by deduplication.
        IReactive.LogRecord memory replay = lastResyncRec;
        assertEq(replay.topic1, id, "the captured log belongs to this escrow");
        bytes32 key = keccak256(abi.encode(replay.chainId, replay.txHash, replay.logIndex));
        vm.recordLogs();
        _react(replay);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool dup;
        for (uint256 i; i < logs.length; ++i) {
            if (
                logs[i].emitter == address(relay) && logs[i].topics[0] == EscrowReactiveRelay.DuplicateLogIgnored.selector
                    && logs[i].topics[1] == key
            ) dup = true;
        }
        assertTrue(dup, "DuplicateLogIgnored");

        // 3. Same authentic content, new transaction (out-of-order delivery): the terminal entry is not reopened.
        IReactive.LogRecord memory late = lastResyncRec;
        late.txHash = _freshTx();
        _react(late);

        // 4. Forged logs: unexpected emitter, unexpected chain, verifier contract with an escrow topic.
        address forger = makeAddr("resync-forger");
        IReactive.LogRecord memory forged = lastResyncRec;
        forged.txHash = _freshTx();
        forged.contractAddress = forger;
        forged.data = abi.encode(LOCKED, uint64(block.timestamp + 365 days), bytes32(0));
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(abi.encodeWithSelector(OmniEscrowReactive.ReactiveWrongContract.selector, forger));
        relay.react(forged);

        forged.contractAddress = address(escrow);
        forged.chainId = 999;
        forged.txHash = _freshTx();
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(abi.encodeWithSelector(OmniEscrowReactive.ReactiveWrongChain.selector, uint256(999)));
        relay.react(forged);

        forged.chainId = block.chainid;
        forged.contractAddress = address(verifier);
        forged.txHash = _freshTx();
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(
            abi.encodeWithSelector(
                OmniEscrowReactive.ReactiveWrongTopic.selector, uint256(DAOEscrow.EscrowResynced.selector)
            )
        );
        relay.react(forged);

        // 5. CRON after the re-issue delay: no request, nothing to deliver.
        vm.roll(block.number + relay.RETRY_BLOCKS());
        _tick();
        _deliverPending();

        assertEq(_fingerprint(id), fp, "state, balances and round-robin schedule unchanged");
        assertEq(releasedEvents[id] + refundedEvents[id], 1, "a single outcome");
    }

    /// @notice F3 fix — the relay missed the terminal event (FundsRefunded, relay out of funds): the CRON requests
    ///         refundExpired, the escrow answers CallbackSkipped with state REFUNDED, and the relay closes the entry
    ///         (EscrowClosed): empty registry, CRON unsubscribed, no additional funds moved.
    function test_Defense_MissedTerminalEvent_EntryClosedBySkip() public {
        uint64 dl = uint64(block.timestamp + 1 hours);
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, dl, true);
        vm.warp(uint256(dl) + 1);
        vm.recordLogs();
        vm.prank(dao);
        escrow.refund(id);
        _forwardExcept(vm.getRecordedLogs(), DAOEscrow.FundsRefunded.selector); // missed by the relay
        assertEq(escrow.escrowState(id), REFUNDED);
        assertEq(relay.openCount(), 1);

        vm.warp(block.timestamp + cd);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.EscrowNotOpen.selector, id));
        vm.prank(dao);
        escrow.resyncTerms(id);

        uint256 retry = relay.RETRY_BLOCKS();
        for (uint256 r; r < 6; ++r) {
            _tick();
            _deliverPending();
            vm.roll(block.number + retry);
        }
        assertEq(_requests(DAOEscrow.refundExpired.selector, id), 1, "a single request: the terminal skip closes the entry");
        assertEq(relay.openCount(), 0, "entry closed");
        assertFalse(relay.cronActive(), "CRON unsubscribed");
        assertEq(refundedEvents[id], 1, "no additional funds moved");
    }

    // ═════════════════════════════ Batch 2 — reversed order and diverging VERIFIED ═════════════════════════════

    /// @notice EscrowResynced received before EscrowTermsSet: a single registration, correct deadline; no callback before
    ///         the deadline; after the proof, a single release; no refund requested for the verified escrow.
    function test_Defense_ResyncBeforeTermsSet_ReleasePath() public {
        uint64 dl = uint64(block.timestamp + 1 days);
        vm.recordLogs();
        vm.prank(dao);
        uint256 id = escrow.lock(beneficiary, AMOUNT, signer, dl);
        Vm.Log[] memory lockLogs = vm.getRecordedLogs(); // held back: delivered after the re-announcement
        _resync(beneficiary, id);
        assertEq(relay.openCount(), 1);
        (uint64 d0,,,,,) = relay.entryOf(id);
        assertEq(d0, dl);
        _forward(lockLogs);
        assertEq(relay.openCount(), 1, "no double registration");
        assertEq(relay.openAt(0), id);
        (uint64 d1,,,,,) = relay.entryOf(id);
        assertEq(d1, dl);

        _tick();
        assertEq(sys.callbackCount(), 0, "no callback before the deadline or without a proof");

        assertTrue(_prove(id, keccak256("order-proof")));
        assertEq(_requests(DAOEscrow.releaseFunds.selector, id), 1);
        _deliverPending();
        assertEq(escrow.escrowState(id), RELEASED);
        vm.warp(uint256(dl) + 1);
        vm.roll(block.number + relay.RETRY_BLOCKS());
        _tick();
        assertEq(_requests(DAOEscrow.refundExpired.selector, id), 0);
        assertEq(releasedEvents[id] + refundedEvents[id], 1);
    }

    /// @notice Reversed order, without a proof: no refund at the exact deadline, a single one afterwards, to the DAO.
    function test_Defense_ResyncBeforeTermsSet_RefundOnlyAfterDeadline() public {
        uint64 dl = uint64(block.timestamp + 1 hours);
        vm.recordLogs();
        vm.prank(dao);
        uint256 id = escrow.lock(beneficiary, AMOUNT, signer, dl);
        Vm.Log[] memory lockLogs = vm.getRecordedLogs();
        _resync(dao, id);
        _forward(lockLogs);
        uint256 daoBefore = usdc.balanceOf(dao);
        vm.warp(dl);
        _tick();
        assertEq(_requests(DAOEscrow.refundExpired.selector, id), 0, "exact deadline: not expired yet");
        vm.warp(uint256(dl) + 1);
        vm.roll(block.number + 1);
        _tick();
        assertEq(_requests(DAOEscrow.refundExpired.selector, id), 1);
        _deliverPending();
        assertEq(escrow.escrowState(id), REFUNDED);
        assertEq(usdc.balanceOf(dao), daoBefore + AMOUNT, "refunded to the locking DAO");
        assertEq(refundedEvents[id], 1);
    }

    /// @notice Re-announcement of a VERIFIED escrow: the announced proofHash is the verifier's; a releaseFunds with another
    ///         hash reverts with ProofHashMismatch; a forged EscrowResynced (VERIFIED, other hash) from another emitter
    ///         is rejected; all the relay's requests carry the right hash; a single release.
    function test_Defense_VerifiedResyncWrongProofHash() public {
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 7 days), true);
        bytes32 h = keccak256("good-proof");
        bytes32 bad = keccak256("forged-proof");
        assertTrue(_prove(id, h));

        // Proof validated by the verifier but escrow still LOCKED: the re-announcement announces no hash.
        _resync(beneficiary, id);
        (uint8 st0,, bytes32 ph0) = abi.decode(lastResyncRec.data, (uint8, uint64, bytes32));
        assertEq(st0, LOCKED);
        assertEq(ph0, bytes32(0));

        _exec(stranger, address(escrow), abi.encodeCall(DAOEscrow.recordVerification, (id)));
        vm.warp(block.timestamp + cd);
        _resync(beneficiary, id);
        (uint8 st1,, bytes32 ph1) = abi.decode(lastResyncRec.data, (uint8, uint64, bytes32));
        assertEq(st1, VERIFIED);
        assertEq(ph1, verifier.proofHashOf(id), "announced hash = verifier hash");

        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ProofHashMismatch.selector, id));
        escrow.releaseFunds(address(relay), id, bad);

        address forger = makeAddr("resync-forger");
        IReactive.LogRecord memory forged = lastResyncRec;
        forged.txHash = _freshTx();
        forged.contractAddress = forger;
        forged.data = abi.encode(VERIFIED, uint64(block.timestamp + 7 days), bad);
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(abi.encodeWithSelector(OmniEscrowReactive.ReactiveWrongContract.selector, forger));
        relay.react(forged);

        assertGt(_assertReleaseRequestsCarry(id, h), 0);
        uint256 benBefore = usdc.balanceOf(beneficiary);
        _deliverPending();
        assertEq(escrow.escrowState(id), RELEASED);
        assertEq(usdc.balanceOf(beneficiary), benBefore + AMOUNT);
        assertEq(releasedEvents[id], 1, "a single release despite several requests");
    }

    /// @dev Every releaseFunds request from the relay targets `id` with the valid hash `h`; returns their number.
    function _assertReleaseRequestsCarry(uint256 id, bytes32 h) internal view returns (uint256 releases) {
        uint256 n = sys.callbackCount();
        for (uint256 i; i < n; ++i) {
            (,,, bytes memory payload) = sys.callbackAt(i);
            if (bytes4(payload) != DAOEscrow.releaseFunds.selector) continue;
            (uint256 rid, bytes32 rh) = this.releaseArgs(payload);
            assertEq(rid, id);
            assertEq(rh, h, "every relay request carries the valid hash");
            releases++;
        }
    }

    // ═════════════════════════════ Batch 2 — round-robin cursor ═════════════════════════════

    /// @notice 13 escrows (CRON batch = 5), of which 3 re-registered by DeadlineExtended and 3 by re-announcement after a
    ///         missed EscrowTermsSet, 2 closed along the way (swap with the last one). A full rotation without
    ///         delivery requests exactly one refund per expired escrow; additional ticks request
    ///         none again; after all are closed, a tick with the cursor beyond the registry does not panic.
    ///         Second phase: closures in the middle of the rotation, no escrow skipped, none processed twice.
    function test_Defense_CursorAfterReinscription() public {
        uint64 dl = uint64(block.timestamp + 1 hours);
        uint256[] memory ids = _lockBatch(13, dl, 4);
        assertEq(relay.openCount(), 13, "all registered or re-registered");

        assertTrue(_prove(ids[0], keccak256("proof-a")));
        assertTrue(_prove(ids[6], keccak256("proof-b")));
        _deliverPending();
        assertEq(relay.openCount(), 11);

        vm.warp(uint256(dl) + 1 hours);
        uint256 len = relay.openCount();
        uint256 ticks = (len + MAX_PER_TICK - 1) / MAX_PER_TICK;
        for (uint256 t; t < ticks; ++t) _tick();
        _assertEachRequestedOnce(ids, 0, 6);
        _tick();
        _tick();
        _assertEachRequestedOnce(ids, 0, 6);

        _deliverPending();
        assertEq(relay.openCount(), 0);
        for (uint256 i; i < ids.length; ++i) {
            assertEq(releasedEvents[ids[i]] + refundedEvents[ids[i]], 1, "one outcome per escrow");
        }
        emit log_named_uint("cursor after emptying the registry", relay.cursor());
        _tick(); // empty registry, cursor possibly beyond it: no panic

        _cursorPhaseMidRotation();
    }

    function _cursorPhaseMidRotation() internal {
        uint64 dl2 = uint64(block.timestamp + 1 hours);
        uint256[] memory ids2 = _lockBatch(12, dl2, 3);
        assertEq(relay.openCount(), 12);
        vm.warp(uint256(dl2) + 1 hours);
        uint256 rounds;
        while (relay.openCount() > 0 && rounds < 12) {
            _tick();
            _deliverPending(); // closures in the middle of the rotation: the registry shrinks under the cursor
            rounds++;
        }
        assertEq(relay.openCount(), 0, "no escrow skipped");
        _assertEachRequestedOnce(ids2, type(uint256).max, type(uint256).max);
        for (uint256 i; i < ids2.length; ++i) {
            assertEq(escrow.escrowState(ids2[i]), REFUNDED);
            assertEq(refundedEvents[ids2[i]], 1);
        }
    }

    /// @dev Locks `n` escrows; those with index i % modulo == 1 miss EscrowTermsSet then are re-registered by
    ///      DeadlineExtended, those with index i % modulo == modulo - 1 (if ≠ 1) miss it then are re-announced.
    function _lockBatch(uint256 n, uint64 dl, uint256 modulo) internal returns (uint256[] memory ids) {
        ids = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            address d = i % 2 == 0 ? dao : dao2;
            uint256 m = i % modulo;
            bool viaExtend = m == 1;
            bool viaResync = m == modulo - 1 && m != 1;
            ids[i] = _lockAs(d, beneficiary, AMOUNT, dl, !(viaExtend || viaResync));
            if (viaExtend) {
                (bool ok,) = _exec(d, address(escrow), abi.encodeCall(DAOEscrow.extendDeadline, (ids[i], dl + 30 minutes)));
                assertTrue(ok);
            } else if (viaResync) {
                _resync(d, ids[i]);
            }
        }
    }

    function _assertEachRequestedOnce(uint256[] memory ids, uint256 skipA, uint256 skipB) internal view {
        for (uint256 i; i < ids.length; ++i) {
            if (i == skipA || i == skipB) continue;
            assertEq(_requests(DAOEscrow.refundExpired.selector, ids[i]), 1, "exactly one request per expired escrow");
        }
    }

    // ═════════════════════════════ Batch 3 — races and double release ═════════════════════════════

    /// @notice Release by the relay, then a second release: claimFallback reverts with NotVerified, a second
    ///         releaseFunds callback is skipped (CallbackSkipped, idempotence) without a transfer, refund
    ///         reverts. Then the reverse order: fallback claim first, callback skipped afterwards.
    function test_Defense_DoubleRelease() public {
        escrow.setFallbackDelay(escrow.MIN_FALLBACK_DELAY());
        uint64 dl = uint64(block.timestamp + 1 days);
        uint256 a = _lockAs(dao, beneficiary, AMOUNT, dl, true);
        bytes32 h = keccak256("double-a");
        assertTrue(_prove(a, h));
        _deliverPending();
        assertEq(escrow.escrowState(a), RELEASED);
        uint256 benAfter = usdc.balanceOf(beneficiary);

        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.NotVerified.selector, a));
        vm.prank(beneficiary);
        escrow.claimFallback(a);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(a, DAOEscrow.releaseFunds.selector, RELEASED);
        vm.prank(address(proxy));
        escrow.releaseFunds(address(relay), a, h);
        vm.warp(uint256(dl) + 1);
        vm.prank(dao);
        vm.expectRevert();
        escrow.refund(a);
        assertEq(usdc.balanceOf(beneficiary), benAfter, "no second transfer");

        // Reverse order: fallback claim then late callback.
        uint256 b = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 1 days), true);
        bytes32 hb = keccak256("double-b");
        vm.recordLogs();
        verifier.submitProof(b, hb, _sign(b, hb));
        _forwardExcept(vm.getRecordedLogs(), ProofVerifier.MilestoneVerified.selector); // delayed callback
        _exec(stranger, address(escrow), abi.encodeCall(DAOEscrow.recordVerification, (b)));
        assertEq(_requests(DAOEscrow.releaseFunds.selector, b), 1, "release request pending (not delivered)");
        vm.warp(block.timestamp + escrow.MIN_FALLBACK_DELAY());
        uint256 benB0 = usdc.balanceOf(beneficiary);
        _exec(beneficiary, address(escrow), abi.encodeCall(DAOEscrow.claimFallback, (b)));
        assertEq(escrow.escrowState(b), RELEASED);
        assertEq(usdc.balanceOf(beneficiary), benB0 + AMOUNT);
        assertEq(fallbackEvents[b], 1);
        _deliverPending(); // the late callback arrives: skipped
        vm.prank(address(proxy));
        escrow.releaseFunds(address(relay), b, hb); // and a second, forced one: skipped too
        assertEq(usdc.balanceOf(beneficiary), benB0 + AMOUNT, "no second transfer");
        assertEq(releasedEvents[b], 1);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.NotVerified.selector, b));
        vm.prank(beneficiary);
        escrow.claimFallback(b);
    }

    /// @notice Interleaved sequences (12 steps) of re-announcement, proof, recordVerification, refund, refundExpired,
    ///         claimFallback, releaseFunds, time jumps, CRON ticks and deliveries: a single outcome per escrow,
    ///         no return from a terminal state, funds conserved; a second release transfers nothing.
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_RaceResyncProofRefundFallback(uint256 seed, uint256 seed2) public {
        escrow.setFallbackDelay(escrow.MIN_FALLBACK_DELAY());
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, uint64(block.timestamp + 1 hours), true);
        bytes32 h = keccak256(abi.encode("race", seed2));
        uint256 daoStart = usdc.balanceOf(dao);
        uint256 benStart = usdc.balanceOf(beneficiary);
        for (uint256 i; i < 12; ++i) {
            uint8 before = escrow.escrowState(id);
            _raceStep(id, uint8(seed >> (i * 8)) % 10, uint8(seed2 >> (i * 8)), h);
            uint8 afterS = escrow.escrowState(id);
            if (before == RELEASED || before == REFUNDED) assertEq(afterS, before, "terminal outcome is final");
            assertLe(releasedEvents[id] + refundedEvents[id], 1, "a single outcome");
        }
        _assertRaceOutcome(id, h, daoStart, benStart);
    }

    function _raceStep(uint256 id, uint8 op, uint8 arg, bytes32 h) internal {
        if (op == 0) {
            _exec(_parties()[arg % 3], address(escrow), abi.encodeCall(DAOEscrow.resyncTerms, (id)));
        } else if (op == 1) {
            if (!verifier.isVerified(id)) _prove(id, h);
        } else if (op == 2) {
            _exec(stranger, address(escrow), abi.encodeCall(DAOEscrow.recordVerification, (id)));
        } else if (op == 3) {
            _exec(dao, address(escrow), abi.encodeCall(DAOEscrow.refund, (id)));
        } else if (op == 4) {
            _exec(address(proxy), address(escrow), abi.encodeCall(DAOEscrow.refundExpired, (address(relay), id)));
        } else if (op == 5) {
            _exec(beneficiary, address(escrow), abi.encodeCall(DAOEscrow.claimFallback, (id)));
        } else if (op == 6) {
            bytes32 ph = verifier.proofHashOf(id);
            _exec(address(proxy), address(escrow), abi.encodeCall(DAOEscrow.releaseFunds, (address(relay), id, ph)));
        } else if (op == 7) {
            uint32[4] memory steps = [uint32(30), 10 minutes, 1 hours, 1 days];
            vm.warp(block.timestamp + steps[arg % 4]);
        } else if (op == 8) {
            vm.roll(block.number + relay.RETRY_BLOCKS());
            _tick();
            _deliverPending();
        } else {
            _deliverPending();
        }
    }

    function _assertRaceOutcome(uint256 id, bytes32 h, uint256 daoStart, uint256 benStart) internal {
        uint256 r = releasedEvents[id];
        uint256 f = refundedEvents[id];
        assertLe(r + f, 1, "FundsReleased + FundsRefunded <= 1");
        assertLe(fallbackEvents[id], r, "FallbackClaimed accompanies the release");
        uint8 st = escrow.escrowState(id);
        if (st == RELEASED) {
            assertEq(r, 1);
            assertEq(usdc.balanceOf(beneficiary), benStart + AMOUNT);
            assertEq(usdc.balanceOf(dao), daoStart);
        } else if (st == REFUNDED) {
            assertEq(f, 1);
            assertEq(usdc.balanceOf(dao), daoStart + AMOUNT);
            assertEq(usdc.balanceOf(beneficiary), benStart);
        } else {
            assertEq(r + f, 0);
            assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
            return;
        }
        assertEq(usdc.balanceOf(address(escrow)), 0);
        // Second release: fallback claim rejected, callback skipped without a transfer.
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.NotVerified.selector, id));
        vm.prank(beneficiary);
        escrow.claimFallback(id);
        uint256 benNow = usdc.balanceOf(beneficiary);
        vm.prank(address(proxy));
        escrow.releaseFunds(address(relay), id, h);
        assertEq(usdc.balanceOf(beneficiary), benNow, "second release has no effect");
        assertEq(escrow.escrowState(id), st);
    }

    // ═════════════════════════════ outside the grid — refund loop ═════════════════════════════

    /// @notice FINDING F5 (low, fixed by audit M6) — LOCKED escrow whose proof is validated by the verifier but whose
    ///         relay missed MilestoneVerified. Before the fix, each refundExpired was skipped with state LOCKED, which
    ///         gave the attempt back: requests started again endlessly. Now the first refundExpired records the
    ///         validated proof (EscrowVerified with its hash, CallbackSkipped with state VERIFIED): the relay requests
    ///         the release and stops asking for a refund.
    function test_Finding_VerifiedAtVerifierMissed_RefundRetriesUnbounded() public {
        // FINDING: see docs/security/RESYNC-REVIEW.md §F5
        uint64 dl = uint64(block.timestamp + 1 hours);
        uint256 id = _lockAs(dao, beneficiary, AMOUNT, dl, true);
        bytes32 h = keccak256("f5-proof");
        vm.recordLogs();
        verifier.submitProof(id, h, _sign(id, h));
        _forwardExcept(vm.getRecordedLogs(), ProofVerifier.MilestoneVerified.selector); // missed by the relay
        vm.warp(uint256(dl) + 1);
        _resync(beneficiary, id); // changes nothing: announces LOCKED, zero hash
        uint256 retry = relay.RETRY_BLOCKS();
        for (uint256 r; r < 6; ++r) {
            _tick();
            _deliverPending();
            vm.roll(block.number + retry);
        }
        assertLe(_requests(DAOEscrow.refundExpired.selector, id), relay.MAX_ATTEMPTS(), "bounded refund requests");
        assertEq(escrow.escrowState(id), RELEASED, "released by the relay, no undue refund");
        assertEq(releasedEvents[id], 1);
    }
}

/// @title Invariant handler specific to the resync review: escrow + relay, re-announcement included
contract ResyncHandler is ResyncHarness {
    uint256 internal constant MAX_IDS = 10;

    address[2] internal daos;
    address internal ben;
    address internal stranger;
    uint256[] internal ids;
    mapping(uint256 => uint256) public amountOf;
    mapping(uint256 => uint8) internal lastStatus;

    uint256 public ghostLocked;
    uint256 public ghostReleased;
    uint256 public ghostRefunded;
    /// @dev Transition observed from RELEASED / REFUNDED (must stay 0).
    uint256 public terminalTransitions;
    /// @dev Re-announcement accepted from a third party, or re-announcement that changed a state or a balance (must stay 0).
    uint256 public resyncEffects;
    uint256 public resyncAccepted;

    function init() external {
        _deployStack();
        escrow.setFallbackDelay(escrow.MIN_FALLBACK_DELAY());
        daos = [makeAddr("inv-dao-a"), makeAddr("inv-dao-b")];
        ben = makeAddr("inv-beneficiary");
        stranger = makeAddr("inv-stranger");
        _fund(daos[0], 10_000_000e6);
        _fund(daos[1], 10_000_000e6);
    }

    // ——— views for the invariants ———

    function escrowContract() external view returns (DAOEscrow) {
        return escrow;
    }

    function relayContract() external view returns (EscrowReactiveRelay) {
        return relay;
    }

    function token() external view returns (MockUSDC) {
        return usdc;
    }

    function idsLength() external view returns (uint256) {
        return ids.length;
    }

    function idAt(uint256 i) external view returns (uint256) {
        return ids[i];
    }

    function outcome(uint256 id) external view returns (uint256 r, uint256 f, uint256 fb) {
        return (releasedEvents[id], refundedEvents[id], fallbackEvents[id]);
    }

    // ——— actions ———

    function lock(uint256 daoSeed, uint256 amount, uint256 duration) external {
        if (ids.length >= MAX_IDS) return;
        amount = bound(amount, escrow.minLockAmount(), 50_000e6); // B13 (M7): read the lock minimum, never hard-code it
        duration = bound(duration, 1 hours, 10 days);
        uint256 id = _lockAs(daos[daoSeed % 2], ben, amount, uint64(block.timestamp + duration), true);
        ids.push(id);
        amountOf[id] = amount;
        ghostLocked += amount;
        lastStatus[id] = LOCKED;
        _sweep();
    }

    function submitProof(uint256 idSeed, bytes32 h) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok || verifier.isVerified(id)) return;
        _prove(id, h);
        _sweep();
    }

    function recordVerification(uint256 idSeed) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        _exec(stranger, address(escrow), abi.encodeCall(DAOEscrow.recordVerification, (id)));
        _sweep();
    }

    function releaseViaProxy(uint256 idSeed, bool wrongHash) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        bytes32 h = wrongHash ? keccak256(abi.encode("inv-wrong", id)) : verifier.proofHashOf(id);
        _exec(address(proxy), address(escrow), abi.encodeCall(DAOEscrow.releaseFunds, (address(relay), id, h)));
        _sweep();
    }

    function refundExpiredViaProxy(uint256 idSeed) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        _exec(address(proxy), address(escrow), abi.encodeCall(DAOEscrow.refundExpired, (address(relay), id)));
        _sweep();
    }

    function refund(uint256 idSeed) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        (address dao_,,,) = escrow.getEscrow(id);
        _exec(dao_, address(escrow), abi.encodeCall(DAOEscrow.refund, (id)));
        _sweep();
    }

    function claimFallback(uint256 idSeed) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        _exec(ben, address(escrow), abi.encodeCall(DAOEscrow.claimFallback, (id)));
        _sweep();
    }

    function extendDeadline(uint256 idSeed, uint256 extra) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        (address dao_,,,) = escrow.getEscrow(id);
        (, uint64 d) = escrow.getEscrowTerms(id);
        uint256 base = block.timestamp > d ? block.timestamp : d;
        uint64 nd = uint64(base + bound(extra, 1, 3 days));
        _exec(dao_, address(escrow), abi.encodeCall(DAOEscrow.extendDeadline, (id, nd)));
        _sweep();
    }

    /// @dev Re-announcement by the DAO, the beneficiary, the signer or a third party (which must fail).
    function resyncTerms(uint256 idSeed, uint256 who) external {
        (bool ok, uint256 id) = _pick(idSeed);
        if (!ok) return;
        (address dao_,,, uint8 before) = escrow.getEscrow(id);
        address[4] memory callers = [dao_, ben, signer, stranger];
        address caller = callers[who % 4];
        uint256 held = usdc.balanceOf(address(escrow));
        (bool success,) = _exec(caller, address(escrow), abi.encodeCall(DAOEscrow.resyncTerms, (id)));
        if (success) resyncAccepted++;
        if (success && caller == stranger) resyncEffects++;
        if (escrow.escrowState(id) != before || usdc.balanceOf(address(escrow)) != held) resyncEffects++;
        _sweep();
    }

    /// @dev Replays the last EscrowResynced (duplicate), then redelivers it as a new transaction (out of order).
    function replayLastResync() external {
        if (lastResyncRec.contractAddress == address(0)) return;
        IReactive.LogRecord memory rec = lastResyncRec;
        _react(rec);
        rec.txHash = _freshTx();
        _react(rec);
        _sweep();
    }

    function tickAndDeliver(bool rollBlocks) external {
        if (rollBlocks) vm.roll(block.number + relay.RETRY_BLOCKS());
        _tick();
        _deliverPending();
        _sweep();
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 0, 2 days));
    }

    // ——— internal ———

    function _pick(uint256 seed) internal view returns (bool, uint256) {
        if (ids.length == 0) return (false, 0);
        return (true, ids[seed % ids.length]);
    }

    /// @dev Records the transitions of all tracked escrows (a delivered callback can close another one).
    function _sweep() internal {
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            uint8 s = escrow.escrowState(id);
            uint8 prev = lastStatus[id];
            if (s == prev) continue;
            if (prev == RELEASED || prev == REFUNDED) terminalTransitions++;
            if (s == RELEASED) ghostReleased += amountOf[id];
            else if (s == REFUNDED) ghostRefunded += amountOf[id];
            lastStatus[id] = s;
        }
    }
}

/// @title Invariants "conservation of funds" and "a single outcome per escrow", re-announcement included
contract ResyncInvariantTest is Test {
    ResyncHandler internal handler;

    function setUp() public {
        handler = new ResyncHandler();
        handler.init();
        bytes4[] memory sels = new bytes4[](13);
        sels[0] = ResyncHandler.lock.selector;
        sels[1] = ResyncHandler.submitProof.selector;
        sels[2] = ResyncHandler.recordVerification.selector;
        sels[3] = ResyncHandler.releaseViaProxy.selector;
        sels[4] = ResyncHandler.refundExpiredViaProxy.selector;
        sels[5] = ResyncHandler.refund.selector;
        sels[6] = ResyncHandler.claimFallback.selector;
        sels[7] = ResyncHandler.extendDeadline.selector;
        sels[8] = ResyncHandler.resyncTerms.selector;
        sels[9] = ResyncHandler.resyncTerms.selector; // double weight: the re-announcement is the subject of the review
        sels[10] = ResyncHandler.replayLastResync.selector;
        sels[11] = ResyncHandler.tickAndDeliver.selector;
        sels[12] = ResyncHandler.warp.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: sels}));
    }

    /// @notice Escrow token balance = sum of LOCKED + VERIFIED amounts = locked - released - refunded.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 40
    function invariant_ResyncFundsConservation() public view {
        DAOEscrow escrow = handler.escrowContract();
        uint256 open;
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.idAt(i);
            uint8 s = escrow.escrowState(id);
            if (s == 1 || s == 4) open += handler.amountOf(id);
        }
        assertEq(handler.token().balanceOf(address(escrow)), open, "balance = sum of LOCKED + VERIFIED");
        assertEq(handler.ghostLocked(), open + handler.ghostReleased() + handler.ghostRefunded(), "conservation");
    }

    /// @notice A single outcome per escrow, no transition from RELEASED / REFUNDED, re-announcement without effect.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 40
    function invariant_ResyncSingleOutcome() public view {
        assertEq(handler.terminalTransitions(), 0, "no transition from a terminal state");
        assertEq(handler.resyncEffects(), 0, "re-announcement without effect on state and funds, third parties rejected");
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            (uint256 r, uint256 f, uint256 fb) = handler.outcome(handler.idAt(i));
            assertLe(r + f, 1, "a single outcome");
            assertLe(fb, r, "FallbackClaimed only with FundsReleased");
        }
    }

    /// @notice The relay never reopens a closed escrow: every escrow in the registry is LOCKED or VERIFIED.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 40
    function invariant_RelayNeverReopensTerminal() public view {
        DAOEscrow escrow = handler.escrowContract();
        EscrowReactiveRelay relay = handler.relayContract();
        uint256 n = relay.openCount();
        for (uint256 i; i < n; ++i) {
            uint8 s = escrow.escrowState(relay.openAt(i));
            assertTrue(s == 1 || s == 4, "registry: open escrows only");
        }
    }
}
