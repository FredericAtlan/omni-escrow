// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IERC20Minimal} from "./interfaces/IERC20Minimal.sol";
import {IProofVerifier} from "./interfaces/IProofVerifier.sol";
import {
    DeadlineInPast,
    ZeroSigner,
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
    /// @notice Hard bounds of the owner-adjustable lock minimum (token base units; with the 6-decimal test token:
    ///         0.001 and 1,000,000 tokens). Anti-spam (audit fix M7): each escrow is a reaction billed to the relay.
    uint256 public constant MIN_LOCK_AMOUNT_FLOOR = 1_000;
    uint256 public constant MIN_LOCK_AMOUNT_CEILING = 1_000_000e6;
    /// @notice Longest time between now and a deadline accepted by lock / extendDeadline (audit fix M7).
    uint64 public constant MAX_LOCK_DURATION = 365 days;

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

    /// @notice Delay, after VERIFIED, beyond which the beneficiary can claim the funds themselves.
    uint64 public fallbackDelay = DEFAULT_FALLBACK_DELAY;
    /// @notice Alert threshold for the gas ETH balance (0 = no alert).
    uint256 public gasAlertThreshold;
    /// @notice Smallest amount lock() accepts; set by the owner within [MIN_LOCK_AMOUNT_FLOOR, MIN_LOCK_AMOUNT_CEILING].
    uint256 public minLockAmount = MIN_LOCK_AMOUNT_FLOOR;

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
    error InvalidBeneficiary();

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

    /// @notice The DAO (msg.sender) locks `amount` tokens for `beneficiary`, designates the signer of the proof
    ///         for this milestone and sets the deadline. Sequential ids starting at 1.
    function lock(address beneficiary, uint256 amount, address signer, uint64 deadline)
        external
        returns (uint256 escrowId)
    {
        if (beneficiary == address(0)) revert ZeroAddress();
        // Resync review, F4: funds "released" to the escrow itself would remain stuck there.
        if (beneficiary == address(this)) revert InvalidBeneficiary();
        if (amount == 0) revert InvalidAmount();
        uint256 minimum = minLockAmount;
        if (amount < minimum) revert AmountBelowMinimum(amount, minimum);
        if (signer == address(0)) revert ZeroSigner();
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
        uint256 before = IERC20Minimal(token).balanceOf(address(this));
        _callToken(abi.encodeCall(IERC20Minimal.transferFrom, (msg.sender, address(this), amount)));
        if (IERC20Minimal(token).balanceOf(address(this)) - before != amount) revert TokenTransferFailed();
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
    /// @dev Idempotent: deadline not reached, escrow not LOCKED or proof validated → CallbackSkipped, without reverting
    ///      (the Lasna clock and the funds chain clock can differ: the CRON will retry).
    function refundExpired(address rvmId, uint256 escrowId) external onlyServiceProvider onlyCallbackSender(rvmId) {
        EscrowRecord storage e = _known(escrowId);
        uint8 status = e.status;
        if (
            status != STATUS_LOCKED || block.timestamp <= e.deadline || IProofVerifier(verifier).isVerified(escrowId)
        ) {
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
        bytes32 proofHash = IProofVerifier(verifier).proofHashOf(escrowId);
        e.status = STATUS_VERIFIED;
        e.verifiedAt = uint64(block.timestamp);
        e.proofHash = proofHash;
        emit EscrowVerified(escrowId, proofHash, uint64(block.timestamp));
    }

    /// @notice Fallback claim: the beneficiary recovers the funds themselves if the proof has been validated for
    ///         at least fallbackDelay and the release callback has not arrived.
    function claimFallback(uint256 escrowId) external {
        EscrowRecord storage e = _known(escrowId);
        if (msg.sender != e.beneficiary) revert NotBeneficiary();
        if (e.status != STATUS_VERIFIED) revert NotVerified(escrowId);
        uint64 at = e.verifiedAt + fallbackDelay;
        if (block.timestamp < at) revert FallbackDelayNotElapsed(at);
        bytes32 proofHash = e.proofHash;
        _release(escrowId, e, proofHash);
        emit FallbackClaimed(escrowId, e.beneficiary, e.amount, proofHash);
    }

    /// @notice Pushes the deadline back (later only). Caller: the locking DAO.
    function extendDeadline(uint256 escrowId, uint64 newDeadline) external {
        EscrowRecord storage e = _known(escrowId);
        if (msg.sender != e.dao) revert NotEscrowDAO();
        if (e.status != STATUS_LOCKED) revert NotLocked();
        if (newDeadline <= e.deadline) revert DeadlineNotExtended();
        if (newDeadline <= block.timestamp) revert DeadlineInPast();
        _checkNotTooFar(newDeadline);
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
        return e.status == STATUS_VERIFIED ? e.verifiedAt + fallbackDelay : 0;
    }

    /// @notice Gas ETH balance, debt reported by the Callback Proxy, and alert threshold.
    function gasStatus() external view returns (uint256 balance, uint256 debt, uint256 alertThreshold) {
        return (address(this).balance, _SERVICE_PROVIDER.debt(address(this)), gasAlertThreshold);
    }

    /// @notice Sets the fallback-claim delay (owner), between MIN_FALLBACK_DELAY and MAX_FALLBACK_DELAY.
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
    function setGasAlertThreshold(uint256 newThreshold) external onlyOwner {
        emit GasAlertThresholdSet(gasAlertThreshold, newThreshold);
        gasAlertThreshold = newThreshold;
    }

    /// @notice Withdraws native ETH (callback gas); owner only. Never touches the escrowed token.
    function withdrawGas(address payable to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert InvalidAmount();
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

    /// @dev State written before the transfer (checks-effects-interactions).
    function _release(uint256 escrowId, EscrowRecord storage e, bytes32 proofHash) private {
        e.status = STATUS_RELEASED;
        e.closedAt = uint64(block.timestamp);
        if (e.proofHash == bytes32(0)) e.proofHash = proofHash;
        address beneficiary = e.beneficiary;
        uint256 amount = e.amount;
        _callToken(abi.encodeCall(IERC20Minimal.transfer, (beneficiary, amount)));
        emit FundsReleased(escrowId, beneficiary, amount, proofHash);
    }

    function _refund(uint256 escrowId, EscrowRecord storage e) private {
        e.status = STATUS_REFUNDED;
        e.closedAt = uint64(block.timestamp);
        address dao = e.dao;
        uint256 amount = e.amount;
        _callToken(abi.encodeCall(IERC20Minimal.transfer, (dao, amount)));
        emit FundsRefunded(escrowId, dao, amount);
    }

    /// @dev ERC20 call tolerating tokens without a return value; rejects an address without code.
    function _callToken(bytes memory data) private {
        if (token.code.length == 0) revert TokenTransferFailed();
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenTransferFailed();
    }
}
