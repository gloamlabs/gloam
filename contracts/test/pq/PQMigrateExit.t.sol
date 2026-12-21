// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ShieldPoolCore} from "../../src/ShieldPoolCore.sol";
import {GloamVaultMigrate2} from "../../src/pq/GloamVaultMigrate2.sol";
import {PQBase2} from "./PQBase2.sol";

/// A USDC-style token whose issuer can block an address as sender or recipient.
contract BlocklistToken2 {
    uint8 public decimals = 6;
    address public issuer = msg.sender;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public blocked;
    /// A payment to one of these lands somewhere else (Tempo: a receive policy holds it).
    mapping(address => bool) public held;

    function block_(address who, bool on) external {
        require(msg.sender == issuer, "issuer");
        blocked[who] = on;
    }

    function hold(address who, bool on) external {
        held[who] = on;
    }

    function mint(address to, uint256 v) external {
        balanceOf[to] += v;
    }

    function approve(address s, uint256 v) external returns (bool) {
        allowance[msg.sender][s] = v;
        return true;
    }

    /// On Tempo (the address registry has code), a payment to a virtual address lands at its master.
    function _resolve(address to) internal view returns (address) {
        address reg = 0xfDC0000000000000000000000000000000000000;
        if (reg.code.length == 0) return to;
        return MockAddressRegistry(reg).resolveRecipient(to);
    }

    function transfer(address to, uint256 v) external returns (bool) {
        to = _resolve(to);
        require(!blocked[msg.sender] && !blocked[to], "blocked");
        balanceOf[msg.sender] -= v;
        balanceOf[held[to] ? address(0xdead) : to] += v;
        return true;
    }

    function transferFrom(address f, address to, uint256 v) external returns (bool) {
        require(!blocked[f] && !blocked[to] && !blocked[msg.sender], "blocked");
        allowance[f][msg.sender] -= v;
        balanceOf[f] -= v;
        balanceOf[held[to] ? address(0xdead) : to] += v;
        return true;
    }
}

/// Tempo's address registry (TIP-1022), as far as an exit asks it.
contract MockAddressRegistry {
    mapping(address => address) public masterOf;

    function setMaster(address virt, address master) external {
        masterOf[virt] = master;
    }

    function resolveRecipient(address to) external view returns (address) {
        address m = masterOf[to];
        return m == address(0) ? to : m;
    }
}

/// Tempo's TIP-403 registry, as far as an exit asks it.
contract MockPolicyRegistry {
    mapping(address => bool) public refuses;

    function setRefuses(address who, bool on) external {
        refuses[who] = on;
    }

    function validateReceivePolicy(address, address, address to) external view returns (bool, uint8) {
        return (!refuses[to], 0);
    }
}

/// A recipient that calls the router again while it is paid.
contract ReenterOnPay {
    GloamVaultMigrate2 public router;
    GloamVaultMigrate2.EscrowKey public k;
    bytes public sig;

    function arm(GloamVaultMigrate2 r, GloamVaultMigrate2.EscrowKey memory k_, bytes memory sig_) external {
        router = r;
        k = k_;
        sig = sig_;
    }

    receive() external payable {
        router.exit(k, address(this), sig);
    }
}

/**
 * GloamVaultMigrate2.exit: the way out of a move whose unshield landed alone and
 * whose deposit can't follow. The first cases are the Sage report's (13 Dec 2026,
 * A1) against GloamVaultMigrate, where each left the money at the escrow with no
 * call able to move it; here each ends at the owner's recipient through exit().
 */
