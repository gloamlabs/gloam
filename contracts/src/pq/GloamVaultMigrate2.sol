// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IMigrateFrom, IMigrateTo, IERC20Migrate} from "./GloamVaultMigrate.sol";
import {IMigrateEscrowPayee, MigrateEscrow2} from "./MigrateEscrow2.sol";

/**
 * @title GloamVaultMigrate2
 * @notice The next move router: one private note from a Groth16 vault to the
 *         post-quantum vault on the same chain, in one transaction, as
 *         GloamVaultMigrate, whose rules all still hold.
 *
 * What is new against GloamVaultMigrate:
 *  - A way out. Each move names a one-time exit key in its escrow key, and money
 *    waiting at the move's escrow can leave to an address that key signs for.
 *
 * What binds what. The old vault's unshield proof has one free public input,
 * `to`. A move sets it to an escrow address that CREATE2 derives from the move:
 * the chain, the note spent (nullifier, asset, amount), the note made
 * (commitment, amount) and the exit key. So:
 *  - only the note's owner can start a move (the unshield proof needs its secret);
 *  - a caller who copies the call and puts in another new note, another amount,
 *    another asset or another exit key gets a different escrow, and the old vault
 *    rejects the proof;
 *  - no two moves ever share an escrow, and an escrow opens once;
 *  - the new note's shield proof binds it to exactly `d.amount` of the asset.
 *
 * If someone sends the unshield alone (the proof is public once broadcast), the
 * money waits at the escrow, which only this router can open: the same move, sent
 * again or still pending, by anyone, sees the note spent, opens the escrow and
 * makes the new note. That deposit can fail for good or for a long time: the new
 * vault's limit for the asset is full or closed, someone put the new note's
 * commitment in first with the public shield proof, or the token's issuer blocks
 * this router. exit() is the way out for those cases: the holder of the exit key
 * signs for an address, and the whole escrow goes there, in the clear, straight
 * from the escrow, so a token that blocks this router still pays an exit. The exit
 * key is a throwaway address made for this one move from a secret only the note's
 * owner has, so it says nothing about who that is, and nothing in a move's proofs
 * or calldata can sign for it. The escrow opens once, so a move and an exit can
 * never both happen. Nothing about an exit is private: it pays a public address
 * the amount that left the note, which is why the move stays the normal way.
 *
 * On a chain where a recipient can refuse a payment without a revert (Tempo's
 * receive policies, TIP-1028) or name a virtual address that forwards to another
 * (TIP-1022), an exit asks the registries first: the address the money will land
 * at must pass the same recipient checks as the one signed for, its receive policy
 * must take the asset from the escrow, and, for a token, it must hold the whole
 * amount more afterwards. Elsewhere those registries have no code and the checks
 * read the signed address itself.
 *
 * The old vault keeps its cash-out fee on the way out, at its rate when the move
 * lands. The owner proves the new note for what will arrive (arrivalFor), and a
 * move reverts whole when less arrives. When more arrives (the fee was lowered
 * while the move waited), the difference goes to the immutable treasury, if it
 * can take it, and otherwise stays here; every amount a move uses is measured as
 * a change in balance, so nothing left here is ever spent on anyone's behalf.
 * Every approval is set back to zero. No owner, no admin, no upgrade.
 */
