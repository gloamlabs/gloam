import type { Metadata } from "next";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { joinNames, liveMainnetsSinceText } from "@/lib/mainnet";
import { SITE_MAINNET_COUNT, SITE_MAINNET_NAMES } from "@/lib/siteMainnets";
import { nativeTokenFor, shieldTokensFor, supportsNativeShield } from "@/lib/tokens";
import { DEFAULT_MAX_GAS_GWEI } from "@/lib/relay/gasCeiling";
import { NETWORK_KEYS, getNetwork, type NetworkKey } from "@/lib/networks";
import { MAINNET_PROOFS_SENTENCE, OLD_VAULTS_SENTENCE, PQ_MAINNET } from "@/lib/proofSystemCopy";
import { swapMainnets, swapRoutersOn, swapsPausedForMove } from "@/lib/vaultSwap";
import { GLOAM_OWNER, GLOAM_OWNER_SAFE, GLOAM_RELAYERS, GLOAM_TREASURY, MAINNET_POSEIDON_T3 } from "@/lib/contractDirectory";
import { ELYSIUM, ELYSIUM_FLAG, ELYSIUM_RPC_DISPLAY, ELYSIUM_TESTNET, ELYSIUM_TESTNET_FLAG } from "@/lib/elysium";
import { BNB } from "@/lib/bnb";
import { ARC } from "@/lib/arc";
import { ARBITRUM } from "@/lib/arbitrum";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { AppLink } from "@/components/AppLink";
import { RINGS_PAYROLL_NOTE, RINGS_PRIVACY_NOTE, SOLANA_CLAIM_LINKS_ENABLED, SOLANA_NAME, SOLANA_RINGS_ENABLED, SOLANA_RINGS_NETWORK, ringsAssets } from "@/lib/solanaRings/config";
import { STARKNET_ENABLED, starknetConfig } from "@/lib/starknetPrivacy/config";
import { STELLAR_PRIVACY_NOTE, STELLAR_TEAM_MAX, stellarAsset } from "@gloamtrade/sdk";
import { STELLAR_LIVE, STELLAR_VAULT } from "@/lib/stellarLive";
import { STARKNET_DOCS_NAME, STARKNET_DOCS_NOTE } from "../starknet/starknetDocs";

export const metadata: Metadata = {
  title: "Networks",
  description:
    `Gloam supports ${SITE_MAINNET_COUNT} (${SITE_MAINNET_NAMES}). Chain IDs, RPCs, vaults, assets, deposit limits, prices, and what is different on each chain.`,
};

const NETS = NETWORK_KEYS.map(getNetwork);
/** Every EVM mainnet with a vault in this build, and the ones that also keep an old vault. */
const MAINNETS = NETS.filter((n) => !n.testnet);
const MOVED = MAINNETS.filter((n) => n.proofSystem === "pq" && n.legacyVault);
const TESTNETS = NETS.filter((n) => n.testnet);

/** The public RPC to show for a mainnet. Elysium's may hold a key, so it is the redacted one (lib/elysium). */
const RPC: Partial<Record<NetworkKey, string | null>> = {
  "robinhood-mainnet": "https://rpc.mainnet.chain.robinhood.com",
  "tempo-mainnet": "https://rpc.tempo.xyz",
  "base-mainnet": "https://mainnet.base.org",
  "ethereum-mainnet": "https://rpc.mevblocker.io",
  "elysium-mainnet": ELYSIUM_RPC_DISPLAY,
  "bnb-mainnet": BNB?.rpcUrls[0] ?? null,
  "arc-mainnet": ARC?.rpcUrls[0] ?? null,
  "arbitrum-mainnet": ARBITRUM?.rpcUrls[0] ?? null,
};

const host = (url: string) => new URL(url).host;

/** An address, linked to its network's explorer. */
function Address({ k, at }: { k: NetworkKey; at: string }) {
  return (
    <a href={getNetwork(k).explorerAddress(at)} target="_blank" rel="noreferrer">
      <code>{at}</code>
    </a>
  );
}

