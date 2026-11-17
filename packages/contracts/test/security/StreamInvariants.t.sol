// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamTestBase} from "../utils/StreamTestBase.sol";
import {StreamHandler} from "./StreamHandler.sol";
import {IStreamEscrow} from "../../src/interfaces/IStreamEscrow.sol";

/// @title Continuous payment — conservation of funds under random action sequences
/// @notice For each stream: paid to the artisan + refunded to the payer + still held = locked, where
///         - locked   comes from the call arguments (open cap + successful extensions), not from the contract;
///         - paid     is the real token balance of the stream's dedicated artisan;
///         - refunded is the real token balance of the stream's dedicated payer minus what it kept (FUND_EACH - locked).
///         Globally: the real contract balance = sum of what each stream still holds, computed from those real
///         balances. No stream has paid its artisan more than cap - retention before settlement (real balance).
///         Only then are the contract's own records (cap, withdrawn, refunded) compared with the measurements.
contract StreamInvariantsTest is StreamTestBase {
    StreamHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new StreamHandler(stream, usdc, address(proxy), reactiveContract);
        targetContract(address(handler));
    }

    struct M {
        uint256 locked;
        uint256 paid;
        uint256 refunded;
        uint256 held;
    }

    /// @dev Independent measurement of stream number n (no contract field used).
    function _measure(uint256 n) internal view returns (uint256 id, M memory m) {
        id = handler.ids(n);
        m.locked = handler.lockedArgs(id);
        m.paid = usdc.balanceOf(handler.artisanAt(n));
        uint256 payerBal = usdc.balanceOf(handler.payerAt(n));
        uint256 fund = handler.FUND_EACH();
        assertGe(payerBal + m.locked, fund, "payer never sent more than it asked to lock");
        m.refunded = payerBal + m.locked - fund;
        assertGe(m.locked, m.paid + m.refunded, "paid + refunded never exceed locked");
        m.held = m.locked - m.paid - m.refunded;
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 60
    function invariant_perStreamConservation() public view {
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            (uint256 id, M memory m) = _measure(i);
            assertEq(m.paid + m.refunded + m.held, m.locked, "paid + refunded + held == locked");
            // The contract's own records agree with what was measured.
            IStreamEscrow.Stream memory s = stream.streamOf(id);
            assertEq(s.cap, m.locked, "recorded cap == locked by the payer");
            assertEq(s.withdrawn, m.paid, "recorded withdrawn == artisan balance");
            assertEq(s.refunded, m.refunded, "recorded refunded == payer refunds");
            if (s.state == 2 || s.state == 4) assertEq(m.held, 0, "terminal stream holds nothing");
            else assertGe(m.held, s.retention, "an open or completed stream still holds at least the retention");
        }
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 60
    function invariant_globalBalance() public view {
        uint256 n = handler.idsLength();
        uint256 measuredHeld;
        uint256 recordedHeld;
        for (uint256 i; i < n; ++i) {
            (uint256 id, M memory m) = _measure(i);
            measuredHeld += m.held;
            IStreamEscrow.Stream memory s = stream.streamOf(id);
            recordedHeld += s.cap - s.withdrawn - s.refunded;
        }
        uint256 bal = usdc.balanceOf(address(stream));
        assertEq(bal, measuredHeld, "contract balance == sum held (measured from real balances)");
        assertEq(bal, recordedHeld, "contract balance == sum held (contract records)");
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 60
    function invariant_neverOverpaysBeforeSettlement() public view {
        assertEq(handler.owedDecreased(), 0, "owedNow monotone while open");
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            uint256 id = handler.ids(i);
            IStreamEscrow.Stream memory s = stream.streamOf(id);
            if (stream.state(id) != 4) {
                uint256 artisanBal = usdc.balanceOf(handler.artisanAt(i));
                assertLe(artisanBal, s.cap - s.retention, "real artisan balance <= cap - retention before settlement");
                assertLe(stream.owedNow(id), s.cap - s.retention);
            }
        }
    }
}
