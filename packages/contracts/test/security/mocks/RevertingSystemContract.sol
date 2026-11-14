// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

/// @title RevertingSystemContract — fake Reactive system contract that is down, TEST ONLY
/// @notice Placed via vm.etch at the system contract address used by the library (like MockSystemContract).
///         Once armed (`setArmed(true)`), subscribe and unsubscribe revert for the configured topic0
///         (`setFailingTopic`, in practice the CRON topic); other subscriptions succeed, which lets the
///         relay constructor subscribe to the escrow events. Successful calls are counted per topic0.
/// @dev No constructor and no immutable: only the runtime code is copied by vm.etch. The types come from
///      ISystemContract (official library), without redeclaration.
contract RevertingSystemContract {
    bool public armed;
    uint256 public failingTopic;
    mapping(uint256 => uint256) public subscriptionsTo;
    mapping(uint256 => uint256) public unsubscriptionsTo;
    uint256 public callbackCount;

    function setArmed(bool a) external {
        armed = a;
    }

    function setFailingTopic(uint256 topic0) external {
        failingTopic = topic0;
    }

    function subscribe(uint256, address, uint256 topic_0, uint256, uint256, uint256)
        external
        payable
        returns (bytes32, bytes32, bytes32, bytes32)
    {
        require(!(armed && topic_0 == failingTopic), "RevertingSystemContract: subscribe failed");
        subscriptionsTo[topic_0]++;
        return (bytes32(0), bytes32(0), bytes32(0), bytes32(0));
    }

    function unsubscribe(uint256, address, uint256 topic_0, uint256, uint256, uint256) external {
        require(!(armed && topic_0 == failingTopic), "RevertingSystemContract: unsubscribe failed");
        unsubscriptionsTo[topic_0]++;
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 calldata)
        external
        payable
        returns (bytes32, bytes32, bytes32, bytes32)
    {
        callbackCount++;
        return (bytes32(0), bytes32(0), bytes32(0), bytes32(0));
    }

    receive() external payable {}

    /// @dev Any other library call succeeds and returns zero words (no write: staticcall compatible).
    fallback(bytes calldata) external payable returns (bytes memory) {
        return new bytes(128);
    }
}
