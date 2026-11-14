// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {OmniEscrowReactive} from "../src/reactive/OmniEscrowReactive.sol";

/// @notice Fake Reactive system contract (local simulation only), placed at 0x8888…8888 via vm.etch.
/// It keeps a per-address debt ledger, read by debt(address).
/// It accepts ETH without writing state, which makes it compatible with a gas-limited transfer.
/// Any other call (subscribe, etc.) ends in a neutral fallback that returns zero words.
contract DebtLedgerSystemStub {
    mapping(address => uint256) public debts;

    function setDebt(address account, uint256 amount) external {
        debts[account] = amount;
    }

    function debt(address account) external view returns (uint256) {
        return debts[account];
    }

    receive() external payable {}

    fallback() external payable {
        assembly {
            mstore(0x00, 0)
            mstore(0x20, 0)
            mstore(0x40, 0)
            mstore(0x60, 0)
            return(0x00, 0x80)
        }
    }
}

/// @notice coverDebt() is exposed by OmniEscrowReactive and repays the system contract
/// the debt it reports for the reactive contract (delegation to the library's _coverDebt).
contract ReactiveCoverDebtLedgerTest is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 internal constant SEPOLIA = 11155111;
    address internal constant VERIFIER = address(0xBEEF01);
    address internal constant ESCROW = address(0xBEEF02);
    uint256 internal constant INITIAL_FUNDING = 1 ether;

    OmniEscrowReactive internal reactive;

    function setUp() public {
        vm.etch(SYSTEM_ADDR, address(new DebtLedgerSystemStub()).code);
        vm.deal(address(this), 10 ether);
        reactive = new OmniEscrowReactive{value: INITIAL_FUNDING}(SEPOLIA, VERIFIER, SEPOLIA, ESCROW, 1_000_000);
    }

    function _ledger() internal pure returns (DebtLedgerSystemStub) {
        return DebtLedgerSystemStub(payable(SYSTEM_ADDR));
    }

    function test_CoverDebtLedger_ZeroDebtTransfersNothing() public {
        uint256 reactiveBefore = address(reactive).balance;
        uint256 systemBefore = SYSTEM_ADDR.balance;

        reactive.coverDebt();

        assertEq(address(reactive).balance, reactiveBefore, "no debit without debt");
        assertEq(SYSTEM_ADDR.balance, systemBefore, "no credit without debt");
    }

    function test_CoverDebtLedger_PaysExactAnnouncedDebtToSystem() public {
        uint256 owed = 0.25 ether;
        _ledger().setDebt(address(reactive), owed);
        uint256 reactiveBefore = address(reactive).balance;
        uint256 systemBefore = SYSTEM_ADDR.balance;

        reactive.coverDebt();

        assertEq(address(reactive).balance, reactiveBefore - owed, "exact debit of the debt");
        assertEq(SYSTEM_ADDR.balance, systemBefore + owed, "exact credit to the system contract");
    }

    function test_CoverDebtLedger_IgnoresDebtOfAnotherContract() public {
        _ledger().setDebt(address(0xD00D), 0.5 ether);
        uint256 reactiveBefore = address(reactive).balance;

        reactive.coverDebt();

        assertEq(address(reactive).balance, reactiveBefore, "only the reactive contract's debt is paid");
    }

    function test_CoverDebtLedger_RevertsWhenUnderfunded() public {
        _ledger().setDebt(address(reactive), INITIAL_FUNDING + 1);

        vm.expectRevert();
        reactive.coverDebt();
    }

    function test_CoverDebtLedger_DirectFundingThenCover() public {
        uint256 owed = INITIAL_FUNDING + 0.3 ether;
        _ledger().setDebt(address(reactive), owed);

        (bool ok,) = payable(address(reactive)).call{value: 0.5 ether}("");
        assertTrue(ok, "direct lREACT transfer accepted");

        uint256 systemBefore = SYSTEM_ADDR.balance;
        reactive.coverDebt();

        assertEq(SYSTEM_ADDR.balance, systemBefore + owed, "debt covered after direct transfer");
        assertEq(address(reactive).balance, INITIAL_FUNDING + 0.5 ether - owed, "remainder kept");
    }

    function test_CoverDebtLedger_SettledDebtIsNotPaidTwice() public {
        uint256 owed = 0.1 ether;
        _ledger().setDebt(address(reactive), owed);
        reactive.coverDebt();

        _ledger().setDebt(address(reactive), 0);
        uint256 reactiveBefore = address(reactive).balance;
        reactive.coverDebt();

        assertEq(address(reactive).balance, reactiveBefore, "no second payment once the debt is settled");
    }

    function testFuzz_CoverDebtLedger_PaysAnyCoverableDebt(uint256 owed) public {
        owed = bound(owed, 1, INITIAL_FUNDING);
        _ledger().setDebt(address(reactive), owed);
        uint256 systemBefore = SYSTEM_ADDR.balance;

        reactive.coverDebt();

        assertEq(SYSTEM_ADDR.balance, systemBefore + owed, "amount paid = reported debt");
        assertEq(address(reactive).balance, INITIAL_FUNDING - owed, "remaining balance");
    }
}
