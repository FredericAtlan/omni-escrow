// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {OmniEscrowReactive} from "./OmniEscrowReactive.sol";

/// @title EscrowReactiveRelay
/// @notice Generic reactive relay for the escrow (v1): in addition to release on a validated proof
///         (inherited from OmniEscrowReactive), it keeps on Reactive Lasna a registry of deadlines fed by
///         the escrow's events, and on each CRON tick requests `refundExpired` for expired escrows
///         without a validated proof. It re-issues a request that had no effect (release or refund), a bounded
///         number of times. No human action is required, whether the work is delivered or not.
/// @dev CRON (Reactive docs, "Subscribing To CRON Events"): emitted by the legacy system contract
///      0x…fffFfF on the reactive chain; topic_0 = keccak256("CronN(uint256)"); every tick is billed,
///      hence a single interval per contract. The LogRecord carries no timestamp: block.timestamp is used.
///      The escrow remains the final arbiter: its callbacks are idempotent and re-check deadline and proof.
///      Automatic CRON: every tick is billed even when there is nothing to do. The contract therefore only subscribes
///      to the CRON while at least one escrow is open (subscription on the first tracked escrow, unsubscription when the
///      last one closes). A subscription failure never blocks tracking (try/catch); `syncCron()`, open to anyone,
///      brings the subscription back in line with the registry.
///      Parked deadlines (audit v3, second high finding): an escrow whose deadline is later than now + PARK_HORIZON
///      and which has no validated proof has nothing to do before that deadline. It is "parked" outside the watch
///      list, like the far warranties of StreamReactiveRelay: a slow clock (SLOW_CRON_TOPIC0 = Cron10000, subscribed
///      only while something is parked) reviews the parked entries round-robin and moves each one back to the watch
///      list once its deadline is within PARK_HORIZON. A dust lock with a far deadline therefore no longer keeps the
///      regular CRON (and its billed ticks) on until that deadline. A validated proof always lists the escrow at once.
contract EscrowReactiveRelay is OmniEscrowReactive {
    /// @notice Emitter of CRON events on the reactive chain (legacy system contract).
    address public constant CRON_EMITTER = 0x0000000000000000000000000000000000fffFfF;
    uint256 public constant CRON1_TOPIC0 = uint256(keccak256("Cron1(uint256)"));
    uint256 public constant CRON10_TOPIC0 = uint256(keccak256("Cron10(uint256)"));
    uint256 public constant CRON100_TOPIC0 = uint256(keccak256("Cron100(uint256)"));
    uint256 public constant CRON1000_TOPIC0 = uint256(keccak256("Cron1000(uint256)"));
    uint256 public constant CRON10000_TOPIC0 = uint256(keccak256("Cron10000(uint256)"));

    /// @notice Tracked escrow events (signatures from the frozen / target ABI).
    uint256 public constant TERMS_SET_TOPIC0 = uint256(keccak256("EscrowTermsSet(uint256,address,uint64)"));
    uint256 public constant DEADLINE_EXTENDED_TOPIC0 = uint256(keccak256("DeadlineExtended(uint256,uint64,uint64)"));
    uint256 public constant ESCROW_VERIFIED_TOPIC0 = uint256(keccak256("EscrowVerified(uint256,bytes32,uint64)"));
    uint256 public constant FUNDS_RELEASED_TOPIC0 = uint256(keccak256("FundsReleased(uint256,address,uint256,bytes32)"));
    uint256 public constant FUNDS_REFUNDED_TOPIC0 = uint256(keccak256("FundsRefunded(uint256,address,uint256)"));
    uint256 public constant CALLBACK_SKIPPED_TOPIC0 = uint256(keccak256("CallbackSkipped(uint256,bytes4,uint8)"));
    uint256 public constant ESCROW_RESYNCED_TOPIC0 =
        uint256(keccak256("EscrowResynced(uint256,address,uint8,uint64,bytes32)"));
    /// @notice DAOEscrow.depositGas (EscrowGasToppedUp, audit M9): the callback reserve was refilled, the escrows whose attempts ran out
    ///         are watched again with fresh attempts.
    uint256 public constant GAS_TOPPED_UP_TOPIC0 = uint256(keccak256("EscrowGasToppedUp(address,uint256,uint256)"));
    /// @notice Audit M3: mirror of the escrow's MIN_GAS_DEPOSIT (the relay lives on another chain). A top-up event
    ///         below it, or arriving while no entry is exhausted, re-arms nothing and does not touch the CRON.
    uint256 public constant MIN_GAS_DEPOSIT = 0.001 ether;
    /// @dev Audit L4: no dust filter here. DAOEscrow.lock rejects any amount below minLockAmount, itself never below
    ///      MIN_LOCK_AMOUNT_FLOOR (setMinLockAmount bounds it), so a dust escrow cannot exist on the funds chain. Following
    ///      FundsLocked only to test `amount < floor` cost one billed reaction per lock for a branch that could never run:
    ///      the subscription and the branch were removed. Dust is refused at the source (AmountBelowMinimum).
    /// @dev Selectors of the requested callbacks, and VERIFIED state of the escrow (DAOEscrow codes 0..4).
    bytes4 internal constant REFUND_EXPIRED_SELECTOR = bytes4(keccak256("refundExpired(address,uint256)"));
    uint8 internal constant ESCROW_STATE_LOCKED = 1;
    uint8 internal constant ESCROW_STATE_VERIFIED = 4;
    uint8 internal constant ESCROW_STATE_RELEASED = 2;
    uint8 internal constant ESCROW_STATE_REFUNDED = 3;

    /// @notice A request with no effect is re-issued after this number of reactive blocks (~1.07 s/block on Lasna).
    uint256 public constant RETRY_BLOCKS = 1000;
    /// @notice Maximum number of requests per escrow and per action.
    uint8 public constant MAX_ATTEMPTS = 3;
    /// @notice Maximum number of refund attempts given back by a refundExpired skipped on a LOCKED escrow (clock skew
    ///         between the reactive chain and the funds chain), over the whole life of the escrow. Beyond it, a skip
    ///         no longer gives the attempt back: at most MAX_ATTEMPTS + MAX_REFUND_SKIPS refund requests per escrow
    ///         between two deadline changes.
    uint8 public constant MAX_REFUND_SKIPS = 3;
    uint16 public constant MAX_PER_TICK_LIMIT = 50;
    /// @notice Slow clock reviewing parked deadlines (subscribed only while at least one entry is parked).
    uint256 public constant SLOW_CRON_TOPIC0 = CRON10000_TOPIC0;
    /// @notice A deadline later than now + PARK_HORIZON is parked instead of being watched on every tick. Larger than
    ///         the slow clock period (Cron10000: about 3 h at ~1.07 s per reactive block), so a parked escrow is back
    ///         on the watch list well before its deadline: the refund is requested as early as without parking.
    uint64 public constant PARK_HORIZON = 1 days;

    /// @dev Separate counters: a skipped refund must never prevent a release, and vice versa.
    struct Entry {
        uint64 deadline;
        bool verified;
        bool terminal;
        bool listed;
        uint8 refundAttempts;
        uint8 releaseAttempts;
        uint64 lastRequestBlock;
        bytes32 proofHash;
        /// @notice Refund attempts already given back by LOCKED skips (at most MAX_REFUND_SKIPS).
        uint8 refundSkips;
        /// @notice Deadline beyond PARK_HORIZON and no validated proof: kept outside the watch list until it gets close.
        bool parked;
    }

    /// @notice CRON interval chosen at deployment (topic_0 of one of the five CronN events).
    uint256 public immutable cronTopic;
    /// @notice Maximum number of escrows examined per tick (bounds the gas of react).
    uint16 public immutable maxPerTick;
    /// @notice Reactive chain where this contract is deployed (source of CRON events).
    uint256 public immutable reactiveChainId;

    mapping(uint256 => Entry) private _entries;
    uint256[] private _open;
    mapping(uint256 => uint256) private _openIndex; // position + 1 in _open
    uint256 public cursor;
    mapping(bytes32 => bool) public processedLogs;
    /// @notice True while the contract is subscribed to the CRON (at least one escrow open).
    bool public cronActive;
    /// @dev Escrows unlisted because their attempts ran out (M3), waiting for a gas top-up (M9).
    uint256[] private _exhausted;
    mapping(uint256 => uint256) private _exhaustedIndex; // position + 1 in _exhausted
    /// @notice True while exhausted escrows remain to be watched again after a top-up (at most maxPerTick per
    ///         top-up event or CRON tick).
    bool public revivePending;
    /// @dev Parked deadlines (see PARK_HORIZON), reviewed round-robin by every CRON tick (slow or regular).
    uint256[] private _parked;
    mapping(uint256 => uint256) private _parkedIndex; // position + 1 in _parked
    uint256 public parkCursor;
    /// @notice True while the slow clock (SLOW_CRON_TOPIC0) is subscribed (at least one parked entry).
    bool public slowCronActive;

    error ReactiveUnknownCronTopic(uint256 topic0);
    error ReactiveMaxPerTickOutOfRange(uint16 maxPerTick);

    event RefundRequested(uint256 indexed escrowId, uint8 attempt);
    event ReleaseRetried(uint256 indexed escrowId, uint8 attempt);
    event EscrowTracked(uint256 indexed escrowId, uint64 deadline);
    event EscrowClosed(uint256 indexed escrowId);
    event DuplicateLogIgnored(bytes32 indexed key);
    /// @notice The CRON was switched on (on = true) or off, with the number of open escrows at that time.
    event CronSwitched(bool indexed on, uint256 openEscrows);
    /// @notice CRON subscription or unsubscription failed; escrow tracking continues.
    event CronSwitchFailed(bool indexed on);
    /// @notice Audit fix M3: an escrow whose attempts are exhausted left the watch list (`attempts` = exhausted counter).
    event EntryUnlisted(uint256 indexed id, uint8 attempts);
    /// @notice An escrow joined the watch list (first listing or re-listing after a relevant event).
    event EntryListed(uint256 indexed id);
    /// @notice The CRON subscription was switched on or off (successful call to the system contract).
    event CronSubscriptionChanged(bool active);
    /// @notice After a gas top-up (M9), an escrow whose attempts ran out is watched again with fresh attempts.
    event EntryRevived(uint256 indexed id);
    /// @notice Audit M3: a gas top-up event re-armed nothing (amount below MIN_GAS_DEPOSIT, or no exhausted entry).
    event GasTopUpIgnored(uint256 amount, uint256 exhausted);
    /// @notice Audit L7: the escrow is known VERIFIED but its proofHash is not (EscrowVerified missed): nothing can be
    ///         requested, so it leaves the watch list. EscrowVerified or EscrowResynced (which carry the hash) list it
    ///         again and the release goes out; DAOEscrow.resyncTerms lets a party re-announce it.
    event EntryAwaitingProof(uint256 indexed id);
    /// @notice A deadline later than now + PARK_HORIZON was parked outside the watch list (no validated proof).
    event EntryParked(uint256 indexed id, uint64 deadline);
    /// @notice A parked deadline came within PARK_HORIZON (or a proof was validated) and joined the watch list.
    event EntryUnparked(uint256 indexed id);
    /// @notice The slow clock subscription was switched on or off (successful call to the system contract).
    event SlowCronSubscriptionChanged(bool active);
    /// @notice Slow clock subscription or unsubscription failed; tracking continues.
    event SlowCronSwitchFailed(bool indexed on);

    constructor(
        uint256 originChainId_,
        address verifier_,
        uint256 destinationChainId_,
        address escrow_,
        uint64 callbackGasLimit_,
        uint256 cronTopic_,
        uint16 maxPerTick_
    ) payable OmniEscrowReactive(originChainId_, verifier_, destinationChainId_, escrow_, callbackGasLimit_) {
        if (!_isCronTopic(cronTopic_)) revert ReactiveUnknownCronTopic(cronTopic_);
        if (maxPerTick_ == 0 || maxPerTick_ > MAX_PER_TICK_LIMIT) revert ReactiveMaxPerTickOutOfRange(maxPerTick_);
        cronTopic = cronTopic_;
        maxPerTick = maxPerTick_;
        reactiveChainId = block.chainid;

        // CRON idle at deployment: no open escrow, no tick to pay for.
        _subscribeEscrow(TERMS_SET_TOPIC0);
        _subscribeEscrow(DEADLINE_EXTENDED_TOPIC0);
        _subscribeEscrow(ESCROW_VERIFIED_TOPIC0);
        _subscribeEscrow(FUNDS_RELEASED_TOPIC0);
        _subscribeEscrow(FUNDS_REFUNDED_TOPIC0);
        _subscribeEscrow(CALLBACK_SKIPPED_TOPIC0);
        _subscribeEscrow(ESCROW_RESYNCED_TOPIC0);
        _subscribeEscrow(GAS_TOPPED_UP_TOPIC0);
    }

    /// @notice Reaction to each tracked log: CRON tick, validated proof, or escrow event.
    function react(LogRecord calldata log_) external override onlySystem {
        bytes32 key = keccak256(abi.encode(log_.chainId, log_.txHash, log_.logIndex));
        if (processedLogs[key]) {
            emit DuplicateLogIgnored(key);
            return;
        }
        processedLogs[key] = true;

        if (log_.contractAddress == CRON_EMITTER && log_.chainId == reactiveChainId) {
            if (log_.topic0 != cronTopic && log_.topic0 != SLOW_CRON_TOPIC0) revert ReactiveWrongTopic(log_.topic0);
            _tick();
            return;
        }
        if (log_.chainId == originChainId && log_.contractAddress == verifier) {
            if (log_.topic0 != MILESTONE_VERIFIED_TOPIC0) revert ReactiveWrongTopic(log_.topic0);
            _onVerified(log_.topic1, bytes32(log_.topic2));
            _syncCron(); // N-2: a failed subscription is retried on the next tracked event
            return;
        }
        if (log_.chainId == destinationChainId && log_.contractAddress == escrow) {
            if (log_.topic0 == GAS_TOPPED_UP_TOPIC0) {
                if (_onGasToppedUp(log_.data)) _syncCron();
                return;
            }
            _onEscrowEvent(log_);
            _syncCron();
            return;
        }
        if (log_.chainId != originChainId && log_.chainId != destinationChainId) revert ReactiveWrongChain(log_.chainId);
        revert ReactiveWrongContract(log_.contractAddress);
    }

    /// @notice Brings the CRON subscription back in line with the registry (on if at least one escrow is open,
    ///         off otherwise). Open to anyone: it only repairs, never contradicts the registry.
    function syncCron() external {
        _syncCron();
    }

    // ——— views ———

    function openCount() external view returns (uint256) {
        return _open.length;
    }

    /// @notice Number of escrows currently watched (the CRON is subscribed only while it is non-zero).
    function listedCount() external view returns (uint256) {
        return _open.length;
    }

    /// @notice Number of escrows unlisted with exhausted attempts, waiting for a gas top-up (M9).
    function exhaustedCount() external view returns (uint256) {
        return _exhausted.length;
    }

    function openAt(uint256 index) external view returns (uint256) {
        return _open[index];
    }

    /// @notice Number of parked deadlines (the slow clock is subscribed only while it is non-zero).
    function parkedCount() external view returns (uint256) {
        return _parked.length;
    }

    function parkedAt(uint256 index) external view returns (uint256) {
        return _parked[index];
    }

    /// @notice True while the escrow is parked (deadline beyond PARK_HORIZON, no validated proof).
    function isParked(uint256 escrowId) external view returns (bool) {
        return _entries[escrowId].parked;
    }

    function entryOf(uint256 escrowId)
        external
        view
        returns (
            uint64 deadline,
            bool verified,
            bool terminal,
            uint8 refundAttempts,
            uint8 releaseAttempts,
            uint64 lastRequestBlock
        )
    {
        Entry storage e = _entries[escrowId];
        return (e.deadline, e.verified, e.terminal, e.refundAttempts, e.releaseAttempts, e.lastRequestBlock);
    }

    // ——— internal ———

    function _onEscrowEvent(LogRecord calldata log_) private {
        uint256 id = log_.topic1;
        Entry storage e = _entries[id];
        uint256 t0 = log_.topic0;
        if (t0 == TERMS_SET_TOPIC0) {
            _raiseDeadline(e, abi.decode(log_.data, (uint64)));
            _watch(id, e);
            emit EscrowTracked(id, e.deadline);
        } else if (t0 == DEADLINE_EXTENDED_TOPIC0) {
            (, uint64 newDeadline) = abi.decode(log_.data, (uint64, uint64));
            _raiseDeadline(e, newDeadline);
            e.refundAttempts = 0; // new deadline: refund attempts start again from zero
            _watch(id, e); // an escrow whose EscrowTermsSet was missed is (re-)registered; parked if still far
        } else if (t0 == ESCROW_VERIFIED_TOPIC0) {
            // EscrowVerified carries the proofHash: the release can go out even if MilestoneVerified was missed.
            (bytes32 proofHash,) = abi.decode(log_.data, (bytes32, uint64));
            _onVerified(id, proofHash);
        } else if (t0 == ESCROW_RESYNCED_TOPIC0) {
            (uint8 state, uint64 deadline, bytes32 proofHash) = abi.decode(log_.data, (uint8, uint64, bytes32));
            _onResynced(id, e, state, deadline, proofHash);
        } else if (t0 == CALLBACK_SKIPPED_TOPIC0) {
            _onSkipped(id, e, bytes4(bytes32(log_.topic2)), abi.decode(log_.data, (uint8)));
        } else if (t0 == FUNDS_RELEASED_TOPIC0 || t0 == FUNDS_REFUNDED_TOPIC0) {
            e.terminal = true;
            _unlist(id);
            _unpark(id);
            _dropExhausted(id);
            emit EscrowClosed(id);
        } else {
            revert ReactiveWrongTopic(t0);
        }
    }

    /// @dev Validated proof, seen on the origin chain (MilestoneVerified) or on the escrow (EscrowVerified):
    ///      the first release request goes out immediately, once.
    function _onVerified(uint256 id, bytes32 proofHash) private {
        Entry storage e = _entries[id];
        e.verified = true;
        if (e.proofHash == bytes32(0)) e.proofHash = proofHash;
        _unpark(id); // a validated proof is released at once, whatever the deadline
        _list(id, e);
        if (e.terminal || e.releaseAttempts != 0) return;
        e.releaseAttempts = 1;
        e.lastRequestBlock = uint64(block.number);
        _requestRelease(id, e.proofHash);
    }

    /// @dev Re-announcement of an open escrow (DAOEscrow.resyncTerms, bounded by its RESYNC_COOLDOWN): re-registration,
    ///      deadline raised, attempts reset; if it is VERIFIED, the release goes out again immediately.
    ///      An escrow already seen as closed (FundsReleased / FundsRefunded) is never reopened.
    function _onResynced(uint256 id, Entry storage e, uint8 state, uint64 deadline, bytes32 proofHash) private {
        if (e.terminal) return;
        _raiseDeadline(e, deadline);
        e.refundAttempts = 0;
        e.releaseAttempts = 0;
        e.lastRequestBlock = 0;
        _watch(id, e);
        emit EscrowTracked(id, e.deadline);
        if (state == ESCROW_STATE_VERIFIED && proofHash != bytes32(0)) _onVerified(id, proofHash);
    }

    /// @dev Escrow feedback on a skipped callback. A refund skipped because the deadline is not yet
    ///      reached on the funds chain (clock skew) does not count as an attempt, at most MAX_REFUND_SKIPS times: the
    ///      CRON will retry after RETRY_BLOCKS. If it is skipped because the escrow is VERIFIED (DAOEscrow records a
    ///      proof validated on the verifier and reports VERIFIED, after an EscrowVerified that carries the hash), we
    ///      switch to release.
    ///      A callback skipped because the escrow is already RELEASED or REFUNDED (outcome missed by the relay, out of funds
    ///      or down) closes the entry, whatever the action: otherwise it would stay in the registry and keep the CRON
    ///      subscribed forever (resync review, F3).
    function _onSkipped(uint256 id, Entry storage e, bytes4 action, uint8 state) private {
        if (state == ESCROW_STATE_RELEASED || state == ESCROW_STATE_REFUNDED) {
            if (!e.terminal) {
                e.terminal = true;
                _unlist(id);
                _unpark(id);
                _dropExhausted(id);
                emit EscrowClosed(id);
            }
            return;
        }
        if (action != REFUND_EXPIRED_SELECTOR) return;
        if (state == ESCROW_STATE_LOCKED && e.refundAttempts > 0 && e.refundSkips < MAX_REFUND_SKIPS) {
            e.refundSkips++;
            e.refundAttempts--;
            _list(id, e); // an attempt was given back: an escrow unlisted as exhausted is watched again
        } else if (state == ESCROW_STATE_VERIFIED && !e.verified) {
            e.verified = true; // proofHash unknown here: EscrowVerified (which carries it) will provide it
            _unpark(id);
            // L7: without the hash nothing can be requested; listed, it would keep the CRON billed for life.
            if (e.proofHash == bytes32(0)) _awaitProof(id);
        }
    }

    /// @dev Any CRON tick (regular or slow) first reviews the parked deadlines, then examines at most maxPerTick
    ///      open escrows, round-robin.
    function _tick() private {
        if (revivePending) _revive();
        uint256 moved = _reviewParked();
        uint256 len = _open.length;
        if (len == 0) {
            // N-3: a failed unsubscription is retried on the next tick (the CRON does not run idle).
            _syncCron();
            return;
        }
        uint256 n = len < maxPerTick ? len : maxPerTick;
        uint256 c = cursor;
        uint256[] memory exhausted = new uint256[](n);
        uint256 nExhausted;
        uint256[] memory awaiting = new uint256[](n);
        uint256 nAwaiting;
        for (uint256 i = 0; i < n; i++) {
            uint256 id = _open[(c + i) % len];
            Entry storage e = _entries[id];
            if (e.terminal) continue;
            if (e.verified && e.proofHash == bytes32(0)) {
                // L7: VERIFIED without a known hash (re-listed by a deadline extension or a resync without hash).
                awaiting[nAwaiting++] = id;
                continue;
            }
            bool due = e.lastRequestBlock == 0 || block.number >= uint256(e.lastRequestBlock) + RETRY_BLOCKS;
            if (!due) continue;
            // M3: attempts exhausted and the last request had RETRY_BLOCKS to show an effect -> unlisted.
            bool done = e.verified
                ? (e.proofHash != bytes32(0) && e.releaseAttempts >= MAX_ATTEMPTS)
                : (e.deadline != 0 && block.timestamp > e.deadline && e.refundAttempts >= MAX_ATTEMPTS);
            if (done) {
                exhausted[nExhausted++] = id;
                continue;
            }
            if (e.verified) {
                // Proof validated but release not observed: bounded (re-)issue.
                if (e.proofHash == bytes32(0) || e.releaseAttempts >= MAX_ATTEMPTS) continue;
                e.releaseAttempts++;
                e.lastRequestBlock = uint64(block.number);
                _requestRelease(id, e.proofHash);
                emit ReleaseRetried(id, e.releaseAttempts);
            } else if (e.deadline != 0 && block.timestamp > e.deadline && e.refundAttempts < MAX_ATTEMPTS) {
                e.refundAttempts++;
                e.lastRequestBlock = uint64(block.number);
                _requestCallback(abi.encodeWithSignature("refundExpired(address,uint256)", address(0), id));
                emit RefundRequested(id, e.refundAttempts);
            }
        }
        for (uint256 k = 0; k < nExhausted; k++) {
            uint256 id = exhausted[k];
            Entry storage e = _entries[id];
            _unlist(id);
            _addExhausted(id);
            emit EntryUnlisted(id, e.verified ? e.releaseAttempts : e.refundAttempts);
        }
        for (uint256 k = 0; k < nAwaiting; k++) {
            _awaitProof(awaiting[k]);
        }
        uint256 left = _open.length;
        cursor = left == 0 ? 0 : (c + n) % left;
        if (nExhausted != 0 || nAwaiting != 0 || moved != 0) _syncCron();
    }

    /// @dev Registers an escrow to watch: parked if it has no validated proof and its deadline is later than
    ///      now + PARK_HORIZON, listed otherwise. When the regular CRON already is the slow clock, nothing is parked.
    function _watch(uint256 id, Entry storage e) private {
        if (e.terminal) return;
        if (
            !e.verified && cronTopic != SLOW_CRON_TOPIC0
                && uint256(e.deadline) > block.timestamp + PARK_HORIZON
        ) {
            _unlist(id);
            _dropExhausted(id); // a new deadline: no longer waiting for a top-up
            if (!e.parked) {
                e.parked = true;
                _parked.push(id);
                _parkedIndex[id] = _parked.length;
                emit EntryParked(id, e.deadline);
            }
        } else {
            _unpark(id);
            _list(id, e);
        }
    }

    /// @dev Moves the parked escrows whose deadline is now within PARK_HORIZON to the watch list (at most maxPerTick
    ///      examined per tick, round-robin).
    function _reviewParked() private returns (uint256 moved) {
        uint256 len = _parked.length;
        if (len == 0) return 0;
        uint256 n = len < maxPerTick ? len : maxPerTick;
        uint256 c = parkCursor;
        uint256 horizon = block.timestamp + PARK_HORIZON;
        uint256[] memory due = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            uint256 id = _parked[(c + i) % len];
            if (uint256(_entries[id].deadline) <= horizon) due[moved++] = id;
        }
        for (uint256 k = 0; k < moved; k++) {
            uint256 id = due[k];
            _unpark(id);
            _list(id, _entries[id]);
            emit EntryUnparked(id);
        }
        uint256 left = _parked.length;
        parkCursor = left == 0 ? 0 : (c + n) % left;
    }

    function _unpark(uint256 id) private {
        uint256 pos = _parkedIndex[id];
        if (pos == 0) return;
        uint256 last = _parked[_parked.length - 1];
        _parked[pos - 1] = last;
        _parkedIndex[last] = pos;
        _parked.pop();
        delete _parkedIndex[id];
        _entries[id].parked = false;
    }

    /// @dev L7: unlisted until the hash is known (not an exhausted entry: a gas top-up does not revive it).
    function _awaitProof(uint256 id) private {
        if (!_entries[id].listed) return;
        _unlist(id);
        emit EntryAwaitingProof(id);
    }

    function _raiseDeadline(Entry storage e, uint64 d) private {
        if (d > e.deadline) e.deadline = d; // a deadline only ever increases
    }

    function _list(uint256 id, Entry storage e) private {
        if (e.listed || e.terminal) return;
        _dropExhausted(id); // watched again (resync, new deadline, top-up): no longer waiting
        e.listed = true;
        _open.push(id);
        _openIndex[id] = _open.length;
        emit EntryListed(id);
    }

    function _unlist(uint256 id) private {
        uint256 pos = _openIndex[id];
        if (pos == 0) return;
        uint256 last = _open[_open.length - 1];
        _open[pos - 1] = last;
        _openIndex[last] = pos;
        _open.pop();
        delete _openIndex[id];
        _entries[id].listed = false;
    }

    /// @dev M3: a top-up re-arms the exhausted entries only if there are some and the deposit reached
    ///      MIN_GAS_DEPOSIT. Returns true when entries were revived (the CRON must then be synced).
    function _onGasToppedUp(bytes calldata data) private returns (bool revived) {
        (uint256 amount,) = abi.decode(data, (uint256, uint256));
        uint256 waiting = _exhausted.length;
        if (waiting == 0 || amount < MIN_GAS_DEPOSIT) {
            emit GasTopUpIgnored(amount, waiting);
            return false;
        }
        revivePending = true;
        _revive();
        return true;
    }

    /// @dev M9: watches again at most maxPerTick exhausted escrows, with fresh attempts (from the end of the list).
    ///      The rest waits for the next CRON tick (the revived escrows switch it on).
    function _revive() private {
        uint256 len = _exhausted.length;
        uint256 n = len < maxPerTick ? len : maxPerTick;
        for (uint256 k = 0; k < n; k++) {
            uint256 id = _exhausted[_exhausted.length - 1];
            Entry storage e = _entries[id];
            e.refundAttempts = 0;
            e.releaseAttempts = 0;
            e.lastRequestBlock = 0;
            _watch(id, e); // removes it from _exhausted (listed, or parked if its deadline is far)
            emit EntryRevived(id);
        }
        if (_exhausted.length == 0) revivePending = false;
    }

    function _addExhausted(uint256 id) private {
        if (_exhaustedIndex[id] != 0) return;
        _exhausted.push(id);
        _exhaustedIndex[id] = _exhausted.length;
    }

    function _dropExhausted(uint256 id) private {
        uint256 pos = _exhaustedIndex[id];
        if (pos == 0) return;
        uint256 last = _exhausted[_exhausted.length - 1];
        _exhausted[pos - 1] = last;
        _exhaustedIndex[last] = pos;
        _exhausted.pop();
        delete _exhaustedIndex[id];
    }

    /// @dev Brings the CRON subscriptions in line with the registry: the regular CRON on if at least one escrow is
    ///      listed, the slow clock on if at least one is parked.
    function _syncCron() private {
        bool wanted = _open.length > 0;
        if (wanted != cronActive) _switchCron(wanted);
        if (cronTopic == SLOW_CRON_TOPIC0) return; // nothing is ever parked
        bool slowWanted = _parked.length > 0;
        if (slowWanted != slowCronActive) _switchSlowCron(slowWanted);
    }

    function _switchSlowCron(bool on) private {
        if (on) {
            try SYSTEM.subscribe(
                reactiveChainId, CRON_EMITTER, SLOW_CRON_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
            ) {
                slowCronActive = true;
                emit SlowCronSubscriptionChanged(true);
            } catch {
                emit SlowCronSwitchFailed(true);
            }
        } else {
            try SYSTEM.unsubscribe(
                reactiveChainId, CRON_EMITTER, SLOW_CRON_TOPIC0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
            ) {
                slowCronActive = false;
                emit SlowCronSubscriptionChanged(false);
            } catch {
                emit SlowCronSwitchFailed(false);
            }
        }
    }

    /// @dev Subscribes or unsubscribes the CRON. On failure, the state does not change and tracking continues.
    function _switchCron(bool on) private {
        if (on) {
            try SYSTEM.subscribe(reactiveChainId, CRON_EMITTER, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE) {
                cronActive = true;
                emit CronSwitched(true, _open.length);
                emit CronSubscriptionChanged(true);
            } catch {
                emit CronSwitchFailed(true);
            }
        } else {
            try SYSTEM.unsubscribe(reactiveChainId, CRON_EMITTER, cronTopic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE) {
                cronActive = false;
                emit CronSwitched(false, 0);
                emit CronSubscriptionChanged(false);
            } catch {
                emit CronSwitchFailed(false);
            }
        }
    }

    function _subscribeEscrow(uint256 topic0) private {
        SYSTEM.subscribe(destinationChainId, escrow, topic0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    function _isCronTopic(uint256 t) private pure returns (bool) {
        return t == CRON1_TOPIC0 || t == CRON10_TOPIC0 || t == CRON100_TOPIC0 || t == CRON1000_TOPIC0
            || t == CRON10000_TOPIC0;
    }
}
