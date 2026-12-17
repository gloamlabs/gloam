// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolCore} from "../src/ShieldPoolCore.sol";
import {ShieldPoolPayments} from "../src/ShieldPoolPayments.sol";
import {VaultOwnerGuard} from "../src/VaultOwnerGuard.sol";
import {VaultOwnerGuardArc} from "../src/VaultOwnerGuardArc.sol";
import {DualProofVerifier} from "../src/verifiers/DualProofVerifier.sol";
import {PQInputCheck} from "../src/pq/PQInputCheck.sol";
import {PQVaultDeploy} from "../script/PQVaultDeploy.sol";
import {DeployArbitrumMainnet} from "../script/DeployArbitrumMainnet.s.sol";
import {DeployPQVerifiers} from "../script/DeployPQVerifiers.s.sol";
import {DeployGloamPayMemo} from "../script/DeployGloamPayMemo.s.sol";
import {DeployProofStage} from "../script/DeployProofStage.s.sol";
import {CheckPQVault} from "../script/CheckPQVault.s.sol";
import {ControllerWallet} from "./DeployElysium.t.sol";
import {DecimalsToken} from "./DeployBnb.t.sol";

/**
 * The Arbitrum One deploy (DEPLOY-ARBITRUM.md), run in a local EVM from the planned
 * deployer 0xec99...6b60 at nonce 0 with no key: PoseidonT3, then the real
 * script/DeployPQVerifiers.s.sol, then the real script/DeployArbitrumMainnet.s.sol with
 * the settings in deployments/pq-plan.json (arbitrum-mainnet), the memo board and
 * GloamProofStage, then the Safe's acceptController(). Arbitrum One is born
 * post-quantum: no old vault, no move router. Every contract must land at the address
 * the plan names (arbitrum-mainnet.plan), the vault's code byte for byte the other chains'.
 *
 * The scripts run as written, with one difference: they read the circuit check from
 * pq-core's sample output (test/fixtures/pq/check-circuits.sample.txt) instead of the
 * gitignored contracts/pq-circuits-check.txt, which the real deploy needs.
 *
 * The guard is the stock VaultOwnerGuard, sweepStrayNative included. That is safe here,
 * unlike on Arc: ETH is a real native coin on Arbitrum One and the vault counts every
 * native deposit in deposited[address(0)], so a sweep can only send ETH above what
 * backs notes and owed fees. Checked below with a real post-quantum ETH deposit (pq-core's
 * shield proof, 0.001 ETH) and stray ETH sent to the vault: the Safe's sweep takes the
 * stray ETH and leaves the note's.
 *
 * Like Arc's, these steps run inside DeployBaseTest's one deploy test: DEPLOYER and
 * the verifier addresses travel in process env vars that tests side by side would
 * overwrite.
 */
