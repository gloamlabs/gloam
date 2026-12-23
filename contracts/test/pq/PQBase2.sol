// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {GloamVaultMigrate2} from "../../src/pq/GloamVaultMigrate2.sol";
import {PQBase} from "./PQBase.sol";

/**
 * PQBase with the next move router, GloamVaultMigrate2, between the same old vault
 * and post-quantum vault, and a move's one-time exit key.
 */
abstract contract PQBase2 is PQBase {
    uint256 constant EXIT_PK = 0xE817;
    address exitKey;
    GloamVaultMigrate2 router2;

    function setUp() public virtual override {
        super.setUp();
        exitKey = vm.addr(EXIT_PK);
        router2 = new GloamVaultMigrate2(address(oldVault), address(nv.pool), TREASURY);
    }

    struct Move2 {
        GloamVaultMigrate2.Spend s;
        GloamVaultMigrate2.Deposit d;
        GloamVaultMigrate2.EscrowKey k;
        address escrow;
    }

    /// The calls the owner of `nullifier`'s note makes to move it into a new note `label`.
    function _move2(bytes32 nullifier, address asset, uint256 amountIn, string memory label)
        internal
        view
        returns (Move2 memory m)
    {
        return _moveTo2(nullifier, asset, amountIn, _f(label), router2.arrivalFor(amountIn));
    }

    function _moveTo2(bytes32 nullifier, address asset, uint256 amountIn, bytes32 commitment, uint256 amountOut)
        internal
        view
        returns (Move2 memory m)
    {
        m.k = GloamVaultMigrate2.EscrowKey(nullifier, asset, amountIn, commitment, amountOut, exitKey);
        m.escrow = router2.escrowFor(nullifier, asset, amountIn, commitment, amountOut, exitKey);
        m.s = _spendOn2(oldVault, nullifier, asset, amountIn, m.escrow);
        m.d = _depositOf2(commitment, asset, amountOut);
    }

    function _spendOn2(ShieldPoolPayments v, bytes32 nul, address asset, uint256 amount, address to)
        internal
        view
        returns (GloamVaultMigrate2.Spend memory sp)
    {
        bytes32 root = v.currentRoot();
        sp.proof = oldUnshieldV.proofFor(
            _in5(uint256(root), uint256(nul), uint256(uint160(asset)), amount, uint256(uint160(to)))
        );
        sp.root = root;
        sp.nullifier = nul;
        sp.asset = asset;
        sp.amount = amount;
    }

    function _depositOf2(bytes32 c, address asset, uint256 amount)
        internal
        view
        returns (GloamVaultMigrate2.Deposit memory dp)
    {
        dp.proof = pqShieldV.proofFor(_in(uint256(c), amount, uint256(uint160(asset))));
        dp.commitment = c;
        dp.amount = amount;
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    /// What the move's exit key signs to send its escrow to `recipient`.
    function _exitSig(Move2 memory m, address recipient) internal view returns (bytes memory) {
        return _sign(EXIT_PK, router2.exitDigest(m.escrow, recipient));
    }
}
