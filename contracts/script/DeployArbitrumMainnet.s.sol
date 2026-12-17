// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVaultDeploy} from "./PQVaultDeploy.sol";
import {ShieldPoolPayments} from "../src/ShieldPoolPayments.sol";

interface IERC20Decimals {
    function decimals() external view returns (uint8);
}

/**
 * Gloam on Arbitrum One (mainnet, chain id 42161, gas paid in ETH), born
 * post-quantum. Arbitrum One has no old vault, so there is nothing to move: its
 * one vault is the post-quantum vault every other EVM mainnet moved to on 8 and
 * 9 December 2026. The same ShieldPoolPayments source (its runtime code byte for
 * byte the other chains'), pq-core's hash-based verifiers
 * (script/DeployPQVerifiers.s.sol, run first), each behind a PQInputCheck, the
 * spend pair behind a DualProofVerifier, and the vault owned by its guard from
 * the deploy, so its proof checkers can never be replaced and its ownership can
 * never move. No move router (script/PQVaultDeploy.sol skips it when the plan
 * names no old vault). Settings: "arbitrum-mainnet" in deployments/pq-plan.json.
 *
 * The USER runs this. It is NOT executed by CI or by any agent. Runbook: DEPLOY-ARBITRUM.md.
 *
 * What the plan must be, checked before anything is simulated:
 *  - no old vault;
 *  - exactly three assets: ETH (the native coin, address(0)), USDC
 *    0xaf88d065e77c8cC2239327C5EDb3A432268e5831 (Circle's native USDC, 6 decimals)
 *    and USDT0 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9 (6 decimals);
 *  - ETH capped (not type(uint128).max), with a per-deposit limit of at least one
 *    whole ETH, so a limit written in another token's decimals is refused;
 *  - each stablecoin's per-deposit limit at least one whole unit (1e6);
 *  - the mainnet fee, 0.5% to the treasury.
 *
 * The guard is the stock VaultOwnerGuard. Unlike Arc, ETH here is a real native
 * coin and the vault counts native deposits in deposited[address(0)], so
 * sweepStrayNative can only send ETH above what backs notes and owed fees
 * (test/DeployArbitrum.t.sol proves a sweep leaves every note's ETH in place).
 * The read-back checks the native coin is listed with the plan's cap and the
 * guard is VaultOwnerGuard (its code has sweepStrayNative).
 *
 * Where it lands, from the deployer 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60
 * (nonce 0 on Arbitrum One, checked 17 December 2026; DEPLOY-ARBITRUM.md has the
 * whole table): PoseidonT3 at nonce 0, the verifiers at nonces 1 to 17, then this
 * script's 16 transactions at nonces 18 to 33: the vault at nonce 22,
 * 0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210, and its guard at nonce 29,
 * 0x984277ab3BF691b1d52CA3d08a826f674354047c.
 * Deployed already (the plan's arbitrum-mainnet.pqVault has code): a rerun stops
 * before it reads a key. GLOAM_ALLOW_REDEPLOY=1 is only for a second vault on purpose.
 *
 *   source arbitrum-mainnet-env.sh vault    # the verifiers, the plan and the key read hidden
 *   forge script script/DeployArbitrumMainnet.s.sol:DeployArbitrumMainnet --rpc-url $RPC_URL            # dry run
 *   forge script script/DeployArbitrumMainnet.s.sol:DeployArbitrumMainnet --rpc-url $RPC_URL --broadcast --slow
 *
 * After: the memo board, GloamProofStage, the Safe's acceptController() on the
 * guard, then arbitrum-mainnet-after-deploy.sh reads it all back and writes the
 * pool and its block into packages/sdk/src/arbitrum.ts.
 */
