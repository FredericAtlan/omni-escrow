// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IERC20Minimal} from "../../src/interfaces/IERC20Minimal.sol";

/// @notice Test token with configurable transfer fees (strictly local use).
/// @dev Two fee modes, applied to transfer and transferFrom:
///      - recipient (default): the recipient receives amount - fee;
///      - sender (senderPaysFee): the sender is debited amount + fee, the recipient receives amount.
///      Fees are burned. feeBps can be changed at any time (like a token whose issuer enables fees).
contract MockFeeToken is IERC20Minimal {
    uint256 public constant BPS = 10_000;

    uint256 public totalSupply;
    uint256 public feeBps;
    bool public senderPaysFee;
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);

    constructor(uint256 feeBps_) {
        setFee(feeBps_, false);
    }

    function setFee(uint256 feeBps_, bool senderPays) public {
        require(feeBps_ <= BPS, "MockFeeToken: fee");
        feeBps = feeBps_;
        senderPaysFee = senderPays;
    }

    function mint(address to, uint256 amount) external {
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external override returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external override returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "MockFeeToken: allowance");
            allowance[from][msg.sender] = allowed - amount;
        }
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        uint256 fee = amount * feeBps / BPS;
        uint256 debit = senderPaysFee ? amount + fee : amount;
        uint256 credit = senderPaysFee ? amount : amount - fee;
        require(balanceOf[from] >= debit, "MockFeeToken: balance");
        balanceOf[from] -= debit;
        balanceOf[to] += credit;
        totalSupply -= fee;
        emit Transfer(from, to, credit);
    }
}
