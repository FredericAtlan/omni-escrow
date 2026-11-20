// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {DAOEscrow} from "../src/DAOEscrow.sol";
import {ProofVerifier} from "../src/ProofVerifier.sol";
import {EscrowReactiveRelay} from "../src/reactive/EscrowReactiveRelay.sol";
import {OmniEscrowReactive} from "../src/reactive/OmniEscrowReactive.sol";
import {MockSystemContract} from "./mocks/MockSystemContract.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {MockCallbackProxy} from "./mocks/MockCallbackProxy.sol";

/// @notice Full simulated loop of the v1 relay: the REAL events emitted by the escrow and the verifier are
///         captured and forwarded to the relay as Reactive would; the requested callbacks are delivered to the escrow
///         by the Callback Proxy, first argument rewritten with the relay's address (network behavior).
contract EscrowReactiveRelayTest is Test {
    address internal constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;
    address internal constant CRON_EMITTER = 0x0000000000000000000000000000000000fffFfF;
    uint256 internal constant CRON100 = uint256(keccak256("Cron100(uint256)"));
    uint256 internal constant AMOUNT = 1_000e6;
    uint64 internal constant GAS = 1_000_000;

    MockSystemContract internal sys;
    MockUSDC internal usdc;
    MockCallbackProxy internal proxy;
    EscrowReactiveRelay internal relay;
    ProofVerifier internal verifier;
    DAOEscrow internal escrow;

    address internal dao = makeAddr("dao");
    address internal beneficiary = makeAddr("beneficiary");
    address internal signer;
    uint256 internal signerKey;

    uint256 internal delivered; // callbacks already delivered
    uint256 internal logNonce; // generates unique txHashes

    function setUp() public {
        vm.etch(SYSTEM_ADDR, type(MockSystemContract).runtimeCode);
        sys = MockSystemContract(payable(SYSTEM_ADDR));
        (signer, signerKey) = makeAddrAndKey("signer");
        usdc = new MockUSDC();
        proxy = new MockCallbackProxy();
        relay = _deploy(2);
        usdc.mint(dao, 100 * AMOUNT);
        vm.prank(dao);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function _deploy(uint16 perTick) internal returns (EscrowReactiveRelay r) {
        uint64 n = vm.getNonce(address(this));
        address predVerifier = vm.computeCreateAddress(address(this), uint256(n) + 1);
        address predEscrow = vm.computeCreateAddress(address(this), uint256(n) + 2);
        r = new EscrowReactiveRelay(block.chainid, predVerifier, block.chainid, predEscrow, GAS, CRON100, perTick);
        verifier = new ProofVerifier(predEscrow);
        escrow = new DAOEscrow(address(verifier), address(usdc), address(proxy), address(r));
        escrow.setCallbackFee(0); // callback fee (M4) tested in CallbackFee.t.sol
        assertEq(address(escrow), predEscrow);
    }

    // ——— tooling: simulated Reactive network ———

    /// @dev Forwards to the relay the captured logs emitted by the escrow or the verifier.
    function _forward(Vm.Log[] memory logs) internal {
        for (uint256 i = 0; i < logs.length; i++) {
            Vm.Log memory l = logs[i];
            if (l.emitter != address(escrow) && l.emitter != address(verifier)) continue;
            uint256 t0 = uint256(l.topics[0]);
            bool tracked = l.emitter == address(verifier)
                ? t0 == relay.MILESTONE_VERIFIED_TOPIC0()
                : (t0 == relay.TERMS_SET_TOPIC0() || t0 == relay.DEADLINE_EXTENDED_TOPIC0()
                    || t0 == relay.ESCROW_VERIFIED_TOPIC0() || t0 == relay.FUNDS_RELEASED_TOPIC0()
                    || t0 == relay.FUNDS_REFUNDED_TOPIC0() || t0 == relay.CALLBACK_SKIPPED_TOPIC0()
                    || t0 == relay.ESCROW_RESYNCED_TOPIC0());
            if (!tracked) continue;
            IReactive.LogRecord memory rec;
            rec.chainId = block.chainid;
            rec.contractAddress = l.emitter;
            rec.topic0 = t0;
            rec.topic1 = l.topics.length > 1 ? uint256(l.topics[1]) : 0;
            rec.topic2 = l.topics.length > 2 ? uint256(l.topics[2]) : 0;
            rec.topic3 = l.topics.length > 3 ? uint256(l.topics[3]) : 0;
            rec.data = l.data;
            rec.txHash = uint256(keccak256(abi.encode("tx", ++logNonce)));
            rec.logIndex = i;
            _react(rec);
        }
    }

    function _react(IReactive.LogRecord memory rec) internal {
        vm.prank(SYSTEM_ADDR);
        relay.react(rec);
    }

    function _tick() internal {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = CRON_EMITTER;
        rec.topic0 = CRON100;
        rec.data = abi.encode(block.number);
        rec.txHash = uint256(keccak256(abi.encode("cron", ++logNonce)));
        _react(rec);
    }

    /// @dev Delivers to the escrow all callbacks requested since the last delivery, like the Callback Proxy.
    function _deliverAll() internal {
        uint256 total = sys.callbackCount();
        for (; delivered < total; delivered++) {
            (, address recipient,, bytes memory payload) = sys.callbackAt(delivered);
            assembly {
                mstore(add(payload, 36), sload(relay.slot)) // 1st argument rewritten by the network
            }
            vm.recordLogs();
            vm.prank(address(proxy));
            (bool ok,) = recipient.call(payload);
            assertTrue(ok, "callback delivered");
            _forward(vm.getRecordedLogs());
        }
    }

    function _lock(uint64 deadline) internal returns (uint256 id) {
        vm.recordLogs();
        vm.prank(dao);
        id = escrow.lock(beneficiary, AMOUNT, signer, deadline);
        _forward(vm.getRecordedLogs());
    }

    function _prove(uint256 id, bytes32 proofHash) internal {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, verifier.digest(id, proofHash));
        vm.recordLogs();
        verifier.submitProof(id, proofHash, abi.encodePacked(r, s, v));
        _forward(vm.getRecordedLogs());
    }

    function _lastPayloadSelector() internal view returns (bytes4 sel) {
        (,,, bytes memory payload) = sys.callbackAt(sys.callbackCount() - 1);
        assembly {
            sel := mload(add(payload, 32))
        }
    }

    // ——— construction ———

    function test_Constructor_SubscribesEscrowEvents_CronAsleep() public view {
        // 1 (MilestoneVerified, inherited) + 8 escrow events (GasToppedUp added in v3, M9) (including CallbackSkipped and
        // EscrowResynced; FundsLocked no longer followed, L4); CRON idle.
        assertEq(sys.subscriptionCount(), 9);
        assertEq(sys.subscriptionsTo(relay.GAS_TOPPED_UP_TOPIC0()), 1, "gas top-up tracked (M9)");
        assertEq(sys.subscriptionsTo(relay.ESCROW_RESYNCED_TOPIC0()), 1, "re-announcement tracked (v2)");
        assertEq(sys.subscriptionsTo(CRON100), 0, "no tick paid without an open escrow");
        assertFalse(relay.cronActive());
        assertEq(relay.cronTopic(), CRON100);
        assertEq(relay.maxPerTick(), 2);
    }

    function test_Constructor_RejectsUnknownCronTopicAndBadPerTick() public {
        vm.expectRevert(abi.encodeWithSelector(EscrowReactiveRelay.ReactiveUnknownCronTopic.selector, uint256(123)));
        new EscrowReactiveRelay(1, address(1), 1, address(2), GAS, 123, 2);
        vm.expectRevert(abi.encodeWithSelector(EscrowReactiveRelay.ReactiveMaxPerTickOutOfRange.selector, uint16(0)));
        new EscrowReactiveRelay(1, address(1), 1, address(2), GAS, CRON100, 0);
        vm.expectRevert(abi.encodeWithSelector(EscrowReactiveRelay.ReactiveMaxPerTickOutOfRange.selector, uint16(51)));
        new EscrowReactiveRelay(1, address(1), 1, address(2), GAS, CRON100, 51);
    }

    // ——— full loop: deadline passed → automatic refund ———

    /// Audit 20/11, deadline decoding: EscrowTermsSet(uint256 indexed escrowId, address indexed signer, uint64 deadline) carries only
    /// the deadline in its data (the signer is a topic). The relay reads exactly the deadline of the real log, not the
    /// signer address.
    function test_TermsSet_DecodesDeadlineNotSigner() public {
        uint64 deadline = uint64(block.timestamp + 3 hours);
        uint256 id = _lock(deadline);
        (uint64 tracked,,,,,) = relay.entryOf(id);
        assertEq(tracked, deadline, "deadline read from the EscrowTermsSet data");
    }

    function test_Loop_ExpiredEscrow_RefundedAutomatically() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        _lock(deadline);
        assertEq(relay.openCount(), 1, "escrow tracked");

        _tick(); // before the deadline: nothing
        assertEq(sys.callbackCount(), 0);

        vm.warp(uint256(deadline) + 1);
        _tick();
        assertEq(sys.callbackCount(), 1);
        assertEq(_lastPayloadSelector(), DAOEscrow.refundExpired.selector);

        uint256 before = usdc.balanceOf(dao);
        _deliverAll();
        assertEq(usdc.balanceOf(dao), before + AMOUNT, "DAO refunded without doing anything");
        assertEq(relay.openCount(), 0, "escrow closed in the registry");

        vm.roll(block.number + 10_000);
        _tick();
        assertEq(sys.callbackCount(), 1, "no further request");
    }

    // ——— full loop: validated proof → release, never a refund ———

    function test_Loop_ProofReleases_AndNeverRefunds() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        _prove(id, keccak256("merge:abc"));
        assertEq(_lastPayloadSelector(), DAOEscrow.releaseFunds.selector);
        _deliverAll();
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
        assertEq(relay.openCount(), 0);

        vm.warp(uint256(deadline) + 1);
        _tick();
        assertEq(sys.callbackCount(), 1, "no refund after release");
    }

    // ——— extension ———

    function test_Loop_ExtendedDeadline_PostponesRefund() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        uint64 later = deadline + 1 days;
        vm.recordLogs();
        vm.prank(dao);
        escrow.extendDeadline(id, later);
        _forward(vm.getRecordedLogs());

        vm.warp(uint256(deadline) + 1);
        _tick();
        assertEq(sys.callbackCount(), 0, "old deadline ignored");

        vm.warp(uint256(later) + 1);
        _tick();
        assertEq(sys.callbackCount(), 1);
        _deliverAll();
        assertEq(escrow.escrowState(id), 3);
    }

    // ——— bounded re-issue ———

    function test_Retry_UndeliveredRefund_ReissuedThenCapped() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        _tick();
        assertEq(sys.callbackCount(), 1);

        _tick(); // too early to re-issue
        assertEq(sys.callbackCount(), 1);

        for (uint256 k = 0; k < 5; k++) {
            vm.roll(block.number + relay.RETRY_BLOCKS());
            _tick();
        }
        assertEq(sys.callbackCount(), relay.MAX_ATTEMPTS(), "number of requests bounded");
        (,,, uint8 refundAttempts,,) = relay.entryOf(id);
        assertEq(refundAttempts, relay.MAX_ATTEMPTS());
    }

    function test_Retry_LostReleaseCallback_IsReissued() public {
        uint256 id = _lock(uint64(block.timestamp + 1 hours));
        _prove(id, keccak256("merge:def"));
        assertEq(sys.callbackCount(), 1);
        delivered = 1; // the release callback is lost

        vm.roll(block.number + relay.RETRY_BLOCKS());
        _tick();
        assertEq(sys.callbackCount(), 2);
        assertEq(_lastPayloadSelector(), DAOEscrow.releaseFunds.selector);
        delivered = 1;
        _deliverAll();
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
    }

    // ——— issues found during cross-review ———

    /// @dev MilestoneVerified lost: only EscrowVerified (destination) arrives. The release still goes out.
    function test_Review_EscrowVerifiedOnly_StillRequestsRelease() public {
        uint256 id = _lock(uint64(block.timestamp + 1 hours));
        bytes32 ph = keccak256("merge:only-escrow");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, verifier.digest(id, ph));
        verifier.submitProof(id, ph, abi.encodePacked(r, s, v)); // MilestoneVerified log NOT forwarded
        assertEq(sys.callbackCount(), 0);
        vm.recordLogs();
        escrow.recordVerification(id);
        _forward(vm.getRecordedLogs());
        assertEq(sys.callbackCount(), 1);
        assertEq(_lastPayloadSelector(), DAOEscrow.releaseFunds.selector);
        _deliverAll();
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
    }

    /// @dev Refunds exhausted, then the proof arrives: the release is not blocked by the old counter.
    function test_Review_ExhaustedRefunds_DoNotBlockRelease() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        for (uint256 k = 0; k < 4; k++) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
        delivered = sys.callbackCount(); // refunds never delivered
        // M-1: a proof after the deadline is rejected; the DAO extends first, then the proof releases.
        vm.recordLogs();
        vm.prank(dao);
        escrow.extendDeadline(id, uint64(block.timestamp + 1 hours));
        _forward(vm.getRecordedLogs());
        _prove(id, keccak256("merge:late"));
        assertEq(_lastPayloadSelector(), DAOEscrow.releaseFunds.selector);
        _deliverAll();
        assertEq(usdc.balanceOf(beneficiary), AMOUNT, "refunds exhausted: the release still goes through");
    }

    /// @dev Lasna clock ahead: skipped refunds (deadline not yet reached on the
    ///      funds chain) do not consume attempts; the refund eventually goes through.
    function test_Review_ClockSkew_SkippedRefundsAreNotCounted() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        for (uint256 k = 0; k < relay.MAX_REFUND_SKIPS(); k++) {
            vm.warp(uint256(deadline) + 1); // Lasna "ahead"
            _tick();
            vm.warp(uint256(deadline) - 60); // the funds chain is not there yet
            _deliverAll(); // CallbackSkipped(LOCKED) forwarded to the relay
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
        (,,, uint8 refundAttempts,,) = relay.entryOf(id);
        assertEq(refundAttempts, 0, "skipped attempts not counted");
        vm.warp(uint256(deadline) + 1);
        _tick();
        _deliverAll();
        assertEq(escrow.escrowState(id), 3, "refunded at the real deadline");
    }

    // ——— duplicates, bounds, security ———

    function test_DuplicateLog_IsIgnored() public {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = CRON_EMITTER;
        rec.topic0 = CRON100;
        rec.txHash = 42;
        rec.logIndex = 7;
        uint64 deadline = uint64(block.timestamp + 1 hours);
        _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        _react(rec);
        _react(rec); // same log replayed
        assertEq(sys.callbackCount(), 1);
    }

    function test_Tick_IsBoundedAndRotates() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        for (uint256 i = 0; i < 5; i++) _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        _tick();
        assertEq(sys.callbackCount(), 2, "at most maxPerTick per tick");
        _tick();
        assertEq(sys.callbackCount(), 4);
        _tick();
        assertEq(sys.callbackCount(), 5, "all escrows reached round-robin");
        _deliverAll();
        assertEq(relay.openCount(), 0);
    }

    function test_React_OnlySystem() public {
        IReactive.LogRecord memory rec;
        rec.contractAddress = CRON_EMITTER;
        rec.chainId = block.chainid;
        rec.topic0 = CRON100;
        vm.expectRevert();
        relay.react(rec);
    }

    function test_React_WrongCronTopic_Reverts() public {
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = CRON_EMITTER;
        rec.topic0 = uint256(keccak256("Cron1(uint256)"));
        vm.prank(SYSTEM_ADDR);
        vm.expectRevert(abi.encodeWithSelector(OmniEscrowReactive.ReactiveWrongTopic.selector, rec.topic0));
        relay.react(rec);
    }

    function testFuzz_Refund_NeverPaysBeneficiary(uint32 extra) public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        _lock(deadline);
        vm.warp(uint256(deadline) + 1 + extra);
        _tick();
        _deliverAll();
        assertEq(usdc.balanceOf(beneficiary), 0);
    }

    // ——— automatic CRON: on while an escrow is open ———

    function test_Cron_OnAtFirstLock_OffWhenLastEscrowCloses() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 a = _lock(deadline);
        assertTrue(relay.cronActive(), "on at the first tracked escrow");
        assertEq(sys.subscriptionsTo(CRON100), 1);
        uint256 b = _lock(deadline);
        assertEq(sys.subscriptionsTo(CRON100), 1, "a single subscription for several escrows");

        _prove(a, keccak256("deliverable"));
        _deliverAll(); // a released, b still open
        assertEq(escrow.escrowState(a), 2);
        assertTrue(relay.cronActive(), "stays on while b is open");
        assertEq(sys.unsubscriptionsTo(CRON100), 0);

        vm.warp(uint256(deadline) + 1);
        _tick();
        _deliverAll(); // b refunded by the CRON
        assertEq(escrow.escrowState(b), 3);
        assertEq(relay.openCount(), 0);
        assertFalse(relay.cronActive(), "off when the last escrow closes");
        assertEq(sys.unsubscriptionsTo(CRON100), 1);

        _lock(uint64(block.timestamp + 1 hours));
        assertTrue(relay.cronActive(), "switches back on at the next lock");
        assertEq(sys.subscriptionsTo(CRON100), 2);
    }

    function test_Cron_SubscribeFailure_NeverBlocksTracking_ThenSyncRepairs() public {
        sys.setFailSubscriptions(true);
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        assertEq(relay.openCount(), 1, "escrow tracked despite the subscription failure");
        assertFalse(relay.cronActive());

        sys.setFailSubscriptions(false);
        relay.syncCron(); // anyone can repair
        assertTrue(relay.cronActive());
        assertEq(sys.subscriptionsTo(CRON100), 1);
        relay.syncCron(); // already in sync: nothing
        assertEq(sys.subscriptionsTo(CRON100), 1);

        vm.warp(uint256(deadline) + 1);
        _tick();
        _deliverAll();
        assertEq(escrow.escrowState(id), 3, "refunded once the CRON is repaired");
        assertFalse(relay.cronActive());
    }

    function test_Cron_LateTickAfterSwitchOff_IsHarmless() public {
        uint256 id = _lock(uint64(block.timestamp + 1 hours));
        _prove(id, keccak256("deliverable"));
        _deliverAll();
        assertFalse(relay.cronActive());
        uint256 before = sys.callbackCount();
        _tick(); // tick already in flight at unsubscription time
        assertEq(sys.callbackCount(), before, "no request without an open escrow");
    }

    // ——— v2: re-announcement of a missed escrow (DAOEscrow.resyncTerms) ———

    /// @dev Lock without forwarding to the relay: the reactive contract was out of funds or down.
    function _lockMissed(uint64 deadline) internal returns (uint256 id) {
        vm.prank(dao);
        id = escrow.lock(beneficiary, AMOUNT, signer, deadline);
    }

    function _resync(address by, uint256 id) internal {
        vm.recordLogs();
        vm.prank(by);
        escrow.resyncTerms(id);
        _forward(vm.getRecordedLogs());
    }

    /// @dev Testnet scenario: EscrowTermsSet missed → the CRON sees nothing; a re-announcement → refund.
    function test_Resync_MissedTerms_CronRefundsAfterResync() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lockMissed(deadline);
        assertEq(relay.openCount(), 0, "missed escrow: unknown to the relay");
        vm.warp(uint256(deadline) + 1);
        _tick();
        assertEq(sys.callbackCount(), 0, "without re-announcement, no refund");

        _resync(dao, id);
        assertEq(relay.openCount(), 1, "re-registered");
        (uint64 d,,,,,) = relay.entryOf(id);
        assertEq(d, deadline);
        _tick();
        assertEq(sys.callbackCount(), 1);
        assertEq(_lastPayloadSelector(), DAOEscrow.refundExpired.selector);
        _deliverAll();
        assertEq(escrow.escrowState(id), 3, "REFUNDED");
        assertEq(usdc.balanceOf(dao), 100 * AMOUNT, "DAO refunded");
        assertEq(relay.openCount(), 0, "closed in the registry");
    }

    /// @dev Proof validated during the outage (MilestoneVerified and EscrowVerified missed): the re-announcement of a
    ///      VERIFIED escrow carries the proofHash, the release goes out immediately.
    function test_Resync_VerifiedEscrow_ReleasesAtOnce() public {
        uint256 id = _lockMissed(uint64(block.timestamp + 1 hours));
        bytes32 ph = keccak256("merge:during-the-outage");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, verifier.digest(id, ph));
        verifier.submitProof(id, ph, abi.encodePacked(r, s, v));
        escrow.recordVerification(id); // logs not forwarded
        assertEq(sys.callbackCount(), 0);

        _resync(beneficiary, id);
        assertEq(sys.callbackCount(), 1);
        assertEq(_lastPayloadSelector(), DAOEscrow.releaseFunds.selector);
        _deliverAll();
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
    }

    /// @dev Attempts exhausted (callback deposit empty on the destination side): the re-announcement resets them.
    function test_Resync_ExhaustedRefunds_RetriedAfterResync() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        for (uint256 k = 0; k < 5; k++) {
            _tick();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
        uint256 capped = sys.callbackCount();
        assertEq(capped, relay.MAX_ATTEMPTS());
        delivered = capped; // never delivered
        _tick();
        assertEq(sys.callbackCount(), capped, "cap reached: nothing more without re-announcement");

        _resync(signer, id);
        _tick();
        assertEq(sys.callbackCount(), capped + 1, "new attempt");
        _deliverAll();
        assertEq(escrow.escrowState(id), 3);
    }

    /// @dev Only the escrow's parties can re-announce; a third party cannot make the relay pay for reactions.
    function test_Resync_OnlyEscrowParties() public {
        uint256 id = _lockMissed(uint64(block.timestamp + 1 hours));
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(DAOEscrow.NotEscrowParty.selector);
        escrow.resyncTerms(id);
        address[3] memory parties = [dao, beneficiary, signer];
        for (uint256 k = 0; k < 3; k++) {
            vm.warp(block.timestamp + escrow.RESYNC_COOLDOWN());
            vm.prank(parties[k]);
            escrow.resyncTerms(id);
        }
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.UnknownEscrow.selector, uint256(99)));
        escrow.resyncTerms(99);
    }

    /// @dev Anti-draining: at most one re-announcement per RESYNC_COOLDOWN per escrow.
    function test_Resync_Cooldown() public {
        uint256 id = _lockMissed(uint64(block.timestamp + 1 hours));
        vm.prank(dao);
        escrow.resyncTerms(id);
        uint64 next = escrow.lastResyncAt(id) + escrow.RESYNC_COOLDOWN();
        vm.warp(uint256(next) - 1);
        vm.prank(beneficiary); // another party does not bypass the bound
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.ResyncCooldown.selector, next));
        escrow.resyncTerms(id);
        vm.warp(next);
        vm.prank(beneficiary);
        escrow.resyncTerms(id);
        assertEq(escrow.lastResyncAt(id), next);
    }

    /// @dev Fuzz: over any window, the number of accepted re-announcements is bounded by the duration.
    function testFuzz_Resync_RateBounded(uint32[16] memory gaps) public {
        uint256 id = _lockMissed(uint64(block.timestamp + 365 days));
        uint256 start = block.timestamp;
        uint256 accepted;
        for (uint256 k = 0; k < gaps.length; k++) {
            vm.warp(block.timestamp + (gaps[k] % 1 hours));
            vm.prank(dao);
            try escrow.resyncTerms(id) {
                accepted++;
            } catch {}
        }
        uint256 window = block.timestamp - start;
        assertLe(accepted, window / escrow.RESYNC_COOLDOWN() + 1, "rate bounded by the minimum delay");
    }

    /// @dev A closed escrow cannot be re-announced, and the relay never reopens an escrow seen as closed.
    function test_Resync_ClosedEscrow_NeverReopened() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        vm.warp(uint256(deadline) + 1);
        _tick();
        _deliverAll();
        assertEq(escrow.escrowState(id), 3);
        vm.prank(dao);
        vm.expectRevert(abi.encodeWithSelector(DAOEscrow.EscrowNotOpen.selector, id));
        escrow.resyncTerms(id);

        // Forged or replayed re-announcement after closure: ignored by the relay.
        IReactive.LogRecord memory rec;
        rec.chainId = block.chainid;
        rec.contractAddress = address(escrow);
        rec.topic0 = relay.ESCROW_RESYNCED_TOPIC0();
        rec.topic1 = id;
        rec.topic2 = uint256(uint160(dao));
        rec.data = abi.encode(uint8(1), deadline, bytes32(0));
        rec.txHash = uint256(keccak256("replay"));
        uint256 before = sys.callbackCount();
        _react(rec);
        assertEq(relay.openCount(), 0, "never reopened");
        _tick();
        assertEq(sys.callbackCount(), before);
    }

    /// @dev EscrowTermsSet missed then extension by the DAO: DeadlineExtended is enough to re-register the escrow.
    function test_Resync_DeadlineExtended_RelistsMissedEscrow() public {
        uint256 id = _lockMissed(uint64(block.timestamp + 1 hours));
        uint64 later = uint64(block.timestamp + 2 hours);
        vm.recordLogs();
        vm.prank(dao);
        escrow.extendDeadline(id, later);
        _forward(vm.getRecordedLogs());
        assertEq(relay.openCount(), 1);
        vm.warp(uint256(later) + 1);
        _tick();
        _deliverAll();
        assertEq(escrow.escrowState(id), 3);
    }

    /// @dev The re-announcement moves no funds and does not change the escrow's state.
    function test_Resync_MovesNoFunds() public {
        uint256 id = _lockMissed(uint64(block.timestamp + 1 hours));
        uint256 held = usdc.balanceOf(address(escrow));
        (address d, address b, uint256 amt, uint8 st) = escrow.getEscrow(id);
        vm.prank(dao);
        escrow.resyncTerms(id);
        (address d2, address b2, uint256 amt2, uint8 st2) = escrow.getEscrow(id);
        assertEq(usdc.balanceOf(address(escrow)), held);
        assertEq(abi.encode(d, b, amt, st), abi.encode(d2, b2, amt2, st2));
    }

    // ——— audit M6: bounded refund re-issues ———

    function _refundRequests(uint256 id) internal view returns (uint256 c) {
        uint256 total = sys.callbackCount();
        for (uint256 i; i < total; ++i) {
            (,,, bytes memory payload) = sys.callbackAt(i);
            bytes4 sel;
            uint256 eid;
            assembly {
                sel := mload(add(payload, 32))
                eid := mload(add(payload, 68))
            }
            if (sel == DAOEscrow.refundExpired.selector && eid == id) ++c;
        }
    }

    /// @dev M6: a refund skipped on a LOCKED escrow gives the attempt back at most MAX_REFUND_SKIPS times; a clock
    ///      that never catches up can no longer make the relay ask forever.
    function test_M6_LockedSkips_GiveBackBounded() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        for (uint256 k = 0; k < 20; k++) {
            vm.warp(uint256(deadline) + 1); // Lasna "ahead"
            _tick();
            vm.warp(uint256(deadline) - 60); // the funds chain never catches up
            _deliverAll();
            vm.roll(block.number + relay.RETRY_BLOCKS());
        }
        assertEq(
            _refundRequests(id), uint256(relay.MAX_ATTEMPTS()) + relay.MAX_REFUND_SKIPS(), "bounded refund requests"
        );
        assertEq(relay.openCount(), 0, "exhausted entry unlisted");
        assertFalse(relay.cronActive(), "CRON off");
        assertEq(escrow.escrowState(id), 1, "no fund moved");
    }

    /// @dev M6: MilestoneVerified missed by the relay; the refundExpired callback records the validated proof
    ///      (EscrowVerified with its hash, CallbackSkipped with state VERIFIED): the relay then releases.
    function test_M6_VerifiedAtVerifier_RefundCallbackTurnsIntoRelease() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        bytes32 h = keccak256("m6-proof");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, verifier.digest(id, h));
        verifier.submitProof(id, h, abi.encodePacked(r, s, v)); // not forwarded: missed by the relay
        vm.warp(uint256(deadline) + 1);
        _tick();
        vm.recordLogs();
        _deliverAll(); // refundExpired: VERIFIED recorded, EscrowVerified forwarded -> release requested
        _deliverAll(); // the release requested on EscrowVerified
        assertEq(escrow.escrowState(id), 2, "released by the follow-up callback");
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
        assertEq(_refundRequests(id), 1, "a single refund request");
        assertEq(relay.openCount(), 0);
    }

    /// @dev L7 (plan v2 1.4): the relay learns VERIFIED from a skipped refund but missed EscrowVerified (no proofHash).
    ///      Before the fix the entry stayed listed for life (tick: `continue`) and the CRON was never unsubscribed.
    ///      Now it leaves the watch list (EntryAwaitingProof); a resync carrying the hash releases the funds.
    function test_B7_VerifiedSkipWithoutHash_UnlistedThenReleasedOnResync() public {
        uint64 deadline = uint64(block.timestamp + 1 hours);
        uint256 id = _lock(deadline);
        bytes32 h = keccak256("b7-proof");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, verifier.digest(id, h));
        verifier.submitProof(id, h, abi.encodePacked(r, s, v)); // MilestoneVerified missed
        vm.warp(uint256(deadline) + 1);
        _tick();
        assertEq(sys.callbackCount(), 1, "refund requested");
        // Deliver the refund callback, but forward only CallbackSkipped (EscrowVerified missed too).
        (, address recipient,, bytes memory payload) = sys.callbackAt(0);
        assembly {
            mstore(add(payload, 36), sload(relay.slot))
        }
        delivered = 1;
        vm.recordLogs();
        vm.prank(address(proxy));
        (bool ok,) = recipient.call(payload);
        assertTrue(ok);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (uint256(logs[i].topics[0]) == relay.ESCROW_VERIFIED_TOPIC0()) logs[i].topics[0] = bytes32(0);
        }
        _forward(logs);
        (, bool verified,,,,) = relay.entryOf(id);
        assertTrue(verified, "VERIFIED learnt from the skip");
        assertEq(relay.openCount(), 0, "no hash: unlisted at once");
        assertFalse(relay.cronActive(), "CRON unsubscribed");
        for (uint256 i; i < 5; ++i) {
            vm.roll(block.number + relay.RETRY_BLOCKS());
            _tick();
        }
        assertEq(sys.callbackCount(), 1, "nothing more requested");
        // A party re-announces the escrow: EscrowResynced carries the state and the hash -> release.
        vm.warp(block.timestamp + escrow.RESYNC_COOLDOWN());
        vm.recordLogs();
        vm.prank(beneficiary);
        escrow.resyncTerms(id);
        _forward(vm.getRecordedLogs());
        _deliverAll();
        assertEq(escrow.escrowState(id), 2, "released");
        assertEq(usdc.balanceOf(beneficiary), AMOUNT);
        assertEq(relay.openCount(), 0);
    }
}