contract GloamVaultMigrate2 is IMigrateEscrowPayee {
    /// @notice The note to take out of the old vault. Its unshield proof names escrowFor(...) as `to`.
    struct Spend {
        bytes proof;
        bytes32 root;
        bytes32 nullifier;
        address asset;
        uint256 amount;
    }

    /// @notice The note to make in the new vault, in the same asset. Its shield
    ///         proof binds `commitment` to exactly `amount` of that asset.
    struct Deposit {
        bytes proof;
        bytes32 commitment;
        uint256 amount;
    }

    /// @notice What a move's escrow address is derived from (with the chain id).
    struct EscrowKey {
        bytes32 nullifier;
        address asset;
        uint256 amountIn;
        bytes32 commitment;
        uint256 amountOut;
        address exitKey;
    }

    /// @notice GloamProofStage, at this address on every chain (script/DeployProofStage.s.sol).
    ///         It forwards any call for anyone, so whatever it holds is anyone's: never an exit's recipient.
    address public constant PROOF_STAGE = 0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2;
    /// @notice Tempo's TIP-403 registry precompile, which answers for receive policies. No code elsewhere.
    address public constant TIP403_REGISTRY = 0x403c000000000000000000000000000000000000;
    /// @notice Tempo's address registry precompile, which resolves a virtual address (TIP-1022). No code elsewhere.
    address public constant ADDRESS_REGISTRY = 0xfDC0000000000000000000000000000000000000;

    /// @dev Keeps an exit signature from meaning anything else.
    bytes32 private constant EXIT_DOMAIN = keccak256("gloam.vault-migrate.exit.v1");

    /// @notice The Groth16 vault notes move out of.
    IMigrateFrom public immutable from;
    /// @notice The post-quantum vault notes move into.
    IMigrateTo public immutable to;
    /// @notice Where a move's surplus goes (what arrived above the new note).
    address public immutable treasury;

    uint256 private constant BPS = 10_000;

    uint256 private _entered;
    /// @dev The escrow being opened, the only sender receive() takes native coin from.
    address private _opening;
    /// @dev While an exit opens its escrow, where the escrow pays. The router otherwise.
    address private _payee;

    event Migrated(
        bytes32 indexed nullifier,
        bytes32 indexed commitment,
        address indexed asset,
        uint256 amountIn,
        uint256 amountOut,
        uint256 surplus
    );
    event MigrateExit(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount);

    error ZeroAddress();
    error NotAContract();
    error SameVault();
    error InvalidAmount();
    error EscrowUsed();
    /// @notice The escrow's constructor failed (the asset refused its transfer, e.g. paused); nothing moved.
    error EscrowNotOpened();
    error ShortArrival(uint256 arrived, uint256 wanted);
    error BadExit();
    error ReceiveBlocked();
    error Reentrancy();
    error TokenCallFailed();
    error NativeRefused();

    modifier nonReentrant() {
        if (_entered == 1) revert Reentrancy();
        _entered = 1;
        _;
        _entered = 0;
    }

    constructor(address from_, address to_, address treasury_) {
        if (from_ == address(0) || to_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (from_.code.length == 0 || to_.code.length == 0) revert NotAContract();
        if (from_ == to_) revert SameVault();
        from = IMigrateFrom(from_);
        to = IMigrateTo(to_);
        treasury = treasury_;
    }

    /// @notice Native coin comes in only from the escrow being opened, during a move.
    receive() external payable {
        if (msg.sender != _opening || _opening == address(0)) revert NativeRefused();
    }

    /**
     * @notice The address a move's unshield proof must name as `to`.
     * @param nullifier The old note's nullifier
     * @param asset     The note's asset, address(0) for the native coin
     * @param amountIn  The old note's amount (what the unshield proof proves)
     * @param commitment The new note's commitment
     * @param amountOut  The new note's amount (what its shield proof proves)
     * @param exitKey    The move's one-time exit key (exit())
     */
    function escrowFor(
        bytes32 nullifier,
        address asset,
        uint256 amountIn,
        bytes32 commitment,
        uint256 amountOut,
        address exitKey
    ) external view returns (address) {
        return _escrowAt(_salt(EscrowKey(nullifier, asset, amountIn, commitment, amountOut, exitKey)), asset);
    }

    /**
     * @notice What reaches the new vault from a note of `amountIn` at the old
     *         vault's fee right now: the amount to prove the new note for.
     * @dev The old vault's own formula (ShieldPoolCore._withdrawFee), read live.
     *      The older testnet vaults (ShieldPoolPoseidon of 29 Sep 2026) have no fee
     *      and no fee getters: a getter that is not there reads as fee off.
     */
    function arrivalFor(uint256 amountIn) external view returns (uint256) {
        uint256 bps = _readWord(abi.encodeCall(IMigrateFrom.withdrawFeeBps, ()));
        if (bps == 0 || _readWord(abi.encodeCall(IMigrateFrom.feeRecipient, ())) == 0) return amountIn;
        return amountIn - ((amountIn / BPS) * bps + ((amountIn % BPS) * bps) / BPS);
    }

    /**
     * @notice Move one note: out of the old vault to this move's escrow (unless
     *         someone already sent that unshield), then into the new vault as `d`.
     * @param s The note to spend; its unshield proof names escrowFor(...) as `to`.
     * @param d The note to make, in `s.asset`; its shield proof binds it to `d.amount`.
     * @param exitKey The move's one-time exit key (exit()).
     * @return surplus What arrived above `d.amount` (0 unless the fee fell meanwhile, or
     *         someone sent the escrow address coin or tokens before it opened).
     */
    function migrate(Spend calldata s, Deposit calldata d, address exitKey)
        external
        nonReentrant
        returns (uint256 surplus)
    {
        if (d.amount == 0 || d.amount > s.amount) revert InvalidAmount();
        bytes32 salt = _salt(EscrowKey(s.nullifier, s.asset, s.amount, d.commitment, d.amount, exitKey));
        address escrow = _escrowAt(salt, s.asset);
        // Opened already: say so before CREATE2, which would burn the call's gas on the collision.
        if (escrow.code.length != 0) revert EscrowUsed();

        // Spent already: someone sent this unshield alone, so the money waits at
        // the escrow. (Spent any other way, the escrow is empty and the arrival
        // check below stops the move; opened already, the check above stops it.)
        if (!from.isSpent(s.nullifier)) {
            from.unshield(s.proof, s.root, s.nullifier, s.asset, escrow, s.amount);
        }

        uint256 before = _balance(s.asset);
        _open(salt, s.asset, escrow);
        uint256 arrived = _balance(s.asset) - before;
        if (arrived < d.amount) revert ShortArrival(arrived, d.amount);

        _deposit(s.asset, d);
        surplus = arrived - d.amount;
        if (surplus != 0) _trySend(s.asset, treasury, surplus);
        emit Migrated(s.nullifier, d.commitment, s.asset, s.amount, d.amount, surplus);
    }

    /**
     * @notice Take a move's waiting money out of its escrow to `recipient`, in the
     *         clear, when its deposit can't land. Anyone may send this; only the
     *         move's exit key can have signed it, and the signature names
     *         `recipient`, so a copy can't send the money anywhere else. The escrow
     *         pays `recipient` itself: the money never passes through this router.
     * @param k The move's escrow key, as it was proved.
     * @param recipient Where the money goes. Public on chain, next to this move.
     * @param signature k.exitKey's signature of exitDigest(escrow, recipient).
     * @return amount All that waited at the escrow.
     */
    function exit(EscrowKey calldata k, address recipient, bytes calldata signature)
        external
        nonReentrant
        returns (uint256 amount)
    {
        bytes32 salt = _salt(k);
        address escrow = _escrowAt(salt, k.asset);
        // nowhere the money would stop for good: the escrow itself, this router, either vault,
        // the token's own contract; nor GloamProofStage, where anyone could take it
        if (_stopsHere(recipient, escrow, k.asset)) revert BadExit();
        // address(0) is what ecrecover answers a bad signature, never a key
        address signer = _recover(exitDigest(escrow, recipient), signature);
        if (signer == address(0) || signer != k.exitKey) revert BadExit();
        // a note still in the old vault hasn't paid this escrow: there is nothing to take out yet
        if (!from.isSpent(k.nullifier)) revert BadExit();
        // an opened escrow keeps one byte of code: refuse it here, before a second deploy
        // could fail at that address and use up the gas the caller sent
        if (escrow.code.length != 0) revert EscrowUsed();
        amount = _holding(k.asset, escrow);
        if (amount == 0) revert BadExit();
        (address receiver, uint256 had, bool policed) = _beforeExit(k.asset, escrow, recipient);

        _payee = recipient;
        _open(salt, k.asset, escrow);
        _payee = address(0);
        if (policed) _afterExit(k.asset, receiver, had, amount);
        emit MigrateExit(k.nullifier, k.asset, recipient, amount);
    }

    /// @notice Where an escrow opening now pays (MigrateEscrow2 asks): an exit's recipient, or this router.
    function escrowPayee() external view returns (address) {
        return _payee == address(0) ? address(this) : _payee;
    }

    /// @notice What an exit key signs: this escrow's money, on this chain and router, to `recipient`.
    function exitDigest(address escrow, address recipient) public view returns (bytes32) {
        return keccak256(abi.encode(EXIT_DOMAIN, block.chainid, address(this), escrow, recipient));
    }

    // ───────────────────────────────────────────────────────────── internals

    /// @dev keccak256 of the move: the chain, the note spent, the note made and the exit key.
    function _salt(EscrowKey memory k) private view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, k));
    }

    function _escrowAt(bytes32 salt, address token) private view returns (address) {
        bytes32 codeHash = keccak256(abi.encodePacked(type(MigrateEscrow2).creationCode, abi.encode(token)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, codeHash)))));
    }

    /// @dev Deploys the move's escrow, which sends escrowPayee() all it holds. Once per move.
    function _open(bytes32 salt, address token, address escrow) private {
        bytes memory code = abi.encodePacked(type(MigrateEscrow2).creationCode, abi.encode(token));
        _opening = escrow;
        address e;
        assembly {
            e := create2(0, add(code, 0x20), mload(code), salt)
        }
        _opening = address(0);
        if (e == address(0)) revert EscrowNotOpened();
    }

    function _deposit(address asset, Deposit calldata d) private {
        if (asset == address(0)) {
            to.shieldBound{value: d.amount}(asset, d.amount, d.commitment, d.proof);
        } else {
            _call(asset, abi.encodeWithSelector(0x095ea7b3, address(to), d.amount)); // approve
            to.shieldBound(asset, d.amount, d.commitment, d.proof);
            _call(asset, abi.encodeWithSelector(0x095ea7b3, address(to), 0));
        }
    }

    /// @dev An address an exit's money would stop at for good, or where anyone could take it.
    function _stopsHere(address who, address escrow, address asset) private view returns (bool) {
        return who == address(0) || who == escrow || who == address(this) || who == address(from) || who == address(to)
            || who == asset || who == PROOF_STAGE;
    }

    /// @dev Before an exit pays, on a chain with receive policies (Tempo; GloamVaultSwapTempo2's
    ///      checks): the address the money lands at (a virtual address resolves to its master),
    ///      refused if it is one the money would stop at or if its receive policy refuses `token`
    ///      from `escrow`, and what it holds now. `policed` is whether the TIP-403 registry
    ///      answered. Registries that don't answer (any chain but Tempo) leave the signed
    ///      address as it is, and no arrival check follows, so a token that keeps a fee on
    ///      transfer can still leave.
    function _beforeExit(address token, address escrow, address recipient)
        private
        view
        returns (address receiver, uint256 had, bool policed)
    {
        (bool resolved, bytes memory who) =
            ADDRESS_REGISTRY.staticcall(abi.encodeWithSignature("resolveRecipient(address)", recipient));
        receiver = resolved && who.length >= 32 ? abi.decode(who, (address)) : recipient;
        if (receiver == address(0)) receiver = recipient;
        if (receiver != recipient && _stopsHere(receiver, escrow, token)) revert BadExit();
        (bool ok, bytes memory ret) = TIP403_REGISTRY.staticcall(
            abi.encodeWithSignature("validateReceivePolicy(address,address,address)", token, escrow, receiver)
        );
        policed = ok && ret.length >= 64;
        if (policed) {
            (bool authorized,) = abi.decode(ret, (bool, uint8));
            if (!authorized) revert ReceiveBlocked();
            had = _holding(token, receiver);
        }
    }

    /// @dev For a token, the recipient must hold the whole amount more than before: a payment held
    ///      for it elsewhere reverts the exit, and the escrow keeps the money. Native coin is
    ///      sent with a call that reverts when refused, and a wallet may pass it on at once.
    function _afterExit(address token, address receiver, uint256 had, uint256 amount) private view {
        if (token != address(0) && _holding(token, receiver) < had + amount) revert ReceiveBlocked();
    }

    /// @dev One word from a view on the old vault; 0 when the call fails or answers short.
    function _readWord(bytes memory data) private view returns (uint256 v) {
        (bool ok, bytes memory ret) = address(from).staticcall(data);
        if (ok && ret.length >= 32) v = abi.decode(ret, (uint256));
    }

    function _balance(address token) private view returns (uint256) {
        return _holding(token, address(this));
    }

    function _holding(address token, address who) private view returns (uint256) {
        if (token == address(0)) return who.balance;
        return IERC20Migrate(token).balanceOf(who);
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address) {
        if (signature.length != 65) return address(0);
        return ecrecover(digest, uint8(signature[64]), bytes32(signature[0:32]), bytes32(signature[32:64]));
    }

    /// @dev Best effort: a refusal (an issuer block, a pause) leaves the amount here.
    function _trySend(address token, address dest, uint256 amount) private {
        bool ok;
        if (token == address(0)) {
            (ok,) = dest.call{value: amount}("");
        } else {
            (ok,) = token.call(abi.encodeWithSelector(0xa9059cbb, dest, amount));
        }
        ok; // best effort, on purpose
    }

    /// @dev A token call that must succeed, for tokens that return true or nothing.
    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenCallFailed();
    }
}
