// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

// Official Reactive Omni library (lib/reactive-lib-omni), imported as is.
import "@reactive/src/base/AbstractReactive.sol";
import "@reactive/src/interfaces/ISystemContract.sol";
import {IStreamEscrow} from "../interfaces/IStreamEscrow.sol";
import {StreamTypes} from "../StreamTypes.sol";

/// @title StreamReactiveRelay
/// @notice Reactive relay of the continuous payment module (StreamEscrow). It follows the stream events
///         (StreamOpened, CheckedIn, StreamStopped, plus pause / resume / accept / extend / settlement to keep an exact
///         view) and, on each CRON tick, asks for:
///         - pauseForAbsence(rvmId, streamId) when the last check-in is older than the stream's check-in window;
///         - settleRetention(rvmId, streamId) once the warranty of an accepted stream is over.
///         Same deduplication and attempt counters as EscrowReactiveRelay (milestone relay, left untouched).
/// @dev Event topics are read from IStreamEscrow (single source of the stream names), never retyped.
///      A stream is watched only while there is something to watch: a non-zero check-in window on a running (not
///      paused) stream, or a running warranty once accepted (a stream opened without check-in is listed at its
///      acceptance). A paused stream is unlisted and re-listed by StreamResumed / CheckedIn.
///      Long warranties do not keep the CRON busy: a warranty ending more than PARK_HORIZON from now is "parked"
///      outside the watch list. Parked entries are reviewed by a slow clock (Cron10000, subscribed only while
///      something is parked) and moved back to the watch list once their end is within PARK_HORIZON. The watch-list
///      CRON is therefore switched off whenever no stream needs attention soon.
///      CRON: emitted by the legacy system contract 0x…fffFfF on the reactive chain (Reactive docs, "Subscribing To
///      CRON Events"); topic_0 = keccak256("CronN(uint256)"). Subscribed only while at least one stream is watched.
///      StreamEscrow remains the final arbiter: it re-checks the due time and the warranty end and reverts otherwise.
///      Clocks (audit L2): every due time is compared with originNow(), an estimate of the origin chain (Sepolia)
///      clock, never with the reactive chain clock directly. originNow() = the latest origin timestamp read in a stream
///      event (CheckedIn, StreamPaused, StreamResumed, and the acceptance or stop time behind StreamAccepted /
///      RetentionHeld) + the reactive time elapsed since that event was read. The offset between the two clocks cancels
///      out; the estimate lags the origin clock by the delivery delay of that event, so a request is late, never early.
///      Remaining skew: the drift between the two clocks over the elapsed interval (seconds per day at most), and the
///      opening time of a stream, which StreamOpened does not carry (estimated with originNow() when it is read;
///      before any timestamped event the reactive clock is used as is). Margin: none needed, the escrow re-checks.
///      Cap (audit L1): the relay mirrors the escrow accrual from the events (rate, room = cap - deposit, active
///      intervals, extensions) and computes when time alone earns the whole cap. A stream whose cap was reached before
///      its check-in due time is in CapReached on the escrow: no pauseForAbsence is requested (it would revert, billed)
///      and the stream leaves the watch list until extend, accept or stop gives it something to watch again.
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
    /// @notice StreamEscrow.depositGas (audit M9): the exhausted streams are watched again with fresh attempts.
    uint256 public immutable GAS_TOPPED_UP_TOPIC0 = uint256(IStreamEscrow.GasToppedUp.selector);
    /// @notice Audit M3: mirror of the escrow's MIN_GAS_DEPOSIT (the relay lives on another chain). A top-up event
    ///         below it, or arriving while no entry is exhausted, re-arms nothing and does not touch the CRON.
    uint256 public constant MIN_GAS_DEPOSIT = 0.001 ether;

    uint64 public constant MIN_CALLBACK_GAS = 100_000;
    /// @notice A request with no visible effect is re-issued after this number of reactive blocks.
    uint256 public constant RETRY_BLOCKS = 100;
    /// @notice Maximum number of requests per stream and per action.
    uint8 public constant MAX_ATTEMPTS = 3;
    uint16 public constant MAX_PER_TICK_LIMIT = 50;
    /// @notice Audit M4: lifetime cap on the pauseForAbsence requests of one stream, retries and check-ins included
    ///         (a check-in resets the per-absence attempts, never this budget). 6 = two absences with their full
    ///         MAX_ATTEMPTS retries, or six absences delivered at the first attempt, which the stream's callback fee
    ///         (DEFAULT_CALLBACK_FEE, 0.0005 ETH) roughly covers. Beyond it the relay stops watching the stream for
    ///         absence: nothing is lost for the payer, the escrow already stops paying at the missed check-in due time
    ///         on its own (the pause only records the absence); the warranty is still watched after acceptance.
    uint8 public constant MAX_ABSENCE_REQUESTS = 6;
    /// @notice Dust threshold (audit fix M7): mirror of StreamEscrow.MIN_CAP (the relay lives on another chain and does
    ///         not read the escrow). A stream whose cap is below it is never listed and never triggers a callback.
    ///         Audit L4: StreamEscrow.open rejects cap < MIN_CAP, so this branch cannot fire with the deployed escrow.
    ///         It is kept on purpose: it reads StreamOpened, which the relay follows anyway, so it costs no extra
    ///         reaction (unlike the escrow relay, whose FundsLocked subscription was removed for that reason).
    uint256 public constant DUST_THRESHOLD = 10_000;
    /// @notice Slow clock reviewing parked warranties (subscribed only while at least one entry is parked).
    uint256 public constant SLOW_CRON_TOPIC0 = CRON10000_TOPIC0;
    /// @notice A warranty ending later than now + PARK_HORIZON is parked instead of being watched on every tick.
    ///         Larger than the slow clock period (Cron10000: about 3 h at ~1 s per reactive block).
    uint64 public constant PARK_HORIZON = 1 days;
    /// @notice Audit v3 (high): largest lead of an origin timestamp over the reactive block time that the relay accepts as a
    ///         clock reading. Both chains stamp their blocks with wall-clock time (seconds of drift); an event is read
    ///         after it was emitted, so a legitimate origin time is behind the reactive clock, or ahead by the drift
    ///         only. 2 h leaves a wide margin (tests run the two clocks 1 h apart) while a malformed reading can no
    ///         longer move originClock days or weeks ahead. A reading beyond it is ignored: the clock then lags,
    ///         requests are late, never early (the escrow re-checks every due time anyway).
    uint64 public constant MAX_ORIGIN_LEAD = 2 hours;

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
        /// @notice Warranty ending beyond PARK_HORIZON: kept outside the watch list until it gets close.
        bool parked;
        /// @notice Audit M4: pauseForAbsence requests made for this stream over its whole life (never reset).
        uint8 absenceRequests;
    }

    /// @notice Accrual mirror (audit L1): what the escrow streams, computed from its events.
    struct Flow {
        uint256 rate;
        /// @notice cap - deposit: what time can earn.
        uint256 room;
        /// @notice Streamed amount (deposit excluded) up to `since`.
        uint256 streamed;
        /// @notice Room before the last StreamExtended (a StreamResumed in the same transaction means the cap had been
        ///         reached: streamed = roomBeforeExtend exactly).
        uint256 roomBeforeExtend;
        /// @notice Origin time from which the stream accrues (while running).
        uint64 since;
        /// @notice Warranty of the stream (StreamOpened), used to read the acceptance time behind StreamAccepted.
        uint64 warranty;
        /// @notice Active on the escrow (not paused, not capped, not closed).
        bool running;
        /// @notice Time alone earned the whole cap (CapReached on the escrow).
        bool capReached;
        /// @notice Opened with a zero retention (retentionBps = 0): no warranty to watch after acceptance (audit L8).
        bool noRetention;
        /// @notice Audit v3 (high): StreamOpened was read for this stream. Every other per-stream event of a stream the relay
        ///         does not know (opened before the relay was deployed, or StreamOpened never delivered) is ignored:
        ///         its warranty, rate and cap are unknown, so it must neither move the origin clock nor be watched.
        bool known;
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
    /// @dev Parked warranties (see PARK_HORIZON), reviewed round-robin by every CRON tick (slow or regular).
    uint256[] private _parked;
    mapping(uint256 => uint256) private _parkedIndex; // position + 1 in _parked
    uint256 public parkCursor;
    /// @notice True while the slow clock (SLOW_CRON_TOPIC0) is subscribed (at least one parked entry).
    bool public slowCronActive;
    /// @dev Streams unlisted because their attempts ran out (M3), waiting for a gas top-up (M9).
    /// @dev Accrual mirror of each stream (audit L1), see Flow.
    mapping(uint256 => Flow) private _flows;
    /// @notice Latest origin-chain timestamp read in a stream event (0 before the first one), audit L2.
    uint64 public originClock;
    /// @notice Reactive-chain timestamp at which originClock was read.
    uint64 public originClockSeenAt;
    uint256[] private _exhausted;
    mapping(uint256 => uint256) private _exhaustedIndex; // position + 1 in _exhausted
    /// @notice True while exhausted streams remain to be watched again after a top-up (maxPerTick per event or tick).
    bool public revivePending;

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
    /// @notice A warranty ending later than now + PARK_HORIZON was parked outside the watch list.
    event EntryParked(uint256 indexed id, uint64 warrantyEndsAt);
    /// @notice A parked warranty came within PARK_HORIZON of its end and joined the watch list.
    event EntryUnparked(uint256 indexed id);
    /// @notice The slow clock subscription was switched on or off (successful call to the system contract).
    event SlowCronSubscriptionChanged(bool active);
    /// @notice Slow clock subscription or unsubscription failed; tracking continues.
    event SlowCronSwitchFailed(bool indexed on);
    /// @notice After a gas top-up (M9), a stream whose attempts ran out is watched again with fresh attempts.
    event EntryRevived(uint256 indexed id);
    /// @notice Audit L1: the cap of a stream was reached before its check-in due time; no absence is requested and the
    ///         stream leaves the watch list until extend, accept or stop.
    event EntryCapReached(uint256 indexed id);
    /// @notice Audit M4: the stream used its MAX_ABSENCE_REQUESTS; it is no longer watched for absence.
    event AbsenceBudgetSpent(uint256 indexed id, uint8 requests);
    /// @notice Audit v3 (high): a per-stream event of a stream whose StreamOpened was never read was ignored.
    /// @notice Audit M3: a gas top-up event re-armed nothing (amount below MIN_GAS_DEPOSIT, or no exhausted entry).
    event GasTopUpIgnored(uint256 amount, uint256 exhausted);
    event UnknownStreamIgnored(uint256 indexed id, uint256 topic0);
    /// @notice Audit v3 (high): an origin timestamp more than MAX_ORIGIN_LEAD ahead of the reactive clock was not used.
    event OriginClockReadingIgnored(uint64 at, uint64 localNow);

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
        _subscribe(GAS_TOPPED_UP_TOPIC0);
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
            if (log_.topic0 != cronTopic && log_.topic0 != SLOW_CRON_TOPIC0) revert ReactiveWrongTopic(log_.topic0);
            _tick();
            return;
        }
        if (log_.chainId != streamChainId) revert ReactiveWrongChain(log_.chainId);
        if (log_.contractAddress != streamEscrow) revert ReactiveWrongContract(log_.contractAddress);
        if (log_.topic0 == GAS_TOPPED_UP_TOPIC0) {
            if (_onGasToppedUp(log_.data)) _syncCron();
            return;
        }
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

    /// @notice Number of parked warranties (the slow clock is subscribed only while it is non-zero).
    /// @notice Number of streams unlisted with exhausted attempts, waiting for a gas top-up (M9).
    function exhaustedCount() external view returns (uint256) {
        return _exhausted.length;
    }

    function parkedCount() external view returns (uint256) {
        return _parked.length;
    }

    function parkedAt(uint256 index) external view returns (uint256) {
        return _parked[index];
    }

    function entryOf(uint256 streamId) external view returns (Entry memory) {
        return _entries[streamId];
    }

    /// @notice Accrual mirror of a stream (audit L1).
    function flowOf(uint256 streamId) external view returns (Flow memory) {
        return _flows[streamId];
    }

    /// @notice Estimate of the origin chain clock (audit L2): latest origin timestamp read in an event, plus the
    ///         reactive time elapsed since. Never ahead of the origin clock (up to the clock drift).
    function originNow() public view returns (uint64) {
        uint64 seen = originClockSeenAt;
        if (originClock == 0 || block.timestamp < seen) return originClock == 0 ? uint64(block.timestamp) : originClock;
        return originClock + (uint64(block.timestamp) - seen);
    }

    // ——— internal ———

    function _onStreamEvent(LogRecord calldata log_) private {
        uint256 id = log_.topic1;
        Entry storage e = _entries[id];
        uint256 t0 = log_.topic0;
        if (e.dust) return; // dust stream: every later event is ignored
        Flow storage f = _flows[id];
        if (t0 != STREAM_OPENED_TOPIC0 && !f.known) {
            // Audit v3 (high): unknown stream (no StreamOpened read). Its warranty is unknown (0), so StreamAccepted / RetentionHeld
            // would read the event time as the warranty end and push the origin clock forward by the whole warranty.
            // Nothing is recorded for it; the escrow fallbacks (claimRetention...) stay available to its parties.
            if (!_isStreamTopic(t0)) revert ReactiveWrongTopic(t0);
            emit UnknownStreamIgnored(id, t0);
            return;
        }
        if (t0 == STREAM_OPENED_TOPIC0) {
            (uint256 cap, uint256 deposit, uint256 rate, uint256 retention, uint64 warranty, uint64 window) =
                abi.decode(log_.data, (uint256, uint256, uint256, uint256, uint64, uint64));
            if (e.terminal) return;
            if (cap < DUST_THRESHOLD) {
                e.dust = true;
                emit DustIgnored(id, cap);
                return;
            }
            if (f.known) return; // the same stream announced twice (new transaction): first reading kept
            f.known = true;
            uint64 openedAt = originNow(); // StreamOpened carries no timestamp (L2: estimated on the origin clock)
            e.checkInWindow = window;
            if (e.lastCheckIn == 0) e.lastCheckIn = openedAt;
            f.rate = rate;
            f.room = cap - deposit;
            f.warranty = warranty;
            f.noRetention = retention == 0;
            if (f.since == 0) f.since = openedAt;
            // L1: a deposit equal to the cap opens in CapReached; a later event (paused...) may already be known.
            if (f.room == 0) f.capReached = true;
            else if (!e.paused && !e.accepted) f.running = true;
            // Watched only when there is something to watch: a check-in window now, or a warranty once accepted.
            // A stream without check-in never turns the CRON on before its acceptance.
            if (e.accepted) {
                _watchWarranty(id, e);
                emit StreamTracked(id, window);
            } else if (window != 0 && !e.paused && !f.capReached) {
                _list(id, e);
                emit StreamTracked(id, window);
            }
        } else if (t0 == CHECKED_IN_TOPIC0) {
            uint64 at = abi.decode(log_.data, (uint64));
            _observe(at);
            if (f.running) {
                _accrueTo(f, e, at);
                f.since = at;
            }
            _seen(e, at);
            _relist(id, e);
        } else if (t0 == STREAM_PAUSED_TOPIC0) {
            (, uint64 at) = abi.decode(log_.data, (uint8, uint64));
            _observe(at);
            if (f.running) _accrueTo(f, e, at);
            f.running = false;
            e.paused = true;
            // A paused stream has nothing to watch: StreamResumed / CheckedIn re-list it.
            if (!e.accepted) _unlist(id);
        } else if (t0 == STREAM_RESUMED_TOPIC0) {
            uint64 at = abi.decode(log_.data, (uint64));
            _observe(at);
            // A resume of a running stream only follows extend() from CapReached (same transaction): the old room
            // had been earned in full.
            if (f.running && f.roomBeforeExtend != 0) f.streamed = f.roomBeforeExtend;
            f.roomBeforeExtend = 0;
            f.capReached = false;
            f.running = !e.accepted;
            f.since = at;
            e.paused = false;
            _seen(e, at);
            _relist(id, e);
        } else if (t0 == STREAM_EXTENDED_TOPIC0) {
            (uint256 oldCap, uint256 newCap) = abi.decode(log_.data, (uint256, uint256));
            f.roomBeforeExtend = f.room;
            f.room += newCap - oldCap;
            f.capReached = false;
            e.absenceAttempts = 0;
            _relist(id, e);
        } else if (t0 == STREAM_ACCEPTED_TOPIC0) {
            (, uint64 endsAt) = abi.decode(log_.data, (uint256, uint64));
            _observeEnd(f, endsAt);
            f.running = false;
            e.accepted = true;
            e.paused = false;
            e.warrantyEndsAt = endsAt;
            e.lastRequestBlock = 0;
            if (f.noRetention) {
                // L8: nothing is held, the escrow settles at once (RetentionSettled follows): no warranty to watch.
                _unlist(id);
                _unpark(id);
            } else if (!e.terminal) {
                bool tracked = e.listed || e.parked;
                _watchWarranty(id, e); // a stream watched for check-in may be parked now
                if (!tracked) emit StreamTracked(id, e.checkInWindow);
            }
        } else if (t0 == RETENTION_HELD_TOPIC0) {
            // M1: stop() kept an earned retention under warranty; it is settled like an accepted stream.
            (, uint64 endsAt) = abi.decode(log_.data, (uint256, uint64));
            _observeEnd(f, endsAt);
            f.running = false;
            e.accepted = true;
            e.paused = false;
            e.warrantyEndsAt = endsAt;
            e.lastRequestBlock = 0;
            if (!e.terminal) {
                bool tracked = e.listed || e.parked;
                _watchWarranty(id, e); // a stream watched for check-in may be parked now
                if (!tracked) emit StreamTracked(id, e.checkInWindow);
            }
        } else if (t0 == STREAM_STOPPED_TOPIC0 && e.accepted) {
            // Stopped with a held retention (RetentionHeld came first): still watched until RetentionSettled.
            return;
        } else if (t0 == STREAM_STOPPED_TOPIC0 || t0 == RETENTION_SETTLED_TOPIC0) {
            f.running = false;
            if (!e.terminal) {
                e.terminal = true;
                _unlist(id);
                _unpark(id);
                _dropExhausted(id);
                emit StreamClosed(id);
            }
        } else {
            revert ReactiveWrongTopic(t0);
        }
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

    /// @dev L2: moves the origin clock forward when an event carries a later origin timestamp than its estimate.
    ///      Audit v3 (high): never more than MAX_ORIGIN_LEAD ahead of the reactive clock (such a reading is ignored).
    function _observe(uint64 at) private {
        uint64 localNow = uint64(block.timestamp);
        if (uint256(at) > uint256(localNow) + MAX_ORIGIN_LEAD) {
            emit OriginClockReadingIgnored(at, localNow);
            return;
        }
        if (originClock == 0 || at > originNow()) {
            originClock = at;
            originClockSeenAt = uint64(block.timestamp);
        }
    }

    /// @dev L2: StreamAccepted / RetentionHeld carry the warranty end; the event time is that end minus the warranty.
    function _observeEnd(Flow storage f, uint64 endsAt) private {
        if (endsAt == type(uint64).max || endsAt < f.warranty) return; // saturated or unknown stream
        _observe(endsAt - f.warranty);
    }

    /// @dev L1: mirrors StreamEscrow._accrue up to origin time `to` (capped at the check-in due time).
    function _accrueTo(Flow storage f, Entry storage e, uint64 to) private {
        if (!f.running || f.capReached) return;
        uint64 end = StreamTypes.activeEnd(to, e.lastCheckIn, e.checkInWindow);
        (uint256 streamed, bool reached,) = StreamTypes.accrued(f.streamed, f.room, f.rate, f.since, end);
        f.streamed = streamed;
        if (end > f.since) f.since = end;
        if (reached) {
            f.capReached = true;
            f.running = false;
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
        if (e.listed || e.terminal || e.parked || e.paused) return;
        if (e.checkInWindow == 0 && !e.accepted) return;
        if (!e.accepted && _flows[id].capReached) return; // L1: nothing to watch until extend / accept / stop
        if (!e.accepted && e.absenceRequests >= MAX_ABSENCE_REQUESTS) {
            emit AbsenceBudgetSpent(id, e.absenceRequests); // M4: absence budget used up, not watched for absence
            return;
        }
        _list(id, e);
    }

    /// @dev Accepted (or stopped with a held retention) stream: watched now if its warranty ends within PARK_HORIZON,
    ///      parked otherwise. When the regular CRON already is the slow clock, nothing is parked.
    function _watchWarranty(uint256 id, Entry storage e) private {
        if (e.terminal) return;
        if (cronTopic != SLOW_CRON_TOPIC0 && uint256(e.warrantyEndsAt) > uint256(originNow()) + PARK_HORIZON) {
            _unlist(id);
            _dropExhausted(id); // a new warranty: no longer waiting for a top-up
            if (!e.parked) {
                e.parked = true;
                _parked.push(id);
                _parkedIndex[id] = _parked.length;
                emit EntryParked(id, e.warrantyEndsAt);
            }
        } else {
            _unpark(id);
            _list(id, e);
        }
    }

    /// @dev Moves the parked warranties whose end is now within PARK_HORIZON to the watch list (at most maxPerTick
    ///      examined per tick, round-robin).
    function _reviewParked() private returns (uint256 moved) {
        uint256 len = _parked.length;
        if (len == 0) return 0;
        uint256 n = len < maxPerTick ? len : maxPerTick;
        uint256 c = parkCursor;
        uint256 horizon = uint256(originNow()) + PARK_HORIZON;
        uint256[] memory due = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            uint256 id = _parked[(c + i) % len];
            if (uint256(_entries[id].warrantyEndsAt) <= horizon) due[moved++] = id;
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

    /// @dev Any CRON tick (regular or slow) first reviews the parked warranties, then examines at most maxPerTick
    ///      watched streams, round-robin. A stream whose attempts are exhausted (and whose last request had
    ///      RETRY_BLOCKS to show an effect) is unlisted (M3); when nothing is listed any more, the CRON is
    ///      unsubscribed (and the slow clock when nothing is parked).
    function _tick() private {
        if (revivePending) _revive();
        uint256 moved = _reviewParked();
        uint256 len = _open.length;
        if (len == 0) {
            _syncCron();
            return;
        }
        uint256 n = len < maxPerTick ? len : maxPerTick;
        uint256 c = cursor;
        uint64 nowTs = originNow(); // L2: due times are origin-chain times
        uint256[] memory exhausted = new uint256[](n);
        uint256 nExhausted;
        uint256[] memory capped = new uint256[](n);
        uint256 nCapped;
        uint256[] memory spent = new uint256[](n);
        uint256 nSpent;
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
                if (nowTs < e.warrantyEndsAt) continue;
                e.settleAttempts++;
                e.lastRequestBlock = uint64(block.number);
                _requestCallback(abi.encodeWithSignature("settleRetention(address,uint256)", address(0), id));
                emit RetentionSettleRequested(id, e.settleAttempts);
            } else if (
                !e.paused && e.checkInWindow != 0 && nowTs > uint256(e.lastCheckIn) + e.checkInWindow
                    && e.absenceAttempts < MAX_ATTEMPTS
            ) {
                // L1: earned in full before the due time -> CapReached on the escrow, pauseForAbsence would revert.
                Flow storage f = _flows[id];
                _accrueTo(f, e, nowTs);
                if (f.capReached) {
                    capped[nCapped++] = id;
                    continue;
                }
                if (e.absenceRequests >= MAX_ABSENCE_REQUESTS) {
                    spent[nSpent++] = id; // M4: absence budget used up, check-ins included
                    continue;
                }
                e.absenceRequests++;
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
            _addExhausted(id);
            emit EntryUnlisted(id, e.accepted ? e.settleAttempts : e.absenceAttempts);
        }
        for (uint256 k = 0; k < nCapped; k++) {
            _unlist(capped[k]);
            emit EntryCapReached(capped[k]);
        }
        for (uint256 k = 0; k < nSpent; k++) {
            _unlist(spent[k]);
            emit AbsenceBudgetSpent(spent[k], _entries[spent[k]].absenceRequests);
        }
        uint256 left = _open.length;
        cursor = left == 0 ? 0 : (c + n) % left;
        if (nExhausted != 0 || nCapped != 0 || nSpent != 0 || moved != 0) _syncCron();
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
        _dropExhausted(id); // watched again (event or top-up): no longer waiting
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

    /// @dev M9: watches again at most maxPerTick exhausted streams, with fresh attempts (from the end of the list). An
    ///      accepted stream goes back through _watchWarranty (parked if its warranty is still far); a running stream
    ///      is re-listed only if it still has something to watch (not paused, check-in window); otherwise it just
    ///      leaves the waiting list and its own events (CheckedIn, StreamResumed) re-list it as before.
    ///      The rest of the list waits for the next CRON tick.
    function _revive() private {
        uint256 len = _exhausted.length;
        uint256 n = len < maxPerTick ? len : maxPerTick;
        for (uint256 k = 0; k < n; k++) {
            uint256 id = _exhausted[_exhausted.length - 1];
            _dropExhausted(id);
            Entry storage e = _entries[id];
            e.absenceAttempts = 0;
            e.settleAttempts = 0;
            e.lastRequestBlock = 0;
            if (e.accepted) _watchWarranty(id, e);
            else _relist(id, e);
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

    /// @dev Per-stream event topics followed by the relay (StreamOpened and GasToppedUp excluded).
    function _isStreamTopic(uint256 t) private view returns (bool) {
        return t == CHECKED_IN_TOPIC0 || t == STREAM_STOPPED_TOPIC0 || t == STREAM_PAUSED_TOPIC0
            || t == STREAM_RESUMED_TOPIC0 || t == STREAM_ACCEPTED_TOPIC0 || t == STREAM_EXTENDED_TOPIC0
            || t == RETENTION_SETTLED_TOPIC0 || t == RETENTION_HELD_TOPIC0;
    }

    function _isCronTopic(uint256 t) private pure returns (bool) {
        return t == CRON1_TOPIC0 || t == CRON10_TOPIC0 || t == CRON100_TOPIC0 || t == CRON1000_TOPIC0
            || t == CRON10000_TOPIC0;
    }
}
