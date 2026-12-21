// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20MigrateBalance2 {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice What an escrow asks the router that deploys it: where its money goes.
interface IMigrateEscrowPayee {
    function escrowPayee() external view returns (address);
}

/**
 * @notice One move's drop-off point (GloamVaultMigrate2). As MigrateEscrow, and
 *         as SwapEscrow2 for swaps: the old vault pays the note here (its unshield
 *         proof names this address as `to`), and the router deploys it with CREATE2,
 *         in the same transaction or later. The constructor hands its whole balance
 *         of the note's asset to whoever the router names: the router itself for a
 *         move, the exit's recipient for an exit, so an exit never passes through
 *         the router. It leaves one byte of code that refuses every call, so the
 *         router can see it was opened before trying again, and native coin sent to
 *         it later bounces.
 * @dev Its own file, with its own interfaces, so its creation code (and every
 *      escrow address the app works out from it) does not change when
 *      GloamVaultMigrate2.sol is edited. The recipient is asked for, not passed in,
 *      so it isn't part of the address.
 */
contract MigrateEscrow2 {
    /// @param token The note's asset; address(0) for the native coin.
    constructor(address token) {
        address payee = IMigrateEscrowPayee(msg.sender).escrowPayee();
        if (token == address(0)) {
            uint256 amount = address(this).balance;
            if (amount != 0) {
                (bool ok,) = payee.call{value: amount}("");
                require(ok, "escrow transfer");
            }
        } else {
            uint256 amount = IERC20MigrateBalance2(token).balanceOf(address(this));
            if (amount != 0) {
                (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0xa9059cbb, payee, amount));
                require(ok && (ret.length == 0 || abi.decode(ret, (bool))), "escrow transfer");
            }
        }
        assembly {
            // 0xFE: INVALID. Any call to the opened escrow reverts.
            mstore8(0, 0xfe)
            return(0, 1)
        }
    }
}
