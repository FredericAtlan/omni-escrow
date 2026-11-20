// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {DAOEscrow} from "../../src/DAOEscrow.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {EscrowReactiveRelay} from "../../src/reactive/EscrowReactiveRelay.sol";
import {MockSystemContract} from "../mocks/MockSystemContract.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";
import {MockCallbackProxy} from "../mocks/MockCallbackProxy.sol";
import {RevertingSystemContract} from "./mocks/RevertingSystemContract.sol";

/// @notice Base: relay with automatic CRON switching wired to a real DAOEscrow / ProofVerifier; the escrow's
///         events are forwarded to the relay as Reactive would. The system contract is simulated via vm.etch at
///         the address used by the library (same address as EscrowReactiveRelay.t.sol).
abstract contract RelayCronBase is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    /// @dev topic0 of the CRON event from the Reactive docs (the relay also exposes it: CRON100_TOPIC0).
    uint256 internal constant CRON100 = uint256(keccak256("Cron100(uint256)"));
    uint256 internal constant AMOUNT = 1_000e6;
    uint64 internal constant GAS = 1_000_000;

    MockUSDC internal usdc;
    MockCallbackProxy internal proxy;
    EscrowReactiveRelay internal relay;
    ProofVerifier internal verifier;
    DAOEscrow internal escrow;

    address internal dao = makeAddr("dao");
    address internal beneficiary = makeAddr("beneficiary");
    address internal signer = makeAddr("signer");
    uint256 internal logNonce;

    function _deployStack() internal {
        usdc = new MockUSDC();
        proxy = new MockCallbackProxy();
        uint64 n = vm.getNonce(address(this));
        address predVerifier = vm.computeCreateAddress(address(this), uint256(n) + 1);
        address predEscrow = vm.computeCreateAddress(address(this), uint256(n) + 2);
        relay = new EscrowReactiveRelay(block.chainid, predVerifier, block.chainid, predEscrow, GAS, CRON100, 5);
        verifier = new ProofVerifier(predEscrow);
        escrow = new DAOEscrow(address(verifier), address(usdc), address(proxy), address(relay));
        escrow.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol
        assertEq(address(escrow), predEscrow);
        assertEq(relay.cronTopic(), relay.CRON100_TOPIC0());
        usdc.mint(dao, 100 * AMOUNT);
        vm.prank(dao);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function _forward(Vm.Log[] memory logs) internal {
        for (uint256 i = 0; i < logs.length; i++) {
            Vm.Log memory l = logs[i];
            if (l.emitter != address(escrow)) continue;
            uint256 t0 = uint256(l.topics[0]);
            bool tracked = t0 == relay.TERMS_SET_TOPIC0() || t0 == relay.DEADLINE_EXTENDED_TOPIC0()
                || t0 == relay.ESCROW_VERIFIED_TOPIC0() || t0 == relay.FUNDS_RELEASED_TOPIC0()
                || t0 == relay.FUNDS_REFUNDED_TOPIC0() || t0 == relay.CALLBACK_SKIPPED_TOPIC0()
                || t0 == relay.GAS_TOPPED_UP_TOPIC0();
            if (!tracked) continue;
            IReactive.LogRecord memory rec;
            rec.chainId = block.chainid;
            rec.contractAddress = l.emitter;
            rec.topic0 = t0;
            rec.topic1 = l.topics.length > 1 ? uint256(l.topics[1]) : 0;
            rec.topic2 = l.topics.length > 2 ? uint256(l.topics[2]) : 0;
            rec.topic3 = l.topics.length > 3 ? uint256(l.topics[3]) : 0;
            rec.data = l.data;
            rec.txHash = uint256(keccak256(abi.encode("tx", ++logNonce)));
            rec.logIndex = i;
            vm.prank(SYSTEM_ADDR);
            relay.react(rec);
        }
    }

    function _tick() internal {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = relay.CRON_EMITTER();
        rec.topic0 = relay.cronTopic();
        rec.data = abi.encode(block.number);
        rec.txHash = uint256(keccak256(abi.encode("cron", ++logNonce)));
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
    }

    /// @dev Locks and forwards the events; log recording stays active: the caller then reads back
    ///      the events emitted by the relay with vm.getRecordedLogs().
    function _lock(uint64 deadline) internal returns (uint256 id) {
        vm.recordLogs();
        vm.prank(dao);
        id = escrow.lock(beneficiary, AMOUNT, signer, deadline);
        _forward(vm.getRecordedLogs());
    }

    function _refundAndForward(uint256 id) internal {
        vm.recordLogs();
        vm.prank(dao);
        escrow.refund(id);
        _forward(vm.getRecordedLogs());
    }

    function _extendAndForward(uint256 id, uint64 nd) internal {
        vm.recordLogs();
        vm.prank(dao);
        escrow.extendDeadline(id, nd);
        _forward(vm.getRecordedLogs());
    }

    /// @dev Number of relay events with topic0 `sel` whose first indexed topic equals `on`.
    function _count(Vm.Log[] memory logs, bytes32 sel, bool on) internal view returns (uint256 c) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(relay) || logs[i].topics[0] != sel) continue;
            if (logs[i].topics[1] == bytes32(uint256(on ? 1 : 0))) c++;
        }
    }

    function _syncAs(address caller) internal returns (Vm.Log[] memory logs, uint256 gasUsed) {
        vm.recordLogs();
        vm.prank(caller);
        uint256 g = gasleft();
        relay.syncCron();
        gasUsed = g - gasleft();
        logs = vm.getRecordedLogs();
    }

    function _callers() internal returns (address[5] memory c) {
        c = [address(this), dao, beneficiary, makeAddr("stranger"), makeAddr("bot")];
    }
}

