// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title IEscrowAdmin
/// @notice Target operations ABI: callback configuration, delays, gas and history.
/// @dev No function of this interface can touch the signer, the deadline, the beneficiary
///      or the escrowed tokens of a third-party escrow. withdrawGas only moves gas ETH.
interface IEscrowAdmin {
    /// @notice The caller is not the operations owner.
    error NotOwner();
    /// @notice Zero address.
    error ZeroAddress();
    /// @notice No scheduled configuration.
    error NoPendingCallbackConfig();
    /// @notice Configuration delay not elapsed.
    error CallbackConfigDelayNotElapsed();
    /// @notice Insufficient ETH balance.
    error InsufficientGasBalance();
    /// @notice History index out of range.
    error HistoryIndexOutOfRange();

    /// @notice Gas (ETH) deposited on the escrow to pay for callbacks (v1, kept).
    /// @param from depositor
    /// @param amount amount
    event GasFunded(address indexed from, uint256 amount);
    /// @notice Gas ETH withdrawal.
    /// @param to recipient
    /// @param amount amount
    event GasWithdrawn(address indexed to, uint256 amount);
    /// @notice New callback configuration scheduled.
    /// @param proxy new proxy
    /// @param rvmId new RVM id
    /// @param eta earliest application time
    event CallbackConfigScheduled(address indexed proxy, address indexed rvmId, uint64 eta);
    /// @notice Configuration applied.
    /// @param proxy active proxy
    /// @param rvmId active RVM id
    event CallbackConfigApplied(address indexed proxy, address indexed rvmId);
    /// @notice Scheduled configuration cancelled.
    /// @param proxy cancelled proxy
    /// @param rvmId cancelled RVM id
    event CallbackConfigCancelled(address indexed proxy, address indexed rvmId);
    /// @notice Gas alert threshold changed.
    /// @param oldThreshold previous threshold
    /// @param newThreshold new threshold
    event GasAlertThresholdSet(uint256 oldThreshold, uint256 newThreshold);
    /// @notice Alert: ETH balance below the threshold after a gas payment.
    /// @param balance balance
    /// @param threshold threshold
    event GasBalanceLow(uint256 balance, uint256 threshold);
    /// @notice History entry added.
    /// @param escrowId identifier
    /// @param index rank of the entry
    /// @param action action code
    /// @param stateAfter state after the action
    /// @param actor account that initiated the action
    /// @param milestoneIndex milestone index
    event HistoryRecorded(
        uint256 indexed escrowId, uint256 indexed index, uint8 action, uint8 stateAfter, address actor, uint256 milestoneIndex
    );

    /// @notice Operations owner.
    /// @return account address
    function owner() external view returns (address account);

    /// @notice Withdraws gas ETH. Caller: owner. Escrowed tokens are never touched.
    /// @param to recipient
    /// @param amount amount
    function withdrawGas(address to, uint256 amount) external;

    /// @notice Fallback-claim delay changed by the owner.
    /// @param oldDelay previous delay
    /// @param newDelay new delay
    event FallbackDelaySet(uint64 oldDelay, uint64 newDelay);

    /// @notice Sets the fallback-claim delay. Caller: owner. Bounds: MIN_FALLBACK_DELAY..MAX_FALLBACK_DELAY.
    /// @param newDelay new delay in seconds
    function setFallbackDelay(uint64 newDelay) external;

    /// @notice Lock minimum changed by the owner (anti-spam, audit fix M7).
    /// @param oldMin previous minimum
    /// @param newMin new minimum
    event MinLockAmountSet(uint256 oldMin, uint256 newMin);

    /// @notice setMinLockAmount outside [MIN_LOCK_AMOUNT_FLOOR, MIN_LOCK_AMOUNT_CEILING].
    error MinLockAmountOutOfRange(uint256 newMin);

    /// @notice Sets the smallest amount lock() accepts. Caller: owner. Bounds: MIN_LOCK_AMOUNT_FLOOR..CEILING.
    /// @param newMin new minimum in token base units
    function setMinLockAmount(uint256 newMin) external;

