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
    /// @notice FundsLocked carries the amount: used only to ignore dust escrows (audit fix M7).
    uint256 public constant FUNDS_LOCKED_TOPIC0 = uint256(keccak256("FundsLocked(uint256,address,address,uint256)"));
    /// @notice Dust threshold: mirror of DAOEscrow.MIN_LOCK_AMOUNT_FLOOR (the relay does not read minLockAmount on the
    ///         funds chain). An escrow below it is never listed and never triggers a callback.
    uint256 public constant DUST_THRESHOLD = 1_000;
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
    uint16 public constant MAX_PER_TICK_LIMIT = 50;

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
        /// @notice Locked with an amount below DUST_THRESHOLD: ignored for its whole life.
        bool dust;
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
    /// @notice An escrow below DUST_THRESHOLD was ignored (never listed, no callback).
    event DustIgnored(uint256 indexed id, uint256 amount);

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
        _subscribeEscrow(FUNDS_LOCKED_TOPIC0);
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
            if (log_.topic0 != cronTopic) revert ReactiveWrongTopic(log_.topic0);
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

    /// @notice True when the escrow was ignored as dust.
    function isDust(uint256 escrowId) external view returns (bool) {
        return _entries[escrowId].dust;
    }

    function openAt(uint256 index) external view returns (uint256) {
        return _open[index];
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
        if (t0 == FUNDS_LOCKED_TOPIC0) {
            uint256 amount = abi.decode(log_.data, (uint256));
            if (amount < DUST_THRESHOLD && !e.dust) {
                e.dust = true;
                if (e.listed) _unlist(id);
                emit DustIgnored(id, amount);
            }
            return;
        }
        if (e.dust) return; // dust escrow: every later event is ignored
        if (t0 == TERMS_SET_TOPIC0) {
            _raiseDeadline(e, abi.decode(log_.data, (uint64)));
            _list(id, e);
            emit EscrowTracked(id, e.deadline);
        } else if (t0 == DEADLINE_EXTENDED_TOPIC0) {
            (, uint64 newDeadline) = abi.decode(log_.data, (uint64, uint64));
            _raiseDeadline(e, newDeadline);
            e.refundAttempts = 0; // new deadline: refund attempts start again from zero
            _list(id, e); // an escrow whose EscrowTermsSet was missed is (re-)registered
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
            emit EscrowClosed(id);
        } else {
            revert ReactiveWrongTopic(t0);
        }
    }

    /// @dev Validated proof, seen on the origin chain (MilestoneVerified) or on the escrow (EscrowVerified):
    ///      the first release request goes out immediately, once.
    function _onVerified(uint256 id, bytes32 proofHash) private {
        Entry storage e = _entries[id];
        if (e.dust) return;
        e.verified = true;
        if (e.proofHash == bytes32(0)) e.proofHash = proofHash;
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
        _list(id, e);
        emit EscrowTracked(id, e.deadline);
        if (state == ESCROW_STATE_VERIFIED && proofHash != bytes32(0)) _onVerified(id, proofHash);
    }

    /// @dev Escrow feedback on a skipped callback. A refund skipped because the deadline is not yet
    ///      reached on the funds chain (clock skew) does not count as an attempt: the CRON
    ///      will retry after RETRY_BLOCKS. If it is skipped because the escrow is VERIFIED, we switch to release.
    ///      A callback skipped because the escrow is already RELEASED or REFUNDED (outcome missed by the relay, out of funds
    ///      or down) closes the entry, whatever the action: otherwise it would stay in the registry and keep the CRON
    ///      subscribed forever (resync review, F3).
    function _onSkipped(uint256 id, Entry storage e, bytes4 action, uint8 state) private {
        if (state == ESCROW_STATE_RELEASED || state == ESCROW_STATE_REFUNDED) {
            if (!e.terminal) {
                e.terminal = true;
                _unlist(id);
                emit EscrowClosed(id);
            }
            return;
        }
        if (action != REFUND_EXPIRED_SELECTOR) return;
        if (state == ESCROW_STATE_LOCKED && e.refundAttempts > 0) {
            e.refundAttempts--;
            _list(id, e); // an attempt was given back: an escrow unlisted as exhausted is watched again
        } else if (state == ESCROW_STATE_VERIFIED && !e.verified) {
            e.verified = true; // proofHash unknown here: EscrowVerified (which carries it) will provide it
        }
    }

    /// @dev Examines at most maxPerTick open escrows, round-robin.
    function _tick() private {
        uint256 len = _open.length;
        if (len == 0) {
            // N-3: a failed unsubscription is retried on the next tick (the CRON does not run idle).
            if (cronActive) _switchCron(false);
            return;
        }
        uint256 n = len < maxPerTick ? len : maxPerTick;
        uint256 c = cursor;
        uint256[] memory exhausted = new uint256[](n);
        uint256 nExhausted;
        for (uint256 i = 0; i < n; i++) {
            uint256 id = _open[(c + i) % len];
            Entry storage e = _entries[id];
            if (e.terminal) continue;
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
            emit EntryUnlisted(id, e.verified ? e.releaseAttempts : e.refundAttempts);
        }
        uint256 left = _open.length;
        cursor = left == 0 ? 0 : (c + n) % left;
        if (nExhausted != 0) _syncCron();
    }

    function _raiseDeadline(Entry storage e, uint64 d) private {
        if (d > e.deadline) e.deadline = d; // a deadline only ever increases
    }

    function _list(uint256 id, Entry storage e) private {
        if (e.listed || e.terminal) return;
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

    /// @dev Brings the CRON subscription in line with the registry: on if at least one escrow is open.
    function _syncCron() private {
        bool wanted = _open.length > 0;
        if (wanted != cronActive) _switchCron(wanted);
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
