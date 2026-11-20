// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IERC20Minimal} from "./interfaces/IERC20Minimal.sol";
import {IProofVerifier} from "./interfaces/IProofVerifier.sol";
import {
    DeadlineInPast,
    ZeroSigner,
    SignerIsPayer,
    NotEscrowDAO,
    DeadlineNotReached,
    NotLocked,
    AlreadyRefunded,
    MilestoneAlreadyVerified
} from "./EscrowTypes.sol";

/// @title DAOEscrow
/// @notice USDC escrow for a DAO, released by a Reactive Network callback.
///         On lock, the DAO designates the signer of its milestone proof and sets a deadline.
///         Release is only possible through the Callback Proxy (onlyServiceProvider) on behalf of the
///         authorized reactive contract (onlyCallbackSender(rvmId)). Once the deadline has passed without a
///         verified proof, only the DAO that locked the funds can recover them. Release and refund are mutually exclusive.
/// @dev Inherits AbstractCallback (official reactive-lib-omni library, unmodified): pay(uint256) paid to the
///      Callback Proxy for each callback, receive() for gas, _coverDebt() to settle a debt.
///      The ETH held is used exclusively for gas; the escrowed token is an ERC20.
///      Statuses (v1 codes kept, VERIFIED appended at the end):
///      0 = None, 1 = Locked, 2 = Released, 3 = Refunded, 4 = Verified.
///      Idempotent callbacks: on a terminal or ineligible escrow, they emit CallbackSkipped without reverting
///      (a failed callback is still charged by the proxy).
///      Trust assumption: the DAO designates the proof signer at lock, and the signer must be another address than the
///      DAO (SignerIsPayer): the payer never approves its own payment. The contract cannot tell whether a distinct
///      address is still controlled by the DAO; if the signer never signs, the deadline passes and the funds go back to
///      the DAO, and the beneficiary has no on-chain dispute, veto or deadline extension. A beneficiary must therefore
///      check the designated signer (getEscrowTerms, and the EscrowTermsSet event) before starting the work.
///      Arbitration is out of scope of this contract.
///      Payments never block on a recipient: a transfer the token refuses (e.g. blacklisted address) is credited
///      (EscrowPaymentCredited) and withdrawn later with withdrawCredit / withdrawCreditTo (pull payment).
contract DAOEscrow is AbstractCallback {
    uint8 internal constant STATUS_NONE = 0;
    uint8 internal constant STATUS_LOCKED = 1;
    uint8 internal constant STATUS_RELEASED = 2;
    uint8 internal constant STATUS_REFUNDED = 3;
    uint8 internal constant STATUS_VERIFIED = 4;

    /// @notice Default fallback-claim delay, and the bounds the owner can set it within.
    uint64 public constant DEFAULT_FALLBACK_DELAY = 1 days;
    uint64 public constant MIN_FALLBACK_DELAY = 1 minutes;
    uint64 public constant MAX_FALLBACK_DELAY = 30 days;
    /// @notice Minimum delay between two re-announcements of the same escrow (resyncTerms): each re-announcement is a
    ///         reaction billed to the reactive contract; the bound prevents draining its gas by repeating it.
    uint64 public constant RESYNC_COOLDOWN = 10 minutes;
    /// @notice Maximum number of re-announcements of an escrow over its whole lifetime (resync review, F1/F2): a single one
    ///         is enough to re-register it after a missed event; the bound caps the reactions an escrow can bill to the
    ///         reactive contract, whatever the number of escrows opened by the same account.
    uint8 public constant MAX_RESYNCS = 3;
    /// @notice Minimum delay between two extensions of the same escrow (extendDeadline, control audit M10): each
    ///         DeadlineExtended is a reaction billed to the reactive contract, so a DAO cannot repeat it every block.
    uint64 public constant EXTEND_COOLDOWN = 10 minutes;
    /// @notice Maximum number of deadline extensions of an escrow over its whole lifetime (control audit M10). The total
    ///         is also bounded in time by MAX_LOCK_DURATION.
    uint8 public constant MAX_EXTENSIONS = 5;
    /// @notice Hard bounds of the owner-adjustable lock minimum (token base units; with the 6-decimal test token:
    ///         0.01 and 1,000,000 tokens). Anti-spam: each escrow is a reaction billed to the relay and may cost
    ///         callbacks paid from the shared gas reserve, so an escrow must lock a meaningful amount.
    uint256 public constant MIN_LOCK_AMOUNT_FLOOR = 10_000;
    uint256 public constant MIN_LOCK_AMOUNT_CEILING = 1_000_000e6;
    /// @notice Longest time between now and a deadline accepted by lock / extendDeadline (audit fix M7).
    uint64 public constant MAX_LOCK_DURATION = 365 days;
    /// @notice Gas ETH kept per open escrow (LOCKED or VERIFIED) when the owner withdraws gas: withdrawGas cannot
    ///         take the balance below openEscrows * GAS_RESERVE_PER_OPEN_ESCROW. It bounds the owner lever; it is
    ///         not a guarantee that every callback is paid (the reserve is shared and is also spent by callbacks).
    uint256 public constant GAS_RESERVE_PER_OPEN_ESCROW = 0.001 ether;
    /// @notice Callback fee charged by lock() by default (msg.value), credited to the gas reserve that pays the
    ///         callbacks (audit M4): whoever opens an escrow pays for the callbacks it may cost, so mass-produced
    ///         escrows cannot drain the shared reserve for free. Order of magnitude: a release or refund callback on
    ///         the funds chain, plus a retry.
    uint256 public constant DEFAULT_CALLBACK_FEE = 0.0005 ether;
    /// @notice Highest callback fee the owner may set.
    uint256 public constant MAX_CALLBACK_FEE = 0.01 ether;
    /// @notice Smallest depositGas top-up (audit M3). Every top-up event costs the relay a billed reaction and may
    ///         restart billed callbacks for the exhausted entries, so a top-up must at least fund what it can trigger:
    ///         0.001 ETH = two default callback fees (DEFAULT_CALLBACK_FEE of DAOEscrow, 0.0005 ETH: one callback and a
    ///         retry each), far below the deployment top-ups (0.02 to 0.05 ETH). A plain transfer (receive) still adds
    ///         any amount but emits nothing, so it never wakes the relay.
    uint256 public constant MIN_GAS_DEPOSIT = 0.001 ether;

    struct EscrowRecord {
        address dao;
        address beneficiary;
        uint256 amount;
        uint8 status;
        address signer;
        uint64 deadline;
        uint64 lockedAt;
        uint64 verifiedAt;
        uint64 closedAt;
        bytes32 proofHash;
    }

    address public immutable verifier;
    address public immutable token;
    address public immutable owner;

    uint256 public escrowCount;
    mapping(uint256 => EscrowRecord) private _escrows;
    /// @notice Time of the last re-announcement of each escrow (0: never re-announced).
    mapping(uint256 => uint64) public lastResyncAt;
    /// @notice Number of re-announcements already made for each escrow (at most MAX_RESYNCS).
    mapping(uint256 => uint8) public resyncCount;
    /// @notice Time of the last deadline extension of each escrow (0: never extended).
    mapping(uint256 => uint64) public lastExtendAt;
    /// @notice Number of deadline extensions already made for each escrow (at most MAX_EXTENSIONS).
    mapping(uint256 => uint8) public extendCount;

    /// @notice Delay, after VERIFIED, beyond which the beneficiary can claim the funds themselves.
    uint64 public fallbackDelay = DEFAULT_FALLBACK_DELAY;
    /// @notice Alert threshold for the gas ETH balance (0 = no alert).
    uint256 public gasAlertThreshold;
    /// @notice Smallest amount lock() accepts; set by the owner within [MIN_LOCK_AMOUNT_FLOOR, MIN_LOCK_AMOUNT_CEILING].
    uint256 public minLockAmount = MIN_LOCK_AMOUNT_FLOOR;
    /// @notice Number of escrows LOCKED or VERIFIED (not yet released or refunded).
    uint256 public openEscrows;
    /// @dev Fallback delay frozen in each escrow at lock (setFallbackDelay only affects later escrows).
    mapping(uint256 => uint64) private _fallbackDelayOf;
    /// @notice Payments that could not be pushed (recipient refused by the token, reverting or false-returning
    ///         transfer), per recipient, all escrows together. Claimed with withdrawCredit / withdrawCreditTo.
    mapping(address => uint256) public credits;
    /// @notice Tokens the contract owes: amounts of the open escrows (LOCKED or VERIFIED) plus every pending credit.
    ///         Conservation, checkable on-chain by anyone: token.balanceOf(this) >= totalOwed (equal with a standard
    ///         token and no direct transfer to the contract). A payment never goes out while the balance is below it.
    uint256 public totalOwed;
    /// @notice Exact msg.value lock() requires (callback fee, kept in the gas reserve; never refunded). Set by the owner
    ///         within [0, MAX_CALLBACK_FEE]; a change only applies to later locks.
    uint256 public callbackFee = DEFAULT_CALLBACK_FEE;

    event FundsLocked(uint256 indexed escrowId, address indexed dao, address indexed beneficiary, uint256 amount);
    event EscrowTermsSet(uint256 indexed escrowId, address indexed signer, uint64 deadline);
    event FundsReleased(uint256 indexed escrowId, address indexed beneficiary, uint256 amount, bytes32 proofHash);
    event FundsRefunded(uint256 indexed escrowId, address indexed dao, uint256 amount);
    event GasFunded(address indexed from, uint256 amount);
    event GasWithdrawn(address indexed to, uint256 amount);
    event EscrowVerified(uint256 indexed escrowId, bytes32 proofHash, uint64 verifiedAt);
    event DeadlineExtended(uint256 indexed escrowId, uint64 oldDeadline, uint64 newDeadline);
    event FallbackClaimed(uint256 indexed escrowId, address indexed beneficiary, uint256 amount, bytes32 proofHash);
    event CallbackSkipped(uint256 indexed escrowId, bytes4 indexed action, uint8 state);
    event FallbackDelaySet(uint64 oldDelay, uint64 newDelay);
    event GasAlertThresholdSet(uint256 oldThreshold, uint256 newThreshold);
    /// @notice Re-announcement of an open escrow's terms to the reactive contract (resyncTerms): status, current
    ///         deadline and proofHash (non-zero if VERIFIED). `by`: the party that requested it.
    event EscrowResynced(uint256 indexed escrowId, address indexed by, uint8 status, uint64 deadline, bytes32 proofHash);
    /// @notice The owner changed the lock minimum.
    event MinLockAmountSet(uint256 oldMin, uint256 newMin);
    /// @notice An outgoing payment of an escrow could not be pushed: `amount` is credited to `to`.
    event EscrowPaymentCredited(uint256 indexed escrowId, address indexed to, uint256 amount);
    /// @notice `account` withdrew its whole credit to `to`.
    event EscrowCreditWithdrawn(address indexed account, address indexed to, uint256 amount);
    /// @notice The owner changed the callback fee charged by lock().
    event CallbackFeeSet(uint256 oldFee, uint256 newFee);
    /// @notice Gas ETH deposited with depositGas (debt covered first when possible). The relay listens to it to
    ///         watch again the escrows whose attempts ran out while the reserve was empty (audit M9).
    event EscrowGasToppedUp(address indexed from, uint256 amount, uint256 balance);

    /// @notice setMinLockAmount outside [MIN_LOCK_AMOUNT_FLOOR, MIN_LOCK_AMOUNT_CEILING].
    error MinLockAmountOutOfRange(uint256 newMin);
    /// @notice lock with 0 < amount < minLockAmount.
    error AmountBelowMinimum(uint256 amount, uint256 minimum);
    /// @notice Deadline later than block.timestamp + MAX_LOCK_DURATION.
    error DeadlineTooFar(uint64 deadline, uint64 maxDeadline);
    error InvalidEscrowStatus(uint256 escrowId);
    error NotOwner();
    error ZeroAddress();
    error InvalidAmount();
    error TokenTransferFailed();
    error NativeTransferFailed();
    error VerifierMismatch();
    error UnknownEscrow(uint256 escrowId);
    error ProofNotVerified(uint256 escrowId);
    error NotBeneficiary();
    error NotVerified(uint256 escrowId);
    error FallbackDelayNotElapsed(uint64 claimableAt);
    error DeadlineNotExtended();
    error FallbackDelayOutOfRange(uint64 delay);
    error ProofHashMismatch(uint256 escrowId);
    error NotEscrowParty();
    error EscrowNotOpen(uint256 escrowId);
    error ResyncCooldown(uint64 nextAt);
    error ResyncLimit(uint256 escrowId);
    /// @notice extendDeadline before EXTEND_COOLDOWN has passed since the previous extension (control audit M10).
    error ExtendCooldown(uint64 nextAt);
    /// @notice extendDeadline after MAX_EXTENSIONS extensions of the escrow (control audit M10).
    error ExtendLimit(uint256 escrowId);
    error InvalidBeneficiary();
    /// @notice withdrawCredit / withdrawCreditTo with no credit.
    error NoCredit();
    /// @notice withdrawGas would take the gas balance below the reserve kept for open escrows.
    error GasReserveRequired(uint256 reserve, uint256 balance);
    /// @notice lock() with msg.value different from callbackFee.
    error CallbackFeeMismatch(uint256 required, uint256 sent);
    /// @notice setCallbackFee above MAX_CALLBACK_FEE.
    error CallbackFeeOutOfRange(uint256 fee);
    /// @notice depositGas below MIN_GAS_DEPOSIT (audit M3).
    error GasDepositTooSmall(uint256 amount, uint256 minimum);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @param verifier_ ProofVerifier deployed with the (predicted) address of this contract as its immutable escrow.
    /// @param token_ Escrowed ERC20 token (USDC).
    /// @param callbackProxy_ Reactive Callback Proxy of the destination chain (Sepolia).
    /// @param reactiveContract_ Address of the reactive contract (Lasna) authorized to request releaseFunds.
    constructor(address verifier_, address token_, address callbackProxy_, address reactiveContract_)
        payable
        AbstractCallback(IPayable(payable(callbackProxy_)), reactiveContract_)
    {
        if (
            verifier_ == address(0) || token_ == address(0) || callbackProxy_ == address(0)
                || reactiveContract_ == address(0)
        ) revert ZeroAddress();
        if (IProofVerifier(verifier_).escrow() != address(this)) revert VerifierMismatch();
        verifier = verifier_;
        token = token_;
        owner = msg.sender;
        if (msg.value > 0) emit GasFunded(msg.sender, msg.value);
    }

    /// @notice Callback Proxy address, read from the library state (_SERVICE_PROVIDER of AbstractCallback).
    /// @dev Read via `this.`: works whether the library exposes a public variable or a function.
    function callbackProxy() external view returns (address) {
        return address(this._SERVICE_PROVIDER());
    }

    /// @notice Reactive contract address (Lasna), read from the library state (_CALLBACK_SENDER of AbstractCallback).
    function reactiveRvmId() external view returns (address) {
        return this._CALLBACK_SENDER();
    }

    /// @notice Settles the debt reported by the Callback Proxy (debt(address(this))) with the gas ETH.
    function coverDebt() external {
        _coverDebt();
    }

    /// @notice Tops up the callback gas reserve (anyone). Settles the Callback Proxy debt first when the balance allows
    ///         it, then emits EscrowGasToppedUp: the relay then watches again the escrows whose attempts ran out (audit M9),
    ///         so a refill restarts the loop without a resyncTerms per escrow. A plain transfer (receive) also adds
    ///         gas but emits nothing. At least MIN_GAS_DEPOSIT (audit M3): a dust top-up can no longer buy a billed
    ///         reaction of the relay nor re-arm the exhausted attempts.
    function depositGas() external payable {
        if (msg.value == 0) revert InvalidAmount();
        if (msg.value < MIN_GAS_DEPOSIT) revert GasDepositTooSmall(msg.value, MIN_GAS_DEPOSIT);
        uint256 debt = _SERVICE_PROVIDER.debt(address(this));
        if (debt != 0 && address(this).balance >= debt) _coverDebt();
        emit EscrowGasToppedUp(msg.sender, msg.value, address(this).balance);
    }

    /// @notice The DAO (msg.sender) locks `amount` tokens for `beneficiary`, designates the signer of the proof
    ///         for this milestone and sets the deadline. Sequential ids starting at 1. The current fallbackDelay is
    ///         frozen in the escrow (fallbackDelayOf). The signer must differ from the DAO (SignerIsPayer, control audit):
    ///         see the trust assumption in the contract header. msg.value must equal callbackFee (audit M4).
    function lock(address beneficiary, uint256 amount, address signer, uint64 deadline)
        external
        payable
        returns (uint256 escrowId)
    {
        if (msg.value != callbackFee) revert CallbackFeeMismatch(callbackFee, msg.value);
        if (beneficiary == address(0)) revert ZeroAddress();
        // Resync review, F4: funds "released" to the escrow itself would remain stuck there.
        if (beneficiary == address(this)) revert InvalidBeneficiary();
        if (amount == 0) revert InvalidAmount();
        uint256 minimum = minLockAmount;
        if (amount < minimum) revert AmountBelowMinimum(amount, minimum);
        if (signer == address(0)) revert ZeroSigner();
        if (signer == msg.sender) revert SignerIsPayer();
        if (deadline <= block.timestamp) revert DeadlineInPast();
        _checkNotTooFar(deadline);
        escrowId = ++escrowCount;
        _escrows[escrowId] = EscrowRecord({
            dao: msg.sender,
            beneficiary: beneficiary,
            amount: amount,
            status: STATUS_LOCKED,
            signer: signer,
            deadline: deadline,
            lockedAt: uint64(block.timestamp),
            verifiedAt: 0,
            closedAt: 0,
            proofHash: bytes32(0)
        });
        _fallbackDelayOf[escrowId] = fallbackDelay;
        openEscrows += 1;
        uint256 before = IERC20Minimal(token).balanceOf(address(this));
        _callToken(abi.encodeCall(IERC20Minimal.transferFrom, (msg.sender, address(this), amount)));
        if (IERC20Minimal(token).balanceOf(address(this)) - before != amount) revert TokenTransferFailed();
        totalOwed += amount;
        IProofVerifier(verifier).registerMilestone(escrowId, signer);
        emit FundsLocked(escrowId, msg.sender, beneficiary, amount);
        emit EscrowTermsSet(escrowId, signer, deadline);
    }

    /// @notice Reactive callback: releases the escrow to its beneficiary.
    /// @dev Requires a validated proof (VERIFIED, or local verifier). Idempotent: on a terminal escrow,
    ///      emits CallbackSkipped without reverting.
    /// @param rvmId replaced by the network with the address of the reactive contract that requested the callback.
    function releaseFunds(address rvmId, uint256 escrowId, bytes32 proofHash)
        external
        onlyServiceProvider
        onlyCallbackSender(rvmId)
    {
        EscrowRecord storage e = _known(escrowId);
        uint8 status = e.status;
        if (status == STATUS_RELEASED || status == STATUS_REFUNDED) {
            emit CallbackSkipped(escrowId, this.releaseFunds.selector, status);
            return;
        }
        if (status == STATUS_LOCKED && !IProofVerifier(verifier).isVerified(escrowId)) {
            revert ProofNotVerified(escrowId);
        }
        // The hash passed in must be the one of the validated proof (recorded on VERIFIED or read from the verifier).
        bytes32 expected = status == STATUS_VERIFIED ? e.proofHash : IProofVerifier(verifier).proofHashOf(escrowId);
        if (proofHash != expected) revert ProofHashMismatch(escrowId);
        _release(escrowId, e, proofHash);
    }

    /// @notice Reactive CRON callback: refunds the locking DAO of an expired escrow with no validated proof.
    /// @dev Idempotent: deadline not reached or escrow not LOCKED → CallbackSkipped, without reverting
    ///      (the Lasna clock and the funds chain clock can differ: the CRON will retry).
    ///      A LOCKED escrow whose proof is already validated by the verifier (MilestoneVerified missed by the relay)
    ///      is recorded as VERIFIED here (same effect as recordVerification: EscrowVerified, which carries the
    ///      proofHash and lets the relay request the release), then skipped with the VERIFIED state, so the relay
    ///      stops asking for a refund instead of retrying it forever.
    function refundExpired(address rvmId, uint256 escrowId) external onlyServiceProvider onlyCallbackSender(rvmId) {
        EscrowRecord storage e = _known(escrowId);
        uint8 status = e.status;
        if (status == STATUS_LOCKED && IProofVerifier(verifier).isVerified(escrowId)) {
            _markVerified(escrowId, e);
            emit CallbackSkipped(escrowId, this.refundExpired.selector, STATUS_VERIFIED);
            return;
        }
        if (status != STATUS_LOCKED || block.timestamp <= e.deadline) {
            emit CallbackSkipped(escrowId, this.refundExpired.selector, status);
            return;
        }
        _refund(escrowId, e);
    }

    /// @notice Records VERIFIED as soon as the verifier has validated the proof. Caller: any account.
    /// @dev Starts the fallback-claim delay: if the release callback never arrives, the beneficiary
    ///      no longer depends on Reactive.
    function recordVerification(uint256 escrowId) external {
        EscrowRecord storage e = _known(escrowId);
        if (e.status != STATUS_LOCKED) revert NotLocked();
        if (!IProofVerifier(verifier).isVerified(escrowId)) revert ProofNotVerified(escrowId);
        _markVerified(escrowId, e);
    }

    /// @notice Fallback claim: the beneficiary recovers the funds themselves if the proof has been validated for
    ///         at least the fallback delay frozen at lock (fallbackDelayOf) and the release callback has not arrived.
    function claimFallback(uint256 escrowId) external {
        EscrowRecord storage e = _known(escrowId);
        if (msg.sender != e.beneficiary) revert NotBeneficiary();
        if (e.status != STATUS_VERIFIED) revert NotVerified(escrowId);
        uint64 at = e.verifiedAt + _fallbackDelayOf[escrowId];
        if (block.timestamp < at) revert FallbackDelayNotElapsed(at);
        bytes32 proofHash = e.proofHash;
        _release(escrowId, e, proofHash);
        emit FallbackClaimed(escrowId, e.beneficiary, e.amount, proofHash);
    }

    /// @notice Pushes the deadline back (later only). Caller: the locking DAO. At most once per EXTEND_COOLDOWN and
    ///         MAX_EXTENSIONS times per escrow (control audit M10): every extension is a reaction billed to the relay.
    function extendDeadline(uint256 escrowId, uint64 newDeadline) external {
        EscrowRecord storage e = _known(escrowId);
        if (msg.sender != e.dao) revert NotEscrowDAO();
        if (e.status != STATUS_LOCKED) revert NotLocked();
        if (newDeadline <= e.deadline) revert DeadlineNotExtended();
        if (newDeadline <= block.timestamp) revert DeadlineInPast();
        _checkNotTooFar(newDeadline);
        uint64 last = lastExtendAt[escrowId];
        if (last != 0 && block.timestamp < uint256(last) + EXTEND_COOLDOWN) revert ExtendCooldown(last + EXTEND_COOLDOWN);
        uint8 count = extendCount[escrowId];
        if (count >= MAX_EXTENSIONS) revert ExtendLimit(escrowId);
        extendCount[escrowId] = count + 1;
        lastExtendAt[escrowId] = uint64(block.timestamp);
        uint64 old = e.deadline;
        e.deadline = newDeadline;
        emit DeadlineExtended(escrowId, old, newDeadline);
    }

    /// @notice Re-announces an open escrow (LOCKED or VERIFIED) to the reactive contract, which re-registers it in its
    ///         registry and resets its attempt counters. Used after a missed event (reactive contract out of funds
    ///         or down, callback deposit exhausted): without a re-announcement, the CRON does not see an escrow whose
    ///         EscrowTermsSet it missed. Callers: the DAO, the beneficiary or the signer of the escrow; at most once
    ///         per RESYNC_COOLDOWN per escrow, and at most MAX_RESYNCS times per escrow. Moves no funds and does not
    ///         change any escrow state.
    function resyncTerms(uint256 escrowId) external {
        EscrowRecord storage e = _known(escrowId);
        if (msg.sender != e.dao && msg.sender != e.beneficiary && msg.sender != e.signer) revert NotEscrowParty();
        uint8 status = e.status;
        if (status != STATUS_LOCKED && status != STATUS_VERIFIED) revert EscrowNotOpen(escrowId);
        uint64 last = lastResyncAt[escrowId];
        if (last != 0 && block.timestamp < uint256(last) + RESYNC_COOLDOWN) revert ResyncCooldown(last + RESYNC_COOLDOWN);
        uint8 count = resyncCount[escrowId];
        if (count >= MAX_RESYNCS) revert ResyncLimit(escrowId);
        resyncCount[escrowId] = count + 1;
        lastResyncAt[escrowId] = uint64(block.timestamp);
        emit EscrowResynced(escrowId, msg.sender, status, e.deadline, status == STATUS_VERIFIED ? e.proofHash : bytes32(0));
    }

    /// @notice Refunds the DAO that locked the funds, after the deadline, if no proof has been verified.
    function refund(uint256 escrowId) external {
        EscrowRecord storage e = _known(escrowId);
        address dao = e.dao;
        if (msg.sender != dao) revert NotEscrowDAO();
        if (block.timestamp <= e.deadline) revert DeadlineNotReached();
        uint8 status = e.status;
        if (status == STATUS_REFUNDED) revert AlreadyRefunded();
        if (status != STATUS_LOCKED) revert NotLocked();
        if (IProofVerifier(verifier).isVerified(escrowId)) revert MilestoneAlreadyVerified();
        _refund(escrowId, e);
    }

    function getEscrow(uint256 escrowId)
        external
        view
        returns (address dao, address beneficiary, uint256 amount, uint8 status)
    {
        EscrowRecord storage e = _escrows[escrowId];
        return (e.dao, e.beneficiary, e.amount, e.status);
    }

    /// @notice Designated signer and deadline set by the DAO on lock.
    function getEscrowTerms(uint256 escrowId) external view returns (address signer, uint64 deadline) {
        EscrowRecord storage e = _escrows[escrowId];
        return (e.signer, e.deadline);
    }

    /// @notice Timeline: lock, current deadline, VERIFIED and closure (0 until reached).
    function getEscrowTimeline(uint256 escrowId)
        external
        view
        returns (uint64 lockedAt, uint64 deadline, uint64 verifiedAt, uint64 closedAt)
    {
        EscrowRecord storage e = _known(escrowId);
        return (e.lockedAt, e.deadline, e.verifiedAt, e.closedAt);
    }

    /// @notice Current state (same codes as getEscrow).
    function escrowState(uint256 escrowId) external view returns (uint8) {
        return _known(escrowId).status;
    }

    /// @notice True if the escrow is LOCKED and its deadline has passed.
    function isExpired(uint256 escrowId) external view returns (bool) {
        EscrowRecord storage e = _known(escrowId);
        return e.status == STATUS_LOCKED && block.timestamp > e.deadline;
    }

    /// @notice First time claimFallback is possible (0 if the escrow is not VERIFIED).
    function claimableAt(uint256 escrowId) external view returns (uint64) {
        EscrowRecord storage e = _known(escrowId);
        return e.status == STATUS_VERIFIED ? e.verifiedAt + _fallbackDelayOf[escrowId] : 0;
    }

    /// @notice Fallback delay frozen in the escrow at lock (later setFallbackDelay calls do not change it).
    function fallbackDelayOf(uint256 escrowId) external view returns (uint64) {
        _known(escrowId);
        return _fallbackDelayOf[escrowId];
    }

    /// @notice Gas ETH that withdrawGas must leave in the contract: openEscrows * GAS_RESERVE_PER_OPEN_ESCROW.
    function gasReserve() public view returns (uint256) {
        return openEscrows * GAS_RESERVE_PER_OPEN_ESCROW;
    }

    /// @notice Withdraws the caller's whole credit (payments the token refused to push) to the caller.
    function withdrawCredit() external {
        _withdrawCredit(msg.sender);
    }

    /// @notice Withdraws the caller's whole credit to `to` (e.g. when the token refuses the caller's own address).
    function withdrawCreditTo(address to) external {
        if (to == address(0)) revert ZeroAddress();
        _withdrawCredit(to);
    }

    /// @notice Gas ETH balance, debt reported by the Callback Proxy, and alert threshold.
    function gasStatus() external view returns (uint256 balance, uint256 debt, uint256 alertThreshold) {
        return (address(this).balance, _SERVICE_PROVIDER.debt(address(this)), gasAlertThreshold);
    }

    /// @notice Sets the fallback-claim delay (owner), between MIN_FALLBACK_DELAY and MAX_FALLBACK_DELAY. Only affects
    ///         escrows locked afterwards: each escrow keeps the delay frozen at its lock.
    function setFallbackDelay(uint64 newDelay) external onlyOwner {
        if (newDelay < MIN_FALLBACK_DELAY || newDelay > MAX_FALLBACK_DELAY) revert FallbackDelayOutOfRange(newDelay);
        emit FallbackDelaySet(fallbackDelay, newDelay);
        fallbackDelay = newDelay;
    }

    /// @notice Sets the lock minimum (owner), between MIN_LOCK_AMOUNT_FLOOR and MIN_LOCK_AMOUNT_CEILING. Only affects
    ///         later locks.
    function setMinLockAmount(uint256 newMin) external onlyOwner {
        if (newMin < MIN_LOCK_AMOUNT_FLOOR || newMin > MIN_LOCK_AMOUNT_CEILING) revert MinLockAmountOutOfRange(newMin);
        emit MinLockAmountSet(minLockAmount, newMin);
        minLockAmount = newMin;
    }

    /// @notice Sets the alert threshold for the gas ETH balance (owner).
    /// @notice Sets the callback fee lock() requires (owner), between 0 and MAX_CALLBACK_FEE. Later locks only.
    function setCallbackFee(uint256 newFee) external onlyOwner {
        if (newFee > MAX_CALLBACK_FEE) revert CallbackFeeOutOfRange(newFee);
        emit CallbackFeeSet(callbackFee, newFee);
        callbackFee = newFee;
    }

    function setGasAlertThreshold(uint256 newThreshold) external onlyOwner {
        emit GasAlertThresholdSet(gasAlertThreshold, newThreshold);
        gasAlertThreshold = newThreshold;
    }

    /// @notice Withdraws native ETH (callback gas); owner only. Never touches the escrowed token. Cannot take the
    ///         balance below gasReserve() (GAS_RESERVE_PER_OPEN_ESCROW per open escrow).
    function withdrawGas(address payable to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert InvalidAmount();
        uint256 balance = address(this).balance;
        uint256 reserve = gasReserve();
        if (amount <= balance && balance - amount < reserve) revert GasReserveRequired(reserve, balance);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert NativeTransferFailed();
        emit GasWithdrawn(to, amount);
    }

    /// @dev Rejects a deadline later than now + MAX_LOCK_DURATION.
    function _checkNotTooFar(uint64 deadline) private view {
        uint256 maxDeadline = block.timestamp + MAX_LOCK_DURATION;
        if (deadline > maxDeadline) revert DeadlineTooFar(deadline, uint64(maxDeadline));
    }

    function _known(uint256 escrowId) private view returns (EscrowRecord storage e) {
        e = _escrows[escrowId];
        if (e.dao == address(0)) revert UnknownEscrow(escrowId);
    }

    /// @dev LOCKED -> VERIFIED with the verifier's proofHash (recordVerification, or refundExpired on a validated proof).
    function _markVerified(uint256 escrowId, EscrowRecord storage e) private {
        bytes32 proofHash = IProofVerifier(verifier).proofHashOf(escrowId);
        e.status = STATUS_VERIFIED;
        e.verifiedAt = uint64(block.timestamp);
        e.proofHash = proofHash;
        emit EscrowVerified(escrowId, proofHash, uint64(block.timestamp));
    }

    /// @dev State written before the transfer (checks-effects-interactions).
    function _release(uint256 escrowId, EscrowRecord storage e, bytes32 proofHash) private {
        e.status = STATUS_RELEASED;
        e.closedAt = uint64(block.timestamp);
        openEscrows -= 1;
        if (e.proofHash == bytes32(0)) e.proofHash = proofHash;
        address beneficiary = e.beneficiary;
        uint256 amount = e.amount;
        _pushOrCredit(escrowId, beneficiary, amount);
        emit FundsReleased(escrowId, beneficiary, amount, proofHash);
    }

    function _refund(uint256 escrowId, EscrowRecord storage e) private {
        e.status = STATUS_REFUNDED;
        e.closedAt = uint64(block.timestamp);
        openEscrows -= 1;
        address dao = e.dao;
        uint256 amount = e.amount;
        _pushOrCredit(escrowId, dao, amount);
        emit FundsRefunded(escrowId, dao, amount);
    }

    /// @dev Credit zeroed before the strict transfer (checks-effects-interactions); reverts, credit kept, if the
    ///      transfer still fails.
    function _withdrawCredit(address to) private {
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NoCredit();
        credits[msg.sender] = 0;
        totalOwed -= amount;
        _callToken(abi.encodeCall(IERC20Minimal.transfer, (to, amount)));
        emit EscrowCreditWithdrawn(msg.sender, to, amount);
    }

    /// @dev Push first, credit as fallback. Never reverts: a reverting call, a false return or malformed return data
    ///      count as a failure; the amount is then credited to `to` (EscrowPaymentCredited). Every effect of the payment
    ///      is already written by the caller.
    ///      A contract whose balance is below totalOwed (fee-on-transfer token turned on after the lock, or any other
    ///      loss) reverts with TokenTransferFailed: insolvency is never hidden behind an unbacked credit, and one
    ///      escrow is never paid with the funds of another escrow or of a pending credit.
    function _pushOrCredit(uint256 escrowId, address to, uint256 amount) private {
        if (IERC20Minimal(token).balanceOf(address(this)) < totalOwed) revert TokenTransferFailed();
        if (_tryTransfer(to, amount)) {
            totalOwed -= amount;
            return;
        }
        credits[to] += amount;
        emit EscrowPaymentCredited(escrowId, to, amount);
    }

    function _tryTransfer(address to, uint256 amount) private returns (bool) {
        if (token.code.length == 0) return false;
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20Minimal.transfer, (to, amount)));
        if (!ok) return false;
        if (ret.length == 0) return true;
        return ret.length >= 32 && abi.decode(ret, (uint256)) == 1;
    }

    /// @dev ERC20 call tolerating tokens without a return value; rejects an address without code.
    function _callToken(bytes memory data) private {
        if (token.code.length == 0) revert TokenTransferFailed();
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenTransferFailed();
    }
}
