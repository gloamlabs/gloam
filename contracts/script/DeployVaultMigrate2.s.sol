// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {DeployerBroadcast} from "./DeployerBroadcast.sol";
import {GloamVaultMigrate} from "../src/pq/GloamVaultMigrate.sol";
import {GloamVaultMigrate2} from "../src/pq/GloamVaultMigrate2.sol";
import {MigrateEscrow2} from "../src/pq/MigrateEscrow2.sol";

interface IVaultSetup {
    function setupMode() external view returns (bool);
}

/**
 * GloamVaultMigrate2, the move router with an exit (DEPLOY-PQ.md, the move router), on a network
 * whose post-quantum vault and first move router (GloamVaultMigrate, the plan's pqRouter) are
 * live. It sits next to that router, between the same old vault and post-quantum vault with the
 * same treasury, all read from deployments/pq-plan.json; nothing about the vaults changes, and the
 * first router keeps working for moves already signed for it. The app and SDK switch to the new
 * router's address (and its escrowFor/migrate, which take the move's exit key) once it is read back.
 *
 * It goes out through the keyless CREATE2 factory with one salt, so the address is known before
 * anything is sent and printed by the dry run. The router has no owner and no settings: once sent,
 * the deployer has nothing more to do.
 *
 * The USER runs this, from contracts/. Nothing here is run by CI or by any agent.
 *
 *   forge script script/DeployVaultMigrate2.s.sol --rpc-url $RPC_URL                        # dry run
 *   forge script script/DeployVaultMigrate2.s.sol --rpc-url $RPC_URL --broadcast --slow      # with DEPLOYER_PK set
 *
 * Tempo: add --network tempo to both. With neither DEPLOYER_PK nor DEPLOYER set it is a dry run:
 * every check runs and the deploy is simulated through the factory, nothing is sent. On a chain
 * where this router is already deployed it reads it back and sends nothing. A local rehearsal:
 *
 *   anvil --fork-url <public RPC> &
 *   forge script script/DeployVaultMigrate2.s.sol --rpc-url http://127.0.0.1:8545
 *
 * Do not deploy before an outside review.
 */
