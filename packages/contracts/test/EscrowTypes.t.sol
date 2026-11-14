// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {
    EscrowState,
    Escrow,
    EscrowTypes,
    DeadlineInPast,
    ZeroSigner,
    NotEscrowDAO,
    DeadlineNotReached,
    NotLocked,
    AlreadyRefunded,
    MilestoneAlreadyVerified,
    OnlyEscrow
} from "../src/EscrowTypes.sol";

contract EscrowTypesTest is Test {
    function test_EnumValues_AreStable() public pure {
        assertEq(uint8(EscrowState.Locked), 0);
        assertEq(uint8(EscrowState.ProofSubmitted), 1);
        assertEq(uint8(EscrowState.Released), 2);
        assertEq(uint8(EscrowState.Refunded), 3);
    }

    function test_Labels() public pure {
        assertEq(EscrowTypes.label(EscrowState.Locked), "LOCKED");
        assertEq(EscrowTypes.label(EscrowState.ProofSubmitted), "PROOF_SUBMITTED");
        assertEq(EscrowTypes.label(EscrowState.Released), "RELEASED");
        assertEq(EscrowTypes.label(EscrowState.Refunded), "REFUNDED");
    }

    function test_Transitions_ReleaseAndRefundAreExclusive() public pure {
        assertTrue(EscrowTypes.canTransition(EscrowState.Locked, EscrowState.ProofSubmitted));
        assertTrue(EscrowTypes.canTransition(EscrowState.ProofSubmitted, EscrowState.Released));
        assertTrue(EscrowTypes.canTransition(EscrowState.Locked, EscrowState.Refunded));

        assertFalse(EscrowTypes.canTransition(EscrowState.ProofSubmitted, EscrowState.Refunded));
        assertFalse(EscrowTypes.canTransition(EscrowState.Released, EscrowState.Refunded));
        assertFalse(EscrowTypes.canTransition(EscrowState.Refunded, EscrowState.Released));
        assertFalse(EscrowTypes.canTransition(EscrowState.Refunded, EscrowState.Locked));
        assertFalse(EscrowTypes.canTransition(EscrowState.Released, EscrowState.Locked));
        assertFalse(EscrowTypes.canTransition(EscrowState.Locked, EscrowState.Locked));
        assertFalse(EscrowTypes.canTransition(EscrowState.Locked, EscrowState.Released));
    }

    function test_IsTerminal() public pure {
        assertFalse(EscrowTypes.isTerminal(EscrowState.Locked));
        assertFalse(EscrowTypes.isTerminal(EscrowState.ProofSubmitted));
        assertTrue(EscrowTypes.isTerminal(EscrowState.Released));
        assertTrue(EscrowTypes.isTerminal(EscrowState.Refunded));
    }

    function test_Struct_HasSignerAndDeadline() public pure {
        Escrow memory e = Escrow({
            dao: address(0xDA0),
            beneficiary: address(0xBEEF),
            token: address(0x0C),
            amount: 1_000e6,
            milestoneId: keccak256("m1"),
            state: EscrowState.Refunded,
            signer: address(0x5161),
            deadline: 1_800_000_000
        });
        assertEq(e.signer, address(0x5161));
        assertEq(e.deadline, 1_800_000_000);
        assertEq(uint8(e.state), 3);
    }

    function test_ErrorSelectors() public pure {
        assertEq(DeadlineInPast.selector, bytes4(keccak256("DeadlineInPast()")));
        assertEq(ZeroSigner.selector, bytes4(keccak256("ZeroSigner()")));
        assertEq(NotEscrowDAO.selector, bytes4(keccak256("NotEscrowDAO()")));
        assertEq(DeadlineNotReached.selector, bytes4(keccak256("DeadlineNotReached()")));
        assertEq(NotLocked.selector, bytes4(keccak256("NotLocked()")));
        assertEq(AlreadyRefunded.selector, bytes4(keccak256("AlreadyRefunded()")));
        assertEq(MilestoneAlreadyVerified.selector, bytes4(keccak256("MilestoneAlreadyVerified()")));
        assertEq(OnlyEscrow.selector, bytes4(keccak256("OnlyEscrow()")));
    }
}
