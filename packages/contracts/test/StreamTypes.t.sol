// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {StreamState, PauseReason, StreamTypes} from "../src/StreamTypes.sol";

/// @notice Pure library: exact transition table, formulas, bounds and rounding.
contract StreamTypesTest is Test {
    function test_EnumValues_AreStable() public pure {
        assertEq(uint8(StreamState.Active), 0);
        assertEq(uint8(StreamState.Paused), 1);
        assertEq(uint8(StreamState.Stopped), 2);
        assertEq(uint8(StreamState.Completed), 3);
        assertEq(uint8(StreamState.Settled), 4);
        assertEq(uint8(StreamState.CapReached), 5, "CapReached appended last, existing codes unchanged");
        assertEq(uint8(PauseReason.None), 0);
        assertEq(uint8(PauseReason.ByPayer), 1);
        assertEq(uint8(PauseReason.ForAbsence), 2);
    }

    function _allowed(uint8 f, uint8 t) internal pure returns (bool) {
        // Active <-> Paused, Active|Paused -> Stopped, Active|Paused -> Completed, Active -> CapReached,
        // CapReached -> Completed|Stopped|Active, Completed -> Settled.
        if (f == 0) return t == 1 || t == 2 || t == 3 || t == 5;
        if (f == 1) return t == 0 || t == 2 || t == 3;
        if (f == 3) return t == 4;
        if (f == 2) return t == 4; // M1: Stopped holding an earned retention -> Settled after the warranty.
        if (f == 5) return t == 3 || t == 2 || t == 0;
        return false;
    }

    /// @notice All 36 pairs: exactly the 12 allowed transitions, everything else (any exit from Settled, any exit
    ///         from Stopped but Settled, self-loops, Completed -> Stopped, Paused -> CapReached,
    ///         CapReached -> Settled|Paused) refused.
    function test_TransitionTable_IsExact() public pure {
        uint256 allowedCount;
        for (uint8 f; f < 6; ++f) {
            for (uint8 t; t < 6; ++t) {
                bool got = StreamTypes.canTransition(StreamState(f), StreamState(t));
                assertEq(got, _allowed(f, t));
                if (got) ++allowedCount;
            }
        }
        assertEq(allowedCount, 12);
    }

    /// @notice B10 security fix: the cap reached by time is not a reception.
    function test_Transitions_CapReached() public pure {
        assertTrue(StreamTypes.canTransition(StreamState.Active, StreamState.CapReached));
        assertTrue(StreamTypes.canTransition(StreamState.CapReached, StreamState.Completed), "accept");
        assertTrue(StreamTypes.canTransition(StreamState.CapReached, StreamState.Stopped), "stop before accept");
        assertTrue(StreamTypes.canTransition(StreamState.CapReached, StreamState.Active), "extend");
        assertFalse(StreamTypes.canTransition(StreamState.CapReached, StreamState.Settled), "no settlement before accept");
        assertFalse(StreamTypes.canTransition(StreamState.CapReached, StreamState.Paused));
        assertFalse(StreamTypes.canTransition(StreamState.CapReached, StreamState.CapReached));
        assertFalse(StreamTypes.canTransition(StreamState.Paused, StreamState.CapReached), "nothing flows while paused");
        assertFalse(StreamTypes.canTransition(StreamState.Completed, StreamState.CapReached));
        assertFalse(StreamTypes.isTerminal(StreamState.CapReached));
    }

    function test_Transitions_TerminalStatesHaveNoExit() public pure {
        for (uint8 t; t < 6; ++t) {
            // M1: the only exit from Stopped is the settlement of an earned retention after the warranty.
            assertEq(StreamTypes.canTransition(StreamState.Stopped, StreamState(t)), t == uint8(StreamState.Settled));
            assertFalse(StreamTypes.canTransition(StreamState.Settled, StreamState(t)));
        }
        assertFalse(StreamTypes.canTransition(StreamState.Completed, StreamState.Stopped));
        assertFalse(StreamTypes.canTransition(StreamState.Completed, StreamState.Active));
        assertTrue(StreamTypes.isTerminal(StreamState.Stopped));
        assertTrue(StreamTypes.isTerminal(StreamState.Settled));
        assertFalse(StreamTypes.isTerminal(StreamState.Active));
        assertFalse(StreamTypes.isTerminal(StreamState.Paused));
        assertFalse(StreamTypes.isTerminal(StreamState.Completed));
    }

    function test_RetentionOf_RoundsUp() public pure {
        assertEq(StreamTypes.retentionOf(3_600e6, 500), 180e6);
        assertEq(StreamTypes.retentionOf(1_000_000, 500), 50_000);
        assertEq(StreamTypes.retentionOf(1_000_001, 500), 50_001);
        assertEq(StreamTypes.retentionOf(1, 1), 1);
        assertEq(StreamTypes.retentionOf(1, 2_000), 1);
        assertEq(StreamTypes.retentionOf(5, 2_000), 1);
        assertEq(StreamTypes.retentionOf(6, 2_000), 2);
        assertEq(StreamTypes.retentionOf(123_456, 0), 0);
        assertEq(StreamTypes.MAX_RETENTION_BPS, 2_000);
    }

    function test_Owed_CappedAtCapMinusRetention() public pure {
        // 360 + 0.01/s, cap 3600, retention 180.
        assertEq(StreamTypes.owed(360e6, 10_000, 0, 3_600e6, 180e6), 360e6);
        assertEq(StreamTypes.owed(360e6, 10_000, 36_000, 3_600e6, 180e6), 720e6);
        assertEq(StreamTypes.owed(360e6, 10_000, 306_000, 3_600e6, 180e6), 3_420e6);
        assertEq(StreamTypes.owed(360e6, 10_000, 306_001, 3_600e6, 180e6), 3_420e6);
        assertEq(StreamTypes.owed(360e6, 10_000, type(uint256).max, 3_600e6, 180e6), 3_420e6);
        assertEq(StreamTypes.owed(0, type(uint256).max, type(uint256).max, 100, 20), 80);
        assertEq(StreamTypes.owed(80, 7, 1, 100, 20), 80);
        assertEq(StreamTypes.owed(0, 0, 1_000, 100, 20), 0);
    }

    function test_ActiveEnd_BoundedByCheckInDue() public pure {
        assertEq(StreamTypes.activeEnd(500, 100, 0), 500);
        assertEq(StreamTypes.activeEnd(500, 100, 400), 500);
        assertEq(StreamTypes.activeEnd(500, 100, 399), 499);
        assertEq(StreamTypes.activeEnd(500, 100, 50), 150);
        assertEq(StreamTypes.activeEnd(500, 100, type(uint64).max), 500);
    }

    function test_Accrued_ReachesRoomAtRoundedUpSecond() public pure {
        (uint256 a, bool r, uint64 at) = StreamTypes.accrued(0, 10, 3, 100, 103);
        assertEq(a, 9);
        assertFalse(r);
        assertEq(at, 0);
        (a, r, at) = StreamTypes.accrued(0, 10, 3, 100, 104);
        assertEq(a, 10);
        assertTrue(r);
        assertEq(at, 104);
        (a, r, at) = StreamTypes.accrued(9, 10, 3, 200, 1_000);
        assertEq(a, 10);
        assertTrue(r);
        assertEq(at, 201);
        (a, r,) = StreamTypes.accrued(4, 10, 0, 100, 1_000);
        assertEq(a, 4);
        assertFalse(r);
        (a, r,) = StreamTypes.accrued(4, 10, 3, 100, 100);
        assertEq(a, 4);
        assertFalse(r);
    }

    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_RetentionOf_IsCeil(uint256 cap, uint16 bps) public pure {
        cap = bound(cap, 0, 1e30);
        bps = uint16(bound(bps, 0, 2_000));
        uint256 r = StreamTypes.retentionOf(cap, bps);
        assertGe(r * 10_000, cap * bps);
        if (r > 0) assertLt((r - 1) * 10_000, cap * bps);
        assertLe(r, cap);
    }

    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_Owed_MatchesClosedFormAndIsMonotone(
        uint256 deposit,
        uint256 rate,
        uint256 secs,
        uint256 more,
        uint256 cap,
        uint16 bps
    ) public pure {
        cap = bound(cap, 1, 1e24);
        bps = uint16(bound(bps, 0, 2_000));
        uint256 ret = StreamTypes.retentionOf(cap, bps);
        deposit = bound(deposit, 0, cap - ret);
        rate = bound(rate, 0, 1e18);
        secs = bound(secs, 0, 1e10);
        more = bound(more, 0, 1e10);
        uint256 o = StreamTypes.owed(deposit, rate, secs, cap, ret);
        uint256 raw = deposit + rate * secs;
        assertEq(o, raw < cap - ret ? raw : cap - ret);
        assertLe(o, cap - ret);
        assertGe(StreamTypes.owed(deposit, rate, secs + more, cap, ret), o);
    }
}