abstract contract ArbitrumDeploySteps is Test {
    using stdJson for string;

    uint256 constant ARB_ID = 42161;
    address constant AR_DEPLOYER = 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60;
    address constant AR_TREASURY = 0xB3900ac9350903218e4c7597bAb0f008F01B30B8;
    address constant AR_SAFE = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;
    /// Circle's native USDC on Arbitrum One, 6 decimals.
    address constant AR_USDC = 0xaf88d065e77c8cC2239327C5EDb3A432268e5831;
    /// USDT0 on Arbitrum One, 6 decimals.
    address constant AR_USDT0 = 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9;
    uint128 constant AR_MAX = type(uint128).max;
    uint128 constant AR_ETH_PER = 11 ether;
    uint128 constant AR_ETH_TOTAL = 110 ether;
    /// The vault's runtime code on every chain (old and post-quantum vaults alike).
    bytes32 constant AR_POOL_CODE = 0x6c08d853f894304930eb234dac17256cdbe0bf1141c3c0df2ef61690603c629d;
    bytes32 constant AR_MEMO_CODE = 0xf24e84ff514b7b8e3eba03c4b7ac70bbeb8b799b5fd3006d552a34362cf5edae;

    function _arbitrumSteps() internal {
        // The fourth full deploy in DeployBaseTest's one test, with a real post-quantum
        // deposit: past a forge test's own 2^30 gas. Each deploy transaction fits Arbitrum
        // One's 32M cap (arbitrum-mainnet-rehearsal.sh measures them); unmetered here.
        vm.pauseGasMetering();
        uint256 snap = vm.snapshotState();
        _arbRefusals();
        vm.revertToState(snap);
        snap = vm.snapshotState();
        _arbDeploy();
        vm.revertToState(snap);
        _arbEnvClear();
        vm.resumeGasMetering();
    }

    /// Where the plan says each contract lands (deployments/pq-plan.json, arbitrum-mainnet.plan).
    function _arbPlanned(string memory name) internal view returns (address) {
        return vm.readFile("deployments/pq-plan.json").readAddress(
            string.concat(".networks.arbitrum-mainnet.plan.", name)
        );
    }

    /// Arbitrum One as the scripts see it: chain 42161, USDC and USDT0 with 6 decimals, the planned deployer, no key.
    function _arbChain() internal {
        vm.chainId(ARB_ID);
        vm.etch(AR_USDC, address(new DecimalsToken(6, "USDC")).code);
        vm.etch(AR_USDT0, address(new DecimalsToken(6, "USDT0")).code);
        vm.setEnv("DEPLOYER", vm.toString(AR_DEPLOYER));
        vm.setEnv("DEPLOYER_PK", "");
        vm.setEnv("GLOAM_ALLOW_REDEPLOY", "0");
    }

    function _arbEnvClear() internal {
        vm.setEnv("DEPLOYER", "");
        vm.setEnv("PQ_SHIELD_VERIFIER", "");
        vm.setEnv("PQ_UNSHIELD_VERIFIER", "");
        vm.setEnv("PQ_TRANSFER_VERIFIER", "");
    }

    /// The runbook's PoseidonT3 step: the deployer's first transaction.
    function _arbPoseidon() internal returns (address poseidon) {
        assertEq(vm.getNonce(AR_DEPLOYER), 0, "a fresh deployer");
        bytes memory bytecode = vm.readFile("test/fixtures/Poseidon2.json").readBytes(".bytecode");
        vm.prank(AR_DEPLOYER);
        assembly {
            poseidon := create(0, add(bytecode, 0x20), mload(bytecode))
        }
        assertEq(poseidon, _arbPlanned("PoseidonT3"), "PoseidonT3 where the plan says");
    }

    /// Where an asset sits in the plan's list.
    function _arbIndex(PQVaultDeploy.Plan memory p, address a) internal pure returns (uint256) {
        for (uint256 i = 0; i < p.assets.length; i++) {
            if (p.assets[i] == a) return i;
        }
        revert("not in the plan");
    }

    /// Every plan the script must refuse before it simulates anything, and the run's own stops.
    function _arbRefusals() internal {
        _arbChain();
        ArbitrumDeployHarness h = new ArbitrumDeployHarness();
        PQVaultDeploy.Plan memory p = h.plan();
        h.checkArbitrumPlan(p);
        assertEq(p.oldVault, address(0), "no old vault");
        assertEq(p.assets.length, 3, "ETH, USDC and USDT0");
        uint256 iEth = _arbIndex(p, address(0));
        uint256 iUsdc = _arbIndex(p, AR_USDC);
        uint256 iUsdt0 = _arbIndex(p, AR_USDT0);
        assertEq(p.perDeposit[iEth], AR_ETH_PER, "ETH: 11 per deposit");
        assertEq(p.total[iEth], AR_ETH_TOTAL, "ETH: 110 in total");
        assertEq(p.perDeposit[iUsdc], AR_MAX, "USDC: no limit");
        assertEq(p.total[iUsdt0], AR_MAX, "USDT0: no limit");
        assertEq(p.controller, AR_SAFE, "the Gloam Owner Safe runs the guard");
        assertEq(p.feeBps, 50, "0.5% cash-out fee");
        assertEq(p.feeRecipient, AR_TREASURY, "to the treasury");

        // ETH with no cap, or a limit written in a stablecoin's decimals
        PQVaultDeploy.Plan memory q = h.plan();
        q.total[iEth] = AR_MAX;
        vm.expectRevert(bytes("ETH must be capped on Arbitrum One: set its perDeposit and total in wei"));
        h.checkArbitrumPlan(q);
        q = h.plan();
        q.perDeposit[iEth] = 11e6;
        vm.expectRevert(bytes("ETH's per-deposit limit is under one whole ETH: limits are in wei"));
        h.checkArbitrumPlan(q);

        // a stablecoin limit in ETH's thinking, or a dust cap: under one whole unit
        q = h.plan();
        q.perDeposit[iUsdt0] = 999_999;
        vm.expectRevert(bytes("a stablecoin's per-deposit limit is under one whole unit: limits must be in 6 decimals"));
        h.checkArbitrumPlan(q);

        // any other token, or a missing one
        address eurc = address(new DecimalsToken(6, "EURC"));
        q = h.plan();
        q.assets[iUsdt0] = eurc;
        vm.expectRevert(bytes("the plan lists a token that is not ETH, USDC or USDT0"));
        h.checkArbitrumPlan(q);
        q = h.plan();
        q.assets[iUsdt0] = AR_USDC;
        vm.expectRevert(bytes("the plan must list ETH, USDC and USDT0 on Arbitrum One"));
        h.checkArbitrumPlan(q);
        q = _arbWithFourth(h.plan(), eurc);
        vm.expectRevert(bytes("the plan must list ETH, USDC and USDT0 on Arbitrum One"));
        h.checkArbitrumPlan(q);

        q = h.plan();
        q.oldVault = address(0xB0B);
        vm.expectRevert(bytes("Arbitrum One has no old vault: the plan must name none"));
        h.checkArbitrumPlan(q);

        q = h.plan();
        q.feeBps = 0;
        vm.expectRevert(bytes("Arbitrum One takes the mainnet fee: 0.5% to the treasury"));
        h.checkArbitrumPlan(q);
        q = h.plan();
        q.feeRecipient = address(0xFEE);
        vm.expectRevert(bytes("Arbitrum One takes the mainnet fee: 0.5% to the treasury"));
        h.checkArbitrumPlan(q);

        // Something else at USDC's or USDT0's address.
        vm.etch(AR_USDC, address(new DecimalsToken(18, "USDC")).code);
        vm.expectRevert(bytes("USDC and USDT0 on Arbitrum One have 6 decimals"));
        h.checkArbitrumPlan(p);
        vm.etch(AR_USDC, address(new DecimalsToken(6, "USDC")).code);
        vm.etch(AR_USDT0, "");
        vm.expectRevert(bytes("a stablecoin in the plan has no code here"));
        h.checkArbitrumPlan(p);
        vm.etch(AR_USDT0, address(new DecimalsToken(6, "USDT0")).code);

        // The run, in the runbook's order: no PoseidonT3 yet, then no Safe yet.
        vm.expectRevert(bytes("the plan's PoseidonT3 has no code on this chain"));
        h.run();
        _arbPoseidon();
        vm.expectRevert(bytes("the plan's controller has no code but is not marked EOA: replay the Safe first"));
        h.run();
        assertEq(vm.getNonce(AR_DEPLOYER), 1, "nothing sent past PoseidonT3");
    }

    function _arbWithFourth(PQVaultDeploy.Plan memory p, address fourth)
        internal
        pure
        returns (PQVaultDeploy.Plan memory)
    {
        address[] memory assets = new address[](4);
        uint128[] memory per = new uint128[](4);
        uint128[] memory total = new uint128[](4);
        for (uint256 i = 0; i < 3; i++) {
            assets[i] = p.assets[i];
            per[i] = p.perDeposit[i];
            total[i] = p.total[i];
        }
        assets[3] = fourth;
        per[3] = AR_MAX;
        total[3] = AR_MAX;
        p.assets = assets;
        p.perDeposit = per;
        p.total = total;
        return p;
    }

    /**
     * The plan's address table follows the chain's rule: every transaction the deployer
     * sends, a create or a call, takes one nonce. PoseidonT3 at 0; DeployPQVerifiers'
     * 17 transactions at 1 to 17; DeployArbitrumMainnet's 16 at 18 to 33 (three input
     * checks, the DualProofVerifier, the vault, six settings with three assets, the guard,
     * transferOwnership, endSetup, acceptVaultOwnership, transferController); the memo
     * board at 34. (A forge test counts creates only, so the run below lands elsewhere;
     * the fork rehearsal, arbitrum-mainnet-rehearsal.sh, sends real transactions and checks
     * every planned address.)
     */
    function _arbPlanTable() internal view {
        uint256 shieldChunks = _arbChunks("shield");
        uint256 unshieldChunks = _arbChunks("unshield");
        uint256 transferChunks = _arbChunks("transfer");
        assertEq(shieldChunks + unshieldChunks + transferChunks, 13, "13 data contracts");
        uint256 store = 1;
        uint256 vShield = store + shieldChunks + 1;
        uint256 vUnshield = vShield + unshieldChunks + 1;
        uint256 vTransfer = vUnshield + transferChunks + 1;
        assertEq(vTransfer, 17, "the verifiers end at nonce 17");
        uint256 first = vTransfer + 1;
        string memory json = vm.readFile("deployments/pq-plan.json");
        uint256 assets;
        while (vm.keyExistsJson(json, string.concat(".networks.arbitrum-mainnet.assets[", vm.toString(assets), "]"))) {
            assets++;
        }
        assertEq(assets, 3, "three assets: three setDepositLimit calls");
        // the vault's 16: checks +0..+2, dual +3, vault +4, limits on +5, shield checker +6,
        // three limits +7..+9, fee +10, guard +11, four handover calls +12..+15
        uint256 guardAt = first + 7 + assets + 1;
        uint256 memoAt = guardAt + 5;
        string[12] memory names = [
            "PoseidonT3",
            "PQDataStore",
            "PQShieldVerifier",
            "PQUnshieldVerifier",
            "PQTransferVerifier",
            "PQInputCheckShield",
            "PQInputCheckUnshield",
            "PQInputCheckTransfer",
            "DualProofVerifier",
            "ShieldPoolPayments",
            "VaultOwnerGuard",
            "GloamPayMemo"
        ];
        uint256[12] memory nonces = [
            uint256(0),
            store,
            vShield,
            vUnshield,
            vTransfer,
            first,
            first + 1,
            first + 2,
            first + 3,
            first + 4,
            guardAt,
            memoAt
        ];
        for (uint256 i = 0; i < names.length; i++) {
            assertEq(
                _arbPlanned(names[i]),
                vm.computeCreateAddress(AR_DEPLOYER, nonces[i]),
                string.concat(names[i], ": the plan's address is not the deployer's nonce ", vm.toString(nonces[i]))
            );
        }
        assertEq(nonces[9], 22, "the vault at nonce 22");
        assertEq(guardAt, 29, "the guard at nonce 29");
        assertEq(memoAt, 34, "the memo board at nonce 34");
    }

    function _arbChunks(string memory circuit) internal view returns (uint256) {
        uint256 n = vm.readFileBinary(string.concat("test/fixtures/pq/", circuit, ".pqc")).length;
        return (n + 24_543) / 24_544;
    }

    /// The runbook as written, from the planned deployer at nonce 0.
    function _arbDeploy() internal {
        _arbPlanTable();
        _arbChain();
        _arbPoseidon();
        // The Safe replayed on Arbitrum One (step 1): a stand-in at its address that sends what it is given.
        vm.etch(AR_SAFE, address(new ControllerWallet()).code);

        // The verifiers (in a forge test only creates take a nonce: the store, then the three verifiers).
        uint256 n = vm.getNonce(AR_DEPLOYER);
        new ArbitrumVerifiersHarness().run();
        assertEq(vm.getNonce(AR_DEPLOYER), n + 4, "the store and three verifiers");
        address vShield = vm.computeCreateAddress(AR_DEPLOYER, n + 1);
        address vUnshield = vm.computeCreateAddress(AR_DEPLOYER, n + 2);
        address vTransfer = vm.computeCreateAddress(AR_DEPLOYER, n + 3);
        vm.setEnv("PQ_SHIELD_VERIFIER", vm.toString(vShield));
        vm.setEnv("PQ_UNSHIELD_VERIFIER", vm.toString(vUnshield));
        vm.setEnv("PQ_TRANSFER_VERIFIER", vm.toString(vTransfer));

        // The vault (creates: three checks, the DualProofVerifier, the vault, the guard).
        n = vm.getNonce(AR_DEPLOYER);
        new ArbitrumDeployHarness().run();
        assertEq(vm.getNonce(AR_DEPLOYER), n + 6, "six contracts, no move router");
        ShieldPoolPayments pool = ShieldPoolPayments(payable(vm.computeCreateAddress(AR_DEPLOYER, n + 4)));
        _checkArbPool(pool, n, vShield, vUnshield, vTransfer);

        VaultOwnerGuard guard = VaultOwnerGuard(vm.computeCreateAddress(AR_DEPLOYER, n + 5));
        assertEq(pool.owner(), address(guard), "the guard owns the vault");
        assertEq(
            keccak256(address(guard).code),
            keccak256(address(new VaultOwnerGuard(address(pool), AR_DEPLOYER)).code),
            "the owner is the stock VaultOwnerGuard"
        );
        assertEq(address(guard.vault()), address(pool), "the guard names this vault");
        assertEq(guard.controller(), AR_DEPLOYER, "the deployer runs it until the Safe accepts");
        assertEq(guard.pendingController(), AR_SAFE, "the Safe is offered the guard");

        // The memo board, the deployer's next contract, the same code as on every chain.
        address memo = vm.computeCreateAddress(AR_DEPLOYER, vm.getNonce(AR_DEPLOYER));
        new DeployGloamPayMemo().run();
        assertEq(keccak256(memo.code), AR_MEMO_CODE, "the board's code, as on every chain");

        // GloamProofStage through the CREATE2 deployer: the address the plan names, as on every chain.
        address stage = new DeployProofStage().run();
        assertEq(stage, _arbPlanned("GloamProofStage"), "GloamProofStage where it is on every chain");
        assertGt(stage.code.length, 0, "GloamProofStage deployed");

        // The Safe accepts (data 0x9bc21c0c); the deployer is out.
        assertEq(abi.encodeCall(VaultOwnerGuard.acceptController, ()), hex"9bc21c0c", "acceptController()'s calldata");
        ControllerWallet(AR_SAFE).exec(address(guard), hex"9bc21c0c");
        assertEq(guard.controller(), AR_SAFE);
        assertEq(guard.pendingController(), address(0));

        _checkArbGuardHolds(pool, guard);
        _arbSweepLeavesNotes(pool, guard);

        ArbitrumDeployHarness h = new ArbitrumDeployHarness();
        PQVaultDeploy.Plan memory p = h.plan();
        h.checkArbitrumOwn(p, address(pool), address(guard));
        // Arc's guard (no sweep) is refused here: Arbitrum One runs the stock guard.
        VaultOwnerGuardArc arcGuard = new VaultOwnerGuardArc(address(pool), address(this));
        vm.expectRevert(bytes("the guard's code has no sweepStrayNative: it is not the stock VaultOwnerGuard"));
        h.checkArbitrumOwn(p, address(pool), address(arcGuard));

        // The after-deploy read-back's proof check (script/CheckPQVault.s.sol) passes on it.
        new CheckPQVault().check(address(pool));
    }

    /// `n`: the deployer's nonce when the vault deploy started (its first create).
    function _checkArbPool(ShieldPoolPayments pool, uint256 n, address vShield, address vUnshield, address vTransfer)
        internal
        view
    {
        assertGt(address(pool).code.length, 0, "the vault has code");
        assertEq(keccak256(address(pool).code), AR_POOL_CODE, "vault code = every other chain's");
        assertEq(address(pool.poseidon2()), _arbPlanned("PoseidonT3"));
        DualProofVerifier dual = DualProofVerifier(address(pool.verifier()));
        assertEq(address(dual), vm.computeCreateAddress(AR_DEPLOYER, n + 3), "the deploy's DualProofVerifier");
        PQInputCheck s = PQInputCheck(address(pool.shieldVerifier()));
        PQInputCheck u = PQInputCheck(address(dual.unshieldVerifier()));
        PQInputCheck t = PQInputCheck(address(dual.transferVerifier()));
        assertEq(address(s), vm.computeCreateAddress(AR_DEPLOYER, n), "the deploy's shield check");
        assertEq(address(u), vm.computeCreateAddress(AR_DEPLOYER, n + 1), "the deploy's unshield check");
        assertEq(address(t), vm.computeCreateAddress(AR_DEPLOYER, n + 2), "the deploy's transfer check");
        assertEq(address(s.inner()), vShield, "the shield check wraps PQShieldVerifier");
        assertEq(address(u.inner()), vUnshield, "the unshield check wraps PQUnshieldVerifier");
        assertEq(address(t.inner()), vTransfer, "the transfer check wraps PQTransferVerifier");
        assertEq(s.inputCount(), 3);
        assertEq(u.inputCount(), 5);
        assertEq(t.inputCount(), 4);
        assertTrue(pool.depositLimitsOn(), "limits on");
        assertFalse(pool.setupMode(), "setup ended");
        assertEq(pool.withdrawFeeBps(), 50, "0.5% cash-out fee");
        assertEq(pool.feeRecipient(), AR_TREASURY, "fee to the treasury");
        (uint128 per, uint128 total) = pool.depositLimit(address(0));
        assertEq(per, AR_ETH_PER, "ETH: 11 per deposit");
        assertEq(total, AR_ETH_TOTAL, "ETH: 110 in total");
        (per, total) = pool.depositLimit(AR_USDC);
        assertEq(per, AR_MAX, "USDC: no limit per deposit");
        assertEq(total, AR_MAX, "USDC: no limit in total");
        (per, total) = pool.depositLimit(AR_USDT0);
        assertEq(per, AR_MAX, "USDT0: no limit per deposit");
        assertEq(total, AR_MAX, "USDT0: no limit in total");
        assertEq(pool.pendingOwner(), address(0), "nobody else offered the vault");
    }

    /// Nobody can swap a proof checker or move the vault; the Safe can still run limits.
    function _checkArbGuardHolds(ShieldPoolPayments pool, VaultOwnerGuard guard) internal {
        address[3] memory callers = [AR_DEPLOYER, AR_SAFE, address(0xCAFE)];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.startPrank(callers[i]);
            vm.expectRevert(ShieldPoolCore.NotOwner.selector);
            pool.sweepStrayNative(callers[i]);
            vm.expectRevert(ShieldPoolCore.NotOwner.selector);
            pool.setVerifier(address(0xBAD));
            vm.expectRevert(ShieldPoolCore.NotOwner.selector);
            pool.transferOwnership(callers[i]);
            vm.stopPrank();
        }
        // Only the controller reaches the guard's sweep.
        vm.prank(AR_DEPLOYER);
        vm.expectRevert(VaultOwnerGuard.NotController.selector);
        guard.sweepStrayNative(AR_DEPLOYER);

        bytes memory setVerifier = abi.encodeCall(ShieldPoolCore.setVerifier, (address(0xBAD)));
        vm.expectRevert(VaultOwnerGuard.ChangeNotAllowed.selector);
        ControllerWallet(AR_SAFE).exec(address(guard), abi.encodeCall(VaultOwnerGuard.queueChange, (setVerifier)));

        // An incident: the Safe lowers ETH's cap at once (no timelock to lower), and queues a raise.
        ControllerWallet(AR_SAFE).exec(
            address(guard), abi.encodeCall(VaultOwnerGuard.lowerDepositLimit, (address(0), uint128(1 ether), uint128(10 ether)))
        );
        (uint128 per, uint128 total) = pool.depositLimit(address(0));
        assertEq(per, 1 ether, "ETH lowered at once");
        assertEq(total, 10 ether, "ETH lowered at once");
        bytes memory raise = abi.encodeCall(ShieldPoolCore.setDepositLimit, (address(0), AR_ETH_PER, AR_ETH_TOTAL));
        ControllerWallet(AR_SAFE).exec(address(guard), abi.encodeCall(VaultOwnerGuard.queueChange, (raise)));
        vm.expectRevert();
        ControllerWallet(AR_SAFE).exec(address(guard), abi.encodeCall(VaultOwnerGuard.executeChange, (raise)));
        vm.warp(block.timestamp + 3 days + 1);
        ControllerWallet(AR_SAFE).exec(address(guard), abi.encodeCall(VaultOwnerGuard.executeChange, (raise)));
        (per, total) = pool.depositLimit(address(0));
        assertEq(per, AR_ETH_PER, "raised back after the 3-day timelock");
        assertEq(total, AR_ETH_TOTAL, "raised back after the 3-day timelock");
    }

    /**
     * Why the stock guard is fine on Arbitrum One: a real post-quantum ETH deposit (pq-core's
     * shield proof, whose public inputs are a 0.001 ETH note), then ETH sent straight to the
     * vault. The Safe's sweep sends exactly the stray ETH; the note's ETH stays, and a second
     * sweep finds nothing.
     */
    function _arbSweepLeavesNotes(ShieldPoolPayments pool, VaultOwnerGuard guard) internal {
        bytes memory proof = vm.readFileBinary("test/fixtures/pq/shield.proof");
        bytes memory pub = vm.readFileBinary("test/fixtures/pq/shield.pub");
        assertEq(pub.length, 96, "three inputs: commitment, amount, asset");
        (bytes32 commitment, uint256 amount, uint256 asset) = abi.decode(pub, (bytes32, uint256, uint256));
        assertEq(asset, 0, "pq-core's shield proof is for ETH (address(0))");
        assertEq(amount, 0.001 ether, "a 0.001 ETH note");

        address payer = makeAddr("arbitrum payer");
        vm.deal(payer, 1 ether);
        vm.prank(payer);
        pool.shieldBound{value: amount}(address(0), amount, commitment, proof);
        assertEq(pool.deposited(address(0)), amount, "the note's ETH is counted");

        address stranger = makeAddr("sends ETH by mistake");
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(pool).call{value: 0.25 ether}("");
        assertTrue(ok, "the vault takes ETH sent straight to it");
        assertEq(address(pool).balance, amount + 0.25 ether);

        uint256 before = AR_TREASURY.balance;
        ControllerWallet(AR_SAFE).exec(address(guard), abi.encodeCall(VaultOwnerGuard.sweepStrayNative, (AR_TREASURY)));
        assertEq(AR_TREASURY.balance - before, 0.25 ether, "the sweep sends the stray ETH alone");
        assertEq(address(pool).balance, amount, "the note's ETH stays in the vault");
        assertEq(pool.deposited(address(0)), amount, "and still backs the note");
        vm.expectRevert(ShieldPoolCore.NothingToSweep.selector);
        ControllerWallet(AR_SAFE).exec(address(guard), abi.encodeCall(VaultOwnerGuard.sweepStrayNative, (AR_TREASURY)));
    }
}

/// The real Arbitrum One vault deploy, reading the circuit check from pq-core's sample output.
contract ArbitrumDeployHarness is DeployArbitrumMainnet {
    function _circuitCheckPath() internal pure override returns (string memory) {
        return "test/fixtures/pq/check-circuits.sample.txt";
    }

    function plan() external view returns (Plan memory) {
        return _plan(KEY);
    }

    function checkArbitrumPlan(Plan memory p) external view {
        _checkArbitrumPlan(p);
    }

    function checkArbitrumOwn(Plan memory p, address pool, address guard) external view {
        _checkArbitrumOwn(p, pool, guard);
    }
}

/// The real verifiers deploy, reading the circuit check from pq-core's sample output.
contract ArbitrumVerifiersHarness is DeployPQVerifiers {
    function _circuitCheckPath() internal pure override returns (string memory) {
        return "test/fixtures/pq/check-circuits.sample.txt";
    }
}
