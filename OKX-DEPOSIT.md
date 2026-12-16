# Base deposit investigation, 16 December 2026

Status: mitigation ready for review, exact extension failure unconfirmed. No wallet
was connected, no user transaction was signed or broadcast, and no funds moved.

## Evidence and limits

The recovered 15 December investigation reported that approval landed but the
deposit hash could not be found, latest/pending nonce stayed at 101, and the USDC
balance did not change. Those are historical observations, not a fresh replay.
The app omitted gas on Base; prior deposits reportedly used about 5.6M gas with
an 8.5M limit. A wallet estimation/pre-execution/broadcast failure is plausible,
but those observations do not identify which service failed.

[OKX extension transaction docs](https://web3.okx.com/onchainos/dev-docs/wallet/dapp-connect/chains/evm/web-send-transaction)
accept an explicit gas limit and describe automatic calculation when omitted.
They do not specify a large-calldata limit, Base broadcast endpoint or a guarantee
that a nonzero hash means a transaction reached a public RPC. We found no primary
source establishing the suspected 61 KB limit or this incident's cause. The
separate OKX Inscription Tool's 96 KB limit is not an extension-wide limit.

Comparisons do not establish that another wallet will succeed:

- [MetaMask transaction guide](https://support.metamask.com/transactions-and-gas/transactions/user-guide-transactions-and-failed-transactions/)
  distinguishes local pending transactions from transactions broadcast to the
  network. [Smart Transactions disclosures](https://support.metamask.io/manage-crypto/transactions/smart-transactions-risk-disclosures/)
  also describe a private mempool. Public visibility alone is not confirmation.
- [Rabby's provider implementation](https://github.com/RabbyHub/Rabby/blob/develop/src/background/controller/provider/controller.ts)
  has wallet-managed transaction and broadcast-watch services. We have not run
  this proof through Rabby or established a comparable payload limit.
- Coinbase Wallet's current extension-specific behavior for this payload was
  not verified. Coinbase hosted-wallet APIs and mobile bug reports cannot
  establish what its browser extension does. No wallet allowlist is justified.

## Change

Bound post-quantum deposits on Base and Ethereum now supply 8.5M gas, including
native-asset balance reservation. Approvals, legacy deposits and other networks
retain their prior limits. This removes dependence on wallet gas estimation for
these calls; it cannot bypass a separate wallet simulation or broadcast limit.
The page says “Waiting for network confirmation.” The existing three-minute
unknown-hash/unchanged-nonce guard remains. A hash is not displayed as success.

Separately, the RPC proxy accepts up to 512 KiB per body instead of 64 KiB. Hex
encoding doubles proof size: a 61 KB deposit needs about 122 KB, and a 150 KB send
about 300 KB. Base does not use this proxy, so this is not the cause of the Base
incident. Batch and method restrictions remain intact.

GloamProofStage cannot safely forward a shield as-is: the vault's deposit path
pulls tokens from msg.sender, which would become the staging contract. No deployed
contracts were changed, and no claim that staging solves deposits is made.

## Validation

Node 24, app worktree, 16 December: TypeScript `tsc --noEmit` and ESLint on all
changed TS/TSX files pass. Selftests pass: deposit wallet gas/reserves, timeout
(8), RPC proxy including large eth_call/eth_estimateGas (12), deposit scan (10),
and deposit pauses (23). The wallet gas selftest is added to CI. Dependencies are
ignored local symlinks to the reference worktree; no dependency manifest changed.

Still required to call the OKX issue fixed: reproduce using an isolated testnet
wallet and the extension version in question, retain its error/broadcast result
and network receipt, or obtain a diagnostic from the original attempt. Do not
retry the user's payment automatically. Review this as a mitigation, not a
verified resolution of the extension defect.