/// @title Security review — public syncCron, cronActive transitions (healthy system contract)
contract RelayCronTest is RelayCronBase {
    MockSystemContract internal sys;

    function setUp() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        sys = MockSystemContract(payable(SYSTEM_ADDR));
        _deployStack();
    }

    /// @notice syncCron called by any account, repeatedly, with no registry change: no
    ///         second subscription or unsubscription (system contract counters), cronActive unchanged, no
    ///         event, bounded local cost (reading two slots). syncCron never contradicts the registry:
    ///         it does not switch the CRON off while an escrow is open.
    /// @custom:finding-review N-1
    function test_N1_SyncCron_AnyCaller_IdempotentAndCheap() public {
        address[5] memory callers = _callers();
        uint256 cronTopic = relay.cronTopic();
        bytes32 switched = EscrowReactiveRelay.CronSwitched.selector;

        // Empty registry, CRON idle.
        for (uint256 i; i < callers.length; ++i) {
            (Vm.Log[] memory logs, uint256 gasUsed) = _syncAs(callers[i]);
            assertEq(logs.length, 0, "no event");
            // Local measurement (external call and cold accesses included); what matters is the absence of any call to the
            // system contract, proven by the counters below.
            assertLt(gasUsed, 40_000, "bounded local cost (no call to the system contract)");
            emit log_named_uint("syncCron with no effect, local gas", gasUsed);
        }
        assertFalse(relay.cronActive());
        assertEq(sys.subscriptionsTo(cronTopic), 0);
        assertEq(sys.unsubscriptionsTo(cronTopic), 0);

        // First tracked escrow: CRON switched on once, CronSwitched(true, 1).
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        assertEq(_count(vm.getRecordedLogs(), switched, true), 1, "CronSwitched(true)");
        assertTrue(relay.cronActive());
        assertEq(sys.subscriptionsTo(cronTopic), 1);

        for (uint256 i; i < callers.length; ++i) {
            for (uint256 k; k < 3; ++k) {
                (Vm.Log[] memory logs,) = _syncAs(callers[i]);
                assertEq(logs.length, 0);
            }
        }
        assertTrue(relay.cronActive(), "never off while an escrow is open");
        assertEq(sys.subscriptionsTo(cronTopic), 1, "no second subscription");
        assertEq(sys.unsubscriptionsTo(cronTopic), 0, "no unsubscription");

        // Last escrow closed: CRON switched off once, CronSwitched(false, 0).
        vm.warp(uint256(deadline) + 1);
        _refundAndForward(id);
        assertEq(_count(vm.getRecordedLogs(), switched, false), 1, "CronSwitched(false)");
        assertFalse(relay.cronActive());
        assertEq(sys.unsubscriptionsTo(cronTopic), 1);

        for (uint256 i; i < callers.length; ++i) {
            (Vm.Log[] memory logs,) = _syncAs(callers[i]);
            assertEq(logs.length, 0);
        }
        assertFalse(relay.cronActive());
        assertEq(sys.subscriptionsTo(cronTopic), 1, "no re-subscription without an open escrow");
        assertEq(sys.unsubscriptionsTo(cronTopic), 1, "no second unsubscription");
    }

    /// @notice cronActive transitions: a single subscription for several escrows; an extension does not
    ///         re-subscribe; switched off only when the last escrow closes; switched back on at the next lock.
    function test_CronActive_Transitions() public {
        uint256 cronTopic = relay.cronTopic();
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 a = _lock(deadline);
        uint256 b = _lock(deadline);
        assertEq(sys.subscriptionsTo(cronTopic), 1, "one subscription for two escrows");
        _extendAndForward(b, deadline + 12 hours); // within PARK_HORIZON: listed, not parked
        assertEq(sys.subscriptionsTo(cronTopic), 1, "extension: no re-subscription");

        vm.warp(uint256(deadline) + 1);
        _refundAndForward(a);
        assertTrue(relay.cronActive(), "b still open");
        assertEq(sys.unsubscriptionsTo(cronTopic), 0);

        vm.warp(uint256(deadline) + 12 hours + 1);
        _refundAndForward(b);
        assertFalse(relay.cronActive());
        assertEq(sys.unsubscriptionsTo(cronTopic), 1);

        _lock(uint64(block.timestamp + 1 hours));
        assertTrue(relay.cronActive());
        assertEq(sys.subscriptionsTo(cronTopic), 2);
    }
}

