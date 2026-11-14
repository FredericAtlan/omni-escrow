// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {OmniEscrowReactive} from "../src/reactive/OmniEscrowReactive.sol";

/// @notice Fake Reactive system contract, placed at 0x8888…8888 via vm.etch.
/// During deployment of the reactive contract (non-strict mode), unknown calls
/// receive a neutral response. Afterwards (strict mode), any unexpected selector reverts:
/// the stub can no longer mask a call that the real system contract would handle differently.
contract CoverDebtSystemStub {
    error UnexpectedSystemCall(bytes4 selector);

    mapping(address => uint256) internal _debts;
    bool public strict;

    function setDebt(address target, uint256 amount) external {
        _debts[target] = amount;
    }

    function setStrict(bool value) external {
        strict = value;
    }

    function debt(address target) external view returns (uint256) {
        return _debts[target];
    }

    function subscribe(uint256, address, uint256, uint256, uint256, uint256) external payable returns (uint256) {
        if (strict) revert UnexpectedSystemCall(msg.sig);
        return 0;
    }

    receive() external payable {}

    fallback(bytes calldata input) external payable returns (bytes memory) {
        bytes4 selector = input.length >= 4 ? bytes4(input[:4]) : bytes4(0);
        if (strict) revert UnexpectedSystemCall(selector);
        return abi.encode(uint256(0), uint256(0), uint256(0), uint256(0));
    }
}

/// @notice OmniEscrowReactive exposes coverDebt() (typed call: its absence is a
/// compilation error) and pays the system contract the debt it reports.
contract ReactiveCoverDebtTest is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    uint256 internal constant SEPOLIA = 11155111;

    OmniEscrowReactive internal reactive;
    CoverDebtSystemStub internal system;

    function setUp() public {
        vm.etch(SYSTEM_ADDR, address(new CoverDebtSystemStub()).code);
        system = CoverDebtSystemStub(payable(SYSTEM_ADDR));
        reactive = new OmniEscrowReactive(SEPOLIA, makeAddr("verifier"), SEPOLIA, makeAddr("escrow"), 1_000_000);
        system.setStrict(true);
    }

    function test_CoverDebt_IsExternalFunction() public view {
        assertEq(reactive.coverDebt.selector, bytes4(keccak256("coverDebt()")));
    }

    function test_CoverDebt_PaysAnnouncedDebt() public {
        uint256 debtAmount = 0.25 ether;
        vm.deal(address(reactive), 1 ether);
        system.setDebt(address(reactive), debtAmount);
        uint256 systemBefore = SYSTEM_ADDR.balance;

        reactive.coverDebt();

        assertEq(SYSTEM_ADDR.balance, systemBefore + debtAmount);
        assertEq(address(reactive).balance, 1 ether - debtAmount);
    }

    function test_CoverDebt_ExactBalance() public {
        vm.deal(address(reactive), 0.1 ether);
        system.setDebt(address(reactive), 0.1 ether);
        uint256 systemBefore = SYSTEM_ADDR.balance;

        reactive.coverDebt();

        assertEq(address(reactive).balance, 0);
        assertEq(SYSTEM_ADDR.balance, systemBefore + 0.1 ether);
    }

    function test_CoverDebt_ZeroDebt_NoTransfer() public {
        vm.deal(address(reactive), 1 ether);
        uint256 systemBefore = SYSTEM_ADDR.balance;

        reactive.coverDebt();

        assertEq(address(reactive).balance, 1 ether);
        assertEq(SYSTEM_ADDR.balance, systemBefore);
    }

    function test_CoverDebt_QueriesOwnDebtOnly() public {
        system.setDebt(makeAddr("otherContract"), 0.5 ether);
        vm.deal(address(reactive), 1 ether);

        reactive.coverDebt();

        assertEq(address(reactive).balance, 1 ether);
    }

    function testFuzz_CoverDebt_PaysAnyCoveredDebt(uint256 debtAmount) public {
        debtAmount = bound(debtAmount, 0, 10 ether);
        vm.deal(address(reactive), 10 ether);
        system.setDebt(address(reactive), debtAmount);
        uint256 systemBefore = SYSTEM_ADDR.balance;

        reactive.coverDebt();

        assertEq(SYSTEM_ADDR.balance, systemBefore + debtAmount);
        assertEq(address(reactive).balance, 10 ether - debtAmount);
    }

    function test_Stub_StrictRejectsUnexpectedSelector() public {
        (bool ok,) = SYSTEM_ADDR.call(abi.encodeWithSignature("unexpectedSystemCall()"));
        assertFalse(ok);
    }
}
