// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {StreamState} from "../src/StreamTypes.sol";
import {StreamRelayBase} from "./StreamReactiveRelay.t.sol";

/// @title Audit v3 M7 with the stream relay: a retention held on stop is watched like one held on accept (parked
///        behind the slow clock when the warranty is long, settled by Reactive at its end); a stop that holds nothing
///        leaves nothing watched.
contract StreamStopRetentionRelayTest is StreamRelayBase {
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

    function _open(uint16 bps, uint64 warranty) internal returns (uint256 id) {
        vm.recordLogs();
        vm.prank(payer);
        id = stream.open(artisan, 360e6, 10_000, CAP, bps, warranty, 0);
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

    function test_M7_StopLongWarranty_Parked_ThenSettledByReactive() public {
        uint256 id = _open(500, 730 days);
        vm.warp(block.timestamp + 100_000);
        _as(payer, abi.encodeCall(stream.stop, (id)));
        uint256 held = stream.retainedNow(id);
        assertGt(held, 0);
        assertEq(stream.totalOwed(), held);
        assertTrue(relay.entryOf(id).parked, "long warranty on stop: parked like on accept");
        assertEq(relay.parkedCount(), 1);
        assertFalse(relay.cronActive());
        assertTrue(relay.slowCronActive());

        vm.warp(stream.warrantyEndsAt(id) - relay.PARK_HORIZON());
        _slowTick();
        assertEq(relay.parkedCount(), 0);
        assertEq(relay.listedCount(), 1);
        vm.warp(stream.warrantyEndsAt(id));
        _tick();
        assertEq(_countRequests(SETTLE_SEL, id), 1);
        assertEq(_deliverPending(), 1);
        assertEq(stream.streamOf(id).state, uint8(StreamState.Settled));
        assertEq(stream.totalOwed(), 0);
        assertEq(usdc.balanceOf(address(stream)), 0);
        _tick();
        assertFalse(relay.cronActive());
        assertFalse(relay.slowCronActive());
    }

    function test_M7_StopShortWarranty_ListedThenSettled() public {
        uint256 id = _open(500, 1 days);
        vm.warp(block.timestamp + 10_000);
        _as(payer, abi.encodeCall(stream.stop, (id)));
        assertEq(relay.parkedCount(), 0);
        assertEq(relay.listedCount(), 1, "short warranty: watched directly");
        vm.warp(stream.warrantyEndsAt(id));
        _tick();
        assertEq(_deliverPending(), 1);
        assertEq(stream.streamOf(id).state, uint8(StreamState.Settled));
        assertEq(stream.totalOwed(), 0);
    }

    function test_M7_StopZeroRetention_NothingWatched() public {
        uint256 id = _open(0, 730 days);
        vm.warp(block.timestamp + 10_000);
        _as(payer, abi.encodeCall(stream.stop, (id)));
        assertEq(stream.totalOwed(), 0);
        assertTrue(relay.entryOf(id).terminal, "nothing held: the entry is closed");
        assertEq(relay.parkedCount(), 0);
        assertEq(relay.listedCount(), 0);
        assertFalse(relay.cronActive());
        assertFalse(relay.slowCronActive());
    }
}
