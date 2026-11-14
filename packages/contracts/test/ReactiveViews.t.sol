// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";

/// @notice Views backed by the Reactive library state, and library modifiers on releaseFunds.
/// @dev Self-contained: deploys the ProofVerifier/DAOEscrow pair via address prediction, without depending on EscrowTestBase.
///      The token is never called in these tests: a non-zero address is enough for the constructor.
contract ReactiveViewsTest is Test {
    address internal constant TOKEN = address(0xBEEF);
    address internal constant PROXY = address(0xC0FFEE);
    address internal constant REACTIVE = address(0xDEAD);

    DAOEscrow internal escrow;
    ProofVerifier internal verifier;

    function _deploy(address proxy_, address reactive_) internal returns (DAOEscrow e, ProofVerifier v) {
        address predicted = vm.computeCreateAddress(address(this), uint256(vm.getNonce(address(this))) + 1);
        v = new ProofVerifier(predicted);
        e = new DAOEscrow(address(v), TOKEN, proxy_, reactive_);
        assertEq(address(e), predicted, "address prediction");
    }

    function setUp() public {
        (escrow, verifier) = _deploy(PROXY, REACTIVE);
    }

    function test_Views_ReturnConstructorAddresses() public view {
        assertEq(escrow.callbackProxy(), PROXY);
        assertEq(escrow.reactiveRvmId(), REACTIVE);
    }

    function test_Views_BackedByLibState() public view {
        assertEq(escrow.callbackProxy(), address(escrow._SERVICE_PROVIDER()));
        assertEq(escrow.reactiveRvmId(), escrow._CALLBACK_SENDER());
    }

    function test_Views_OtherAddresses() public {
        address proxy2 = address(0x1234);
        address reactive2 = address(0x5678);
        (DAOEscrow e2,) = _deploy(proxy2, reactive2);
        assertEq(e2.callbackProxy(), proxy2);
        assertEq(e2.reactiveRvmId(), reactive2);
        assertEq(address(e2._SERVICE_PROVIDER()), proxy2);
        assertEq(e2._CALLBACK_SENDER(), reactive2);
    }

    function testFuzz_ReleaseFunds_NonProxyCallerReverts(address caller) public {
        vm.assume(caller != PROXY);
        vm.prank(caller);
        vm.expectRevert();
        escrow.releaseFunds(REACTIVE, 1, bytes32(uint256(1)));
    }

    function testFuzz_ReleaseFunds_WrongRvmIdRevertsEvenFromProxy(address rvmId) public {
        vm.assume(rvmId != REACTIVE);
        vm.prank(PROXY);
        vm.expectRevert();
        escrow.releaseFunds(rvmId, 1, bytes32(uint256(1)));
    }

    /// @dev Proxy + correct rvmId: both library modifiers let the call through, the business logic applies.
    function test_ReleaseFunds_ProxyAndRvmId_ReachBusinessLogic() public {
        vm.prank(PROXY);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.UnknownEscrow.selector, uint256(42)));
        escrow.releaseFunds(REACTIVE, 42, bytes32(uint256(7)));
    }
}
