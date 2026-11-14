// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Fake Reactive Callback Proxy for local tests (LOCAL_SIM): configurable debt,
///         ETH reception, pay(uint256) and releaseFunds calls on behalf of the network.
contract MockCallbackProxy {
    mapping(address => uint256) private _debts;

    /// @notice Debt reported for a callback contract (read by the library's _coverDebt).
    function debt(address callbackContract) external view returns (uint256) {
        return _debts[callbackContract];
    }

    function setDebt(address callbackContract, uint256 amount) external {
        _debts[callbackContract] = amount;
    }

    /// @notice Receives ETH (pay, coverDebt) and reduces the sender's debt.
    receive() external payable {
        uint256 d = _debts[msg.sender];
        _debts[msg.sender] = msg.value >= d ? 0 : d - msg.value;
    }

    /// @notice Asks the callback contract to pay `amount` wei to the proxy.
    function callPay(address target, uint256 amount) external {
        (bool ok, bytes memory ret) = target.call(abi.encodeWithSignature("pay(uint256)", amount));
        _bubble(ok, ret);
    }

    /// @notice Delivers a releaseFunds callback with the given rvmId (role of the Reactive network).
    function callRelease(address target, address rvmId, uint256 escrowId, bytes32 proofHash) external {
        (bool ok, bytes memory ret) = target.call(
            abi.encodeWithSignature("releaseFunds(address,uint256,bytes32)", rvmId, escrowId, proofHash)
        );
        _bubble(ok, ret);
    }

    /// @notice Delivers an arbitrary callback payload.
    function deliver(address target, bytes calldata payload) external {
        (bool ok, bytes memory ret) = target.call(payload);
        _bubble(ok, ret);
    }

    function _bubble(bool ok, bytes memory ret) private pure {
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}