contract PQMigrateExitTest is PQBase2 {
    uint256 constant AMOUNT = 1_000e18;
    address owner2 = makeAddr("owner's fresh address");

    /// A note, its move, and the unshield sent alone to the escrow by someone else.
    function _sentAlone() internal returns (Move2 memory m) {
        _oldNote(address(usd), AMOUNT, "n");
        m = _move2(_f("nul"), address(usd), AMOUNT, "victim");
        vm.prank(attacker);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, address(usd), m.escrow, AMOUNT);
        assertTrue(oldVault.isSpent(m.s.nullifier), "old note spent");
        assertEq(usd.balanceOf(m.escrow), m.d.amount, "the note's money waits at the escrow");
        assertEq(m.escrow.code.length, 0, "escrow not opened");
    }

    /// The exit, sent by anyone, pays the signed recipient everything at the escrow, and the move is over.
    function _exitsTo(Move2 memory m, address recipient) internal {
        uint256 waiting = usd.balanceOf(m.escrow);
        uint256 had = usd.balanceOf(recipient);
        bytes memory sig = _exitSig(m, recipient);
        vm.expectEmit(address(router2));
        emit GloamVaultMigrate2.MigrateExit(m.k.nullifier, address(usd), recipient, waiting);
        vm.prank(attacker); // anyone may send it
        assertEq(router2.exit(m.k, recipient, sig), waiting);
        assertEq(usd.balanceOf(recipient), had + waiting, "the recipient has it all");
        assertEq(usd.balanceOf(m.escrow), 0);
        assertEq(usd.balanceOf(address(router2)), 0, "never through the router");
        assertEq(m.escrow.code.length, 1, "the escrow is opened");
        assertEq(router2.escrowPayee(), address(router2), "the payee slot is cleared");
        vm.expectRevert(GloamVaultMigrate2.EscrowUsed.selector);
        router2.migrate(m.s, m.d, exitKey);
    }

    // ───────────────────────────────────────────── the Sage A1 cases, now with a way out

    /// (a) The guard lowers the asset's limit to zero after the unshield landed alone.
    function test_limit_lowered_to_zero_exits_to_the_owner() public {
        Move2 memory m = _sentAlone();
        vm.prank(address(harness));
        nv.guard.lowerDepositLimit(address(usd), 0, 0);
        vm.expectRevert(ShieldPoolCore.OverDepositLimit.selector);
        router2.migrate(m.s, m.d, exitKey);
        _exitsTo(m, owner2);
    }

    /// (a) The limit filled up instead.
    function test_limit_full_exits_to_the_owner() public {
        Move2 memory m = _sentAlone();
        vm.prank(address(harness));
        nv.guard.lowerDepositLimit(address(usd), 50_000e18, uint128(m.d.amount - 1));
        vm.expectRevert(ShieldPoolCore.OverDepositLimit.selector);
        router2.migrate(m.s, m.d, exitKey);
        _exitsTo(m, owner2);
    }

    /// (b) A stranger plays the public shield proof first: the commitment is taken for good.
    ///     The stranger's deposit is the owner's note, and the escrow still pays the owner.
    function test_commitment_taken_exits_to_the_owner() public {
        Move2 memory m = _sentAlone();
        usd.mint(attacker, m.d.amount);
        vm.startPrank(attacker);
        usd.approve(address(nv.pool), m.d.amount);
        nv.pool.shieldBound(address(usd), m.d.amount, m.d.commitment, m.d.proof);
        vm.stopPrank();
        vm.expectRevert(ShieldPoolCore.DuplicateCommitment.selector);
        router2.migrate(m.s, m.d, exitKey);
        _exitsTo(m, owner2);
        assertTrue(nv.pool.commitmentSeen(m.d.commitment));
    }

    /// (c) The issuer blocks the router: the escrow pays the recipient itself, so the exit still lands.
    function test_issuer_blocks_the_router_still_exits() public {
        (BlocklistToken2 t, Move2 memory m, uint256 waiting) = _blocklistSentAlone();
        t.block_(address(router2), true);
        vm.expectRevert(GloamVaultMigrate2.EscrowNotOpened.selector);
        router2.migrate(m.s, m.d, exitKey);

        router2.exit(m.k, owner2, _exitSig(m, owner2));
        assertEq(t.balanceOf(owner2), waiting);
        assertEq(t.balanceOf(m.escrow), 0);
    }

    /// A recipient the issuer blocks reverts the exit whole; the money stays for an exit elsewhere.
    function test_issuer_blocks_the_recipient_then_another_recipient() public {
        (BlocklistToken2 t, Move2 memory m, uint256 waiting) = _blocklistSentAlone();
        t.block_(owner2, true);
        bytes memory sig = _exitSig(m, owner2);
        vm.expectRevert(GloamVaultMigrate2.EscrowNotOpened.selector);
        router2.exit(m.k, owner2, sig);
        assertEq(t.balanceOf(m.escrow), waiting, "still waiting");

        address other = makeAddr("another of the owner's addresses");
        router2.exit(m.k, other, _exitSig(m, other));
        assertEq(t.balanceOf(other), waiting);
    }

    /// A native note exits the same way.
    function test_native_note_exits() public {
        uint256 amount = 3 ether;
        _oldNote(NATIVE, amount, "eth");
        Move2 memory m = _move2(_f("nul-eth"), NATIVE, amount, "new-eth");
        vm.prank(attacker);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, NATIVE, m.escrow, amount);
        vm.prank(address(harness));
        nv.guard.lowerDepositLimit(NATIVE, 0, 0);

        uint256 had = owner2.balance;
        assertEq(router2.exit(m.k, owner2, _exitSig(m, owner2)), m.d.amount);
        assertEq(owner2.balance, had + m.d.amount);
        assertEq(m.escrow.balance, 0);
        assertEq(address(router2).balance, 0);
    }

    /// Still true from v1: a block in place when the move runs reverts it whole, nothing to exit.
    function test_control_blocked_before_the_unshield_reverts_whole() public {
        _oldNote(address(usd), AMOUNT, "n");
        Move2 memory m = _move2(_f("nul"), address(usd), AMOUNT, "victim");
        vm.prank(address(harness));
        nv.guard.lowerDepositLimit(address(usd), 0, 0);
        vm.expectRevert(ShieldPoolCore.OverDepositLimit.selector);
        router2.migrate(m.s, m.d, exitKey);
        assertFalse(oldVault.isSpent(m.s.nullifier), "nothing left the old vault");
        bytes memory sig = _exitSig(m, owner2);
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, owner2, sig);
    }

    // ───────────────────────────────────────────── refusals

    function test_exit_refuses_a_signature_from_another_key() public {
        Move2 memory m = _sentAlone();
        bytes memory theirs = _sign(0xBAD, router2.exitDigest(m.escrow, attacker));
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, attacker, theirs);
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, owner2, "");
        bytes memory longer = abi.encodePacked(_exitSig(m, owner2), bytes1(0));
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, owner2, longer);
        bytes memory garbage = new bytes(65);
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, owner2, garbage);
        _exitsTo(m, owner2);
    }

    /// A signature for one escrow, router or chain means nothing for another.
    function test_exit_refuses_a_signature_for_another_escrow_router_or_chain() public {
        Move2 memory m = _sentAlone();
        bytes memory wrongEscrowSig = _sign(EXIT_PK, router2.exitDigest(address(0xE5C), owner2));
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, owner2, wrongEscrowSig);

        GloamVaultMigrate2 twin = new GloamVaultMigrate2(address(oldVault), address(nv.pool), TREASURY);
        bytes memory twinSig = _sign(EXIT_PK, twin.exitDigest(m.escrow, owner2));
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, owner2, twinSig);

        uint256 here = block.chainid;
        vm.chainId(here + 1);
        bytes32 elsewhere = keccak256(
            abi.encode(keccak256("gloam.vault-migrate.exit.v1"), here + 1, address(router2), m.escrow, owner2)
        );
        vm.chainId(here);
        bytes memory otherChainSig = _sign(EXIT_PK, elsewhere);
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, owner2, otherChainSig);

        // the digest is the one documented, which the SDK works out off chain
        assertEq(
            router2.exitDigest(m.escrow, owner2),
            keccak256(abi.encode(keccak256("gloam.vault-migrate.exit.v1"), here, address(router2), m.escrow, owner2))
        );
        _exitsTo(m, owner2);
    }

    /// The escrow key must be the move's: another field or another exit key is another, empty escrow.
    function test_exit_refuses_the_wrong_escrow_key() public {
        Move2 memory m = _sentAlone();
        GloamVaultMigrate2.EscrowKey memory k = _copy(m.k);

        k.exitKey = vm.addr(0xBAD);
        address theirs = router2.escrowFor(k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut, k.exitKey);
        assertTrue(theirs != m.escrow);
        bytes memory theirSig = _sign(0xBAD, router2.exitDigest(theirs, attacker));
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(k, attacker, theirSig);

        k = _copy(m.k);
        k.amountOut = m.k.amountOut - 1;
        address other = router2.escrowFor(k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut, k.exitKey);
        bytes memory otherSig = _sign(EXIT_PK, router2.exitDigest(other, owner2));
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(k, owner2, otherSig);
        // and the real escrow's signature doesn't fit a key that derives another escrow
        bytes memory realSig = _exitSig(m, owner2);
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(k, owner2, realSig);

        assertEq(usd.balanceOf(m.escrow), m.d.amount, "untouched");
        _exitsTo(m, owner2);
    }

    /// Before the old note is spent there is nothing to take, even if someone sent the escrow money.
    function test_exit_refuses_before_the_note_is_spent() public {
        _oldNote(address(usd), AMOUNT, "n");
        Move2 memory m = _move2(_f("nul"), address(usd), AMOUNT, "victim");
        usd.mint(m.escrow, 5);
        bytes memory sig = _exitSig(m, owner2);
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, owner2, sig);
        // the move still runs, and the dust goes to the treasury as before
        assertEq(router2.migrate(m.s, m.d, exitKey), 5);
    }

    /// After the move landed, the escrow is opened: no exit.
    function test_exit_refuses_after_the_move() public {
        _oldNote(address(usd), AMOUNT, "n");
        Move2 memory m = _move2(_f("nul"), address(usd), AMOUNT, "victim");
        router2.migrate(m.s, m.d, exitKey);
        bytes memory sig = _exitSig(m, owner2);
        vm.expectRevert(GloamVaultMigrate2.EscrowUsed.selector);
        router2.exit(m.k, owner2, sig);
    }

    /// The old note spent some other way leaves the escrow empty: nothing to exit.
    function test_exit_refuses_an_empty_escrow() public {
        _oldNote(address(usd), AMOUNT, "n");
        Move2 memory m = _move2(_f("nul"), address(usd), AMOUNT, "victim");
        GloamVaultMigrate2.Spend memory elsewhere = _spendOn2(oldVault, m.s.nullifier, address(usd), AMOUNT, user);
        oldVault.unshield(elsewhere.proof, elsewhere.root, elsewhere.nullifier, address(usd), user, AMOUNT);
        bytes memory sig = _exitSig(m, owner2);
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, owner2, sig);
    }

    /// Every recipient where the money would stop for good, or where anyone could take it.
    function test_exit_refuses_bad_recipients() public {
        Move2 memory m = _sentAlone();
        address[7] memory bad = [
            address(0),
            m.escrow,
            address(router2),
            address(oldVault),
            address(nv.pool),
            address(usd),
            router2.PROOF_STAGE()
        ];
        assertEq(router2.PROOF_STAGE(), 0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2);
        for (uint256 i = 0; i < bad.length; i++) {
            bytes memory sig = _exitSig(m, bad[i]);
            vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
            router2.exit(m.k, bad[i], sig);
        }
        _exitsTo(m, owner2);
    }

    function test_exit_twice_pays_once() public {
        Move2 memory m = _sentAlone();
        _exitsTo(m, owner2);
        bytes memory sig = _exitSig(m, owner2);
        vm.expectRevert(GloamVaultMigrate2.EscrowUsed.selector);
        router2.exit(m.k, owner2, sig);
        address other = makeAddr("other");
        bytes memory sig2 = _exitSig(m, other);
        vm.expectRevert(GloamVaultMigrate2.EscrowUsed.selector);
        router2.exit(m.k, other, sig2);
    }

    /// Someone who sees the exit pending copies it: with another recipient the signature fails;
    /// sent as it is, it pays the owner's recipient, and the owner's own call then reverts.
    function test_front_running_an_exit_cannot_redirect_it() public {
        Move2 memory m = _sentAlone();
        bytes memory sig = _exitSig(m, owner2);

        vm.startPrank(attacker);
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, attacker, sig);
        GloamVaultMigrate2.EscrowKey memory k = _copy(m.k);
        k.exitKey = attacker;
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(k, attacker, sig);
        router2.exit(m.k, owner2, sig);
        vm.stopPrank();

        assertEq(usd.balanceOf(owner2), m.d.amount, "the owner's recipient is paid");
        assertEq(usd.balanceOf(attacker), 0);
        vm.expectRevert(GloamVaultMigrate2.EscrowUsed.selector);
        router2.exit(m.k, owner2, sig);
    }

    /// Someone who sees the exit pending can't race a move in front of it either: the
    /// move's deposit is what is blocked, and if it unblocks first the move lands and that's the owner's note.
    function test_a_move_racing_an_exit_ends_in_the_owners_note() public {
        Move2 memory m = _sentAlone();
        bytes memory sig = _exitSig(m, owner2);
        vm.prank(attacker);
        router2.migrate(m.s, m.d, exitKey);
        assertTrue(nv.pool.commitmentSeen(m.d.commitment), "the owner's note");
        vm.expectRevert(GloamVaultMigrate2.EscrowUsed.selector);
        router2.exit(m.k, owner2, sig);
    }

    /// A recipient that calls back in while it is paid reverts the exit whole.
    function test_exit_cannot_reenter() public {
        uint256 amount = 1 ether;
        _oldNote(NATIVE, amount, "eth");
        Move2 memory m = _move2(_f("nul-eth"), NATIVE, amount, "new-eth");
        vm.prank(attacker);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, NATIVE, m.escrow, amount);
        ReenterOnPay r = new ReenterOnPay();
        bytes memory sig = _exitSig(m, address(r));
        r.arm(router2, m.k, sig);
        vm.expectRevert(GloamVaultMigrate2.EscrowNotOpened.selector);
        router2.exit(m.k, address(r), sig);
        assertEq(m.escrow.balance, m.d.amount, "still waiting");
    }

    function test_escrow_payee_is_the_router_outside_an_exit() public view {
        assertEq(router2.escrowPayee(), address(router2));
    }

    // ───────────────────────────────────────────── Tempo: virtual addresses and receive policies

    function _tempo() internal returns (MockAddressRegistry a, MockPolicyRegistry p) {
        vm.etch(router2.ADDRESS_REGISTRY(), address(new MockAddressRegistry()).code);
        vm.etch(router2.TIP403_REGISTRY(), address(new MockPolicyRegistry()).code);
        a = MockAddressRegistry(router2.ADDRESS_REGISTRY());
        p = MockPolicyRegistry(router2.TIP403_REGISTRY());
    }

    /// A virtual address that forwards to somewhere the money would stop is refused as that place.
    function test_tempo_virtual_recipient_is_checked_as_its_master() public {
        (BlocklistToken2 t, Move2 memory m, uint256 waiting) = _blocklistSentAlone();
        (MockAddressRegistry a,) = _tempo();
        address virt = address(uint160(uint256(keccak256("a virtual address"))));
        a.setMaster(virt, address(nv.pool));
        bytes memory sig = _exitSig(m, virt);
        vm.expectRevert(GloamVaultMigrate2.BadExit.selector);
        router2.exit(m.k, virt, sig);

        // forwarding to the owner's wallet is fine, and the arrival is checked there
        a.setMaster(virt, owner2);
        router2.exit(m.k, virt, sig);
        assertEq(t.balanceOf(owner2), waiting);
    }

    function test_tempo_receive_policy_refusal_reverts() public {
        (BlocklistToken2 t, Move2 memory m, uint256 waiting) = _blocklistSentAlone();
        (, MockPolicyRegistry p) = _tempo();
        p.setRefuses(owner2, true);
        bytes memory sig = _exitSig(m, owner2);
        vm.expectRevert(GloamVaultMigrate2.ReceiveBlocked.selector);
        router2.exit(m.k, owner2, sig);
        p.setRefuses(owner2, false);
        router2.exit(m.k, owner2, sig);
        assertEq(t.balanceOf(owner2), waiting);
    }

    /// A payment held for the recipient elsewhere (no revert) reverts the exit, so the escrow keeps it.
    function test_tempo_payment_held_elsewhere_reverts() public {
        (BlocklistToken2 t, Move2 memory m, uint256 waiting) = _blocklistSentAlone();
        _tempo();
        t.hold(owner2, true);
        bytes memory sig = _exitSig(m, owner2);
        vm.expectRevert(GloamVaultMigrate2.ReceiveBlocked.selector);
        router2.exit(m.k, owner2, sig);
        assertEq(t.balanceOf(m.escrow), waiting);
        t.hold(owner2, false);
        router2.exit(m.k, owner2, sig);
        assertEq(t.balanceOf(owner2), waiting);
    }

    /// Off Tempo, no registry answers and no arrival check runs: a held payment is the token's business.
    function test_off_tempo_no_arrival_check() public {
        (BlocklistToken2 t, Move2 memory m, uint256 waiting) = _blocklistSentAlone();
        t.hold(owner2, true);
        router2.exit(m.k, owner2, _exitSig(m, owner2));
        assertEq(t.balanceOf(address(0xdead)), waiting);
    }

    // ───────────────────────────────────────────── helpers

    function _copy(GloamVaultMigrate2.EscrowKey memory k) internal pure returns (GloamVaultMigrate2.EscrowKey memory) {
        return GloamVaultMigrate2.EscrowKey(k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut, k.exitKey);
    }

    /// A blocklist token listed on both vaults, a note in it, its move, and the unshield sent alone.
    function _blocklistSentAlone() internal returns (BlocklistToken2 t, Move2 memory m, uint256 waiting) {
        t = new BlocklistToken2();
        _list(address(t));
        uint256 amount = 1_000e6;
        bytes32 c = _f("bl-note");
        t.mint(user, amount);
        vm.startPrank(user);
        t.approve(address(oldVault), amount);
        oldVault.shieldBound(
            address(t), amount, c, oldShieldV.proofFor(_in(uint256(c), amount, uint256(uint160(address(t)))))
        );
        vm.stopPrank();
        m = _move2(_f("bl-nul"), address(t), amount, "bl-victim");
        vm.prank(attacker);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, address(t), m.escrow, amount);
        waiting = t.balanceOf(m.escrow);
        assertEq(waiting, m.d.amount);
    }

    /// The asset is listed in the old vault (owner = this test) and the new vault (through its guard).
    function _list(address asset) internal {
        bytes memory listing =
            abi.encodeCall(ShieldPoolCore.setDepositLimit, (asset, type(uint128).max, type(uint128).max));
        oldVault.queueChange(listing);
        vm.prank(address(harness));
        nv.guard.queueChange(listing);
        vm.warp(block.timestamp + 3 days + 1);
        oldVault.executeChange(listing);
        vm.prank(address(harness));
        nv.guard.executeChange(listing);
    }
}
