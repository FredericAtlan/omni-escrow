// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title IEscrowCore
/// @notice Target ABI of the reactive core (v1) of the generic escrow module.
/// @dev Compatible superset of the frozen v1 ABI (packages/contracts/abi/DAOEscrow.json).
///      Target, not implemented as is (audit F3): DAOEscrow does not inherit this interface. Its status codes are
///      0 = None, 1 = LOCKED, 2 = RELEASED, 3 = REFUNDED, 4 = VERIFIED (DAOEscrow header, docs/ESCROW-SPEC.md section 2),
///      not the order listed below nor the EscrowState enum; several of its errors carry parameters (UnknownEscrow(id),
///      ProofNotVerified(id)...) where this interface declares none; confirmVerification (cross-chain) is not
///      implemented in v3. Read DAOEscrow's ABI for the deployed contract.
///      States: LOCKED, VERIFIED, RELEASED, REFUNDED.
///      RELEASED and REFUNDED are terminal and mutually exclusive: a RELEASED escrow can never
///      become REFUNDED, and a REFUNDED escrow can never become RELEASED.
///      The signer is never the locking DAO itself (SignerIsPayer): the payer does not approve its own payment.
///      Only the locking DAO (msg.sender of lock) can designate the signer, extend the deadline
///      and be refunded. No other account, including the owner of the verifier or of the escrow, can.
interface IEscrowCore {
    /// @notice The requested escrow does not exist.
    error UnknownEscrow();
    /// @notice Zero beneficiary on lock.
    error ZeroBeneficiary();
    /// @notice Zero amount on lock.
    error ZeroAmount();
    /// @notice Zero proof signer on lock.
    error ZeroSigner();
    /// @notice The proof signer designated on lock (or as a replacement) is the locking DAO itself.
    error SignerIsPayer();
    /// @notice Deadline lower than or equal to block.timestamp.
    error DeadlineInPast();
    /// @notice The caller is not the locking DAO of this escrow.
    error NotEscrowDAO();
    /// @notice The caller is not the beneficiary of this escrow.
    error NotBeneficiary();
    /// @notice The caller is not the registered Callback Proxy.
    error NotCallbackProxy();
    /// @notice The RVM id passed by the proxy is not the authorized reactive contract.
    error UnauthorizedRvm();
    /// @notice The escrow is not in the LOCKED state.
    error NotLocked();
    /// @notice The escrow is not in the VERIFIED state.
    error NotVerified();
    /// @notice The deadline has not passed yet.
    error DeadlineNotReached();
    /// @notice The new deadline is not strictly later than the current deadline.
    error DeadlineNotExtended();
    /// @notice The escrow has already been refunded.
    error AlreadyRefunded();
    /// @notice The escrow has already been released.
    error AlreadyReleased();
    /// @notice The milestone proof is already verified: refund forbidden.
    error MilestoneAlreadyVerified();
    /// @notice No verified proof for this escrow.
    error ProofNotVerified();
    /// @notice The proofHash passed in differs from the verified proofHash.
    error ProofHashMismatch();
    /// @notice The fallback delay has not elapsed since verification.
    error FallbackDelayNotElapsed();
    /// @notice A dispute is open, or the dispute window is still running.
    error ReleaseBlockedByDispute();
    /// @notice Function reserved to single-milestone escrows.
    error NotSingleMilestone();
    /// @notice The token transfer failed.
    error TransferFailed();
    /// @notice lock with 0 < amount < minLockAmount (anti-spam, audit fix M7).
    error AmountBelowMinimum(uint256 amount, uint256 minimum);
    /// @notice Deadline later than block.timestamp + MAX_LOCK_DURATION (lock or extendDeadline, audit fix M7).
    error DeadlineTooFar(uint64 deadline, uint64 maxDeadline);

    /// @notice Longest time between now and a deadline accepted by lock / extendDeadline (365 days).
    function MAX_LOCK_DURATION() external view returns (uint64);

