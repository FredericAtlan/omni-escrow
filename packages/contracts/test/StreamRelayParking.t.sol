// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {StreamState} from "../src/StreamTypes.sol";
import {StreamRelayBase} from "./StreamReactiveRelay.t.sol";

/// @notice Audit M1: paused streams leave the watch list, long warranties are parked behind a slow clock, so the
///         regular CRON can switch off.
contract StreamRelayParkingTest is StreamRelayBase {
    bytes4 internal constant PAUSE_SEL = bytes4(keccak256("pauseForAbsence(address,uint256)"));
    bytes4 internal constant SETTLE_SEL = bytes4(keccak256("settleRetention(address,uint256)"));
    uint256 internal constant CAP = 3_600e6;

    address internal payer = makeAddr("payer");
    address internal artisan = makeAddr("artisan");

    function setUp() public {
        vm.warp(1_000_000);
        vm.roll(100);
        _deployRelayStack();
        usdc.mint(payer, 100 * CAP);
        vm.prank(payer);
        usdc.approve(address(stream), type(uint256).max);
    }

    function _open(uint64 warranty, uint64 window) internal returns (uint256 id) {
        vm.recordLogs();
        vm.prank(payer);
        id = stream.open(artisan, 360e6, 10_000, CAP, 500, warranty, window);
        _forward();
    }

    function _as(address who, bytes memory data) internal {
        vm.recordLogs();
        vm.prank(who);
        (bool ok, bytes memory ret) = address(stream).call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
        _forward();
    }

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

    function test_M1_PayerPause_UnlistsAndCronOff_ResumeRelists() public {
        uint256 id = _open(30 days, 1 days);
        assertTrue(relay.cronActive());
        _as(payer, abi.encodeCall(stream.pause, (id)));
        assertEq(relay.listedCount(), 0, "paused stream unlisted");
        assertFalse(relay.cronActive(), "CRON off while only paused streams exist");
        assertFalse(relay.entryOf(id).listed);
        _as(payer, abi.encodeCall(stream.resume, (id)));
        assertEq(relay.listedCount(), 1, "re-listed on StreamResumed");
        assertTrue(relay.cronActive());
    }

    function test_M1_AbsencePause_UnlistsAndCronOff_CheckInRelists() public {
        uint256 id = _open(30 days, 1 days);
        vm.warp(block.timestamp + 1 days + 1);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), 1);
        _deliverPending();
        assertEq(stream.streamOf(id).state, uint8(StreamState.Paused));
        assertEq(relay.listedCount(), 0, "absence pause unlisted");
        assertFalse(relay.cronActive());
        vm.warp(block.timestamp + 10 days);
        _tick();
        assertEq(_countRequests(PAUSE_SEL, id), 1, "no further request while paused");
        _as(artisan, abi.encodeCall(stream.checkIn, (id)));
        assertEq(relay.listedCount(), 1, "re-listed on CheckedIn");
        assertTrue(relay.cronActive());
    }

    function test_M1_LongWarranty_ParkedSlowClock_ThenSettled_AllOff() public {
        uint256 id = _open(730 days, 0);
        _as(payer, abi.encodeCall(stream.accept, (id)));
        assertEq(relay.listedCount(), 0);
        assertEq(relay.parkedCount(), 1, "730-day warranty parked");
        assertTrue(relay.entryOf(id).parked);
        assertFalse(relay.cronActive(), "regular CRON stays off");
        assertTrue(relay.slowCronActive(), "slow clock on");
        assertEq(sys.subscriptionsTo(relay.SLOW_CRON_TOPIC0()), 1);

        // Slow ticks far from the end: still parked, no request.
        vm.warp(block.timestamp + 365 days);
        _slowTick();
        assertEq(relay.parkedCount(), 1);
        assertEq(sys.callbackCount(), 0);

        // Within PARK_HORIZON of the end: moved to the watch list, regular CRON on, slow clock off.
        vm.warp(stream.warrantyEndsAt(id) - relay.PARK_HORIZON());
        _slowTick();
        assertEq(relay.parkedCount(), 0);
        assertEq(relay.listedCount(), 1);
        assertTrue(relay.cronActive());
        assertFalse(relay.slowCronActive());

        vm.warp(stream.warrantyEndsAt(id));
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        assertEq(_deliverPending(), 1);
        assertEq(stream.streamOf(id).state, uint8(StreamState.Settled));
        _tick();
        assertFalse(relay.cronActive(), "nothing left: CRON off");
        assertFalse(relay.slowCronActive());
    }

    function test_M1_ParkedClaimedByArtisan_UnparkedAndSlowOff() public {
        uint256 id = _open(730 days, 1 days);
        _as(payer, abi.encodeCall(stream.accept, (id)));
        assertEq(relay.parkedCount(), 1);
        vm.warp(stream.retentionClaimableAt(id));
        _as(artisan, abi.encodeCall(stream.claimRetention, (id)));
        assertTrue(relay.entryOf(id).terminal);
        assertEq(relay.parkedCount(), 0);
        assertFalse(relay.slowCronActive());
        assertFalse(relay.cronActive());
    }

    function test_M1_ShortWarranty_ListedDirectly() public {
        uint256 id = _open(1 days, 0);
        _as(payer, abi.encodeCall(stream.accept, (id)));
        assertEq(relay.parkedCount(), 0);
        assertEq(relay.listedCount(), 1);
        assertFalse(relay.slowCronActive());
    }

    function test_M1_UnknownCronTopicStillRejected() public {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = relay.CRON_EMITTER();
        rec.topic0 = relay.CRON1_TOPIC0();
        rec.txHash = 99;
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert();
        relay.react(rec);
    }
}