contract DeployVaultMigrate2 is DeployerBroadcast {
    using stdJson for string;

    bytes32 public constant SALT = keccak256("gloam.vault-migrate.v2");
    /// The keyless CREATE2 factory (also GloamProofStage's and the swap routers').
    address public constant FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    string internal constant PLAN = "deployments/pq-plan.json";

    /// The plan's key for a chain with a move router.
    function planKey(uint256 chainId) public pure returns (string memory) {
        if (chainId == 1) return "ethereum-mainnet";
        if (chainId == 56) return "bnb-mainnet";
        if (chainId == 4217) return "tempo-mainnet";
        if (chainId == 4663) return "robinhood-mainnet";
        if (chainId == 8453) return "base-mainnet";
        if (chainId == 99901) return "elysium-mainnet";
        if (chainId == 84532) return "base-sepolia";
        revert("no move router on this chain");
    }

    struct Wiring {
        address oldVault;
        address pqVault;
        address treasury;
        address firstRouter;
    }

    /// The vaults, treasury and first move router the plan has for this chain.
    function wiringOf(uint256 chainId) public view returns (Wiring memory w) {
        string memory json = vm.readFile(PLAN);
        string memory n = string.concat(".networks.", planKey(chainId));
        require(json.readUint(string.concat(n, ".chainId")) == chainId, "the plan names another chain");
        w.oldVault = json.readAddress(string.concat(n, ".oldVault"));
        w.pqVault = json.readAddress(string.concat(n, ".pqVault"));
        w.firstRouter = json.readAddress(string.concat(n, ".pqRouter"));
        w.treasury = json.readAddress(".treasury");
        require(
            w.oldVault != address(0) && w.pqVault != address(0) && w.firstRouter != address(0),
            "the plan has no old vault, post-quantum vault or first router here"
        );
    }

    /// The bytes the factory gets after the salt: the router's creation code and constructor arguments.
    function initCode(uint256 chainId) public view returns (bytes memory) {
        Wiring memory w = wiringOf(chainId);
        return abi.encodePacked(type(GloamVaultMigrate2).creationCode, abi.encode(w.oldVault, w.pqVault, w.treasury));
    }

    /// Where the factory puts this chain's router.
    function predicted(uint256 chainId) public view returns (address) {
        return address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), FACTORY, SALT, keccak256(initCode(chainId))))))
        );
    }

    function run() external returns (address router) {
        uint256 id = block.chainid;
        Wiring memory w = wiringOf(id);
        console2.log("chain", id, planKey(id));
        console2.log("old vault", w.oldVault);
        console2.log("post-quantum vault", w.pqVault);
        console2.log("treasury", w.treasury);
        checkChain(id);
        console2.log("checked: both vaults are there, out of setup, and the first router joins the same ones");

        router = predicted(id);
        console2.log("router lands at", router);
        console2.log("router init code hash");
        console2.logBytes32(keccak256(initCode(id)));
        console2.log("MigrateEscrow2 creation code hash (every escrow address derives from it)");
        console2.logBytes32(keccak256(type(MigrateEscrow2).creationCode));

        if (router.code.length != 0) {
            console2.log("already deployed here: reading it back, nothing to send");
            verify(id, router);
            return router;
        }

        // Built before the broadcast: between start and stop, the factory call is the only call.
        bytes memory code = initCode(id);
        bool live = _deployerOrZero() != address(0);
        if (live) {
            console2.log("deployer", _deployerOrZero());
            _startDeployerBroadcast();
        }
        uint256 g = gasleft();
        address got = _deploy(code);
        g -= gasleft();
        if (live) vm.stopBroadcast();
        require(got == router, "the factory put the router somewhere else");

        verify(id, router);
        console2.log("deploy gas, about", g);
        if (!live) {
            console2.log("dry run: nothing was sent (set DEPLOYER_PK and add --broadcast to send)");
            return router;
        }
        console2.log("sent. Next:");
        console2.log("  1. run this script again without a key: it reads the router back and sends nothing");
        console2.log("  2. compare the runtime code hash with the reviewed build: cast keccak $(cast code <router>)");
        console2.log("  3. record it in deployments/pq-plan.json (pqRouter2), then switch the app and SDK to it");
    }

    /// Everything the router needs on the chain, checked before anything is sent.
    function checkChain(uint256 id) public view {
        Wiring memory w = wiringOf(id);
        require(w.oldVault.code.length > 0, "the plan's old vault has no code on this chain");
        require(w.pqVault.code.length > 0, "the plan's post-quantum vault has no code on this chain");
        require(!IVaultSetup(w.pqVault).setupMode(), "the post-quantum vault is still in setup");
        require(FACTORY.code.length > 0, "no CREATE2 factory on this chain");
        // the first router, as deployed, joins the same two vaults and pays the same treasury
        require(w.firstRouter.code.length > 0, "the plan's first move router has no code on this chain");
        GloamVaultMigrate first = GloamVaultMigrate(payable(w.firstRouter));
        require(address(first.from()) == w.oldVault, "the first router takes from another vault");
        require(address(first.to()) == w.pqVault, "the first router puts into another vault");
        require(first.treasury() == w.treasury, "the first router pays another treasury");
    }

    /// The deploy as run() sends it, for a fork rehearsal.
    function deploy(uint256 id) public returns (address) {
        return _deploy(initCode(id));
    }

    function _deploy(bytes memory code) internal returns (address router) {
        (bool ok, bytes memory ret) = FACTORY.call(abi.encodePacked(SALT, code));
        require(ok && ret.length == 20, "the factory refused the deploy");
        router = address(bytes20(ret));
    }

    /// Reads a deployed router back: its wiring, its payee outside an exit, and that its escrows are MigrateEscrow2's.
    function verify(uint256 id, address router) public view {
        Wiring memory w = wiringOf(id);
        require(router.code.length > 0, "no code at the router");
        GloamVaultMigrate2 r = GloamVaultMigrate2(payable(router));
        require(address(r.from()) == w.oldVault, "wiring: old vault");
        require(address(r.to()) == w.pqVault, "wiring: post-quantum vault");
        require(r.treasury() == w.treasury, "wiring: treasury");
        require(r.escrowPayee() == router, "the router pays someone else outside an exit");
        address asset = address(0);
        bytes32 salt = keccak256(
            abi.encode(
                id,
                GloamVaultMigrate2.EscrowKey(
                    keccak256("check nullifier"), asset, 2, keccak256("check commitment"), 1, address(3)
                )
            )
        );
        bytes32 codeHash = keccak256(abi.encodePacked(type(MigrateEscrow2).creationCode, abi.encode(asset)));
        address want = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), router, salt, codeHash)))));
        require(
            r.escrowFor(keccak256("check nullifier"), asset, 2, keccak256("check commitment"), 1, address(3)) == want,
            "escrowFor is not MigrateEscrow2 under this router"
        );
        console2.log("read back: vaults, treasury and escrows match");
    }
}
