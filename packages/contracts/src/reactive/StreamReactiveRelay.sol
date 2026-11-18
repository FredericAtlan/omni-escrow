// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

// Official Reactive Omni library (lib/reactive-lib-omni), imported as is.
import "@reactive/src/base/AbstractReactive.sol";
import "@reactive/src/interfaces/ISystemContract.sol";
import {IStreamEscrow} from "../interfaces/IStreamEscrow.sol";

/// @title StreamReactiveRelay
/// @notice Reactive relay of the continuous payment module (StreamEscrow). It follows the stream events
///         (StreamOpened, CheckedIn, StreamStopped, plus pause / resume / accept / extend / settlement to keep an exact
///         view) and, on each CRON tick, asks for:
///         - pauseForAbsence(rvmId, streamId) when the last check-in is older than the stream's check-in window;
///         - settleRetention(rvmId, streamId) once the warranty of an accepted stream is over.
///         Same deduplication and attempt counters as EscrowReactiveRelay (milestone relay, left untouched).
/// @dev Event topics are read from IStreamEscrow (single source of the stream names), never retyped.
///      A stream is watched only while there is something to watch: a non-zero check-in window, or a running
///      warranty once accepted (a stream opened without check-in is listed at its acceptance).
///      CRON: emitted by the legacy system contract 0x…fffFfF on the reactive chain (Reactive docs, "Subscribing To
///      CRON Events"); topic_0 = keccak256("CronN(uint256)"). Subscribed only while at least one stream is watched.
///      StreamEscrow remains the final arbiter: it re-checks the due time and the warranty end and reverts otherwise.
contract StreamReactiveRelay is AbstractReactive {
    address public constant CRON_EMITTER = 0x0000000000000000000000000000000000fffFfF;
    uint256 public constant CRON1_TOPIC0 = uint256(keccak256("Cron1(uint256)"));
    uint256 public constant CRON10_TOPIC0 = uint256(keccak256("Cron10(uint256)"));
    uint256 public constant CRON100_TOPIC0 = uint256(keccak256("Cron100(uint256)"));
    uint256 public constant CRON1000_TOPIC0 = uint256(keccak256("Cron1000(uint256)"));
    uint256 public constant CRON10000_TOPIC0 = uint256(keccak256("Cron10000(uint256)"));

    /// @dev Immutable (not constant): event selectors read from IStreamEscrow are not compile-time constants.
    uint256 public immutable STREAM_OPENED_TOPIC0 = uint256(IStreamEscrow.StreamOpened.selector);
    uint256 public immutable CHECKED_IN_TOPIC0 = uint256(IStreamEscrow.CheckedIn.selector);
    uint256 public immutable STREAM_STOPPED_TOPIC0 = uint256(IStreamEscrow.StreamStopped.selector);
    uint256 public immutable STREAM_PAUSED_TOPIC0 = uint256(IStreamEscrow.StreamPaused.selector);
    uint256 public immutable STREAM_RESUMED_TOPIC0 = uint256(IStreamEscrow.StreamResumed.selector);
    uint256 public immutable STREAM_ACCEPTED_TOPIC0 = uint256(IStreamEscrow.StreamAccepted.selector);
    uint256 public immutable STREAM_EXTENDED_TOPIC0 = uint256(IStreamEscrow.StreamExtended.selector);
    uint256 public immutable RETENTION_SETTLED_TOPIC0 = uint256(IStreamEscrow.RetentionSettled.selector);
    uint256 public immutable RETENTION_HELD_TOPIC0 = uint256(IStreamEscrow.RetentionHeld.selector);

    uint64 public constant MIN_CALLBACK_GAS = 100_000;
    /// @notice A request with no visible effect is re-issued after this number of reactive blocks.
    uint256 public constant RETRY_BLOCKS = 100;
    /// @notice Maximum number of requests per stream and per action.
    uint8 public constant MAX_ATTEMPTS = 3;
    uint16 public constant MAX_PER_TICK_LIMIT = 50;
    /// @notice Dust threshold (audit fix M7): mirror of StreamEscrow.MIN_CAP (the relay lives on another chain and does
    ///         not read the escrow). A stream whose cap is below it is never listed and never triggers a callback.
    uint256 public constant DUST_THRESHOLD = 1_000;

    struct Entry {
        uint64 lastCheckIn;
        uint64 checkInWindow;
        uint64 warrantyEndsAt;
        bool paused;
        bool accepted;
        bool terminal;
        bool listed;
        uint8 absenceAttempts;
        uint8 settleAttempts;
        uint64 lastRequestBlock;
        /// @notice Opened with a cap below DUST_THRESHOLD: ignored for its whole life.
        bool dust;
    }

    uint256 public immutable streamChainId;
    address public immutable streamEscrow;
    uint64 public immutable callbackGasLimit;
    uint256 public immutable cronTopic;
    uint16 public immutable maxPerTick;
    uint256 public immutable reactiveChainId;

    mapping(uint256 => Entry) private _entries;
    uint256[] private _open;
    mapping(uint256 => uint256) private _openIndex; // position + 1 in _open
    uint256 public cursor;
    mapping(bytes32 => bool) public processedLogs;
    bool public cronActive;

    error ReactiveGasLimitTooLow(uint64 provided, uint64 minimum);
    error ReactiveZeroEscrow();
    error ReactiveUnknownCronTopic(uint256 topic0);
    error ReactiveMaxPerTickOutOfRange(uint16 maxPerTick);
    error ReactiveWrongChain(uint256 chainId);
    error ReactiveWrongContract(address contractAddress);
    error ReactiveWrongTopic(uint256 topic0);

    event StreamTracked(uint256 indexed streamId, uint64 checkInWindow);
    event StreamClosed(uint256 indexed streamId);
    event AbsencePauseRequested(uint256 indexed streamId, uint8 attempt);
    event RetentionSettleRequested(uint256 indexed streamId, uint8 attempt);
    event DuplicateLogIgnored(bytes32 indexed key);
    event CronSwitched(bool indexed on, uint256 openStreams);
    event CronSwitchFailed(bool indexed on);
    /// @notice Audit fix M3: an entry whose attempts are exhausted left the watch list (`attempts` = exhausted counter).
    event EntryUnlisted(uint256 indexed id, uint8 attempts);
    /// @notice An entry joined the watch list (first listing or re-listing after a relevant event).
    event EntryListed(uint256 indexed id);
    /// @notice The CRON subscription was switched on or off (successful call to the system contract).
    event CronSubscriptionChanged(bool active);
    /// @notice A stream below DUST_THRESHOLD was ignored (never listed, no callback).
    event DustIgnored(uint256 indexed id, uint256 cap);

    constructor(
        uint256 streamChainId_,
        address streamEscrow_,
        uint64 callbackGasLimit_,
        uint256 cronTopic_,
        uint16 maxPerTick_
    ) payable {
        if (callbackGasLimit_ < MIN_CALLBACK_GAS) revert ReactiveGasLimitTooLow(callbackGasLimit_, MIN_CALLBACK_GAS);
        if (streamEscrow_ == address(0)) revert ReactiveZeroEscrow();
        if (!_isCronTopic(cronTopic_)) revert ReactiveUnknownCronTopic(cronTopic_);
        if (maxPerTick_ == 0 || maxPerTick_ > MAX_PER_TICK_LIMIT) revert ReactiveMaxPerTickOutOfRange(maxPerTick_);
        streamChainId = streamChainId_;
        streamEscrow = streamEscrow_;
        callbackGasLimit = callbackGasLimit_;
        cronTopic = cronTopic_;
        maxPerTick = maxPerTick_;
        reactiveChainId = block.chainid;

        _subscribe(STREAM_OPENED_TOPIC0);
        _subscribe(CHECKED_IN_TOPIC0);
        _subscribe(STREAM_STOPPED_TOPIC0);
        _subscribe(STREAM_PAUSED_TOPIC0);
        _subscribe(STREAM_RESUMED_TOPIC0);
        _subscribe(STREAM_ACCEPTED_TOPIC0);
        _subscribe(STREAM_EXTENDED_TOPIC0);
        _subscribe(RETENTION_SETTLED_TOPIC0);
        _subscribe(RETENTION_HELD_TOPIC0);
    }

    /// @notice Reaction to each tracked log: CRON tick or stream event. Each log is processed once.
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
        if (log_.chainId != streamChainId) revert ReactiveWrongChain(log_.chainId);
        if (log_.contractAddress != streamEscrow) revert ReactiveWrongContract(log_.contractAddress);
        _onStreamEvent(log_);
        _syncCron();
    }

    /// @notice Brings the CRON subscription in line with the registry. Open to anyone: it only repairs.
    function syncCron() external {
        _syncCron();
    }

    /// @notice Repays the lREACT debt reported by the network, via the library.
    function coverDebt() external {
        _coverDebt();
    }

    // ——— views ———

    function openCount() external view returns (uint256) {
        return _open.length;
    }

    /// @notice Number of streams currently watched (the CRON is subscribed only while it is non-zero).
    function listedCount() external view returns (uint256) {
        return _open.length;
    }

    function openAt(uint256 index) external view returns (uint256) {
        return _open[index];
    }

    function entryOf(uint256 streamId) external view returns (Entry memory) {
        return _entries[streamId];
    }

    // ——— internal ———

    function _onStreamEvent(LogRecord calldata log_) private {
        uint256 id = log_.topic1;
        Entry storage e = _entries[id];
        uint256 t0 = log_.topic0;
        if (e.dust) return; // dust stream: every later event is ignored
        if (t0 == STREAM_OPENED_TOPIC0) {
            (uint256 cap,,,,, uint64 window) =
                abi.decode(log_.data, (uint256, uint256, uint256, uint256, uint64, uint64));
            if (e.terminal) return;
            if (cap < DUST_THRESHOLD) {
                e.dust = true;
                emit DustIgnored(id, cap);
                return;
            }
            e.checkInWindow = window;
            if (e.lastCheckIn == 0) e.lastCheckIn = uint64(block.timestamp);
            // Watched only when there is something to watch: a check-in window now, or a warranty once accepted.
            // A stream without check-in never turns the CRON on before its acceptance.
            if (window != 0 || e.accepted) {
                _list(id, e);
                emit StreamTracked(id, window);
            }
        } else if (t0 == CHECKED_IN_TOPIC0) {
            _seen(e, abi.decode(log_.data, (uint64)));
            _relist(id, e);
        } else if (t0 == STREAM_PAUSED_TOPIC0) {
            e.paused = true;
        } else if (t0 == STREAM_RESUMED_TOPIC0) {
            e.paused = false;
            _seen(e, abi.decode(log_.data, (uint64)));
            _relist(id, e);
        } else if (t0 == STREAM_EXTENDED_TOPIC0) {
            e.absenceAttempts = 0;
            _relist(id, e);
        } else if (t0 == STREAM_ACCEPTED_TOPIC0) {
            (, uint64 endsAt) = abi.decode(log_.data, (uint256, uint64));
            e.accepted = true;
            e.paused = false;
            e.warrantyEndsAt = endsAt;
            e.lastRequestBlock = 0;
            if (!e.terminal && !e.listed) {
                _list(id, e);
                emit StreamTracked(id, e.checkInWindow);
            }
        } else if (t0 == RETENTION_HELD_TOPIC0) {
            // M1: stop() kept an earned retention under warranty; it is settled like an accepted stream.
            (, uint64 endsAt) = abi.decode(log_.data, (uint256, uint64));
            e.accepted = true;
            e.paused = false;
            e.warrantyEndsAt = endsAt;
            e.lastRequestBlock = 0;
            if (!e.terminal && !e.listed) {
                _list(id, e);
                emit StreamTracked(id, e.checkInWindow);
            }
        } else if (t0 == STREAM_STOPPED_TOPIC0 && e.accepted) {
            // Stopped with a held retention (RetentionHeld came first): still watched until RetentionSettled.
            return;
        } else if (t0 == STREAM_STOPPED_TOPIC0 || t0 == RETENTION_SETTLED_TOPIC0) {
            if (!e.terminal) {
                e.terminal = true;
                _unlist(id);
                emit StreamClosed(id);
            }
        } else {
            revert ReactiveWrongTopic(t0);
        }
    }

    /// @dev Presence seen (check-in or resume): the absence counter starts again.
    function _seen(Entry storage e, uint64 at) private {
        if (at > e.lastCheckIn) e.lastCheckIn = at;
        e.absenceAttempts = 0;
        e.lastRequestBlock = 0;
    }

    /// @dev Re-lists a stream unlisted after exhausted attempts, when an event makes it watchable again.
    function _relist(uint256 id, Entry storage e) private {
        if (e.listed || e.terminal) return;
        if (e.checkInWindow == 0 && !e.accepted) return;
        _list(id, e);
    }

    /// @dev Examines at most maxPerTick watched streams, round-robin. A stream whose attempts are exhausted (and whose
    ///      last request had RETRY_BLOCKS to show an effect) is unlisted (M3); when nothing is listed any more, the CRON
    ///      is unsubscribed.
    function _tick() private {
        uint256 len = _open.length;
        if (len == 0) {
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
            if (e.accepted ? e.settleAttempts >= MAX_ATTEMPTS : (!e.paused && e.absenceAttempts >= MAX_ATTEMPTS)) {
                exhausted[nExhausted++] = id;
                continue;
            }
            if (e.accepted) {
                if (block.timestamp < e.warrantyEndsAt) continue;
                e.settleAttempts++;
                e.lastRequestBlock = uint64(block.number);
                _requestCallback(abi.encodeWithSignature("settleRetention(address,uint256)", address(0), id));
                emit RetentionSettleRequested(id, e.settleAttempts);
            } else if (
                !e.paused && e.checkInWindow != 0 && block.timestamp > uint256(e.lastCheckIn) + e.checkInWindow
                    && e.absenceAttempts < MAX_ATTEMPTS
            ) {
                e.absenceAttempts++;
                e.lastRequestBlock = uint64(block.number);
                _requestCallback(abi.encodeWithSignature("pauseForAbsence(address,uint256)", address(0), id));
                emit AbsencePauseRequested(id, e.absenceAttempts);
            }
        }
        for (uint256 k = 0; k < nExhausted; k++) {
            uint256 id = exhausted[k];
            Entry storage e = _entries[id];
            _unlist(id);
            emit EntryUnlisted(id, e.accepted ? e.settleAttempts : e.absenceAttempts);
        }
        uint256 left = _open.length;
        cursor = left == 0 ? 0 : (c + n) % left;
        if (nExhausted != 0) _syncCron();
    }

    /// @dev The network replaces the first payload argument (address(0)) with this contract's address (rvmId).
    function _requestCallback(bytes memory payload) private {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: streamChainId,
                recipient: streamEscrow,
                gasLimit: callbackGasLimit,
                payload: payload
            })
        );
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

    function _syncCron() private {
        bool wanted = _open.length > 0;
        if (wanted != cronActive) _switchCron(wanted);
    }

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

    function _subscribe(uint256 topic0) private {
        SYSTEM.subscribe(streamChainId, streamEscrow, topic0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    function _isCronTopic(uint256 t) private pure returns (bool) {
        return t == CRON1_TOPIC0 || t == CRON10_TOPIC0 || t == CRON100_TOPIC0 || t == CRON1000_TOPIC0
            || t == CRON10000_TOPIC0;
    }
}
