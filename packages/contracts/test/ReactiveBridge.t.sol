// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {OmniEscrowReactive} from "../src/reactive/OmniEscrowReactive.sol";
import {MockSystemContract} from "./mocks/MockSystemContract.sol";

/// @notice Minimal ERC20 token local to the test (safe test data).
contract BridgeTestToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public totalSupply;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "balance");
        require(allowance[from][msg.sender] >= amount, "allowance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @notice Address of the simulated Callback Proxy: the test impersonates it (vm.prank)
///         to deliver the payload, as the network would.
contract BridgeProxyStub {
    function debt(address) external pure returns (uint256) {
        return 0;
    }

    receive() external payable {}
}

/// @notice Harness: inherits the reactive contract (no redeclaration of LogRecord or of the library)
///         and only adds a react() call encoder for the tests.
contract ReactiveHarness is OmniEscrowReactive {
    constructor(
        uint256 originChainId_,
        address verifier_,
        uint256 destinationChainId_,
        address escrow_,
        uint64 callbackGasLimit_
    ) payable OmniEscrowReactive(originChainId_, verifier_, destinationChainId_, escrow_, callbackGasLimit_) {}

    function bridgeTestEncodeReact(
        uint256 logChainId,
        address logContract,
        uint256 t0,
        uint256 t1,
        uint256 t2,
        uint256 t3
    ) external view returns (bytes memory) {
        LogRecord memory rec;
        rec.chainId = logChainId;
        rec.contractAddress = logContract;
        rec.topic0 = t0;
        rec.topic1 = t1;
        rec.topic2 = t2;
        rec.topic3 = t3;
        return abi.encodeWithSelector(this.react.selector, rec);
    }
}

contract ReactiveBridgeTest is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    bytes32 internal constant MV_TOPIC0 = keccak256("MilestoneVerified(uint256,bytes32,address,address)");
    uint64 internal constant GAS = 1_000_000;
    uint256 internal constant AMOUNT = 50_000e6;

    event FundsReleased(uint256 indexed escrowId, address indexed beneficiary, uint256 amount, bytes32 proofHash);

    MockSystemContract internal sys;
    BridgeTestToken internal token;
    BridgeProxyStub internal proxy;
    ReactiveHarness internal reactive;
    ProofVerifier internal verifier;
    DAOEscrow internal escrow;

    address internal dao;
    address internal beneficiary;
    address internal signer;
    uint256 internal signerKey;

    bytes32[4] internal seenTopics;

    function setUp() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        sys = MockSystemContract(payable(SYSTEM_ADDR));

        dao = makeAddr("dao");
        beneficiary = makeAddr("beneficiary");
        (signer, signerKey) = makeAddrAndKey("milestoneSigner");

        token = new BridgeTestToken();
        proxy = new BridgeProxyStub();
        _deployCore();
    }

    function _deployCore() internal {
        uint64 n = vm.getNonce(address(this));
        address predVerifier = vm.computeCreateAddress(address(this), uint256(n) + 1);
        address predEscrow = vm.computeCreateAddress(address(this), uint256(n) + 2);

        reactive = new ReactiveHarness(block.chainid, predVerifier, block.chainid, predEscrow, GAS);
        verifier = new ProofVerifier(predEscrow);
        escrow = new DAOEscrow(address(verifier), address(token), address(proxy), address(reactive));
        escrow.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol

        assertEq(address(verifier), predVerifier, "predicted verifier");
        assertEq(address(escrow), predEscrow, "predicted escrow");
    }

    // ---------------------------------------------------------------- helpers

    function _lock(uint64 deadline) internal returns (uint256 id) {
        token.mint(dao, AMOUNT);
        vm.startPrank(dao);
        token.approve(address(escrow), AMOUNT);
        id = escrow.lock(beneficiary, AMOUNT, signer, deadline);
        vm.stopPrank();
    }

    function _submitProof(uint256 id, bytes32 ph) internal {
        bytes32 d = verifier.digest(id, ph);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, d);
        vm.recordLogs();
        vm.prank(beneficiary);
        verifier.submitProof(id, ph, abi.encodePacked(r, s, v));
        _captureMilestoneLog();
    }

    function _captureMilestoneLog() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (
                logs[i].emitter == address(verifier) && logs[i].topics.length == 4
                    && logs[i].topics[0] == MV_TOPIC0
            ) {
                seenTopics[0] = logs[i].topics[0];
                seenTopics[1] = logs[i].topics[1];
                seenTopics[2] = logs[i].topics[2];
                seenTopics[3] = logs[i].topics[3];
                found = true;
            }
        }
        assertTrue(found, "MilestoneVerified emitted by ProofVerifier");
    }

    function _setSyntheticTopics(uint256 id, bytes32 ph) internal {
        seenTopics[0] = MV_TOPIC0;
        seenTopics[1] = bytes32(id);
        seenTopics[2] = ph;
        seenTopics[3] = bytes32(uint256(uint160(signer)));
    }

    function _reactData(uint256 logChainId, address emitter, bytes32 t0) internal view returns (bytes memory) {
        return reactive.bridgeTestEncodeReact(
            logChainId, emitter, uint256(t0), uint256(seenTopics[1]), uint256(seenTopics[2]), uint256(seenTopics[3])
        );
    }

    function _validReactData() internal view returns (bytes memory) {
        return _reactData(block.chainid, address(verifier), MV_TOPIC0);
    }

    function _callReactAsSystem(bytes memory data) internal returns (bool ok) {
        vm.prank(SYSTEM_ADDR);
        (ok,) = address(reactive).call(data);
    }

    /// @dev Network simulation: takes the recorded payload and replaces the first
    ///      argument (address(0)) with the address of the reactive contract.
    function _networkPayload(uint256 index) internal view returns (bytes memory payload) {
        (,,, payload) = sys.callbackAt(index);
        assertEq(payload.length, 4 + 3 * 32, "payload length");
        uint256 firstArg;
        assembly {
            firstArg := mload(add(payload, 36))
        }
        assertEq(firstArg, 0, "first argument = address(0) before replacement");
        address rvm = address(reactive);
        assembly {
            mstore(add(payload, 36), rvm)
        }
    }

    function _rawPayload(uint256 index) internal view returns (bytes memory payload) {
        (,,, payload) = sys.callbackAt(index);
    }

    function _deliverAsProxy(bytes memory payload) internal returns (bool ok) {
        vm.prank(address(proxy));
        (ok,) = address(escrow).call(payload);
    }

    function _status(uint256 id) internal view returns (uint8 st) {
        (,,, st) = escrow.getEscrow(id);
    }

    function _lockProveReact(bytes32 ph) internal returns (uint256 id) {
        id = _lock(uint64(block.timestamp + 7 days));
        _submitProof(id, ph);
        assertTrue(_callReactAsSystem(_validReactData()), "react accepted");
    }

    // ---------------------------------------------------------------- subscription

    function test_SubscribeRecordedOnce() public view {
        assertEq(sys.subscriptionCount(), 1, "a single subscribe");
        (uint256 c, address k, uint256 t0, uint256 t1, uint256 t2, uint256 t3) = sys.lastSubscription();
        uint256 ignore = reactive.reactiveIgnore();
        assertTrue(ignore != 0, "library REACTIVE_IGNORE");
        assertEq(c, block.chainid, "origin chainId");
        assertEq(k, address(verifier), "listened contract");
        assertEq(t0, uint256(MV_TOPIC0), "topic0 MilestoneVerified");
        assertEq(t1, ignore, "topic1 ignored");
        assertEq(t2, ignore, "topic2 ignored");
        assertEq(t3, ignore, "topic3 ignored");
    }

    function test_ViewsMatchConstructor() public view {
        assertEq(uint256(reactive.originChainId()), block.chainid);
        assertEq(address(reactive.verifier()), address(verifier));
        assertEq(uint256(reactive.destinationChainId()), block.chainid);
        assertEq(address(reactive.escrow()), address(escrow));
        assertEq(uint256(reactive.callbackGasLimit()), uint256(GAS));
        assertEq(uint256(reactive.MILESTONE_VERIFIED_TOPIC0()), uint256(MV_TOPIC0));
    }

    // ---------------------------------------------------------------- gas guard

    function test_RevertsBelowMinGas() public {
        vm.expectRevert();
        new ReactiveHarness(block.chainid, address(verifier), block.chainid, address(escrow), 99_999);
    }

    function test_RevertsWithZeroGas() public {
        vm.expectRevert();
        new ReactiveHarness(block.chainid, address(verifier), block.chainid, address(escrow), 0);
    }

    function test_AcceptsMinAndDefault() public {
        ReactiveHarness low =
            new ReactiveHarness(block.chainid, address(verifier), block.chainid, address(escrow), 100_000);
        assertEq(uint256(low.callbackGasLimit()), 100_000);
        ReactiveHarness def =
            new ReactiveHarness(block.chainid, address(verifier), block.chainid, address(escrow), 1_000_000);
        assertEq(uint256(def.callbackGasLimit()), 1_000_000);
    }

    function test_RevertsOnZeroAddresses() public {
        vm.expectRevert();
        new ReactiveHarness(block.chainid, address(0), block.chainid, address(escrow), GAS);
        vm.expectRevert();
        new ReactiveHarness(block.chainid, address(verifier), block.chainid, address(0), GAS);
    }

    function test_GasLimitForwardedToCallback() public {
        ReactiveHarness low =
            new ReactiveHarness(block.chainid, address(verifier), block.chainid, address(escrow), 100_000);
        _setSyntheticTopics(1, keccak256("gas"));
        bytes memory data = low.bridgeTestEncodeReact(
            block.chainid,
            address(verifier),
            uint256(MV_TOPIC0),
            uint256(seenTopics[1]),
            uint256(seenTopics[2]),
            uint256(seenTopics[3])
        );
        vm.prank(SYSTEM_ADDR);
        (bool ok,) = address(low).call(data);
        assertTrue(ok);
        (,, uint256 gasLimit,) = sys.callbackAt(0);
        assertEq(gasLimit, 100_000);
    }

    // ---------------------------------------------------------------- filtering

    function test_ReactRevertsWhenNotSystem() public {
        _setSyntheticTopics(1, keccak256("p"));
        bytes memory data = _validReactData();
        (bool ok,) = address(reactive).call(data);
        assertFalse(ok, "call by the test rejected");
        vm.prank(makeAddr("intruder"));
        (ok,) = address(reactive).call(data);
        assertFalse(ok, "call by an EOA rejected");
        assertEq(sys.callbackCount(), 0);
    }

    function test_ReactRevertsOnWrongChainId() public {
        _setSyntheticTopics(1, keccak256("p"));
        assertFalse(_callReactAsSystem(_reactData(block.chainid + 1, address(verifier), MV_TOPIC0)));
        assertEq(sys.callbackCount(), 0);
    }

    function test_ReactRevertsOnWrongContract() public {
        _setSyntheticTopics(1, keccak256("p"));
        assertFalse(_callReactAsSystem(_reactData(block.chainid, makeAddr("otherVerifier"), MV_TOPIC0)));
        assertEq(sys.callbackCount(), 0);
    }

    function test_ReactRevertsOnWrongTopic0() public {
        _setSyntheticTopics(1, keccak256("p"));
        bytes32 wrong = keccak256("MilestoneRegistered(uint256,address)");
        assertFalse(_callReactAsSystem(_reactData(block.chainid, address(verifier), wrong)));
        assertEq(sys.callbackCount(), 0);
    }

    // ---------------------------------------------------------------- payload

    function test_ValidLogRequestsCallback() public {
        uint256 id = 42;
        bytes32 ph = keccak256("audit-hash");
        _setSyntheticTopics(id, ph);
        assertTrue(_callReactAsSystem(_validReactData()));
        assertEq(sys.callbackCount(), 1);
        (uint256 c, address recipient, uint256 gasLimit, bytes memory payload) = sys.callbackAt(0);
        assertEq(c, uint256(reactive.destinationChainId()));
        assertEq(recipient, address(escrow));
        assertEq(gasLimit, uint256(reactive.callbackGasLimit()));
        assertEq(payload, abi.encodeWithSignature("releaseFunds(address,uint256,bytes32)", address(0), id, ph));
    }

    // ---------------------------------------------------------------- full loop

    function test_FullLoopReleases() public {
        bytes32 ph = keccak256("milestone-1-audit");
        uint256 id = _lock(uint64(block.timestamp + 7 days));
        uint8 lockedStatus = _status(id);

        _submitProof(id, ph);
        assertTrue(verifier.isVerified(id));
        assertEq(uint256(seenTopics[1]), id, "topic1 = escrowId");
        assertEq(seenTopics[2], ph, "topic2 = proofHash");

        assertTrue(_callReactAsSystem(_validReactData()), "react accepted");
        assertEq(sys.callbackCount(), 1);
        bytes memory payload = _networkPayload(0);

        uint256 beforeBalance = token.balanceOf(beneficiary);
        vm.expectEmit(true, true, false, true, address(escrow));
        emit FundsReleased(id, beneficiary, AMOUNT, ph);
        assertTrue(_deliverAsProxy(payload), "callback delivered by the proxy");

        assertEq(token.balanceOf(beneficiary), beforeBalance + AMOUNT, "beneficiary paid");
        assertEq(token.balanceOf(address(escrow)), 0, "escrow empty");
        assertTrue(_status(id) != lockedStatus, "status changed (RELEASED)");
    }

    // ---------------------------------------------------------------- unauthorized callbacks

    function test_DirectEoaCallReverts() public {
        bytes32 ph = keccak256("eoa");
        uint256 id = _lockProveReact(ph);
        address reactiveAddr = address(reactive);
        vm.expectRevert();
        vm.prank(makeAddr("eoa"));
        escrow.releaseFunds(reactiveAddr, id, ph);
    }

    function test_ProxyWithWrongRvmIdReverts() public {
        bytes32 ph = keccak256("wrong-rvm");
        uint256 id = _lockProveReact(ph);
        address other = makeAddr("otherRvm");
        vm.expectRevert();
        vm.prank(address(proxy));
        escrow.releaseFunds(other, id, ph);
    }

    function test_UnreplacedPayloadReverts() public {
        bytes32 ph = keccak256("unreplaced");
        uint256 id = _lockProveReact(ph);
        uint8 before = _status(id);
        assertFalse(_deliverAsProxy(_rawPayload(0)), "rvmId = address(0) rejected");
        assertEq(_status(id), before);
    }

    function test_SecondCallbackIsSkipped() public {
        bytes32 ph = keccak256("twice");
        _lockProveReact(ph);
        bytes memory payload = _networkPayload(0);
        assertTrue(_deliverAsProxy(payload), "first callback");
        // Second callback: skipped without revert (CallbackSkipped), no second payment.
        assertTrue(_deliverAsProxy(payload), "second callback skipped");
        assertEq(token.balanceOf(beneficiary), AMOUNT, "a single payment");
    }

    function test_RefundedEscrowCannotBeReleased() public {
        uint64 deadline = uint64(block.timestamp + 1 days);
        uint256 id = _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        vm.prank(dao);
        escrow.refund(id);
        uint8 refundedStatus = _status(id);
        assertEq(token.balanceOf(dao), AMOUNT, "DAO refunded");

        bytes memory payload = abi.encodeWithSignature(
            "releaseFunds(address,uint256,bytes32)", address(reactive), id, keccak256("late")
        );
        assertTrue(_deliverAsProxy(payload), "late callback skipped without revert");
        assertEq(_status(id), refundedStatus);
        assertEq(token.balanceOf(beneficiary), 0);
    }
}
