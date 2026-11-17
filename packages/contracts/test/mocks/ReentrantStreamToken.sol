// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Malicious test token: on the next outgoing transfer, calls back a target with a stored payload,
///         records whether the reentrant call succeeded and its revert data, then completes the transfer.
contract ReentrantStreamToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    address public target;
    bytes public payload;
    bool public armed;
    bool public attempted;
    bool public reentered;
    bytes public revertData;
    /// @notice Recipients whose incoming transfers revert (used to create a credit, then attempt a reentrant
    ///         withdrawCredit once unblocked).
    mapping(address => bool) public blocked;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function blockAddress(address account) external {
        blocked[account] = true;
    }

    function unblockAddress(address account) external {
        blocked[account] = false;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function arm(address target_, bytes calldata payload_) external {
        target = target_;
        payload = payload_;
        armed = true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(!blocked[to], "recipient blocked");
        if (armed) {
            armed = false;
            attempted = true;
            (bool ok, bytes memory ret) = target.call(payload);
            reentered = ok;
            revertData = ret;
        }
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "allowance");
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}