/// @title Security review — CRON subscription / unsubscription failure (system contract down)
contract RelayCronFailureTest is RelayCronBase {
    RevertingSystemContract internal sys;

    function setUp() public {
        vm.etch(SYSTEM_ADDR, type(RevertingSystemContract).runtimeCode);
        sys = RevertingSystemContract(payable(SYSTEM_ADDR));
        _deployStack(); // outage not armed: the constructor subscribes to the escrow events
        sys.setFailingTopic(relay.cronTopic());
    }

    /// @notice CRON subscription fails at the first escrow: tracking continues, CronSwitchFailed(true) is emitted and
    ///         cronActive stays false. N-2 fixed: the next tracked event (here an extension) retries
    ///         the subscription once the network is restored, and the automatic refund resumes.
    /// @custom:finding-review N-2
    function test_N2_SubscribeFailure_RetriedOnNextTrackedEvent() public {
        uint256 cronTopic = relay.cronTopic();
        sys.setArmed(true);
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_count(logs, EscrowReactiveRelay.CronSwitchFailed.selector, true), 1, "a single attempt per event");
        assertEq(_count(logs, EscrowReactiveRelay.CronSwitched.selector, true), 0);
        assertFalse(relay.cronActive(), "cronActive keeps its previous value");
        assertEq(relay.openCount(), 1, "escrow tracked despite the failure");

        // The network recovers: the next extension retries the subscription, without any manual call.
        sys.setArmed(false);
        _extendAndForward(id, deadline + 1 hours);
        assertTrue(relay.cronActive(), "subscription retried automatically");
        assertEq(sys.subscriptionsTo(cronTopic), 1);

        vm.warp(uint256(deadline) + 2 hours);
        _tick();
        assertEq(sys.callbackCount(), 1, "automatic refund requested");
    }

    /// @notice During the outage, each call to syncCron (any account) retries the subscription and re-emits
    ///         CronSwitchFailed(true); cronActive stays false. The cost is paid by the caller (local gas measured);
    ///         no state effect: abuse limited to event noise.
    /// @custom:finding-review N-1
    function test_N1_SyncCron_DuringOutage_RepeatsFailedAttempt() public {
        sys.setArmed(true);
        _lock(uint64(block.timestamp + 1 hours));
        address[5] memory callers = _callers();
        for (uint256 i; i < callers.length; ++i) {
            (Vm.Log[] memory logs, uint256 gasUsed) = _syncAs(callers[i]);
            assertEq(_count(logs, EscrowReactiveRelay.CronSwitchFailed.selector, true), 1, "failure re-emitted");
            assertEq(logs.length, 1, "a single event per call");
            assertLt(gasUsed, 60_000, "bounded local cost");
            emit log_named_uint("syncCron during outage, local gas", gasUsed);
        }
        assertFalse(relay.cronActive());
        assertEq(sys.subscriptionsTo(relay.cronTopic()), 0);
        assertEq(relay.openCount(), 1);
    }

    /// @notice Unsubscription fails when the last escrow closes: CronSwitchFailed(false), cronActive stays
    ///         true. N-3 fixed: each tick without an open escrow retries the unsubscription; once the network
    ///         is restored, the next tick switches the CRON off without a manual call. No refund is requested for nothing.
    /// @custom:finding-review N-3
    function test_N3_UnsubscribeFailure_RetriedOnNextTick() public {
        uint256 cronTopic = relay.cronTopic();
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        assertTrue(relay.cronActive());

        sys.setArmed(true);
        vm.warp(uint256(deadline) + 1);
        _refundAndForward(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_count(logs, EscrowReactiveRelay.CronSwitchFailed.selector, false), 1, "CronSwitchFailed(false)");
        assertTrue(relay.cronActive(), "cronActive keeps its previous value");
        assertEq(relay.openCount(), 0);

        uint256 before = sys.callbackCount();
        _tick(); // still down: new attempt, still active
        assertTrue(relay.cronActive());
        assertEq(sys.callbackCount(), before, "tick without an open escrow: no request");

        sys.setArmed(false);
        _tick();
        assertFalse(relay.cronActive(), "unsubscription retried on tick");
        assertEq(sys.unsubscriptionsTo(cronTopic), 1);
    }
}
