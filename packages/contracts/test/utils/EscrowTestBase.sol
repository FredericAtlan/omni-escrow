// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {DAOEscrow} from "../../src/DAOEscrow.sol";
import {ProofVerifier} from "../../src/ProofVerifier.sol";
import {MockUSDC} from "../mocks/MockUSDC.sol";
import {MockCallbackProxy} from "../mocks/MockCallbackProxy.sol";

/// @notice Common base: DAOEscrow wired to the fake Callback Proxy and a test reactive contract address.
abstract contract EscrowTestBase is Test {
    uint256 internal constant AMOUNT = 50_000e6;
    uint256 internal constant DAO_FUNDS = 1_000_000e6;

    MockUSDC internal usdc;
    MockCallbackProxy internal proxy;
    ProofVerifier internal verifier;
    DAOEscrow internal escrow;

    address internal reactiveContract;
    address internal daoA;
    address internal daoB;
    address internal beneficiary;
    address internal stranger;
    address internal signerA;
    uint256 internal signerAPk;
    address internal signerB;
    uint256 internal signerBPk;
    uint64 internal deadline;

    function setUp() public virtual {
        reactiveContract = makeAddr("reactiveContract");
        daoA = makeAddr("daoA");
        daoB = makeAddr("daoB");
        beneficiary = makeAddr("beneficiary");
        stranger = makeAddr("stranger");
        (signerA, signerAPk) = makeAddrAndKey("signerA");
        (signerB, signerBPk) = makeAddrAndKey("signerB");

        usdc = new MockUSDC();
        proxy = new MockCallbackProxy();
        (verifier, escrow) = _deployPair(address(proxy), reactiveContract);
        deadline = uint64(block.timestamp + 7 days);
        _fund(daoA);
        _fund(daoB);
    }

    function _deployPair(address proxy_, address reactive_) internal returns (ProofVerifier v, DAOEscrow e) {
        address predicted = vm.computeCreateAddress(address(this), uint256(vm.getNonce(address(this))) + 1);
        v = new ProofVerifier(predicted);
        e = new DAOEscrow(address(v), address(usdc), proxy_, reactive_);
        e.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol
        assertEq(address(e), predicted, "address prediction");
    }

    function _fund(address dao) internal {
        usdc.mint(dao, DAO_FUNDS);
        vm.prank(dao);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function _lock(address dao, address signer) internal returns (uint256 id) {
        vm.prank(dao);
        id = escrow.lock(beneficiary, AMOUNT, signer, deadline);
    }

    function _sign(uint256 pk, uint256 id, bytes32 proofHash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, verifier.digest(id, proofHash));
        return abi.encodePacked(r, s, v);
    }

    function _submit(uint256 pk, uint256 id, bytes32 proofHash) internal {
        verifier.submitProof(id, proofHash, _sign(pk, id, proofHash));
    }

    /// @dev Nominal callback path: the proof is validated first (designated signer of the escrow),
    ///      then caller = Callback Proxy, rvmId = reactive contract.
    function _releaseViaProxy(uint256 id, bytes32 proofHash) internal {
        _proveIfNeeded(id, proofHash);
        vm.prank(address(proxy));
        escrow.releaseFunds(reactiveContract, id, proofHash);
    }

    /// @dev Validates the escrow's proof with the key of its designated signer (signerA or signerB).
    function _proveIfNeeded(uint256 id, bytes32 proofHash) internal {
        if (verifier.isVerified(id)) return;
        (address signer,) = escrow.getEscrowTerms(id);
        _submit(signer == signerA ? signerAPk : signerBPk, id, proofHash);
    }

    function _status(uint256 id) internal view returns (uint8 s) {
        (,,, s) = escrow.getEscrow(id);
    }
}