export default function DocsNetworksPage() {
  return (
    <DocsLayout
      title="Networks"
      lede={`Gloam runs on ${SITE_MAINNET_NAMES}. This page has the chain IDs, vaults, assets and limits, and what is different on each network. Mostly for developers.`}
      quickLinks={[
        { href: "#mainnet", label: "Vault addresses" },
        { href: "#assets", label: "Assets" },
        { href: "#limits", label: "Limits and fees" },
        { href: "/verify#contracts", label: "Every contract, live" },
      ]}
    >
      <h2 id="mainnet">EVM mainnets</h2>
      <p>
        The EVM networks share one vault design, one set of circuits and one SDK. Live:{" "}
        {liveMainnetsSinceText()}.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Network</th>
              <th>Chain ID</th>
              <th>Vault</th>
              <th>From block</th>
              <th>RPC</th>
              <th>Explorer</th>
            </tr>
          </thead>
          <tbody>
            {MAINNETS.map((n) => (
              <tr key={n.key}>
                <td>{n.label}</td>
                <td>
                  <code>{n.chainId}</code>
                </td>
                <td>{n.pool ? <Address k={n.key} at={n.pool} /> : null}</td>
                <td>
                  <code>{n.deployBlock?.toString()}</code>
                </td>
                <td>
                  <code>{RPC[n.key]}</code>
                </td>
                <td>{n.pool ? host(n.explorerAddress(n.pool)) : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {MOVED.length > 0 && (
        <>
          <h3 id="old-vaults">Old vaults</h3>
          <p>
            {MAINNET_PROOFS_SENTENCE} {OLD_VAULTS_SENTENCE} The move router carries a note across.
          </p>
          <div className="overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th>Network</th>
                  <th>Old vault</th>
                  <th>From block</th>
                  <th>Move router</th>
                </tr>
              </thead>
              <tbody>
                {MOVED.map((n) => (
                  <tr key={n.key}>
                    <td>{n.label}</td>
                    <td>
                      <Address k={n.key} at={n.legacyVault!.pool} />
                    </td>
                    <td>
                      <code>{n.legacyVault!.deployBlock.toString()}</code>
                    </td>
                    <td>{n.moveRouter ? <Address k={n.key} at={n.moveRouter} /> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h3 id="swap-routers">Swap routers</h3>
      <p>
        The vaults have no swap code. <Link href="/docs/private-swaps">Private swaps</Link> go through a
        separate router that uses only the vault&apos;s normal calls.{" "}
        {swapsPausedForMove() ? "They are paused while balances move to the post-quantum vaults." : `They run on ${swapMainnets()}.`}
      </p>
      <ul className="[&_code]:break-all">
        {MAINNETS.flatMap((n) => {
          const r = swapRoutersOn(n.chainId)[0];
          return r
            ? [
                <li key={n.key}>
                  <strong>{n.label}:</strong> <Address k={n.key} at={r.address} />
                </li>,
              ]
            : [];
        })}
      </ul>
      <p>
        Payment-message boards, owner guards, earlier routers and the rest are on{" "}
        <Link href="/verify#contracts">/verify</Link>, read live from the chain, with a CSV.
      </p>

      <h2 id="assets">Assets</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Network</th>
              <th>Asset</th>
              <th>Address</th>
              <th>Decimals</th>
            </tr>
          </thead>
          <tbody>
            {MAINNETS.flatMap((n) => [
              ...shieldTokensFor(n.chainId).map((t) => (
                <tr key={`${n.key}-${t.address}`}>
                  <td>{n.label}</td>
                  <td>
                    {t.symbol === "GLOAM" ? "$GLOAM" : t.symbol}
                    {t.delisted ? " (no new deposits)" : ""}
                    {t.opensWithLimit ? " (opens once the vault has a limit for it)" : ""}
                  </td>
                  <td>
                    <code>{t.address}</code>
                  </td>
                  <td>{t.decimals}</td>
                </tr>
              )),
              ...(supportsNativeShield(n.chainId)
                ? [
                    <tr key={`${n.key}-native`}>
                      <td>{n.label}</td>
                      <td>{nativeTokenFor(n.chainId).symbol}</td>
                      <td>Native, no token address</td>
                      <td>18</td>
                    </tr>,
                  ]
                : []),
            ])}
          </tbody>
        </table>
      </div>
      <ul>
        <li>
          <strong>No new deposits</strong> of AI, ORBIO, PONS or CASHCAT. A balance you already hold still
          sends, cashes out or swaps to USDG.
        </li>
        <li>
          <strong>EURC is a euro stablecoin.</strong> The app never counts it as a dollar.
        </li>
        <li>
          <strong>Issuers can freeze their coins,</strong> the vault&apos;s balance included. See{" "}
          <Link href="/docs/privacy-model#issuers">stablecoin issuers</Link>.
        </li>
      </ul>

      <h2 id="limits">Limits and fees</h2>
      <p>
        Each vault sets a limit per asset: one for a single deposit and one for the total it holds.
        Private payments and cash outs are never limited. Most assets have no limit today. These do:
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Network</th>
              <th>Asset</th>
              <th>Per deposit</th>
              <th>In total</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Robinhood Chain</td>
              <td>ETH</td>
              <td>11</td>
              <td>110</td>
            </tr>
            {ELYSIUM && (
              <>
                <tr>
                  <td>Elysium</td>
                  <td>USDC</td>
                  <td>500</td>
                  <td>25,000</td>
                </tr>
                <tr>
                  <td>Elysium</td>
                  <td>HYPE</td>
                  <td>12</td>
                  <td>600</td>
                </tr>
                <tr>
                  <td>Elysium</td>
                  <td>KNTQ</td>
                  <td>1,400</td>
                  <td>70,000</td>
                </tr>
                <tr>
                  <td>Elysium</td>
                  <td>CLOAK</td>
                  <td>10,000,000</td>
                  <td>100,000,000</td>
                </tr>
              </>
            )}
            {BNB && (
              <tr>
                <td>BNB Chain</td>
                <td>BDX</td>
                <td>100,000</td>
                <td>2,000,000</td>
              </tr>
            )}
            {ARBITRUM && (
              <tr>
                <td>Arbitrum One</td>
                <td>ETH</td>
                <td>11</td>
                <td>110</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p>
        <Link href="/compliance#assets">Compliance</Link> reads the live limits from each vault, and the app
        shows the room left before you sign. Raising a limit waits a public 3-day timelock; lowering one is
        immediate.
      </p>
      <ul>
        <li>
          <strong>Free:</strong> direct deposits and private payments.
        </li>
        <li>
          <strong>{CASH_OUT_FEE_PERCENT}:</strong> a cash out, kept by the vault. A{" "}
          <Link href="/docs/private-swaps#costs">private swap</Link> pays the same, plus a price buffer.
        </li>
        <li>
          <strong>The bridge&apos;s fees:</strong> money{" "}
          <Link href="/docs/bridge#costs">brought in from another chain</Link>.
        </li>
      </ul>

      <h2 id="accounts">Gloam&apos;s accounts</h2>
      <ul className="[&_code]:break-all">
        <li>
          <strong>Owner Safe</strong> (2 of 3), <code>{GLOAM_OWNER_SAFE}</code>. Runs the owner guard on each
          mainnet vault{ELYSIUM ? <>, except on Elysium, where the owner wallet <code>{GLOAM_OWNER}</code> runs it</> : null}.{" "}
          <Link href="/docs/threat-model#owner">What it can change</Link>.
        </li>
        <li>
          <strong>Treasury,</strong> <code>{GLOAM_TREASURY}</code>. Receives cash-out fees and what a swap&apos;s
          price buffer leaves.
        </li>
        <li>
          <strong>Relayer,</strong> <code>{GLOAM_RELAYERS[0]}</code>. Sends proven transactions and pays the gas. It
          can&apos;t move or redirect money.
        </li>
        <li>
          <strong>PoseidonT3</strong> on every mainnet, <code>{MAINNET_POSEIDON_T3}</code>
        </li>
      </ul>

      <h2 id="notes">What is different on each chain</h2>
      <p>
        Rebuilding a vault&apos;s tree needs its logs from the first block, so use your own RPC if you sync
        often. Each public RPC has its own limits, below. The SDK&apos;s{" "}
        <code>gloamReadTransport(network)</code> handles the ones that keep only recent logs.
      </p>

      <h3 id="robinhood">Robinhood Chain</h3>
      <ul>
        <li>An Arbitrum Orbit L2. Gas is ETH.</li>
        <li>
          You can add USDG, $GLOAM and ETH. Stock tokens, WETH and the other swap tokens come in only through a
          private swap.
        </li>
        <li>ETH and WETH are separate balances in the vault. A swap can start from or land in either.</li>
      </ul>

      <h3 id="tempo">Tempo</h3>
      <ul>
        <li>
          <strong>No native value.</strong> Tempo doesn&apos;t carry value in <code>msg.value</code>, and gas is
          paid in a stablecoin. A deposit always moves a token with <code>transferFrom</code>.
        </li>
        <li>
          <strong>6 decimals,</strong> not 18.
        </li>
        <li>
          <strong>30M gas cap per transaction.</strong> Proof checks are heavy, so keep your gas multiplier low (we
          use about 1.12x) or an estimate can overshoot the cap.
        </li>
        <li>
          <strong>The testnet faucet is an RPC method,</strong> <code>tempo_fundAddress</code>.
        </li>
      </ul>

      <h3 id="base">Base</h3>
      <ul>
        <li>
          <strong>Logs.</strong> Base&apos;s own public RPCs refuse <code>eth_getLogs</code> on mainnet and cap it at
          200 blocks on Sepolia. Gloam reads through publicnode, 50,000 blocks at a time.
        </li>
        <li>USDT there is Tether bridged from Ethereum. USDC and EURC are Circle&apos;s own.</li>
      </ul>

      <h3 id="ethereum">Ethereum</h3>
      <ul>
        <li>
          <strong>Gas.</strong> The relay waits while gas is above {DEFAULT_MAX_GAS_GWEI[1]} gwei, and says so. A cash
          out for later still schedules and goes once gas drops. With Hide my wallet off, you send and pay your own
          gas.
        </li>
        <li>
          <strong>USDT approvals.</strong> Tether refuses to change one non-zero approval into another, so a deposit
          can need two: back to zero, then the exact amount. The SDK&apos;s <code>approvalSteps</code> gives the calls.
        </li>
        <li>
          <strong>Logs.</strong> Most public RPCs serve few blocks a read. Gloam uses MEV Blocker, 10,000 at a time.
        </li>
      </ul>

      {ELYSIUM_FLAG && (
        <>
          <h3 id="elysium">Elysium</h3>
          {ELYSIUM ? (
            <ul>
              <li>Kinetiq&apos;s Hyperliquid L2, an Arbitrum Orbit chain. Gas is HYPE.</li>
              <li>
                <strong>Logs.</strong> Blocks come about every 100 ms, and the public RPCs cap a read at 10,000 logs, not
                at a block range.
              </li>
              <li>You can bring money over into USDC there through Relay, or swap HYPE into it.</li>
            </ul>
          ) : (
            <p>
              Coming. Elysium is Kinetiq&apos;s Hyperliquid L2, with HYPE as its gas coin. It is not live yet, so the app
              does not offer it.
            </p>
          )}
        </>
      )}

      {BNB && (
        <>
          <h3 id="bnb">BNB Chain</h3>
          <ul>
            <li>
              <strong>USDT and USDC have {BNB.usdt.decimals} decimals there,</strong> not 6. BDX has {BNB.bdx.decimals}.
              Gas is BNB, and the relay waits while it is above {DEFAULT_MAX_GAS_GWEI[56]} gwei.
            </li>
            <li>
              <strong>Logs.</strong> The public RPCs keep about a day and answer an empty list for older blocks. Use an
              RPC that keeps them all. <code>gloamReadTransport(network)</code> refuses an empty answer the chain
              does not back, so missing history fails loudly.
            </li>
          </ul>
        </>
      )}

      {ARC && (
        <>
          <h3 id="arc">Arc</h3>
          <ul>
            <li>
              Circle&apos;s stablecoin chain. A wallet&apos;s USDC is also its gas coin: 18 decimals natively,{" "}
              {ARC.usdc.decimals} through its token contract. The vault takes it only through the contract, so a
              deposit is an approve and a deposit like any token.
            </li>
            <li>
              <strong>The owner guard has no sweep,</strong> because the vault&apos;s native balance is the USDC behind
              its notes.
            </li>
            <li>
              <strong>Logs.</strong> The public RPC keeps them all and reads up to 9,999 blocks at a time.
            </li>
            <li>No private swaps yet, and no Gloam testnet.</li>
          </ul>
        </>
      )}

      {ARBITRUM && (
        <>
          <h3 id="arbitrum">Arbitrum One</h3>
          <ul>
            <li>
              <strong>Size.</strong> A transaction can hold 95,000 bytes. A deposit&apos;s proof (about 61 KB) fits in
              one. A cash out or private payment (about 152 KB) goes in parts through <code>GloamProofStage</code>.
            </li>
            <li>
              <strong>Gas</strong> also pays for posting those bytes to Ethereum, so it moves with Ethereum&apos;s fees.
            </li>
            <li>
              <strong>Logs.</strong> The public RPC keeps them all, over up to 10,000,000 blocks and 10,000 logs a read.
            </li>
            <li>Bridged USDC.e is a different token and is not listed. No private swaps yet, and no Gloam testnet.</li>
          </ul>
        </>
      )}

      {SOLANA_RINGS_ENABLED && (
        <>
          <h2 id="solana">{SOLANA_NAME}</h2>
          <p>
            Gloam has no vault of its own here. It runs through Helius Privacy
            Rings, on the open Default Ring, with Gloam&apos;s account layer on
            top. Your private account is its own key, opened by a signature
            from your main wallet, so the main wallet stays out of your
            payments. {RINGS_PRIVACY_NOTE}
          </p>
          <ul>
            <li>
              <strong>Assets</strong> on Solana {SOLANA_RINGS_NETWORK === "devnet" ? "devnet" : "mainnet"}:{" "}
              {joinNames(ringsAssets().map((a) => a.symbol))}
            </li>
            {ringsAssets()
              .filter((a) => a.mint)
              .map((a) => (
                <li key={a.id}>
                  <strong>{a.symbol} mint</strong>, <code>{a.mint}</code>
                  {a.note ? <>. {a.note}</> : null}
                </li>
              ))}
            <li>
              <strong>What shows:</strong> adding money shows your wallet, the
              token and the amount. A private payment shows the two private
              accounts it moves between, not the token or the amount. A cash
              out shows the address it goes to, the token and the amount.
            </li>
            <li>
              <strong>Who makes the proof:</strong> Helius&apos;s prover, in an
              attested enclave that sees the payment&apos;s details. On the EVM
              networks, proofs are made on your device.
            </li>
            <li>
              <strong>Payroll.</strong> {RINGS_PAYROLL_NOTE}
              {SOLANA_CLAIM_LINKS_ENABLED && " A person with no address gets a claim link."}
            </li>
            {SOLANA_CLAIM_LINKS_ENABLED && (
              <li>
                <strong>Claim links:</strong> each a one-time private account whose
                key rides in the link. Paying it and claiming it both show on Solana
                like any private payment: the accounts, not the token or the
                amount. Until someone claims it, you can take it back under Sent
                links.
              </li>
            )}
            <li>
              <strong>Payment requests:</strong> a link that fills in Pay with
              your private address, the token and the amount. Nothing about it
              goes on chain.
            </li>
            <li>
              <strong>Fees:</strong> Gloam&apos;s relay pays the Solana network
              fees, so a private account never needs SOL of its own.
            </li>
            <li>
              <strong>Not on Solana:</strong> proof of funds or payment,
              {SOLANA_CLAIM_LINKS_ENABLED ? " and private swaps." : " private swaps and claim links."}
            </li>
            <li>
              <strong>In the app:</strong> <AppLink href="/app/solana">/app/solana</AppLink>
            </li>
          </ul>
        </>
      )}

      {STARKNET_ENABLED && <StarknetSection />}

      {STELLAR_VAULT && STELLAR_LIVE && <StellarSection vault={STELLAR_VAULT.contract} />}

      <h2 id="testnets">Testnets</h2>
      <p>
        For practice and for building, with test funds only. Faucets and limits are in the{" "}
        <Link href="/docs/testnet">testnet guide</Link>.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Network</th>
              <th>Chain ID</th>
              <th>Vault</th>
              <th>From block</th>
              <th>Proofs</th>
            </tr>
          </thead>
          <tbody>
            {TESTNETS.map((n) => (
              <tr key={n.key}>
                <td>{n.label} testnet</td>
                <td>
                  <code>{n.chainId}</code>
                </td>
                <td>{n.pool ? <Address k={n.key} at={n.pool} /> : null}</td>
                <td>
                  <code>{n.deployBlock?.toString()}</code>
                </td>
                <td>{n.proofSystem === "pq" ? "Post-quantum" : n.ceremony === "production" ? "Groth16, final keys" : "Groth16, development keys"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p id="ethereum-sepolia">
        <strong>Ethereum Sepolia reads.</strong> publicnode is at the chain head but keeps only about the last 10,000
        blocks. Tenderly&apos;s public gateway keeps the whole history but can trail by a minute or two.{" "}
        <code>gloamReadTransport(network)</code> splits reads between them.
      </p>
      {ELYSIUM_TESTNET_FLAG && !ELYSIUM_TESTNET && <p id="elysium-testnet">An Elysium testnet vault is coming.</p>}

      <h2 id="prices">Prices</h2>
      <p>
        Gloam uses no on-chain price oracle: nothing in the contracts reads Chainlink, Pyth or RedStone. We
        won&apos;t claim oracle security until a feed is on chain and checked.
      </p>
      <ul>
        <li>
          <strong>Prices you see in the app are for display only.</strong> They come from CoinGecko for ETH and other
          tokens, from DEX Screener for tokens CoinGecko doesn&apos;t list, and from Yahoo Finance for stocks.
        </li>
        <li>
          <strong>A private swap&apos;s price is the pool&apos;s own:</strong> the Uniswap v4 quoter, or Tempo&apos;s
          stablecoin exchange on Tempo. You get at least the amount you agreed to, or the swap reverts.
        </li>
      </ul>
      {PQ_MAINNET ? null : <p>Mainnet proofs use the final keys from the 13-contributor ceremony.</p>}
    </DocsLayout>
  );
}

/** Gloam on Stellar: its vault, asset and what shows, only while its mainnet is on (lib/stellarLive). */
function StellarSection({ vault }: { vault: string }) {
  return (
    <>
      <h2 id="stellar">Stellar</h2>
      <p>
        Gloam&apos;s own vault, a Soroban contract that checks hash-based proofs made on your device.{" "}
        {STELLAR_PRIVACY_NOTE}
      </p>
      <ul>
        <li>
          <strong>Vault:</strong> <code>{vault}</code>
        </li>
        <li>
          <strong>USDC:</strong> <code>{stellarAsset("USDC")?.address}</code>
        </li>
        <li>
          <strong>Fees:</strong> private payments and payroll are free. A cash out costs {CASH_OUT_FEE_PERCENT}.
        </li>
        <li>
          <strong>Payroll:</strong> up to {STELLAR_TEAM_MAX} people in one transaction, all paid or none.
        </li>
        <li>
          <strong>More:</strong> <Link href="/docs/stellar">Stellar in full</Link>
        </li>
      </ul>
    </>
  );
}

/** Gloam on Starknet: its pool, asset and what shows, only while Starknet is on (lib/starknetPrivacy/config). */
function StarknetSection() {
  const cfg = starknetConfig();
  const token = cfg.tokens[0] ?? null;
  return (
    <>
      <h2 id="starknet">{STARKNET_DOCS_NAME}</h2>
      <p>
        Gloam has no vault of its own here. It runs on Starknet&apos;s
        privacy pool (STRK20), with Gloam&apos;s account layer and relay on top.{" "}
        {STARKNET_DOCS_NOTE}
      </p>
      <ul>
        {cfg.pool && (
          <li>
            <strong>Pool:</strong> <code>{cfg.pool}</code> (chain id <code>{cfg.chainId}</code>)
          </li>
        )}
        {token && (
          <li>
            <strong>{token.symbol}</strong>, <code>{token.address}</code>
          </li>
        )}
        <li>
          <strong>Fees:</strong> Gloam&apos;s relay pays Starknet&apos;s fees. On
          mainnet each add, payment and cash out pays Gloam&apos;s relay fee of
          0.25 USDC inside its proof.
        </li>
        <li>
          <strong>Payment requests:</strong> a link that fills in Pay with your
          private account and the amount. Nothing about it goes on chain.
        </li>
        <li>
          <strong>Not on Starknet:</strong> proof of funds or payment, and private swaps.
        </li>
        <li>
          <strong>More:</strong> <Link href="/docs/starknet">{STARKNET_DOCS_NAME} in full</Link>
        </li>
      </ul>
    </>
  );
}