    /// @notice Lock of an escrow (frozen v1).
    /// @param escrowId escrow identifier
    /// @param dao locking DAO (msg.sender of lock)
    /// @param beneficiary beneficiary
    /// @param amount escrowed amount
    event FundsLocked(uint256 indexed escrowId, address indexed dao, address indexed beneficiary, uint256 amount);
    /// @notice Terms set by the DAO on lock (frozen v1).
    /// @param escrowId escrow identifier
    /// @param signer proof signer designated by the DAO
    /// @param deadline deadline set by the DAO
    event EscrowTermsSet(uint256 indexed escrowId, address indexed signer, uint64 deadline);
    /// @notice Release of the funds to the beneficiary (frozen v1).
    /// @param escrowId escrow identifier
    /// @param beneficiary beneficiary paid
    /// @param amount amount released
    /// @param proofHash hash of the verified proof
    event FundsReleased(uint256 indexed escrowId, address indexed beneficiary, uint256 amount, bytes32 proofHash);
    /// @notice Refund of the locking DAO.
    /// @param escrowId escrow identifier
    /// @param dao locking DAO refunded
    /// @param amount amount refunded
    event FundsRefunded(uint256 indexed escrowId, address indexed dao, uint256 amount);
    /// @notice Transition from LOCKED to VERIFIED.
    /// @param escrowId escrow identifier
    /// @param proofHash hash of the verified proof
    /// @param verifiedAt timestamp of the recording
    event EscrowVerified(uint256 indexed escrowId, bytes32 proofHash, uint64 verifiedAt);
    /// @notice Deadline extension by the locking DAO.
    /// @param escrowId escrow identifier
    /// @param oldDeadline previous deadline
    /// @param newDeadline new deadline, strictly later
    event DeadlineExtended(uint256 indexed escrowId, uint64 oldDeadline, uint64 newDeadline);
    /// @notice Fallback claim executed by the beneficiary.
    /// @param escrowId escrow identifier
    /// @param beneficiary beneficiary
    /// @param amount amount released
    /// @param proofHash hash of the verified proof
    event FallbackClaimed(uint256 indexed escrowId, address indexed beneficiary, uint256 amount, bytes32 proofHash);
    /// @notice Callback received on an escrow that is already terminal or ineligible: idempotent exit without revert.
    /// @param escrowId escrow identifier
    /// @param action selector of the skipped callback function
    /// @param state state of the escrow at the time of the call
    event CallbackSkipped(uint256 indexed escrowId, bytes4 indexed action, uint8 state);
    /// @notice Re-announcement of an open escrow to the reactive contract (v2), after a missed event.
    /// @param escrowId escrow identifier
    /// @param by party that requested it (DAO, beneficiary or signer)
    /// @param status state of the escrow (LOCKED or VERIFIED)
    /// @param deadline current deadline
    /// @param proofHash hash of the verified proof if VERIFIED, zero otherwise
    event EscrowResynced(uint256 indexed escrowId, address indexed by, uint8 status, uint64 deadline, bytes32 proofHash);

    /// @notice Locks tokens for a beneficiary (frozen v1).
    /// @dev Caller: the DAO (EOA or multisig), recorded as owner. Only the locking DAO
    ///      designates the signer of its own escrow, here and nowhere else.
    /// @param beneficiary beneficiary
    /// @param amount amount (transferFrom from the DAO)
    /// @param signer designated proof signer, different from the caller (SignerIsPayer)
    /// @param deadline deadline, strictly greater than block.timestamp
    /// @return escrowId assigned identifier
    ///      v3 (audit M4): payable, msg.value must equal callbackFee() (callback fee kept in the gas reserve).
    function lock(address beneficiary, uint256 amount, address signer, uint64 deadline) external payable returns (uint256 escrowId);

    /// @notice Manual refund after the deadline (frozen v1). Only the locking DAO can be refunded.
    /// @param escrowId escrow identifier
    function refund(uint256 escrowId) external;

    /// @notice Release callback (frozen v1). Reserved to the Callback Proxy with the authorized RVM id.
    /// @dev Idempotent: on a terminal escrow, emits CallbackSkipped without reverting.
    /// @param rvmId RVM identifier written by the proxy
    /// @param escrowId escrow identifier
    /// @param proofHash hash of the verified proof
    function releaseFunds(address rvmId, uint256 escrowId, bytes32 proofHash) external;

    /// @notice Payment of callback gas to the proxy (frozen v1, AbstractPayer).
    /// @param amount amount requested by the proxy
    function pay(uint256 amount) external;

    /// @notice Settles the gas debt towards the proxy (frozen v1, AbstractPayer).
    function coverDebt() external;

    /// @notice Automatic refund callback after the deadline (reactive CRON).
    /// @dev Reserved to the Callback Proxy with the authorized RVM id. Funds returned to the locking DAO.
    ///      Idempotent: on a terminal or verified escrow, emits CallbackSkipped without reverting.
    /// @param rvmId RVM identifier written by the proxy
    /// @param escrowId escrow identifier
    function refundExpired(address rvmId, uint256 escrowId) external;

