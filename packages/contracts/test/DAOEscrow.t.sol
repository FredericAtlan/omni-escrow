// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {EscrowTestBase} from "./utils/EscrowTestBase.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {
    DeadlineInPast,
    ZeroSigner,
    NotEscrowDAO,
    DeadlineNotReached,
    NotLocked,
    AlreadyRefunded,
    MilestoneAlreadyVerified,
    OnlyEscrow
} from "../src/EscrowTypes.sol";

contract DAOEscrowTest is EscrowTestBase {
    bytes32 internal constant PROOF = keccak256("audit-report-v1");

    // ---------- Constructor and Reactive views ----------

    function test_ViewsReturnConstructorAddresses() public view {
        assertEq(escrow.callbackProxy(), address(proxy));
        assertEq(escrow.reactiveRvmId(), reactiveContract);
        assertEq(escrow.verifier(), address(verifier));
        assertEq(escrow.token(), address(usdc));
        assertEq(escrow.owner(), address(this));
    }

    function test_ViewsWithOtherAddresses() public {
        address p = makeAddr("otherProxy");
        address r = makeAddr("otherReactive");
        (, DAOEscrow e) = _deployPair(p, r);
        assertEq(e.callbackProxy(), p);
        assertEq(e.reactiveRvmId(), r);
    }

    function test_Constructor_RevertsOnZeroReactiveContract() public {
        address predicted = vm.computeCreateAddress(address(this), uint256(vm.getNonce(address(this))) + 1);
        ProofVerifier v = new ProofVerifier(predicted);
        vm.expectRevert();
        new DAOEscrow(address(v), address(usdc), address(proxy), address(0));
    }

    function test_Constructor_RevertsOnZeroProxy() public {
        address predicted = vm.computeCreateAddress(address(this), uint256(vm.getNonce(address(this))) + 1);
        ProofVerifier v = new ProofVerifier(predicted);
        vm.expectRevert();
        new DAOEscrow(address(v), address(usdc), address(0), reactiveContract);
    }

    function test_Constructor_RevertsOnVerifierMismatch() public {
        ProofVerifier v = new ProofVerifier(stranger);
        vm.expectRevert(DAOEscrow.VerifierMismatch.selector);
        new DAOEscrow(address(v), address(usdc), address(proxy), reactiveContract);
    }

    function test_Receive_AcceptsGasFunding() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(escrow).call{value: 0.4 ether}("");
        assertTrue(ok);
        assertEq(address(escrow).balance, 0.4 ether);
    }

    // ---------- pay ----------

    function test_Pay_RevertsForNonProxy() public {
        vm.deal(address(escrow), 1 ether);
        address[4] memory callers = [stranger, daoA, address(this), reactiveContract];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert();
            escrow.pay(0.1 ether);
        }
        assertEq(address(escrow).balance, 1 ether);
    }

    function test_Pay_ByProxyTransfersExactAmount() public {
        vm.deal(address(escrow), 1 ether);
        uint256 proxyBefore = address(proxy).balance;
        vm.prank(address(proxy));
        escrow.pay(0.3 ether);
        assertEq(address(proxy).balance, proxyBefore + 0.3 ether);
        assertEq(address(escrow).balance, 0.7 ether);
    }

    function test_Pay_ThroughMockProxyCall() public {
        vm.deal(address(escrow), 1 ether);
        proxy.callPay(address(escrow), 0.25 ether);
        assertEq(address(proxy).balance, 0.25 ether);
        assertEq(address(escrow).balance, 0.75 ether);
    }

    // ---------- releaseFunds ----------

    function test_Release_RevertsWhenCallerIsNotProxy() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        address[5] memory callers = [stranger, daoA, address(this), reactiveContract, address(verifier)];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert();
            escrow.releaseFunds(reactiveContract, id, PROOF);
        }
        assertEq(_status(id), 1);
        assertEq(usdc.balanceOf(beneficiary), 0);
    }

    function test_Release_RevertsWhenRvmIdIsWrong() public {
        uint256 id = _lock(daoA, signerA);
        vm.prank(address(proxy));
        vm.expectRevert();
        escrow.releaseFunds(stranger, id, PROOF);

        vm.prank(address(proxy));
        vm.expectRevert();
        escrow.releaseFunds(address(0), id, PROOF);

        assertEq(_status(id), 1);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
    }

    function test_Release_ByProxyWithReactiveContract_ReleasesAndEmits() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.FundsReleased(id, beneficiary, AMOUNT, PROOF);
        _releaseViaProxy(id, PROOF);
        assertEq(_status(id), 2);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_Release_ThroughMockProxyCall() public {
        uint256 id = _lock(daoA, signerA);
        _proveIfNeeded(id, PROOF);
        proxy.callRelease(address(escrow), reactiveContract, id, PROOF);
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);

        uint256 id2 = _lock(daoB, signerB);
        _proveIfNeeded(id2, PROOF);
        vm.expectRevert();
        proxy.callRelease(address(escrow), stranger, id2, PROOF);
    }

    /// @dev Duplicate callback: skipped without revert (CallbackSkipped), no second payment.
    function test_Release_TwiceIsSkipped() public {
        uint256 id = _lock(daoA, signerA);
        _releaseViaProxy(id, PROOF);
        uint256 paid = usdc.balanceOf(beneficiary);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(id, DAOEscrow.releaseFunds.selector, 2);
        vm.prank(address(proxy));
        escrow.releaseFunds(reactiveContract, id, PROOF);
        assertEq(usdc.balanceOf(beneficiary), paid, "a single payment");
    }

    function test_Release_UnknownEscrowReverts() public {
        vm.prank(address(proxy));
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.UnknownEscrow.selector, 42));
        escrow.releaseFunds(reactiveContract, 42, PROOF);
    }

    // ---------- coverDebt ----------

    function test_CoverDebt_PaysAnnouncedDebt() public {
        vm.deal(address(escrow), 1 ether);
        proxy.setDebt(address(escrow), 0.25 ether);
        uint256 proxyBefore = address(proxy).balance;
        vm.prank(stranger);
        escrow.coverDebt();
        assertEq(address(proxy).balance, proxyBefore + 0.25 ether);
        assertEq(address(escrow).balance, 0.75 ether);
        assertEq(proxy.debt(address(escrow)), 0);
    }

    function test_CoverDebt_ExactBalance() public {
        vm.deal(address(escrow), 0.1 ether);
        proxy.setDebt(address(escrow), 0.1 ether);
        escrow.coverDebt();
        assertEq(address(proxy).balance, 0.1 ether);
        assertEq(address(escrow).balance, 0);
    }

    // ---------- withdrawGas ----------

    function test_WithdrawGas_RevertsForNonOwner() public {
        vm.deal(address(escrow), 1 ether);
        address[4] memory callers = [stranger, daoA, address(proxy), reactiveContract];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(DAOEscrow.NotOwner.selector);
            escrow.withdrawGas(payable(callers[i]), 0.1 ether);
        }
        assertEq(address(escrow).balance, 1 ether);
    }

    function test_WithdrawGas_OwnerOnlyMovesEth() public {
        _lock(daoA, signerA);
        vm.deal(address(escrow), 1 ether);
        address payable to = payable(makeAddr("gasRecipient"));
        uint256 tokenBefore = usdc.balanceOf(address(escrow));
        escrow.withdrawGas(to, 0.6 ether);
        assertEq(to.balance, 0.6 ether);
        assertEq(address(escrow).balance, 0.4 ether);
        assertEq(usdc.balanceOf(address(escrow)), tokenBefore);
        assertEq(usdc.balanceOf(to), 0);
    }

    function test_WithdrawGas_MoreThanBalanceReverts() public {
        vm.deal(address(escrow), 0.1 ether);
        vm.expectRevert(DAOEscrow.NativeTransferFailed.selector);
        escrow.withdrawGas(payable(makeAddr("gasRecipient")), 1 ether);
    }

    // ---------- lock ----------

    function test_Lock_RevertsOnPastDeadline() public {
        vm.warp(1000);
        vm.startPrank(daoA);
        vm.expectRevert(DeadlineInPast.selector);
        escrow.lock(beneficiary, AMOUNT, signerA, 999);
        vm.expectRevert(DeadlineInPast.selector);
        escrow.lock(beneficiary, AMOUNT, signerA, 1000);
        vm.expectRevert(DeadlineInPast.selector);
        escrow.lock(beneficiary, AMOUNT, signerA, 0);
        vm.stopPrank();
    }

    function test_Lock_RevertsOnZeroSigner() public {
        vm.prank(daoA);
        vm.expectRevert(ZeroSigner.selector);
        escrow.lock(beneficiary, AMOUNT, address(0), deadline);
    }

    function test_Lock_StoresTermsAndRegistersSigner() public {
        uint256 id = _lock(daoA, signerA);
        (address dao, address ben, uint256 amount, uint8 status) = escrow.getEscrow(id);
        assertEq(dao, daoA);
        assertEq(ben, beneficiary);
        assertEq(amount, AMOUNT);
        assertEq(status, 1);
        (address s, uint64 d) = escrow.getEscrowTerms(id);
        assertEq(s, signerA);
        assertEq(d, deadline);
        assertEq(verifier.signerOf(id), signerA);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
    }

    function test_EachDaoDesignatesItsOwnSigner() public {
        uint256 idA = _lock(daoA, signerA);
        uint256 idB = _lock(daoB, signerB);
        assertEq(verifier.signerOf(idA), signerA);
        assertEq(verifier.signerOf(idB), signerB);

        address[4] memory others = [address(this), daoA, stranger, address(proxy)];
        for (uint256 i; i < others.length; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(OnlyEscrow.selector);
            verifier.registerMilestone(idB, signerA);
        }
        assertEq(verifier.signerOf(idB), signerB);
    }

    // ---------- refund ----------

    function test_Refund_TooEarlyReverts() public {
        uint256 id = _lock(daoA, signerA);
        vm.prank(daoA);
        vm.expectRevert(DeadlineNotReached.selector);
        escrow.refund(id);
        vm.warp(deadline);
        vm.prank(daoA);
        vm.expectRevert(DeadlineNotReached.selector);
        escrow.refund(id);
    }

    function test_Refund_ByOtherAccountReverts() public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(uint256(deadline) + 1);
        address[6] memory callers =
            [stranger, daoB, address(this), address(proxy), address(verifier), reactiveContract];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(NotEscrowDAO.selector);
            escrow.refund(id);
        }
        assertEq(_status(id), 1);
    }

    function test_Refund_AfterDeadline_ReturnsFundsAndEmits() public {
        uint256 id = _lock(daoA, signerA);
        uint256 before = usdc.balanceOf(daoA);
        vm.warp(uint256(deadline) + 1);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.FundsRefunded(id, daoA, AMOUNT);
        vm.prank(daoA);
        escrow.refund(id);
        assertEq(usdc.balanceOf(daoA), before + AMOUNT);
        assertEq(_status(id), 3);
    }

    function test_Refund_TwiceReverts() public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoA);
        escrow.refund(id);
        vm.prank(daoA);
        vm.expectRevert(AlreadyRefunded.selector);
        escrow.refund(id);
    }

    function test_RefundedEscrowCannotBeReleased() public {
        uint256 id = _lock(daoA, signerA);
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoA);
        escrow.refund(id);
        uint256 benBefore = usdc.balanceOf(beneficiary);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit DAOEscrow.CallbackSkipped(id, DAOEscrow.releaseFunds.selector, 3);
        vm.prank(address(proxy));
        escrow.releaseFunds(reactiveContract, id, PROOF);
        assertEq(usdc.balanceOf(beneficiary), benBefore);
        assertEq(_status(id), 3);
    }

    function test_ReleasedEscrowCannotBeRefunded() public {
        uint256 id = _lock(daoA, signerA);
        _releaseViaProxy(id, PROOF);
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoA);
        vm.expectRevert(NotLocked.selector);
        escrow.refund(id);
        assertEq(_status(id), 2);
    }

    function test_Refund_AfterVerifiedProofReverts() public {
        uint256 id = _lock(daoA, signerA);
        _submit(signerAPk, id, PROOF);
        vm.warp(uint256(deadline) + 1);
        vm.prank(daoA);
        vm.expectRevert(MilestoneAlreadyVerified.selector);
        escrow.refund(id);
    }

    function test_Refund_UnknownEscrowReverts() public {
        vm.prank(daoA);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.UnknownEscrow.selector, 99));
        escrow.refund(99);
    }
}