    /// @notice Smallest amount lock() accepts (token base units).
    /// @return minimum current minimum
    function minLockAmount() external view returns (uint256 minimum);

    /// @notice Hard lower bound of minLockAmount (1,000 base units).
    /// @return floor bound
    function MIN_LOCK_AMOUNT_FLOOR() external view returns (uint256 floor);

    /// @notice Hard upper bound of minLockAmount (1,000,000 tokens of 6 decimals).
    /// @return ceiling bound
    function MIN_LOCK_AMOUNT_CEILING() external view returns (uint256 ceiling);

    /// @notice Alert threshold for the gas ETH balance (0 = no alert).
    /// @return threshold threshold in wei
    function gasAlertThreshold() external view returns (uint256 threshold);

    /// @notice Default fallback-claim delay (1 day).
    /// @return delay seconds
    function DEFAULT_FALLBACK_DELAY() external view returns (uint64 delay);

    /// @notice Minimum fallback-claim delay (1 minute).
    /// @return delay seconds
    function MIN_FALLBACK_DELAY() external view returns (uint64 delay);

    /// @notice Maximum fallback-claim delay (30 days).
    /// @return delay seconds
    function MAX_FALLBACK_DELAY() external view returns (uint64 delay);

    /// @notice Authorized Callback Proxy (provided by AbstractCallback from the Reactive library).
    /// @return proxy address
    function _SERVICE_PROVIDER() external view returns (address proxy);

    /// @notice Reactive contract authorized to request callbacks (provided by AbstractCallback).
    /// @return sender address
    function _CALLBACK_SENDER() external view returns (address sender);

    /// @notice Schedules a new proxy and a new RVM id, applicable after callbackConfigDelay.
    /// @param newCallbackProxy new proxy
    /// @param newRvmId new RVM id
    function scheduleCallbackConfig(address newCallbackProxy, address newRvmId) external;

    /// @notice Applies the scheduled configuration once the delay has elapsed. Caller: owner.
    function applyCallbackConfig() external;

    /// @notice Cancels the scheduled configuration. Caller: owner.
    function cancelCallbackConfig() external;

    /// @notice Scheduled configuration.
    /// @return proxy scheduled proxy
    /// @return rvm scheduled RVM id
    /// @return eta earliest application time
    function pendingCallbackConfig() external view returns (address proxy, address rvm, uint64 eta);

    /// @notice Delay between scheduling and applying a configuration (deployment parameter).
    /// @return delay seconds
    function callbackConfigDelay() external view returns (uint64 delay);

    /// @notice Fallback delay before claimFallback (deployment parameter).
    /// @return delay seconds
    function fallbackDelay() external view returns (uint64 delay);

    /// @notice Dispute window after VERIFIED (deployment parameter).
    /// @return window seconds
    function disputeWindow() external view returns (uint64 window);

    /// @notice Sets the gas alert threshold. Caller: owner.
    /// @param newThreshold new threshold in wei
    function setGasAlertThreshold(uint256 newThreshold) external;

    /// @notice Gas status on the callback side.
    /// @return balance ETH balance
    /// @return debt debt towards the proxy
    /// @return alertThreshold alert threshold
    function gasStatus() external view returns (uint256 balance, uint256 debt, uint256 alertThreshold);

    /// @notice Number of history entries.
    /// @param escrowId identifier
    /// @return length count
    function historyLength(uint256 escrowId) external view returns (uint256 length);

    /// @notice History entry.
    /// @param escrowId identifier
    /// @param index rank
    /// @return action action code
    /// @return stateAfter state after the action
    /// @return timestamp timestamp
    /// @return actor account
    /// @return milestoneIndex milestone index
    function historyEntry(uint256 escrowId, uint256 index)
        external
        view
        returns (uint8 action, uint8 stateAfter, uint64 timestamp, address actor, uint256 milestoneIndex);
}
