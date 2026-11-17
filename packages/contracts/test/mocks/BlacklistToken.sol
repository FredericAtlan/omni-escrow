// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Test ERC-20 (6 decimals) with a blacklist, like the freeze list of a regulated stablecoin.
///         A transfer TO a blocked address fails: it reverts by default, or returns false when `returnFalse` is set
///         (both failure shapes of real tokens). Open mint: strictly local use.
contract BlacklistToken {
    uint8 public constant decimals = 6;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public blocked;
    bool public returnFalse;

    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    /// @notice Puts `account` on the blacklist: transfers to it fail.
    function blockAddress(address account) external {
        blocked[account] = true;
    }

    /// @notice Removes `account` from the blacklist.
    function unblockAddress(address account) external {
        blocked[account] = false;
    }

    /// @notice true: a transfer to a blocked address returns false instead of reverting.
    function setReturnFalse(bool on) external {
        returnFalse = on;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (blocked[to]) {
            if (returnFalse) return false;
            revert("BlacklistToken: recipient blocked");
        }
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (blocked[to]) {
            if (returnFalse) return false;
            revert("BlacklistToken: recipient blocked");
        }
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "BlacklistToken: allowance");
            allowance[from][msg.sender] = allowed - amount;
        }
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        require(balanceOf[from] >= amount, "BlacklistToken: balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