    /// @notice Records LOCKED to VERIFIED by reading the local verifier. Caller: any account.
    /// @param escrowId escrow identifier
    function recordVerification(uint256 escrowId) external;

    /// @notice Cross-chain callback (v3): records LOCKED to VERIFIED on the funds chain.
    /// @param rvmId RVM identifier written by the proxy
    /// @param escrowId escrow identifier
    /// @param proofHash hash of the proof verified on the origin chain
    function confirmVerification(address rvmId, uint256 escrowId, bytes32 proofHash) external;

    /// @notice Fallback claim by the beneficiary only, if VERIFIED for at least fallbackDelay without a release.
    /// @param escrowId escrow identifier
    function claimFallback(uint256 escrowId) external;

    /// @notice Extends the deadline to a later time. Only the locking DAO can extend. v3 (control audit M10): at most once
    ///         per EXTEND_COOLDOWN and MAX_EXTENSIONS times per escrow (DAOEscrow.ExtendCooldown / ExtendLimit).
    /// @param escrowId escrow identifier
    /// @param newDeadline new deadline, strictly later than the current one
    function extendDeadline(uint256 escrowId, uint64 newDeadline) external;

    /// @notice Re-announces an open escrow (LOCKED or VERIFIED) to the reactive contract (v2), which re-registers it and
    ///         resets its attempts. Callers: the DAO, the beneficiary or the signer; at most once per
    ///         RESYNC_COOLDOWN per escrow, and at most MAX_RESYNCS times per escrow. No funds moved, no
    ///         transition.
    /// @param escrowId escrow identifier
    function resyncTerms(uint256 escrowId) external;

    /// @notice Minimum delay between two re-announcements of the same escrow (v2: 10 minutes).
    function RESYNC_COOLDOWN() external view returns (uint64);

    /// @notice Time of the last re-announcement of an escrow (0: never).
    function lastResyncAt(uint256) external view returns (uint64);

    /// @notice Maximum number of re-announcements of an escrow over its lifetime (resync review, F1/F2: 3).
    function MAX_RESYNCS() external view returns (uint8);

    /// @notice Number of re-announcements already made for an escrow.
    function resyncCount(uint256) external view returns (uint8);

    /// @notice Frozen v1 view of the escrow.
    /// @param escrowId escrow identifier
    /// @return dao locking DAO
    /// @return beneficiary beneficiary
    /// @return amount amount
    /// @return state state (uint8 of EscrowState)
    function getEscrow(uint256 escrowId) external view returns (address dao, address beneficiary, uint256 amount, uint8 state);

    /// @notice Frozen v1 view of the terms.
    /// @param escrowId escrow identifier
    /// @return signer designated signer
    /// @return deadline current deadline
    function getEscrowTerms(uint256 escrowId) external view returns (address signer, uint64 deadline);

    /// @notice Timeline of the escrow.
    /// @param escrowId escrow identifier
    /// @return lockedAt lock timestamp
    /// @return deadline current deadline
    /// @return verifiedAt VERIFIED timestamp, 0 otherwise
    /// @return closedAt timestamp of the terminal state, 0 otherwise
    function getEscrowTimeline(uint256 escrowId)
        external
        view
        returns (uint64 lockedAt, uint64 deadline, uint64 verifiedAt, uint64 closedAt);

    /// @notice Current state.
    /// @param escrowId escrow identifier
    /// @return state state (uint8 of EscrowState)
    function escrowState(uint256 escrowId) external view returns (uint8 state);

    /// @notice True if LOCKED and block.timestamp > deadline.
    /// @param escrowId escrow identifier
    /// @return expired result
    function isExpired(uint256 escrowId) external view returns (bool expired);

    /// @notice First time claimFallback is possible (0 if not VERIFIED).
    /// @param escrowId escrow identifier
    /// @return at timestamp
    function claimableAt(uint256 escrowId) external view returns (uint64 at);

    /// @notice Number of escrows created (frozen v1).
    /// @return count number of escrows
    function escrowCount() external view returns (uint256 count);

    /// @notice Address of the local proof verifier.
    /// @return verifierAddress address
    function verifier() external view returns (address verifierAddress);

    /// @notice Escrowed token (any ERC20: the module is generic).
    /// @return tokenAddress address
    function token() external view returns (address tokenAddress);

    /// @notice Authorized Callback Proxy.
    /// @return proxy address
    function callbackProxy() external view returns (address proxy);

    /// @notice Authorized RVM id (reactive contract).
    /// @return rvmId address
    function reactiveRvmId() external view returns (address rvmId);

    /// @notice Receipt of ETH for callback gas.
    receive() external payable;
}
