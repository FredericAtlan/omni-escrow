// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {StreamRelayBase} from "./StreamReactiveRelay.t.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {StreamState, PauseReason} from "../src/StreamTypes.sol";

/// @title Local simulation of the P4 real run ("I buy the kit and hire the trades"), no network, no key file
/// @notice Validated table (budget 1.00 test USDC = 1,000,000 units, 1 day = 1 minute):
///         streams  : 1 Excavation crew (2 days x 0.05, cap 0.10) · 8 Landscaper (3 days x 0.033, cap 0.10);
///         escrows  : one DAOEscrow per task step (2 Mason 0.07, 3 Plumber 0.07, 4 Mason 0.05, 5 Electrician 0.06,
///                    6 Liner fitter 0.05, 7 Installer 0.05), approved by the homeowner (designated signer);
///         purchases: 8 direct purchases, 0.45 in total, paid on delivery before their step.
///         Incident: the Landscaper stops checking in on day 2; the relay pauses the stream for absence; the homeowner
///         stops it (he keeps what flowed); a second Landscaper takes over by the second and finishes.
///         Rates are rounded UP to whole units per second (0.05/day -> 834/s, 0.033/day -> 550/s): the cap bounds pay.
contract StreamP4SimTest is StreamRelayBase {
    uint256 internal constant BUDGET = 1_000_000;
    uint64 internal constant DAY = 60;

    uint256 internal homeownerPk = 0xA11CE;
    address internal homeowner;
    /// @dev Who approves: a key distinct from the homeowner's (control audit, SignerIsPayer).
    uint256 internal approverPk = 0xA99A0E;
    address internal approver;
    address internal escrowRelay = makeAddr("escrowRelay");
    ProofVerifier internal verifier;
    DAOEscrow internal escrow;

    uint256 internal stepsDone;
    uint256 internal purchasesTotal;
    uint256 internal purchasesCount;
    uint256 internal paidToTrades;

    function setUp() public {
        vm.warp(2_000_000);
        vm.roll(1_000);
        _deployRelayStack();
        address predicted = vm.computeCreateAddress(address(this), uint256(vm.getNonce(address(this))) + 1);
        verifier = new ProofVerifier(predicted);
        escrow = new DAOEscrow(address(verifier), address(usdc), address(proxy), escrowRelay);
        escrow.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol
        homeowner = vm.addr(homeownerPk);
        approver = vm.addr(approverPk);
        usdc.mint(homeowner, BUDGET);
        vm.startPrank(homeowner);
        usdc.approve(address(stream), type(uint256).max);
        usdc.approve(address(escrow), type(uint256).max);
        vm.stopPrank();
    }

    function _buy(string memory label, uint256 amount) internal {
        address supplier = makeAddr(label);
        vm.prank(homeowner);
        usdc.transfer(supplier, amount);
        assertEq(usdc.balanceOf(supplier), amount, label);
        purchasesTotal += amount;
        ++purchasesCount;
    }

    /// @dev One task step: the homeowner locks, Who approves signs, the relay's release is delivered.
    function _task(string memory trade, uint256 amount) internal {
        address artisan = makeAddr(trade);
        uint256 before = usdc.balanceOf(artisan);
        vm.prank(homeowner);
        uint256 id = escrow.lock(artisan, amount, approver, uint64(block.timestamp + 1 days));
        bytes32 proofHash = keccak256(abi.encode("P4", trade, id));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(approverPk, verifier.digest(id, proofHash));
        verifier.submitProof(id, proofHash, abi.encodePacked(r, s, v));
        vm.prank(address(proxy));
        escrow.releaseFunds(escrowRelay, id, proofHash);
        assertEq(usdc.balanceOf(artisan) - before, amount, trade);
        paidToTrades += amount;
        ++stepsDone;
    }

    function _checkIn(address artisan, uint256 id) internal {
        vm.recordLogs();
        vm.prank(artisan);
        stream.checkIn(id);
        _forward();
    }

    function _openStream(address artisan, uint256 rate, uint256 cap) internal returns (uint256 id) {
        vm.recordLogs();
        vm.prank(homeowner);
        id = stream.open(artisan, 0, rate, cap, 0, 0, DAY);
        _forward();
    }

    function _payer(bytes memory data) internal {
        vm.recordLogs();
        vm.prank(homeowner);
        (bool ok,) = address(stream).call(data);
        assertTrue(ok);
        _forward();
    }

    function test_C7_P4Run_EndToEnd() public {
        // 1 Setting out & excavation — Excavation crew, by the day (2 days x 0.05, cap 0.10).
        address crew = makeAddr("Excavation crew");
        uint256 dig = _openStream(crew, 834, 100_000);
        for (uint256 i; i < 4; ++i) {
            vm.warp(block.timestamp + 30);
            if (stream.state(dig) == uint8(StreamState.Active)) _checkIn(crew, dig);
        }
        vm.warp(block.timestamp + DAY);
        assertEq(stream.state(dig), uint8(StreamState.CapReached), "cap reached by time: not a reception");
        _payer(abi.encodeCall(stream.accept, (dig)));
        assertEq(usdc.balanceOf(crew), 100_000);
        paidToTrades += 100_000;
        _tick();
        _deliverPending();
        assertEq(stream.state(dig), uint8(StreamState.Settled), "zero retention settled at acceptance (L8)");
        ++stepsDone;

        // 2 Floor slab & walls — kit and concrete delivered first.
        _buy("Pool kit (panels) & fittings to seal", 120_000);
        _buy("Concrete, rebar, drainage gravel", 50_000);
        _task("Mason", 70_000);
        // 3 Plumbing & pressure test.
        _buy("PVC pressure pipes & fittings", 30_000);
        _task("Plumber", 70_000);
        // 4 Backfill & coping beam.
        _task("Mason", 50_000);
        // 5 Electrical.
        _buy("Buried cable, switch box, 2 lights", 30_000);
        _task("Electrician", 60_000);
        // 6 Liner & filling.
        _buy("Liner", 50_000);
        _task("Liner fitter", 50_000);
        // 7 Plant room: filtration & heat pump.
        _buy("Pump & sand filter", 50_000);
        _buy("Heat pump", 70_000);
        _task("Installer", 50_000);

        // 8 Coping, paving & garden — Landscaper by the day (3 days x 0.033, cap 0.10).
        _buy("Coping, paving, plants", 50_000);
        address land1 = makeAddr("Landscaper");
        uint256 g1 = _openStream(land1, 550, 100_000);
        vm.warp(block.timestamp + DAY - 1);
        _checkIn(land1, g1); // day 1: on time
        // Day 2: no check-in. The relay detects the absence once the window is over.
        vm.warp(block.timestamp + DAY);
        _tick();
        assertEq(sys.callbackCount() - delivered, 0, "not overdue yet");
        vm.warp(block.timestamp + 1);
        _tick();
        _tick();
        assertEq(_deliverPending(), 1, "exactly one pauseForAbsence delivered");
        assertEq(stream.state(g1), uint8(StreamState.Paused), "Paused by Reactive - no check-in");
        assertEq(stream.streamOf(g1).pauseReason, uint8(PauseReason.ForAbsence));
        uint256 kept = stream.owedNow(g1);
        assertEq(kept, 550 * (2 * DAY - 1), "paid up to the missed due time only");

        // The homeowner stops it: the landscaper keeps what flowed, the rest comes back.
        uint256 back0 = usdc.balanceOf(homeowner);
        _payer(abi.encodeCall(stream.stop, (g1)));
        assertEq(stream.state(g1), uint8(StreamState.Stopped));
        assertEq(usdc.balanceOf(land1), kept);
        uint256 returned = usdc.balanceOf(homeowner) - back0;
        assertEq(returned, 100_000 - kept);
        assertTrue(relay.entryOf(g1).terminal, "stopped stream no longer watched");
        paidToTrades += kept;

        // A second landscaper takes over by the second with what came back, and finishes.
        address land2 = makeAddr("Second landscaper");
        uint256 g2 = _openStream(land2, 550, returned);
        while (stream.state(g2) == uint8(StreamState.Active)) {
            vm.warp(block.timestamp + 30);
            if (stream.state(g2) == uint8(StreamState.Active)) _checkIn(land2, g2);
        }
        assertEq(stream.state(g2), uint8(StreamState.CapReached));
        _payer(abi.encodeCall(stream.accept, (g2)));
        assertEq(usdc.balanceOf(land2), returned);
        paidToTrades += returned;
        _tick();
        _deliverPending();
        assertEq(stream.state(g2), uint8(StreamState.Settled));
        ++stepsDone;

        // Outcome.
        assertEq(stepsDone, 8, "8 steps");
        assertEq(purchasesCount, 8, "8 direct purchases");
        assertEq(purchasesTotal, 450_000, "0.45 of materials");
        assertEq(paidToTrades, 550_000, "0.55 of labour");
        uint256 leftWithHomeowner = usdc.balanceOf(homeowner);
        assertEq(paidToTrades + purchasesTotal + leftWithHomeowner, BUDGET, "paid + returned == budget");
        assertEq(usdc.balanceOf(address(stream)), 0, "stream contract holds nothing");
        assertEq(usdc.balanceOf(address(escrow)), 0, "escrow contract holds nothing");
        assertEq(relay.openCount(), 0, "relay watches nothing any more");
    }
}
