// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {StreamRelayBase} from "./StreamReactiveRelay.t.sol";
import {StreamReactiveRelay} from "../src/reactive/StreamReactiveRelay.sol";
import {IStreamEscrow} from "../src/interfaces/IStreamEscrow.sol";
import {StreamState} from "../src/StreamTypes.sol";
import {BlacklistToken} from "./mocks/BlacklistToken.sol";

/// @title Plan v2 phase 1 (1.3 / 1.4): B12 low findings on the stream module — L1 (relay blind to CapReached),
///        L2 (Lasna / Sepolia clocks), L3 (RetentionHeld end to end), L8 (zero retention), F2 (event order).
contract StreamLowFixesTest is StreamRelayBase {
    bytes4 internal constant PAUSE_SEL = bytes4(keccak256("pauseForAbsence(address,uint256)"));
    bytes4 internal constant SETTLE_SEL = bytes4(keccak256("settleRetention(address,uint256)"));
    uint256 internal constant CAP = 3_600e6;
    uint64 internal constant WINDOW = 1 days;
    uint64 internal constant WARRANTY = 2 hours;

    address internal payer = makeAddr("payer");
    address internal artisan = makeAddr("artisan");

    /// @dev Reactive clock minus origin clock while forwarding (L2 tests); 0 = same clock.
    uint256 internal skew;

    function setUp() public {
        vm.warp(1_000_000);
        vm.roll(100);
        _deployRelayStack();
        usdc.mint(payer, 100 * CAP);
        vm.prank(payer);
        usdc.approve(address(stream), type(uint256).max);
    }

    // ——— helpers: the relay may run on a clock `skew` seconds ahead of the escrow chain ———

    function _react(IReactive.LogRecord memory rec) internal {
        uint256 t = block.timestamp;
        vm.warp(t + skew);
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
        vm.warp(t);
    }

    function _fwd() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 txHash = uint256(keccak256(abi.encode("tx", ++logNonce)));
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(stream) || !_isTracked(uint256(logs[i].topics[0]))) continue;
            _react(_record(logs[i], txHash, i));
        }
    }

    function _cron() internal {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = relay.CRON_EMITTER();
        rec.topic0 = relay.cronTopic();
        rec.txHash = uint256(keccak256(abi.encode("cron", ++logNonce)));
        _react(rec);
    }

    function _call(address who, bytes memory data) internal {
        vm.recordLogs();
        vm.prank(who);
        (bool ok, bytes memory ret) = address(stream).call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
        _fwd();
    }

    function _open(uint256 deposit, uint256 rate, uint256 cap, uint16 bps, uint64 window)
        internal
        returns (uint256 id)
    {
        vm.recordLogs();
        vm.prank(payer);
        id = stream.open(artisan, deposit, rate, cap, bps, WARRANTY, window);
        _fwd();
    }

    function _warp(uint256 dt) internal {
        vm.warp(block.timestamp + dt);
    }

    // ——— L1: the relay knows when the cap is reached ———

    /// Opened with deposit = cap: CapReached at once, never listed for absence, however long without check-in.
    function test_B1_FullDeposit_NeverListedForAbsence() public {
        uint256 id = _open(CAP, 0, CAP, 500, WINDOW);
        assertTrue(relay.flowOf(id).capReached);
        assertFalse(relay.entryOf(id).listed);
        assertFalse(relay.cronActive());
        _warp(10 * WINDOW);
        _cron();
        assertEq(_countRequests(PAUSE_SEL, id), 0);
    }

    /// Cap reached while the artisan kept checking in, then no more check-in: no billed pause request.
    function test_B1_CapReachedAfterCheckIns_NoPauseRequest() public {
        // room = 3600 - 360 = 3240 USDC at 0.05 USDC/s: 64,800 s (18 h)
        uint256 id = _open(360e6, 50_000, CAP, 500, WINDOW);
        _warp(10 hours);
        _call(artisan, abi.encodeCall(stream.checkIn, (id)));
        _warp(WINDOW + 1); // cap reached 8 h after the check-in, due time 24 h after it
        assertEq(stream.state(id), uint8(StreamState.CapReached));
        _cron();
        assertEq(_countRequests(PAUSE_SEL, id), 0, "no pauseForAbsence on a CapReached stream");
        assertFalse(relay.entryOf(id).listed);
        // accept() lists it again for its warranty, which the relay settles.
        _call(payer, abi.encodeCall(stream.accept, (id)));
        assertTrue(relay.entryOf(id).listed);
        _warp(WARRANTY);
        _cron();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        assertEq(_deliverPending(), 1);
        assertEq(stream.state(id), uint8(StreamState.Settled));
    }

    /// Paused time is not counted: a stream that has not earned its cap by the due time is still paused for absence.
    function test_B1_PausedTimeNotCounted_AbsenceStillRequested() public {
        // room 3240 USDC at 0.05 USDC/s: 18 h of active time; 12 h active, 2 days paused, 12 h... absent.
        uint256 id = _open(360e6, 50_000, CAP, 500, WINDOW);
        _warp(12 hours);
        _call(payer, abi.encodeCall(stream.pause, (id)));
        _warp(2 days);
        _call(payer, abi.encodeCall(stream.resume, (id)));
        _warp(1 hours);
        _call(artisan, abi.encodeCall(stream.checkIn, (id)));
        _warp(1 hours); // 14 h active in all, then the artisan stops checking in: due time 24 h after the check-in
        assertEq(stream.state(id), uint8(StreamState.Active));
        _warp(WINDOW);
        // 14 h + (24 h until the due time, capped at the room): cap reached before the due time -> CapReached.
        assertEq(stream.state(id), uint8(StreamState.CapReached));
        _cron();
        assertEq(_countRequests(PAUSE_SEL, id), 0);

        // Same pattern with a slower rate: the cap is not reached by the due time -> exactly one pause, delivered.
        uint256 id2 = _open(360e6, 10_000, CAP, 500, WINDOW);
        _warp(12 hours);
        _call(payer, abi.encodeCall(stream.pause, (id2)));
        _warp(2 days);
        _call(payer, abi.encodeCall(stream.resume, (id2)));
        _warp(WINDOW + 1);
        assertEq(stream.state(id2), uint8(StreamState.Active));
        _cron();
        assertEq(_countRequests(PAUSE_SEL, id2), 1);
        assertEq(_deliverPending(), 1);
        assertEq(stream.streamOf(id2).state, uint8(StreamState.Paused));
        assertEq(relay.flowOf(id2).streamed, stream.streamOf(id2).accruedActive, "relay mirror == escrow accrual");
    }

    /// extend() from CapReached: the relay takes the old room as fully earned and watches the new cap.
    function test_B1_ExtendFromCapReached_WatchedAgainWithExactMirror() public {
        uint256 id = _open(360e6, 50_000, CAP, 500, WINDOW); // cap at 18 h
        _warp(WINDOW + 1);
        _cron();
        assertEq(_countRequests(PAUSE_SEL, id), 0);
        assertFalse(relay.entryOf(id).listed);
        _call(payer, abi.encodeCall(stream.extend, (id, 360e6))); // 2 more hours of work
        assertTrue(relay.entryOf(id).listed, "watched again after the amendment");
        assertFalse(relay.flowOf(id).capReached);
        assertEq(relay.flowOf(id).streamed, CAP - 360e6, "old room earned in full");
        assertEq(relay.flowOf(id).room, CAP, "room grows by the amendment");
        // The artisan does not check in: the new cap is reached 2 h after the extension, before the due time.
        _warp(WINDOW + 1);
        assertEq(stream.state(id), uint8(StreamState.CapReached));
        _cron();
        assertEq(_countRequests(PAUSE_SEL, id), 0);
    }

    // ——— L2: due times on the origin clock ———

    /// The reactive clock runs 1 h ahead of the escrow chain. Before the fix the relay compared CheckedIn.at (origin
    /// time) with its own block.timestamp and requested a pause 1 h too early (reverting, billed, attempt used).
    function test_B2_ReactiveClockAhead_NoPrematurePause() public {
        skew = 1 hours;
        uint256 id = _open(0, 10, CAP, 500, WINDOW);
        _warp(1 hours);
        _call(artisan, abi.encodeCall(stream.checkIn, (id)));
        assertEq(relay.originNow(), block.timestamp - 0, "origin clock read from CheckedIn.at");
        _warp(WINDOW - 30 minutes); // origin: 30 min before the due time; reactive: 30 min after it
        _cron();
        assertEq(_countRequests(PAUSE_SEL, id), 0, "not overdue on the escrow chain");
        _warp(30 minutes + 1);
        _cron();
        assertEq(_countRequests(PAUSE_SEL, id), 1);
        assertEq(_deliverPending(), 1, "delivered on time: the escrow accepts it");
        assertEq(stream.streamOf(id).state, uint8(StreamState.Paused));
    }

    /// The reactive clock runs 1 h behind: the relay is never late by the skew either.
    function test_B2_ReactiveClockBehind_PauseOnTime() public {
        vm.warp(block.timestamp + 1 days);
        skew = 0;
        uint256 id = _open(0, 10, CAP, 500, WINDOW);
        _warp(1 hours);
        // reactive clock 1 h behind for the check-in and every tick after it
        uint256 t = block.timestamp;
        vm.recordLogs();
        vm.prank(artisan);
        stream.checkIn(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.warp(t - 1 hours);
        vm.prank(SYSTEM_ADDR);
        relay.react(_record(logs[0], 99, 0));
        vm.warp(t + WINDOW + 1 - 1 hours); // origin: 1 s past the due time
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = relay.CRON_EMITTER();
        rec.topic0 = relay.cronTopic();
        rec.txHash = 1234;
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
        assertEq(_countRequests(PAUSE_SEL, id), 1, "requested at the origin due time, not 1 h later");
        vm.warp(t + WINDOW + 1);
        assertEq(_deliverPending(), 1);
    }

    /// The warranty end (origin time) is compared with the origin clock too.
    function test_B2_WarrantyOnOriginClock() public {
        skew = 1 hours;
        uint256 id = _open(0, 10, CAP, 500, 0);
        _warp(10 minutes);
        _call(payer, abi.encodeCall(stream.accept, (id))); // origin clock read from warrantyEndsAt - warranty
        assertEq(relay.originClock(), block.timestamp);
        _warp(WARRANTY - 30 minutes);
        _cron();
        assertEq(_countRequests(SETTLE_SEL, id), 0, "warranty not over on the escrow chain");
        _warp(30 minutes);
        _cron();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        assertEq(_deliverPending(), 1);
    }

    // ——— L3: stop() with a held retention, settled end to end by the relay ———

    function test_B3_StopWithRetention_RelaySettlesAfterWarranty() public {
        uint256 id = _open(360e6, 10_000, CAP, 500, WINDOW);
        _warp(10 hours);
        _call(payer, abi.encodeCall(stream.stop, (id)));
        uint256 held = usdc.balanceOf(address(stream));
        assertGt(held, 0, "earned retention held");
        StreamReactiveRelay.Entry memory e = relay.entryOf(id);
        assertTrue(e.accepted, "RetentionHeld forwarded: warranty watched");
        assertFalse(e.terminal, "StreamStopped does not close a stream holding a retention");
        assertTrue(e.listed);
        _warp(WARRANTY - 1);
        _cron();
        assertEq(_countRequests(SETTLE_SEL, id), 0);
        _warp(1);
        _cron();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        uint256 before = usdc.balanceOf(artisan);
        assertEq(_deliverPending(), 1);
        assertEq(usdc.balanceOf(artisan) - before, held, "held retention paid to the artisan");
        assertEq(stream.state(id), uint8(StreamState.Settled));
        assertTrue(relay.entryOf(id).terminal);
        assertFalse(relay.cronActive());
    }

    // ——— L8: zero retention settled at acceptance ———

    function test_B8_ZeroRetention_SettledAtAcceptance_NoCallback() public {
        uint256 id = _open(360e6, 10_000, CAP, 0, WINDOW);
        _warp(1 hours);
        vm.recordLogs();
        vm.prank(payer);
        stream.accept(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 settledLogs;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == IStreamEscrow.RetentionSettled.selector) {
                ++settledLogs;
                (uint256 amount) = abi.decode(logs[i].data, (uint256));
                assertEq(amount, 0);
            }
        }
        assertEq(settledLogs, 1, "RetentionSettled(0) emitted by accept");
        assertEq(stream.state(id), uint8(StreamState.Settled));
        assertEq(usdc.balanceOf(artisan), CAP);
        assertEq(usdc.balanceOf(address(stream)), 0);
        assertEq(stream.totalOwed(), 0);
        uint256 txHash = 777;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(stream) || !_isTracked(uint256(logs[i].topics[0]))) continue;
            vm.prank(SYSTEM_ADDR);
            relay.react(_record(logs[i], txHash, i));
        }
        assertTrue(relay.entryOf(id).terminal);
        assertEq(relay.listedCount() + relay.parkedCount(), 0);
        assertFalse(relay.cronActive());
        _warp(WARRANTY + 1);
        _cron();
        assertEq(_countRequests(SETTLE_SEL, id), 0, "no settleRetention callback moving 0");
    }

    function test_B8_ZeroRetention_TacitAcceptanceSettlesToo() public {
        uint256 id = _open(CAP, 0, CAP, 0, 0);
        _warp(stream.TACIT_ACCEPTANCE_DELAY());
        vm.prank(artisan);
        stream.completeByTacitAcceptance(id);
        assertEq(stream.state(id), uint8(StreamState.Settled));
        vm.prank(artisan);
        vm.expectRevert(abi.encodeWithSelector(IStreamEscrow.InvalidStreamState.selector, id, uint8(StreamState.Settled)));
        stream.claimRetention(id);
    }

    /// A non-zero retention keeps its warranty (unchanged behaviour).
    function test_B8_NonZeroRetention_StillUnderWarranty() public {
        uint256 id = _open(360e6, 10_000, CAP, 1, 0);
        _call(payer, abi.encodeCall(stream.accept, (id)));
        assertEq(stream.state(id), uint8(StreamState.Completed));
        assertEq(usdc.balanceOf(address(stream)), 360_000);
    }

    // ——— F2: StreamOpened before any payment event ———

    function test_F2_OpenEmitsStreamOpenedBeforePaymentCredited() public {
        // Use a dedicated escrow on a token that refuses the artisan, so the deposit share is credited.
        BlacklistToken tok = new BlacklistToken();
        IStreamEscrow esc = IStreamEscrow(address(new StreamEscrowHarnessDeployer().deploy(address(tok), address(proxy))));
        tok.mint(payer, CAP);
        vm.prank(payer);
        tok.approve(address(esc), CAP);
        tok.blockAddress(artisan);
        vm.recordLogs();
        vm.prank(payer);
        esc.open(artisan, 360e6, 10_000, CAP, 500, WARRANTY, WINDOW);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        int256 opened = -1;
        int256 credited = -1;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(esc)) continue;
            if (logs[i].topics[0] == IStreamEscrow.StreamOpened.selector) opened = int256(i);
            if (logs[i].topics[0] == IStreamEscrow.PaymentCredited.selector) credited = int256(i);
        }
        assertGe(opened, 0);
        assertGe(credited, 0, "deposit share credited (token refuses the artisan)");
        assertLt(opened, credited, "StreamOpened comes first");
    }
}

import {StreamEscrow} from "../src/StreamEscrow.sol";

/// @dev Deploys a StreamEscrow on another token for the F2 test.
contract StreamEscrowHarnessDeployer {
    function deploy(address token, address proxy) external returns (address) {
        StreamEscrow s = new StreamEscrow(token, proxy, address(0xBEEF));
        s.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        return address(s);
    }
}
