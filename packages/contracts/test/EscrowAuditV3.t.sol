// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Vm, VmSafe} from "forge-std/Vm.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {EscrowReactiveRelay} from "../src/reactive/EscrowReactiveRelay.sol";
import {MockSystemContract} from "./mocks/MockSystemContract.sol";
import {RelayCronBase} from "./security/RelayCron.t.sol";

/// @title Audit v3 on the milestone module. M3: depositGas has a minimum, and the relay re-arms the exhausted escrows
///        only for a sufficient top-up, and only when some are waiting. Second high finding: far deadlines are
///        parked, so a dust lock with a far deadline no longer keeps the regular CRON on.
contract EscrowAuditV3Test is RelayCronBase {
    MockSystemContract internal sys;
    address internal attacker = makeAddr("attacker");

    function setUp() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        sys = MockSystemContract(payable(SYSTEM_ADDR));
        _deployStack();
        vm.deal(attacker, 1 ether);
    }

    function _exhaust() internal {
        for (uint256 i; i <= relay.MAX_ATTEMPTS(); ++i) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
    }

    /// @dev A top-up log as the escrow would emit it, with any amount (the escrow itself refuses dust; the relay
    ///      checks again on its side, as it lives on another chain).
    function _topUpLog(uint256 amount) internal view returns (Vm.Log[] memory logs) {
        logs = new Vm.Log[](1);
        bytes32[] memory topics = new bytes32[](2);
        topics[0] = bytes32(relay.GAS_TOPPED_UP_TOPIC0());
        topics[1] = bytes32(uint256(uint160(attacker)));
        logs[0] = VmSafe.Log({topics: topics, data: abi.encode(amount, address(escrow).balance), emitter: address(escrow)});
    }

    function _exhaustedOne() internal returns (uint256 id) {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        id = _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        _exhaust();
        assertEq(relay.exhaustedCount(), 1);
        assertFalse(relay.cronActive());
    }

    function test_M3_DepositGas_BelowMinimum_Reverts() public {
        uint256 min = escrow.MIN_GAS_DEPOSIT();
        assertEq(min, 0.001 ether);
        assertEq(min, 2 * escrow.DEFAULT_CALLBACK_FEE(), "two default callback fees");
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.GasDepositTooSmall.selector, 1, min));
        escrow.depositGas{value: 1}();
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.GasDepositTooSmall.selector, min - 1, min));
        escrow.depositGas{value: min - 1}();
        vm.prank(attacker);
        escrow.depositGas{value: min}();
        assertEq(address(escrow).balance, min);
    }

    /// The scenario of the audit: 1-wei top-ups in a loop re-armed the exhausted escrows each time. A dust top-up
    /// event (were one delivered) no longer re-arms anything.
    function test_M3_Relay_DustTopUp_DoesNotRearm() public {
        uint256 id = _exhaustedOne();
        vm.expectEmit(false, false, false, true, address(relay));
        emit EscrowReactiveRelay.GasTopUpIgnored(1, 1);
        _forward(_topUpLog(1));
        assertEq(relay.exhaustedCount(), 1, "still waiting");
        assertEq(relay.listedCount(), 0);
        assertFalse(relay.cronActive());
        (,,, uint8 refundAttempts,,) = relay.entryOf(id);
        assertEq(refundAttempts, relay.MAX_ATTEMPTS(), "attempts not re-armed");

        _forward(_topUpLog(relay.MIN_GAS_DEPOSIT()));
        assertEq(relay.exhaustedCount(), 0, "a sufficient top-up re-arms");
        assertTrue(relay.cronActive());
    }

    /// Nothing exhausted: the top-up re-arms nothing and touches neither the CRON nor the revival flag.
    function test_M3_Relay_TopUpWithNothingExhausted_Ignored() public {
        vm.recordLogs();
        vm.prank(attacker);
        escrow.depositGas{value: escrow.MIN_GAS_DEPOSIT()}();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 subsBefore = sys.subscriptionsTo(relay.cronTopic());
        vm.expectEmit(false, false, false, true, address(relay));
        emit EscrowReactiveRelay.GasTopUpIgnored(escrow.MIN_GAS_DEPOSIT(), 0);
        _forward(logs);
        assertFalse(relay.revivePending());
        assertEq(sys.subscriptionsTo(relay.cronTopic()), subsBefore, "CRON untouched");
    }

    // ——— Parking of far deadlines (second high finding of audit v3) ———

    function _slowTick() internal {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = relay.CRON_EMITTER();
        rec.topic0 = relay.SLOW_CRON_TOPIC0();
        rec.data = abi.encode(block.number);
        rec.txHash = uint256(keccak256(abi.encode("slow", ++logNonce)));
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
    }

    /// @dev Delivers the i-th callback request (rvmId replaced by the relay, role of the network) and forwards the
    ///      escrow events it produced.
    function _deliver(uint256 i) internal returns (bool ok) {
        (,,, bytes memory payload) = sys.callbackAt(i);
        bytes memory args = new bytes(payload.length - 4);
        for (uint256 k; k < args.length; ++k) args[k] = payload[k + 4];
        (, uint256 id) = abi.decode(args, (address, uint256));
        bytes memory call = abi.encodeWithSelector(bytes4(payload), address(relay), id);
        vm.recordLogs();
        (ok,) = address(proxy).call(abi.encodeCall(proxy.deliver, (address(escrow), call)));
        _forward(vm.getRecordedLogs());
    }

    /// The scenario of the finding: a lock with a deadline 30 days away. Parked at once: the regular CRON stays off,
    /// only the slow clock runs. Back on the watch list within PARK_HORIZON of the deadline, then refunded on time.
    function test_Park_FarDeadline_Parked_ThenUnparked_ThenRefunded() public {
        uint256 cron = relay.cronTopic();
        uint256 slow = relay.SLOW_CRON_TOPIC0();
        uint64 deadline = uint64(block.timestamp + 30 days);
        uint256 id = _lock(deadline);
        Vm.Log[] memory relayLogs = vm.getRecordedLogs(); // _lock keeps recording: the relay's own events
        uint256 parkedEvents;
        for (uint256 i; i < relayLogs.length; ++i) {
            if (relayLogs[i].emitter != address(relay)) continue;
            if (relayLogs[i].topics[0] != EscrowReactiveRelay.EntryParked.selector) continue;
            assertEq(uint256(relayLogs[i].topics[1]), id);
            assertEq(abi.decode(relayLogs[i].data, (uint64)), deadline);
            ++parkedEvents;
        }
        assertEq(parkedEvents, 1, "EntryParked(id, deadline)");
        assertTrue(relay.isParked(id));
        assertEq(relay.parkedCount(), 1);
        assertEq(relay.listedCount(), 0);
        assertFalse(relay.cronActive(), "regular CRON stays off");
        assertEq(sys.subscriptionsTo(cron), 0);
        assertTrue(relay.slowCronActive());
        assertEq(sys.subscriptionsTo(slow), 1, "slow clock subscribed");

        _slowTick(); // still far: nothing moves
        assertTrue(relay.isParked(id));
        assertFalse(relay.cronActive());

        vm.warp(uint256(deadline) - relay.PARK_HORIZON());
        vm.expectEmit(true, false, false, false, address(relay));
        emit EscrowReactiveRelay.EntryUnparked(id);
        _slowTick();
        assertFalse(relay.isParked(id));
        assertEq(relay.listedCount(), 1);
        assertTrue(relay.cronActive(), "regular CRON on near the deadline");
        assertFalse(relay.slowCronActive(), "nothing parked: slow clock off");
        assertEq(sys.unsubscriptionsTo(slow), 1);

        _tick(); // before the deadline: no refund
        assertEq(sys.callbackCount(), 0);
        vm.warp(uint256(deadline) + 1);
        _tick();
        assertEq(sys.callbackCount(), 1, "refund requested at the deadline");
        uint256 before = usdc.balanceOf(dao);
        assertTrue(_deliver(0));
        assertEq(usdc.balanceOf(dao) - before, AMOUNT, "refunded");
        (,, bool terminal,,,) = relay.entryOf(id);
        assertTrue(terminal);
        assertFalse(relay.cronActive());
        assertFalse(relay.slowCronActive());
    }

    /// Only parked escrows left: the regular CRON goes off, the slow clock alone runs.
    function test_Park_AllParked_RegularCronOff() public {
        uint256 cron = relay.cronTopic();
        uint64 near = uint64(block.timestamp + 1 hours);
        uint256 a = _lock(near);
        _lock(uint64(block.timestamp + 30 days));
        _lock(uint64(block.timestamp + 365 days));
        assertTrue(relay.cronActive());
        assertEq(relay.listedCount(), 1);
        assertEq(relay.parkedCount(), 2);
        vm.warp(uint256(near) + 1);
        _refundAndForward(a);
        assertFalse(relay.cronActive(), "everything parked: regular CRON off");
        assertEq(sys.unsubscriptionsTo(cron), 1);
        assertTrue(relay.slowCronActive());
    }

    /// A far deadline extension parks a listed escrow; a manual refund of a parked one closes it and stops the clock.
    function test_Park_ExtensionParks_ManualRefundUnparks() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        assertTrue(relay.cronActive());
        _extendAndForward(id, uint64(block.timestamp + 10 days));
        assertTrue(relay.isParked(id));
        assertFalse(relay.cronActive());
        assertTrue(relay.slowCronActive());
        vm.warp(block.timestamp + 10 days + 1);
        _refundAndForward(id);
        assertFalse(relay.isParked(id));
        assertEq(relay.parkedCount(), 0);
        assertFalse(relay.slowCronActive(), "closed: slow clock off");
    }

    /// A validated proof lists a parked escrow at once and the release goes out, whatever the deadline.
    function test_Park_ProofOnParkedEscrow_ReleasedAtOnce() public {
        uint256 id = _lock(uint64(block.timestamp + 30 days));
        assertTrue(relay.isParked(id));
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = address(verifier);
        rec.topic0 = relay.MILESTONE_VERIFIED_TOPIC0();
        rec.topic1 = id;
        rec.topic2 = uint256(keccak256("proof"));
        rec.txHash = 777;
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
        assertFalse(relay.isParked(id));
        assertEq(relay.listedCount(), 1);
        assertEq(sys.callbackCount(), 1, "release requested at once");
        assertFalse(relay.slowCronActive());
    }

    /// With the slow clock as its own CRON, the relay never parks (same rule as the stream relay).
    function test_Park_SlowClockRelay_NeverParks() public {
        EscrowReactiveRelay r = new EscrowReactiveRelay(
            block.chainid, address(verifier), block.chainid, address(escrow), GAS, relay.CRON10000_TOPIC0(), 5
        );
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = address(escrow);
        rec.topic0 = r.TERMS_SET_TOPIC0();
        rec.topic1 = 9;
        rec.data = abi.encode(uint64(block.timestamp + 30 days));
        rec.txHash = 888;
        vm.prank(SYSTEM_ADDR);
        r.react(rec);
        assertFalse(r.isParked(9));
        assertEq(r.listedCount(), 1);
    }
}
