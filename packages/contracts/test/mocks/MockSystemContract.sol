// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice Fake Reactive system contract, placed at 0x8888888888888888888888888888888888888888 via vm.etch.
///         It records subscribe(...) and requestCallbackV_1_0(...) and exposes them to the tests.
///         The configuration types come from ISystemContract (official library), without redeclaration.
///         No constructor and no immutable: only the runtime code is copied by vm.etch.
contract MockSystemContract {
    struct RecordedSubscription {
        uint256 chainId;
        address contractAddress;
        uint256 topic0;
        uint256 topic1;
        uint256 topic2;
        uint256 topic3;
    }

    struct RecordedCallback {
        uint256 chainId;
        address recipient;
        uint256 gasLimit;
        bytes payload;
    }

    RecordedSubscription[] internal _subscriptions;
    RecordedCallback[] internal _callbacks;
    RecordedSubscription[] internal _unsubscriptions;
    /// @dev Tests: makes subscribe / unsubscribe fail (simulated network outage).
    bool public failSubscriptions;

    /// @dev Same selector as the library's subscribe(uint256,address,uint256,uint256,uint256,uint256).
    ///      Returns zero words: tolerant to an interface with no return value or with a static return.
    function subscribe(
        uint256 chain_id,
        address _contract,
        uint256 topic_0,
        uint256 topic_1,
        uint256 topic_2,
        uint256 topic_3
    ) external payable returns (bytes32, bytes32, bytes32, bytes32) {
        require(!failSubscriptions, "MockSystemContract: subscribe failed");
        _subscriptions.push(
            RecordedSubscription({
                chainId: chain_id,
                contractAddress: _contract,
                topic0: topic_0,
                topic1: topic_1,
                topic2: topic_2,
                topic3: topic_3
            })
        );
        return (bytes32(0), bytes32(0), bytes32(0), bytes32(0));
    }

    /// @dev Same selector as the library's unsubscribe(uint256,address,uint256,uint256,uint256,uint256).
    function unsubscribe(
        uint256 chain_id,
        address _contract,
        uint256 topic_0,
        uint256 topic_1,
        uint256 topic_2,
        uint256 topic_3
    ) external {
        require(!failSubscriptions, "MockSystemContract: unsubscribe failed");
        _unsubscriptions.push(
            RecordedSubscription({
                chainId: chain_id,
                contractAddress: _contract,
                topic0: topic_0,
                topic1: topic_1,
                topic2: topic_2,
                topic3: topic_3
            })
        );
    }

    function setFailSubscriptions(bool fail) external {
        failSubscriptions = fail;
    }

    function unsubscriptionCount() external view returns (uint256) {
        return _unsubscriptions.length;
    }

    /// @dev Number of subscriptions recorded for a given topic0 (e.g. the CRON).
    function subscriptionsTo(uint256 topic0) external view returns (uint256 n) {
        for (uint256 i = 0; i < _subscriptions.length; i++) if (_subscriptions[i].topic0 == topic0) n++;
    }

    function unsubscriptionsTo(uint256 topic0) external view returns (uint256 n) {
        for (uint256 i = 0; i < _unsubscriptions.length; i++) if (_unsubscriptions[i].topic0 == topic0) n++;
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 calldata config)
        external
        payable
        returns (bytes32, bytes32, bytes32, bytes32)
    {
        _callbacks.push(
            RecordedCallback({
                chainId: uint256(config.chainId),
                recipient: address(config.recipient),
                gasLimit: uint256(config.gasLimit),
                payload: config.payload
            })
        );
        return (bytes32(0), bytes32(0), bytes32(0), bytes32(0));
    }

    // ---------------------------------------------------------------- reading (tests)

    function subscriptionCount() external view returns (uint256) {
        return _subscriptions.length;
    }

    function lastSubscription()
        external
        view
        returns (
            uint256 chainId,
            address contractAddress,
            uint256 topic0,
            uint256 topic1,
            uint256 topic2,
            uint256 topic3
        )
    {
        require(_subscriptions.length > 0, "MockSystemContract: no subscription");
        RecordedSubscription storage s = _subscriptions[_subscriptions.length - 1];
        return (s.chainId, s.contractAddress, s.topic0, s.topic1, s.topic2, s.topic3);
    }

    function callbackCount() external view returns (uint256) {
        return _callbacks.length;
    }

    function callbackAt(uint256 index)
        external
        view
        returns (uint256 chainId, address recipient, uint256 gasLimit, bytes memory payload)
    {
        require(index < _callbacks.length, "MockSystemContract: no callback");
        RecordedCallback storage c = _callbacks[index];
        return (c.chainId, c.recipient, c.gasLimit, c.payload);
    }

    // ---------------------------------------------------------------- neutral calls

    receive() external payable {}

    /// @dev Any other library call (deposit, debt, etc.) succeeds and returns zero words.
    ///      No state write: compatible with a staticcall.
    fallback(bytes calldata) external payable returns (bytes memory) {
        return new bytes(128);
    }
}
