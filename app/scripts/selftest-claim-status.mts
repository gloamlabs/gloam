/**
 * Self-test: a claim link says whether it can be claimed before anyone taps
 * (lib/claimStatus), and opening one leads to one screen with one button.
 *
 * On 22 Dec 2026 someone wrote that a claim link left them "scrolling through
 * the website looking for whether the claim link is valid or not". A link only
 * carries what its sender put in it, so a claimed one, and one nobody ever
 * paid, looked exactly like a good one until the claim failed.
 *
 *  - ready, claimed and empty come from the vault: the note's commitment and
 *    nullifier are worked out from the link's own secret, amount and asset
 *  - anything that can't be told (another contract, another chain, a link that
 *    disagrees with itself, a read that failed or took too long) is "unknown",
 *    and an unknown link can still be claimed: never a guess that it is dead
 *  - the app's screen is the amount and one button on every network, and it
 *    never offers to claim what isn't there
 *  - Cash out draws no line under its amount, and the other fields keep theirs
 * No network.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-claim-status.mts
 */
import "./browser-shim.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fieldToHex, hexToField } from "@gloamtrade/sdk";
import type { Address, Hex } from "viem";
import { readClaimStatus, type ClaimFields, type ClaimReads } from "../src/lib/claimStatus";
import { CLAIM_STATE_HELP, CLAIM_STATE_TITLE, claimable } from "../src/lib/claimStatusCopy";
import { getNetwork } from "../src/lib/networks";
import { noteCommitmentPoseidon, noteNullifierPoseidon } from "../src/lib/notePoseidon";

let n = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  n++;
};

// ---------------------------------------------------------------- what a link holds

const net = getNetwork("base-mainnet");
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const secret = `0x${"12".repeat(31).padStart(64, "0")}` as Hex;
const amount = 5_000_000n;
const pack: ClaimFields = { chainId: net.chainId, pool: net.pool!, asset: USDC, amountWei: String(amount), secret };

const commitment = fieldToHex(await noteCommitmentPoseidon(hexToField(secret), amount, USDC)) as Hex;
const nullifier = fieldToHex(await noteNullifierPoseidon(hexToField(secret), hexToField(commitment))) as Hex;

/** A vault holding `seen`, with `spent` spent. Records what it was asked. */
function vault(seen: Hex[], spent: Hex[]) {
  const asked: string[] = [];
  const reads: ClaimReads = {
    isSpent: async (x) => (asked.push(`spent ${x}`), spent.includes(x)),
    seen: async (x) => (asked.push(`seen ${x}`), seen.includes(x)),
  };
  return { reads, asked };
}

{
  const v = vault([commitment], []);
  ok((await readClaimStatus(pack, net, v.reads)) === "ready", "paid and unclaimed: ready");
  ok(v.asked.includes(`seen ${commitment}`) && v.asked.includes(`spent ${nullifier}`), "read by the note the link itself works out to");
}
ok((await readClaimStatus(pack, net, vault([commitment], [nullifier]).reads)) === "claimed", "spent: already claimed");
ok((await readClaimStatus(pack, net, vault([], []).reads)) === "empty", "never paid, or not there yet: empty");
ok((await readClaimStatus({ ...pack, amountWei: "500000000" }, net, vault([commitment], []).reads)) === "empty", "a link that says more than was paid is not ready: its note is not in the vault");
ok((await readClaimStatus({ ...pack, amountWei: "0" }, net, vault([commitment], []).reads)) === "empty", "nothing is nothing");
ok((await readClaimStatus({ ...pack, commitment }, net, vault([commitment], []).reads)) === "ready", "the link's own commitment, when it agrees");

// Can't be told: never a guess either way, and nothing is asked of a contract Gloam doesn't run.
{
  const v = vault([commitment], []);
  ok((await readClaimStatus({ ...pack, pool: "0x000000000000000000000000000000000000dEaD" }, net, v.reads)) === "unknown", "another contract is not believed");
  ok((await readClaimStatus({ ...pack, chainId: 1 }, net, v.reads)) === "unknown", "another network's link is not read on this one");
  ok((await readClaimStatus({ ...pack, commitment: `0x${"11".repeat(32)}` }, net, v.reads)) === "unknown", "a link that disagrees with itself");
  ok((await readClaimStatus({ ...pack, secret: "nonsense" }, net, v.reads)) === "unknown", "a secret that isn't one");
  ok(v.asked.length === 0, "and none of those read anything");
}
const down: ClaimReads = { isSpent: () => Promise.reject(new Error("down")), seen: async () => true };
ok((await readClaimStatus(pack, net, down)) === "unknown", "a read that failed");
const never: ClaimReads = { isSpent: () => new Promise<boolean>(() => {}), seen: async () => true };
{
  const t0 = Date.now();
  ok((await readClaimStatus(pack, net, never, 60)) === "unknown" && Date.now() - t0 < 5_000, "a read that never ends stops keeping anyone waiting");
}

// ---------------------------------------------------------------- the words

