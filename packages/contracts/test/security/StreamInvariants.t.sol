// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamTestBase} from "../utils/StreamTestBase.sol";
import {StreamHandler} from "./StreamHandler.sol";
import {StreamEscrow} from "../../src/StreamEscrow.sol";
import {IStreamEscrow} from "../../src/interfaces/IStreamEscrow.sol";
import {BlacklistToken} from "../mocks/BlacklistToken.sol";

/// @title Continuous payment — conservation of funds under random action sequences (token blacklist included)
/// @notice For each stream: paid to the artisan + refunded to the payer + credits pending + still held = locked, where
///         - locked   comes from the call arguments (open cap + successful extensions), not from the contract;
///         - paid     is the real token balance of the stream's dedicated artisan;
///         - refunded is the real token balance of the stream's dedicated payer minus what it kept (FUND_EACH - locked);
///         - credits  come from the PaymentCredited / CreditWithdrawn logs of the dedicated payer and artisan;
///         - held     is the handler's ledger of the real contract balance variations caused by the stream, minus
///                    its pending credits (still in the contract, but owed to a recipient).
///         Globally: the real contract balance = sum of held + sum of credits. No stream has paid or credited its
///         artisan more than cap - retention before settlement. Only then are the contract's own records (cap,
///         withdrawn, refunded, credits) compared with the measurements.
contract StreamInvariantsTest is StreamTestBase {
    StreamHandler internal handler;
    BlacklistToken internal bl;

    function setUp() public override {
        super.setUp();
        // The invariant suite runs on a token with a blacklist, so the push-or-credit path is exercised.
        bl = new BlacklistToken();
        stream = new StreamEscrow(address(bl), address(proxy), reactiveContract);
        stream.setCallbackFee(0); // callback fee (M4) tested in StreamAuditV3.t.sol
        handler = new StreamHandler(stream, bl, address(proxy), reactiveContract);
        targetContract(address(handler));
    }

    struct M {
        uint256 locked;
        uint256 paid;
        uint256 refunded;
        uint256 creditA;
        uint256 creditP;
        uint256 held;
    }

    /// @dev Independent measurement of stream number n (no contract field used, no term derived from the others).
    function _measure(uint256 n) internal view returns (uint256 id, M memory m) {
        id = handler.ids(n);
        m.locked = handler.lockedArgs(id);
        m.paid = bl.balanceOf(handler.artisanAt(n));
        uint256 payerBal = bl.balanceOf(handler.payerAt(n));
        uint256 fund = handler.FUND_EACH();
        assertGe(payerBal + m.locked, fund, "payer never sent more than it asked to lock");
        m.refunded = payerBal + m.locked - fund;
        m.creditA = handler.creditArtisanLedger(id);
        m.creditP = handler.creditPayerLedger(id);
        uint256 inContract = handler.heldLedger(id);
        assertGe(inContract, m.creditA + m.creditP, "credits are still in the contract");
        m.held = inContract - m.creditA - m.creditP;
    }

    /// @notice Conservation per stream, with every term measured independently.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 60
    function invariant_perStreamConservation() public view {
        uint256 n = handler.idsLength();
        uint256 sumInContract;
        for (uint256 i; i < n; ++i) {
            (uint256 id, M memory m) = _measure(i);
            sumInContract += m.held + m.creditA + m.creditP;
            assertEq(m.paid + m.refunded + m.creditA + m.creditP + m.held, m.locked, "paid+refunded+credits+held");
            // The contract's own records agree with what was measured.
            IStreamEscrow.Stream memory s = stream.streamOf(id);
            assertEq(s.cap, m.locked, "recorded cap == locked by the payer");
            assertEq(s.withdrawn, m.paid + m.creditA, "recorded withdrawn == artisan balance + artisan credit");
            assertEq(s.refunded, m.refunded + m.creditP, "recorded refunded == payer refunds + payer credit");
            assertEq(stream.credits(handler.artisanAt(i)), m.creditA, "artisan credit == logged credit");
            assertEq(stream.credits(handler.payerAt(i)), m.creditP, "payer credit == logged credit");
            // M1 conservation: payer refund + artisan withdrawn + amount held == deposited, in every state.
            assertEq(s.refunded + s.withdrawn + m.held, s.cap, "refunded + withdrawn + held == deposited");
            if (s.state == 4) {
                assertEq(m.held, 0, "settled stream holds nothing");
            } else if (s.state == 2) {
                assertEq(m.held, stream.retainedNow(id), "stopped stream holds exactly the earned retention");
                assertEq(s.refunded, s.cap - stream.earnedNow(id), "payer refunded exactly the unearned part");
            } else {
                assertGe(m.held, s.retention, "an open or completed stream still holds at least the retention");
            }
        }
        assertEq(sumInContract, bl.balanceOf(address(stream)), "sum of per-stream ledger == real contract balance");
    }

    /// @notice B10 1C: token.balanceOf(escrow) == sum of held + sum of credits.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 60
    function invariant_globalBalance() public view {
        uint256 n = handler.idsLength();
        uint256 measuredHeld;
        uint256 measuredCredits;
        uint256 recordedHeld;
        uint256 recordedCredits;
        for (uint256 i; i < n; ++i) {
            (uint256 id, M memory m) = _measure(i);
            measuredHeld += m.held;
            measuredCredits += m.creditA + m.creditP;
            IStreamEscrow.Stream memory s = stream.streamOf(id);
            recordedHeld += s.cap - s.withdrawn - s.refunded;
            recordedCredits += stream.credits(handler.artisanAt(i)) + stream.credits(handler.payerAt(i));
        }
        uint256 bal = bl.balanceOf(address(stream));
        assertEq(bal, measuredHeld + measuredCredits, "balance == sum held + sum credits (measured)");
        assertEq(bal, recordedHeld + recordedCredits, "balance == sum held + sum credits (contract records)");
        assertEq(measuredHeld, recordedHeld, "held measured == held recorded");
        assertEq(stream.totalOwed(), bal, "totalOwed (on-chain conservation view) == balance");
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
                uint256 artisanTotal = bl.balanceOf(handler.artisanAt(i)) + handler.creditArtisanLedger(id);
                assertLe(artisanTotal, s.cap - s.retention, "artisan paid + credited <= cap - retention");
                assertLe(stream.owedNow(id), s.cap - s.retention);
            }
        }
    }
}