contract DeployArbitrumMainnet is PQVaultDeploy {
    /// @notice Arbitrum One.
    uint256 public constant ARBITRUM_ONE = 42161;

    /// @notice Circle's native USDC on Arbitrum One, 6 decimals.
    address public constant USDC = 0xaf88d065e77c8cC2239327C5EDb3A432268e5831;

    /// @notice USDT0 on Arbitrum One (the OFT behind Arbitrum's USDT), 6 decimals.
    address public constant USDT0 = 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9;

    /// @notice The plan's key in deployments/pq-plan.json.
    string public constant KEY = "arbitrum-mainnet";

    function run() external {
        require(block.chainid == ARBITRUM_ONE, "wrong chain for this script");
        _checkArbitrumPlan(_plan(KEY));
        _run(KEY);
    }

    /**
     * @dev Arbitrum One's plan, before anything is simulated: no old vault, ETH,
     *      USDC and USDT0 and nothing else, ETH capped with a limit in wei, each
     *      stablecoin's per-deposit limit at least one whole unit, and the mainnet
     *      fee to the treasury.
     */
    function _checkArbitrumPlan(Plan memory p) internal view {
        require(p.chainId == ARBITRUM_ONE, "the plan's arbitrum-mainnet is not chain 42161");
        require(p.oldVault == address(0), "Arbitrum One has no old vault: the plan must name none");
        require(p.assets.length == 3, "the plan must list ETH, USDC and USDT0 on Arbitrum One");
        bool eth;
        bool usdc;
        bool usdt0;
        for (uint256 i = 0; i < p.assets.length; i++) {
            address a = p.assets[i];
            if (a == address(0)) {
                eth = true;
                require(
                    p.total[i] < type(uint128).max && p.perDeposit[i] < type(uint128).max,
                    "ETH must be capped on Arbitrum One: set its perDeposit and total in wei"
                );
                require(p.perDeposit[i] >= 1 ether, "ETH's per-deposit limit is under one whole ETH: limits are in wei");
            } else if (a == USDC || a == USDT0) {
                if (a == USDC) usdc = true;
                else usdt0 = true;
                require(a.code.length > 0, "a stablecoin in the plan has no code here");
                uint8 dec = IERC20Decimals(a).decimals();
                require(dec == 6, "USDC and USDT0 on Arbitrum One have 6 decimals");
                require(
                    p.perDeposit[i] >= 10 ** uint256(dec),
                    "a stablecoin's per-deposit limit is under one whole unit: limits must be in 6 decimals"
                );
            } else {
                revert("the plan lists a token that is not ETH, USDC or USDT0");
            }
        }
        require(eth && usdc && usdt0, "the plan must list ETH, USDC and USDT0 on Arbitrum One");
        require(
            p.feeBps == 50 && p.feeRecipient == p.treasury, "Arbitrum One takes the mainnet fee: 0.5% to the treasury"
        );
    }

    /// @dev The shared read-back, then Arbitrum One's own: ETH listed with its cap, and the stock guard.
    function _check(Plan memory p, Verifiers memory v, Deployed memory d, address deployer)
        internal
        view
        virtual
        override
    {
        super._check(p, v, d, deployer);
        _checkArbitrumOwn(p, address(d.pool), address(d.guard));
    }

    /// @dev ETH is listed with the plan's cap (never unlimited), and the guard is VaultOwnerGuard.
    function _checkArbitrumOwn(Plan memory p, address pool, address guard) internal view {
        (uint128 per, uint128 total) = ShieldPoolPayments(payable(pool)).depositLimit(address(0));
        require(per > 0 && total < type(uint128).max, "ETH is not listed with a cap");
        for (uint256 i = 0; i < p.assets.length; i++) {
            if (p.assets[i] == address(0)) {
                require(per == p.perDeposit[i] && total == p.total[i], "ETH's limit differs from the plan");
            }
        }
        require(
            _hasSelector(guard.code, bytes4(keccak256("sweepStrayNative(address)"))),
            "the guard's code has no sweepStrayNative: it is not the stock VaultOwnerGuard"
        );
    }

    /// @dev Whether `code` pushes `sel` as a PUSH4 (how the dispatcher compares a selector).
    function _hasSelector(bytes memory code, bytes4 sel) internal pure returns (bool) {
        for (uint256 i = 0; i + 4 < code.length; i++) {
            if (
                code[i] == 0x63 && code[i + 1] == sel[0] && code[i + 2] == sel[1] && code[i + 3] == sel[2]
                    && code[i + 4] == sel[3]
            ) return true;
        }
        return false;
    }
}
