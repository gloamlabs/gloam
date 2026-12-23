// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";

/// @notice The part of the live vault (ShieldPoolPayments) this script reads.
interface IVaultLimits {
    function owner() external view returns (address);
    function depositLimit(address asset) external view returns (uint128 perDeposit, uint128 total);
    function changeEta(bytes32 id) external view returns (uint256);
    function setDepositLimit(address asset, uint128 perDeposit, uint128 total) external;
}

/// @notice The vault's owner on Elysium (VaultOwnerGuard), run by the owner wallet.
interface IGuard {
    function controller() external view returns (address);
    function queueChange(bytes calldata call) external returns (bytes32 id, uint256 eta);
    function executeChange(bytes calldata call) external;
}

interface IERC20Meta {
    function decimals() external view returns (uint8);
    function symbol() external view returns (string memory);
}

/**
 * Lists $VEYLORA on Elysium's post-quantum vault with no deposit limit
 * (perDeposit = total = type(uint128).max, which the app, SDK and MCP read as no
 * limit), through the vault's 3-day public timelock. Until it lands, VEYLORA has a
 * zero limit and the vault refuses it as a deposit.
 *
 * VEYLORA (0xdc81d7174281d124613b2f3add080077f776575d) is an EIP-1167 proxy to
 * 0x10b0292fb853966d3039d80bbef98b1a9507f55f, 18 decimals, about 1,000,000,000
 * supply, launched on Montra. Checked on 17 Dec 2026 with a simulated transfer
 * into the vault: the vault received the exact amount (no transfer tax), and
 * plain transfers between accounts work. The vault also refuses any short
 * receipt on its own (FeeOnTransferNotSupported).
 *
 * Only the post-quantum vault: new deposits go there. The original Elysium vault
 * keeps VEYLORA at 0 / 0.
 *
 * The USER runs this. It is NOT executed by CI or by any agent.
 * --interactives 1 makes forge ask for the owner key; nothing is stored.
 *
 *   cd contracts
 *   S=script/QueueVeylora.s.sol:QueueVeylora
 *   RPC=https://rpc.elysium.kinetiq.xyz
 *   OWNER=0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8
 *
 * Step 1, now: queue (a public ChangeQueued event).
 *   forge script $S --sig "queue()" --rpc-url $RPC --sender $OWNER --interactives 1 --broadcast
 *
 * Step 2, 3 days later (within the 14-day grace window): execute.
 *   forge script $S --sig "execute()" --rpc-url $RPC --sender $OWNER --interactives 1 --broadcast
 *
 * Any time, no key, nothing sent:
 *   forge script $S --sig "status()" --rpc-url $RPC
 *
 * Once the limit is above 0 the app offers VEYLORA on Elysium, with no deploy.
 */
contract QueueVeylora is Script {
    uint256 constant ELYSIUM = 99901;

    /// @notice Elysium's post-quantum vault and its guard (controller: the owner wallet).
    address constant VAULT = 0x10c4B04c78C9d4713877f36F0dEd13ac61F487e1;
    address constant GUARD = 0xC476553eD6D41CeFf5C298AA70A66573077dDAc3;
    address constant OWNER = 0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8;

    address constant VEYLORA = 0xDC81D7174281d124613b2F3ADd080077F776575D;
    uint128 constant MAX = type(uint128).max;

    uint256 constant GRACE = 14 days;

    function call_() public pure returns (bytes memory) {
        return abi.encodeCall(IVaultLimits.setDepositLimit, (VEYLORA, MAX, MAX));
    }

    function _check() internal view {
        require(block.chainid == ELYSIUM, "point --rpc-url at Elysium mainnet (99901)");
        require(IVaultLimits(VAULT).owner() == GUARD, "vault owner is not the guard");
        require(IGuard(GUARD).controller() == OWNER, "guard controller is not the owner wallet");
        require(IERC20Meta(VEYLORA).decimals() == 18, "VEYLORA decimals changed");
        require(
            keccak256(bytes(IERC20Meta(VEYLORA).symbol())) == keccak256("VEYLORA"),
            "VEYLORA symbol changed"
        );
    }

    function queue() external {
        _check();
        bytes memory c = call_();
        uint256 eta = IVaultLimits(VAULT).changeEta(keccak256(c));
        if (eta != 0) {
            console2.log("already queued, executable from", eta);
            return;
        }
        vm.startBroadcast(OWNER);
        (, uint256 newEta) = IGuard(GUARD).queueChange(c);
        vm.stopBroadcast();
        console2.log("queued VEYLORA no-limit, executable from (unix)", newEta);
    }

    function execute() external {
        _check();
        bytes memory c = call_();
        uint256 eta = IVaultLimits(VAULT).changeEta(keccak256(c));
        require(eta != 0, "not queued");
        require(block.timestamp >= eta, "timelock not over yet");
        require(block.timestamp <= eta + GRACE, "grace window passed: queue again");
        vm.startBroadcast(OWNER);
        IGuard(GUARD).executeChange(c);
        vm.stopBroadcast();
        (uint128 per, uint128 total) = IVaultLimits(VAULT).depositLimit(VEYLORA);
        require(per == MAX && total == MAX, "limit did not land");
        console2.log("VEYLORA listed with no limit");
    }

    function status() external view {
        _check();
        (uint128 per, uint128 total) = IVaultLimits(VAULT).depositLimit(VEYLORA);
        console2.log("live perDeposit", per);
        console2.log("live total", total);
        console2.log("queued eta (0 = not queued)", IVaultLimits(VAULT).changeEta(keccak256(call_())));
    }
}