ok(claimable("ready") && claimable("unknown") && claimable("checking") && claimable("locked"), "Claim stands while the link may be good");
ok(!claimable("claimed") && !claimable("empty"), "and goes once it is known to hold nothing");
ok(CLAIM_STATE_HELP.claimed && CLAIM_STATE_HELP.empty && !CLAIM_STATE_HELP.unknown, "a link with nothing in it says why; an unknown one makes no claim");
for (const t of [...Object.values(CLAIM_STATE_TITLE), ...Object.values(CLAIM_STATE_HELP)]) ok(!/[\u2013\u2014]/.test(t), `no dash: ${t}`);

// ---------------------------------------------------------------- the screens

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const page = src("app/claim/page.tsx");
const move = src("components/app/MoveView.tsx");
const solLinks = src("components/app/SolanaLinks.tsx");
const solVault = src("components/app/SolanaVault.tsx");
const snVault = src("components/app/StarknetVault.tsx");
const snLinks = src("components/app/StarknetLinks.tsx");

ok(!/sessionStorage\.getItem\("__cs"\)|TEMP-PREVIEW/.test(src("lib/claimStatus.ts")), "no preview switch is left in the reader");
ok(/import\("@\/lib\/claimStatus"\)/.test(page) && !/^import \{[^}]*readClaimStatus/m.test(page), "/claim shows its first words without loading the vault's code");
ok(/claimable\(claimState\) \? \(/.test(page) && page.includes("Check again") && page.includes("Open Gloam"), "/claim offers Claim it only while there may be something to claim");
{
  const receive = move.slice(move.indexOf('{mode === "receive" && ('));
  ok(/claimAlone \? \(\s*<ClaimHead/.test(receive), "a claim link opens on the payment, not on a box of code");
  ok(/!claimAlone && <section id="gloam-address"/.test(receive), "with nothing above it");
  ok(/claimAlone && !claimable\(linkState\) \?/.test(receive), "and no Claim button on a link that holds nothing");
  ok(/`Claim \$\{formatAssetLabel\(linkPack\.amountWei, linkPack\.asset\)\}`/.test(receive), "the button says what it claims");
  ok(/onClick=\{\(\) => setLinkOpen\(false\)\}[^>]*>\s*More options/.test(receive), "the rest of Receive is one tap away");
  ok(/linkLocked \? "locked" : claimOpening \? "ready" : linkCheck\.status/.test(move), "its own claim never reads as someone else's");
  ok(/if \(!isEncryptedPackage\(t\) \|\| isPayToTagSealed\(t\)\) setLinkOpen\(false\);/.test(move), "a link that can't be read brings the whole page back, with why");
}
{
  const card = solLinks.slice(solLinks.indexOf("export function SolanaClaimCard"), solLinks.indexOf("export function SolanaRequestCard"));
  ok(/\{alone \? \(\s*<>\s*<ClaimHead/.test(card) && /`Claim \$\{amountLabel\(shown\.amount, shown\.asset\)\}`/.test(card), "Solana: the same screen and button");
  ok(/alone && \(!claimable\(state\) \|\| preview\.kind === "bad"\)/.test(card), "Solana: nothing to claim, no Claim button");
  ok(/<SolanaClaimCard initial=\{claim\} alone=\{alone\} onMore=\{\(\) => setLeft\(claim\)\} \/>/.test(solVault), "Solana: Receive hands it the link");
  ok(/read\.ok \|\| read\.why === "locked"/.test(solVault), "Solana: a damaged link stays in the box, which says so");
}
ok(/\{link && !rest \? \(/.test(snVault) && /setRest\(true\)[^>]*>\s*More options/.test(snVault), "Starknet: only the claim until the rest is asked for");
ok(/canClaim \? <ClaimStateLine state="ready" \/>/.test(snLinks) && /`Claim \$\{starkAmount\(holding!\.balance, token\)\} \$\{token\.symbol\}`/.test(snLinks), "Starknet: ready is said first, and the button says the amount");

// ---------------------------------------------------------------- Cash out's amount has no line under it

{
  const css = src("app/globals.css");
  ok(/\.gl-amount-input\.gl-amount-plain \{\s*border-bottom-width: 0;\s*\}/.test(css), "gl-amount-plain takes the line away in every state");
  ok(/\.gl-inputcard:focus-within \{[^}]*box-shadow/.test(css), "the card still shows the focus");
  const tag = (body: string, id: string) => body.slice(body.indexOf(id), body.indexOf("/>", body.indexOf(id)));
  ok(tag(move, 'id="cashout-amt"').includes("gl-amount-input gl-amount-plain "), "Cash out");
  ok(move.split("gl-amount-plain").length === 2, "and only Cash out: Pay keeps its line");
  ok(src("components/app/VaultSkeletons.tsx").split("gl-amount-plain").length === 2, "its loading shape matches");
  for (const f of ["SolanaParts", "StarknetParts"]) ok(/data-plain=\{plain \|\| undefined\}/.test(src(`components/app/${f}.tsx`)), `${f}: the card can drop it`);
  ok(/data-plain:border-b-0/.test(src("components/app/SolanaParts.tsx")), "by its shared look");
  ok(/plain=\{kind === "cashout"\}/.test(solVault) && /plain=\{!pay\}/.test(snVault) && /\n\s+plain\n/.test(src("components/app/StarknetCashOutTo.tsx")), "Solana and Starknet: Cash out only");
}

console.log(`selftest-claim-status: ${n} checks passed`);
process.exit(0);
