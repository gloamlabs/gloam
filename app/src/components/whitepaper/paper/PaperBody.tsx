import Link from "next/link";
import { PQ_MAINNET_NAMES } from "@/lib/proofSystemCopy";
import { SOLANA_NAME, SOLANA_RINGS_ENABLED } from "@/lib/solanaRings/config";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { joinNames } from "@/lib/mainnet";
import { Candidates, OneStep, ShareAccount, TwoViews } from "./PaperFigures";
import { Cite, Eq, Fig, Formal, PaperTable, Proof, Sec, Stand, V, type PaperSection } from "./PaperParts";

/**
 * The whitepaper's text. Every statement about Gloam is read from the contracts
 * and circuits in this repo; numbers from the yields test come from a run on a
 * copy of Base on 29 December 2026; the claims in sections 5, 7, 9 and 10 are
 * walked through by docs/whitepaper/model.mjs. Change those together.
 */

/** The networks where Gloam runs on the network's own privacy pool. */
const POOLS = joinNames([...(SOLANA_RINGS_ENABLED ? [SOLANA_NAME] : []), ...(STARKNET_ENABLED ? ["Starknet"] : [])]);

const S = {
  abstract: { id: "abstract", n: "01", title: "What a position gives away", short: "Abstract" },
  example: { id: "example", n: "02", title: "One month of yield, two views", short: "A worked example" },
  balance: { id: "balance", n: "03", title: "A private balance", short: "A private balance" },
  moves: { id: "moves", n: "04", title: "Four moves", short: "Four moves" },
  backed: { id: "backed", n: "05", title: "Every note is backed", short: "Backing" },
  proof: { id: "proof", n: "06", title: "The proof", short: "The proof" },
  observer: { id: "observer", n: "07", title: "What an observer can still work out", short: "What can be inferred" },
  kinds: { id: "kinds", n: "08", title: "Shares and accounts", short: "Shares and accounts" },
  earning: { id: "earning", n: "09", title: "Earning without a trace", short: "Earning" },
  step: { id: "one-step", n: "10", title: "In and out in one step", short: "In and out" },
  borrowing: { id: "borrowing", n: "11", title: "A public loan with a private owner", short: "Borrowing" },
  trading: { id: "trading", n: "12", title: "A public trade with a private owner", short: "Trading" },
  one: { id: "one-balance", n: "13", title: "One balance", short: "One balance" },
  trust: { id: "trust", n: "14", title: "What you still have to trust", short: "Trust and failure" },
  evidence: { id: "evidence", n: "15", title: "Evidence", short: "Evidence" },
  next: { id: "next", n: "16", title: "The order we build in", short: "Order of work" },
  refs: { id: "references", n: "17", title: "Related work and references", short: "References" },
} satisfies Record<string, PaperSection>;

export const PAPER_SECTIONS: PaperSection[] = Object.values(S);

const REFS: { text: string; href: string }[] = [
  { text: "E. Ben-Sasson, A. Chiesa, C. Garman, M. Green, I. Miers, E. Tromer, M. Virza. Zerocash: Decentralized Anonymous Payments from Bitcoin. IEEE Symposium on Security and Privacy, 2014.", href: "https://eprint.iacr.org/2014/349" },
  { text: "L. Grassi, D. Khovratovich, C. Rechberger, A. Roy, M. Schofnegger. Poseidon: A New Hash Function for Zero-Knowledge Proof Systems. USENIX Security, 2021.", href: "https://eprint.iacr.org/2019/458" },
  { text: "NIST. FIPS 203, Module-Lattice-Based Key-Encapsulation Mechanism Standard. 13 August 2024.", href: "https://csrc.nist.gov/pubs/fips/203/final" },
  { text: "S. Setty. Spartan: Efficient and general-purpose zkSNARKs without trusted setup. CRYPTO, 2020.", href: "https://eprint.iacr.org/2019/550" },
  { text: "S. Ames, C. Hazay, Y. Ishai, M. Venkitasubramaniam. Ligero: Lightweight Sublinear Arguments Without a Trusted Setup. ACM CCS, 2017.", href: "https://eprint.iacr.org/2022/1608" },
  { text: "E. Ben-Sasson, D. Carmon, Y. Ishai, S. Kopparty, S. Saraf. Proximity Gaps for Reed-Solomon Codes. FOCS, 2020.", href: "https://eprint.iacr.org/2020/654" },
  { text: "E. Ben-Sasson, A. Chiesa, N. Spooner. Interactive Oracle Proofs. TCC, 2016.", href: "https://eprint.iacr.org/2016/116" },
  { text: "A. Chiesa, P. Manohar, N. Spooner. Succinct Arguments in the Quantum Random Oracle Model. TCC, 2019.", href: "https://eprint.iacr.org/2019/834" },
  { text: "J. Drake, A. Sanso. A security warning about the BN254 curve. Ethereum Foundation, 6 December 2026.", href: "https://blog.ethereum.org/2026/12/06/bn254-security-warning" },
  { text: "F. Béres, I. A. Seres, A. A. Benczúr, M. Quintyne-Collins. Blockchain is Watching You: Profiling and Deanonymizing Ethereum Users. 2020.", href: "https://arxiv.org/abs/2005.14051" },
  { text: "Z. Wang, S. Chaliasos, K. Qin, L. Zhou, L. Gao, P. Berrang, B. Livshits, A. Gervais. On How Zero-Knowledge Proof Blockchain Mixers Improve, and Worsen User Privacy. ACM Web Conference, 2023.", href: "https://eprint.iacr.org/2023/341" },
  { text: "J. Santoro, t11s, J. Jadeja, A. Cuesta Cañada, Señor Doggo. ERC-4626: Tokenized Vaults. 2021.", href: "https://eips.ethereum.org/EIPS/eip-4626" },
  { text: "V. Buterin. EIP-1014: Skinny CREATE2. 2018.", href: "https://eips.ethereum.org/EIPS/eip-1014" },
  { text: "Penumbra Labs. The Penumbra Protocol: private staking and delegation tokens.", href: "https://protocol.penumbra.zone/main/index.html" },
  { text: "J. Wu. Private DeFi with the Aztec Connect Bridge. Aztec, 10 December 2021.", href: "https://www.aztec.network/blog/private-defi-with-the-aztec-connect-bridge" },
  { text: "RAILGUN: how private calls to other protocols work. ETHBEAT.", href: "https://ethbeat.org/privacy/projects/railgun" },
  { text: "V. Buterin, J. Illum, M. Nadler, F. Schär, A. Soleimani. Blockchain Privacy and Regulatory Compliance: Towards a Practical Equilibrium. Blockchain: Research and Applications, 2023.", href: "https://doi.org/10.1016/j.bcra.2023.100176" },
];

export function PaperBody() {
  return (
    <>
      <Sec
        s={S.abstract}
        lede="On a public chain, every holding is a public statement. This paper describes a private balance that pays, earns, borrows and trades while the markets underneath keep their books open."
      >
        <p>
          Lend from a public address and anyone can read how much you lend, since when, and what you have made. Whoever learns the address learns the rest: an employer, a rival, a landlord, a thief. So people choose. They earn in the open, or they keep their money private and it earns nothing.
        </p>
        <p>
          Gloam is a self-custodial private balance for stablecoins. Payments, payroll, swaps, proofs and payments by AI agents are live today. This paper extends that balance to the rest of finance, and gives one rule for deciding what can be private at all.
        </p>
        <p className="pp-pull">A market has to be public to be checked. Its owners do not.</p>
        <p>
          The rule turns on the kind of position. Some positions are <em>shares</em>: all the market needs to know is how many exist. Others are <em>accounts</em>: someone else must be able to look inside and, if need be, close them. A share can disappear into a private balance completely. An account cannot, and there the most anyone can promise is that nobody knows whose it is.
        </p>
        <h3>What we can show today</h3>
        <PaperTable
          label="What we can show today"
          head={["Part", "Evidence", "Status"]}
          widths={["27%", "53%", "20%"]}
          rows={[
            ["Pay, payroll, swaps, proofs, agent payments", <>Vaults on {PQ_MAINNET_NAMES}, with post-quantum proofs since 9 December 2026{POOLS ? <>; {POOLS} on each network&#39;s own privacy pool</> : null}</>, <Stand key="s" on>Live</Stand>],
            ["Yields", "Deposit, payment and cash out on a copy of Base, against the live vault and a live lending vault, 29 December 2026", <Stand key="s">In testing</Stand>],
            ["Staked coins", "Same contract path as yields. No test of its own yet", <Stand key="s">Designed</Stand>],
            ["Borrowing", "Section 11", <Stand key="s">Outline</Stand>],
            ["Trading with leverage", "Section 12", <Stand key="s">Research</Stand>],
            ["Outside review of the post-quantum and yield contracts", "Internal tests only so far (section 15)", <Stand key="s">Needed before yields open</Stand>],
          ]}
        />
      </Sec>

      <Sec s={S.example} lede="Alice puts about $1,000 to work, pays Bob $250 out of it a month later, and leaves the rest. Here is that month as the chain saw it, and as they did.">
        <p>
          We ran it on a copy of Base on 29 December 2026, using the Gloam vault that is live there, its live proof checkers, and a live lending vault that takes USDC. The clock on the copy was moved forward 30 days. The interest is what that lending vault would have paid at that day&#39;s rate. It is a test result, not a promise of one.
        </p>
        <Fig n={1} caption="One month, two records. The heights below the line are to scale. Between the deposit and the payment, nothing about Alice reaches the chain.">
          <TwoViews />
        </Fig>
        <PaperTable
          label="The month step by step"
          head={["Step", "On the chain", "Known only to them"]}
          widths={["22%", "42%", "36%"]}
          rows={[
            ["Alice puts money into yields", "Her address, $999.90, which lending vault, how many shares", "She holds a private note for those shares"],
            ["30 days pass", "Nothing", "The note is worth $1,003.57"],
            ["She pays Bob from yields", "That one private payment was made", "Alice paid Bob $250. He now holds shares and earns too"],
            ["Bob cashes out", "An address received $248.75, after the vault's 0.5% fee", "It was Bob's, and Alice had paid him"],
          ]}
        />
        <p>
          Alice did not stop earning to pay Bob. She gave him some of her shares, privately, and he turned them into dollars when he wanted to. Section 7 says exactly how far an observer can narrow down who was behind the last step. If Alice were the only person ever to use that lending vault through Gloam, the answer would be: all the way.
        </p>
      </Sec>

      <Sec s={S.balance} lede="A private balance is a list of notes that only its owner can read. The chain keeps their fingerprints.">
        <p>
          Write <V>H</V> for the Poseidon hash <Cite n={2} /> over a prime field with <V>p</V> elements, where <V>p</V> is a little over 2<sup>253</sup>. The design follows Zerocash <Cite n={1} />.
        </p>
        <Formal kind="Definition" n={1} name="Note">
          <p>
            A note is a secret <V>s</V>, an amount <V>v</V> below 2<sup>128</sup>, and an asset <V>a</V>. It has a commitment and a nullifier:
          </p>
          <Eq>
            <i>c</i> = <i>H</i>(<i>s</i>, <i>v</i>, <i>a</i>) &emsp;&emsp; <i>n</i> = <i>H</i>(<i>s</i>, <i>c</i>)
          </Eq>
          <p>The commitment is published when the note is made. The nullifier is published when it is spent. Without the secret, nobody can tell that the two belong together.</p>
        </Formal>
        <Formal kind="Definition" n={2} name="Pool">
          <p>
            A pool keeps four things: a Merkle tree of commitments, 20 levels deep; every root <V>r</V> the tree has ever had; the set <V>N</V> of nullifiers already used; and, for each asset <V>a</V>, the amount <V sub="a">D</V> it holds against notes.
          </p>
        </Formal>
        <p>
          Whoever knows <V>s</V> owns the note. There is no name on it and no key held by us. To pay someone, the payer makes the new note and seals its secret to the receiver&#39;s Gloam address, using ML-KEM <Cite n={3} /> together with an ordinary elliptic-curve key, so that opening it takes breaking both. The payer therefore knows that secret too. Until the receiver claims the payment by moving it into a note of their own, the payer can take it back.
        </p>
        <p>
          Losing every copy of the secrets loses the money. That is what holding your own keys means, and why the app keeps an encrypted backup.
        </p>
      </Sec>

      <Sec s={S.moves} lede="Everything here is built from four moves. Each is a public statement with a proof that it is true, and the proof gives nothing else away.">
        <PaperTable
          label="The four moves"
          head={["Move", "What the chain sees", "What the proof shows"]}
          widths={["17%", "38%", "45%"]}
          rows={[
            ["Add", <>Sender, <V>a</V>, <V>v</V>, <V>c</V></>, <>The note behind <V>c</V> is worth exactly <V>v</V> of <V>a</V></>],
            ["Pay", <><V>r</V>, <V>n</V>, and two new commitments</>, <><V>n</V> belongs to a note under <V>r</V>. The new notes split its amount exactly, in the same asset</>],
            ["Cash out", <><V>r</V>, <V>n</V>, <V>a</V>, <V>v</V>, and where it goes</>, <><V>n</V> belongs to a note under <V>r</V> worth exactly <V>v</V> of <V>a</V>. The money can go to that address and no other</>],
            ["Swap", "A cash out, a trade and an add, in one transaction, with both coins and both amounts", "Both ends, as above. Who swapped is not shown"],
          ]}
        />
        <p>
          The contract refuses a nullifier it has seen before, so no note is spent twice. A payment names no person, no amount and no asset. A relay can send it, so the payer&#39;s own wallet never appears.
        </p>
        <h3>Proving something on purpose</h3>
        <p>
          The same notes support statements made for one reader: that you hold at least some amount, that you received a payment, that a payroll run came to a total. Each proof carries the reader&#39;s name and a date after which it is no longer good, and changing either one breaks it. A reader can still pass it on. That is a limit of the design today.
        </p>
      </Sec>

      <Sec s={S.backed} lede="The pool never owes more than it holds. This is the property that lets a private balance hold anything at all.">
        <Formal kind="Proposition" n={1} name="Backing" id="prop-1">
          <p>
            Suppose the proofs are sound, <V>H</V> is collision resistant, and a token moves exactly the amount it is asked to. Then after any sequence of moves, for every asset <V>a</V>,
          </p>
          <Eq>
            <i>D</i>
            <sub>a</sub> = sum of the amounts of all unspent notes in <i>a</i>
          </Eq>
        </Formal>
        <Proof>
          It holds for an empty pool. <b>Add</b>: the contract measures what arrived and refuses anything other than <V>v</V>, so both sides rise by <V>v</V>. <b>Pay</b>: the circuit checks that <V>v</V> = <V sub="1">v</V> + <V sub="2">v</V> in the field. All three are below 2<sup>128</sup>, so the sum is below <V>p</V>, nothing wraps around, and the equation holds between whole numbers. The asset is the same on both sides, so neither side of the claim changes. <b>Cash out</b>: the nullifier joins <V>N</V>, the note leaves the sum, and <V sub="a">D</V> falls by <V>v</V>. Because <V>H</V> is collision resistant, a commitment opens to one note and a note has one nullifier, so no note is counted or spent twice.
        </Proof>
        <p>
          Two consequences matter later. The claim holds separately for each asset, so trouble in one never touches another. And it says nothing about what the asset <em>is</em>. A dollar works. So does a share of a yield vault, as long as its balance stays still (section 9).
        </p>
        <p>
          Nobody can take note-backed money by another door. The vault has no function that lets its owner or anyone else withdraw it. An owner can change limits and the fee, and raising either waits three days in public.
        </p>
      </Sec>

      <Sec s={S.proof} lede="Proofs are made on the owner's device. They need no trusted setup, and rest on hash functions, not on an elliptic curve.">
        <p>
          Each move is a small arithmetic circuit. The prover runs Spartan&#39;s sumchecks <Cite n={4} /> over it, commits to the private values with a hiding Reed-Solomon code in the style of Ligero <Cite n={5} />, and derives every challenge by hashing with Keccak, as interactive oracle proofs allow <Cite n={7} />. Arithmetic is done in the scalar field of the BN254 curve. The curve itself, and its pairing, are not used.
        </p>
        <PaperTable
          label="Size and cost of each proof"
          head={["Move", "Constraints", "Proof, bytes", "Gas, whole call", "Soundness, bits"]}
          widths={["20%", "20%", "20%", "21%", "19%"]}
          rows={[
            ["Add", "390", "59,488", "4,661,048", "100.9"],
            ["Pay", "6,270", "152,192", "8,460,989", "100.6"],
            ["Cash out", "5,491", "150,144", "8,433,434", "100.6"],
          ]}
        />
        <p>
          The soundness figures are proven bounds in the random oracle model. They stay within the unique decoding range, where proximity gaps are a theorem <Cite n={6} />, and include 20 bits of work the prover must do. They do not lean on a conjecture about codes. They are bounds against ordinary computers. Proofs of this shape are known to stay sound against quantum ones too <Cite n={8} />, but we have not worked out the exact figure for ours.
        </p>
        <h3>Where the older system remains</h3>
        <p>
          On 6 December 2026 the Ethereum Foundation advised treating proofs that rely on BN254 as insecure <Cite n={9} />. Gloam&#39;s vaults moved to the system above three days later. The first vaults still check the older proofs, for notes whose owners have not moved them, and the shareable proofs of section 4 still use them. The signature a network asks of a wallet is that network&#39;s own, and is not post-quantum.
        </p>
      </Sec>

      <Sec s={S.observer} lede="Adding and cashing out are public. An observer who writes both down can always narrow the field. This is how far.">
        <Formal kind="Definition" n={3} name="Candidates">
          <p>
            Take a cash out of <V>x</V> in asset <V>a</V>, proven against root <V>r</V>. Its candidates are the public entries of <V>a</V>, whether added or bought in a swap, that were in the tree at <V>r</V> and were worth at least <V>x</V>.
          </p>
        </Formal>
        <Formal kind="Proposition" n={2} name="The field" id="prop-2">
          <p>The money behind a cash out came in through one of its candidates.</p>
        </Formal>
        <Proof>
          A payment spends one note and makes two, in the same asset, neither worth more than the one it spent. So every note has exactly one parent, and following parents back ends at one public entry, in the same asset, worth at least as much, and already in the tree.
        </Proof>
        <Fig n={2} caption="The same three deposits, after at least one private payment. The large amount stands alone.">
          <Candidates />
        </Fig>
        <p>
          The proposition is a ceiling. Working through the whole record does better. We checked small pools completely, 171,232 hidden histories: in the larger run the rule left 2.05 possible origins on average, and the full record left 1.47. With no private payment in between, a cash out of $250 can only be the $250 deposit. One private payment, by anyone, makes it any of the three.
        </p>
        <p>
          Real observers also use timing, repeated amounts and reused addresses, and studies of earlier pools show how well that works <Cite n={[10, 11]} />. So:
        </p>
        <ul>
          <li>Every network and asset has a field of its own. A large one does nothing for a small one.</li>
          <li>Cashing out the exact amount you added, soon after, to an address you have used before, undoes the privacy whatever the cryptography.</li>
          <li>A small pool hides people poorly. Everyone with a reason to stay makes it better for the rest, and that is the case for a balance that earns.</li>
        </ul>
      </Sec>

      <Sec s={S.kinds} lede="Before asking how to make a position private, ask who else needs to see it.">
        <Formal kind="Definition" n={4} name="Share">
          <p>
            A position is a share if its value at time <V>t</V> is <V>q</V> · <V>p</V>(<V>t</V>), where the quantity <V>q</V> is fixed when it is opened, and the price <V>p</V>(<V>t</V>) is public and the same for every holder.
          </p>
        </Formal>
        <Formal kind="Definition" n={5} name="Account">
          <p>A position is an account if its value depends on its own terms or history, and someone other than its owner must be able to read it, and sometimes to close it.</p>
        </Formal>
        <p>
          A yield market never needs to find the holder of a share. It needs the total. A loan is different: if nobody can see that it has gone bad, nobody can close it, and the lenders carry the loss. Hiding the loan would break the market it depends on.
        </p>
        <Fig n={3} caption="Ribbed glass is what only the owner sees. A share goes behind it whole. An account stays outside, and only its owner's name goes behind.">
          <ShareAccount />
        </Fig>
        <PaperTable
          label="Positions by kind"
          head={["Position", "Kind", "Stays public", "Can be private", "In Gloam"]}
          widths={["25%", "13%", "24%", "20%", "18%"]}
          rows={[
            ["Stablecoin", "Share", "The pool's total", "Holder, amount", <Stand key="s" on>Live</Stand>],
            ["Stock token", "Share", "The pool's total, the price", "Holder, amount", <Stand key="s" on>Live on Robinhood Chain</Stand>],
            ["Yields from a lending vault", "Share", "The pool's total, the rate", "Holder, amount", <Stand key="s">Tested</Stand>],
            ["Staked coin with a fixed balance", "Share", "The pool's total, the rate", "Holder, amount", <Stand key="s">Designed</Stand>],
            ["Token whose balance moves by itself", "Neither, until wrapped", "", "", <Stand key="s">Not listed</Stand>],
            ["Loan", "Account", "Collateral, debt, health", "Whose it is", <Stand key="s">Outline</Stand>],
            ["Trade with leverage", "Account", "Size, entry, closing price", "Whose it is", <Stand key="s">Research</Stand>],
          ]}
        />
        <h3>Five questions before listing a share</h3>
        <ul>
          <li>
            <b>Does its balance stay still?</b> A note cannot follow a number that moves by itself (section 9).
          </li>
          <li>
            <b>Does a transfer deliver exactly what was sent?</b> A token that takes a cut on the way would break Proposition 1.
          </li>
          <li>
            <b>Can any part of it be moved and redeemed by whoever holds it?</b> A deposit locked until a date, or tied to one address, is an account in disguise.
          </li>
          <li>
            <b>Can its price be read by anyone, and is it hard to push?</b> A nearly empty market can be moved by one person.
          </li>
          <li>
            <b>Can the market refuse one holder?</b> To the market, everyone in the pool is the same holder. If it can turn that holder away, it turns away everyone.
          </li>
        </ul>
      </Sec>

      <Sec s={S.earning} lede="A lending vault can hand out shares that never change in number and rise in price. Put one inside a private note and it earns there, with nothing to report.">
        <p>
          Many lending vaults follow one standard, ERC-4626 <Cite n={12} />. You pay in dollars and receive shares. The interest shows up in the price of a share, not in how many you have.
        </p>
        <Formal kind="Proposition" n={3} name="A share held privately" id="prop-3">
          <p>Let a pool hold shares with public price <V>p</V>(<V>t</V>) against its notes, under the conditions of Proposition 1. Then:</p>
          <ol>
            <li>A note of <V>q</V> shares is worth <V>q</V> · <V>p</V>(<V>t</V>) at every moment, and nothing is sent to the chain while it is held.</li>
            <li>The pool&#39;s shares are worth exactly what its notes are worth together. Gains and losses reach every holder in proportion.</li>
            <li>Take two histories with the same adds, the same cash outs and the same number of private payments at the same times, which differ in who held the shares in between and how they were split. An observer who cannot break <V>H</V>, the sealing of payments or the proofs cannot tell them apart.</li>
          </ol>
        </Formal>
        <Proof>
          The first two follow from Proposition 1, applied to the share as the asset, and multiplied by one public price. For the third, everything the two records do not share is a commitment, a nullifier, a sealed message or a proof. The first two are hashes of a fresh secret, the third hides its contents, and the fourth is zero-knowledge.
        </Proof>
        <h3>Why the unit matters</h3>
        <p>
          Some tokens pay interest by changing everyone&#39;s balance instead. A note cannot follow. Two notes of 100 still say 100 when the pool&#39;s balance grows to 202, and 2 are stranded where no note can claim them. If the balance falls to 198, the last person out is short. In our model of 768 price paths, notes of shares were paid in full every time. The same paths in the wrong unit left a gain stranded 352 times and a holder short 152 times. So a vault lists the share, never the balance that moves.
        </p>
        <h3>What still shows</h3>
        <p>
          The pool&#39;s total in each lending vault is public, and so is every add and cash out. If one person holds all of it, the total is theirs, and everyone can watch it grow. Privacy here comes from company.
        </p>
      </Sec>

      <Sec s={S.step} lede="People have dollars and want dollars back. They should not have to handle shares, or trust anyone who handles them on the way.">
        <h3>In</h3>
        <p>
          The proof for a new note must name the exact number of shares, but the price moves until the moment the transaction lands. So the number is chosen first. The contract asks the lending vault what that many shares cost right now, takes at most the limit the owner set, buys exactly that many, and adds them to the pool. If anything differs from the proof, all of it is undone.
        </p>
        <h3>Out</h3>
        <Fig n={4} caption="Cashing out of yields. The proof names a one-use address that can only pay the chosen recipient.">
          <OneStep />
        </Fig>
        <p>
          A cash-out proof names one address. We make that address, <V>E</V>, a function of the note&#39;s nullifier and the recipient, using the chain&#39;s rule for predictable contract addresses <Cite n={13} />. The contract sends the shares to <V>E</V>, opens it, exchanges the shares for dollars and pays the recipient, in one transaction. It has no owner and keeps nothing.
        </p>
        <Formal kind="Proposition" n={4} name="A copied call moves nothing" id="prop-4">
          <p>
            Suppose an owner has made one proof for a note: a cash out to a recipient. Whatever calls anyone makes with it, in any order, the shares are in the pool, at <V>E</V>, or paid out to that recipient. From each of those states, when the lending vault has cash to pay, the owner&#39;s own call finishes the job.
          </p>
        </Formal>
        <Proof>
          The proof is valid for <V>E</V> alone, so shares leaving the pool can only arrive there. What <V>E</V> holds can be released only by a call that names the same note and the same recipient, since any other pair gives a different address, and finding another pair that gives this one takes about 2<sup>160</sup> tries. That call pays the recipient. If the lending vault is short of cash, the exchange fails and the whole call is undone.
        </Proof>
        <p>
          We walked through 335,923 orders of calls by the owner and a copier, with cash coming and going, and found no other ending. If the lending vault stays short of cash, the owner can take the shares themselves out to a wallet and wait there. On the copy of Base, going in cost 6.0 million gas and coming out 9.3 million, most of it for checking the proof, which suits networks with low fees.
        </p>
      </Sec>

      <Sec s={S.borrowing} lede="A loan has to be watched, so it stays public. What can go is the thread from the loan to a person. This is an outline, not a finished design.">
        <p>
          Each loan gets a new account, used once and derived on the owner&#39;s device. Collateral leaves the pool to that account. The account borrows, and what it borrows goes straight back into the pool as a new private note. To repay, the same steps run in reverse.
        </p>
        <PaperTable
          label="What a private borrower shows and hides"
          head={["Shown", "Not shown"]}
          widths={["50%", "50%"]}
          rows={[
            ["The account, its collateral, debt and health", "Who opened it"],
            ["The amounts that left the pool and came back, and when", "What else that person holds, or has borrowed elsewhere"],
            ["A forced sale, if there is one", "Where the money went after it returned to the pool"],
          ]}
        />
        <h3>What is not solved</h3>
        <ul>
          <li>
            <b>Linking.</b> Each amount that leaves the pool has candidates, as in section 7. A large, unusual amount of collateral has few.
          </li>
          <li>
            <b>Rescue.</b> Topping up a loan in danger is another public amount sent to the same account, often in a hurry, which is when people make themselves easy to spot.
          </li>
          <li>
            <b>Warnings.</b> The owner has to know the loan is in danger without telling a server which loan is theirs.
          </li>
          <li>
            <b>Keys.</b> The account signs with the network&#39;s own signature, which is not post-quantum.
          </li>
        </ul>
        <p>We will not open borrowing until each of these has an answer that someone outside Gloam has reviewed.</p>
      </Sec>

      <Sec s={S.trading} lede="Trading with leverage is an account too, and a harder one. The position is public. What can be private is whose it is.">
        <p>
          On the public trading venues people use most, a position&#39;s size, entry price and closing price can be read by anyone. One-use accounts change one thing about that: nobody can see that the account is yours. They do not hide the position. Others can still copy it, or trade against it.
        </p>
        <p>We would say that to a trader in those words before they opened one. Five things can tie the account back to its owner, and a design has to deal with each:</p>
        <ul>
          <li>The amount and the hour it was funded.</li>
          <li>The amount and the hour it was emptied.</li>
          <li>Two accounts that open the same trade together.</li>
          <li>One account used for months, until its habits are as good as a name.</li>
          <li>The internet address the orders came from.</li>
        </ul>
        <p>
          Trading also adds what yields do not have: losses that arrive in minutes, a venue that can halt, and rules that differ from country to country. It comes last for those reasons, and it may not come everywhere.
        </p>
      </Sec>

      <Sec s={S.one} lede="The aim is not five products. It is one private balance whose money can be doing different things.">
        <p>
          Dollars, yields and staked coins are all notes in the same pool, so moving between them is a move you make, not an account you open. Once yields open, that means:
        </p>
        <ul>
          <li>
            <b>Payroll that earns.</b> A company&#39;s payroll money can sit in yields until payday and be paid out from there. The chain shows that payments were made, not who got them or how much.
          </li>
          <li>
            <b>Paying from yields.</b> Bob, in section 2, was paid in shares, which go on earning until he wants dollars.
          </li>
          <li>
            <b>Proof when it is needed.</b> A lender, an auditor or a landlord can be shown one fact about the balance, and not the balance.
          </li>
        </ul>
        <h3>For other apps</h3>
        <p>
          The same three shapes are what our SDK is growing to cover. <b>Pay</b> is there now. <b>Hold a share</b> takes three facts about a market: its share token, how to go in, how to come out. <b>Act through a one-use account</b> covers markets that need one. An app that has users with a balance can add privacy with these. A market that wants private users can be described with them.
        </p>
        <h3>Across networks</h3>
        <p>
          Each network has its own pool. The app can show one total, but the money in it is not one crowd: the field of section 7 is counted on each network alone. Moving money between networks is public at both ends.
          {POOLS ? <> On {POOLS}, Gloam uses the network&#39;s own privacy pool and that pool&#39;s rules, so the propositions in this paper, which are about Gloam&#39;s vaults, do not carry over.</> : null}
        </p>
      </Sec>

      <Sec s={S.trust} lede="Privacy removes some of the people you have to trust. It does not remove all of them, and earning adds new ones.">
        <PaperTable
          label="What can go wrong and what it does"
          head={["If this fails", "What happens"]}
          widths={["30%", "70%"]}
          rows={[
            ["The vault or a proof checker", "Money could be lost. Deposit limits cap how much. The post-quantum checkers have had internal testing only"],
            ["The lending vault loses money", "Every holder of that share loses in proportion, private or not. Other assets in the pool are untouched"],
            ["The lending vault is short of cash", "Cashing out waits. The shares can still be paid to others privately, or taken out to a wallet"],
            ["The issuer freezes the vault's coins", "That coin cannot leave the vault until it is lifted. We cannot prevent it, and do not try to"],
            ["The Gloam relay stops or refuses", "It can delay, never redirect or spend. Any wallet can send the same call itself, and is then visible as the sender"],
            ["Gloam, the company, disappears", "The vaults keep working. Someone would need to run an app that can make the proofs, and the code to do so is public"],
            ["You lose your device and your backup", "The money is gone. Nobody can restore a secret they never had"],
          ]}
        />
        <h3>Money that should not be here</h3>
        <p>
          Deposits through the app are screened, and flagged addresses are refused. Anyone can prove a fact about their own balance to anyone they choose. We think that is the right place for disclosure to sit: with the owner, about one thing, for one reader. Others have proposed pools whose users prove where their money did not come from <Cite n={17} />, and we follow that work.
        </p>
      </Sec>

      <Sec s={S.evidence} lede="Each claim here is backed by one of four things: code that is live, a test, a small model checked completely, or nothing yet. This says which.">
        <PaperTable
          label="Claims and the evidence for them"
          head={["Claim", "Evidence"]}
          widths={["34%", "66%"]}
          rows={[
            ["Notes, payments, cash outs, backing", "Live vaults. 1,098 contract tests passed and none failed on 29 December 2026; 14 are skipped"],
            ["Propositions 1 and 2", "Proofs above. 171,232 histories of small pools checked, no exception"],
            ["Proposition 3, the unit", "Proof above. 768 price paths checked"],
            ["Proposition 4", "Proof above. 335,923 orders of calls checked. On the copy of Base, a redirected copy and a second cash out were refused, and a half-forced one was finished by the owner's call"],
            ["Yields, end to end", "One full run on a copy of Base, 29 December 2026. That contract is a prototype and is not published yet"],
            ["Soundness of the proof system", "Our own calculation from published theorems. Not checked by anyone outside"],
            ["Borrowing and trading", "Nothing yet"],
          ]}
        />
        <h3>Reviews</h3>
        <p>
          <a href="/audits/gloam-kann-security-review-2026-11-01.pdf">Kann Audits reviewed the original vault contracts</a> and reported on 1 November 2026, with no critical, high or medium findings. That review did not cover the post-quantum checkers, the routers, the circuits, the app or the relay. A model checks reasoning, not a contract, and neither one replaces an outside review.
        </p>
        <h3>Reproduce it</h3>
        <pre className="pp-code" tabIndex={0}>
          <code>{`git clone https://github.com/gloamlabs/gloam && cd gloam

node docs/whitepaper/model.mjs          # sections 5, 7, 9 and 10
cd contracts && forge test              # the vaults
cat ../packages/pq-prover/DESIGN.md     # section 6, worked in full`}</code>
        </pre>
      </Sec>

      <Sec s={S.next} lede="One kind of position at a time, simplest first, and none of them before the one before it has held up.">
        <ol className="pp-steps">
          <li>
            <b>Payments and payroll</b>
            <span>Live. They bring people in, and everything else depends on people being there.</span>
          </li>
          <li>
            <b>Yields</b>
            <span>One lending vault on one network, with a cap, after an outside review. We propose USDC on Base.</span>
          </li>
          <li>
            <b>Staked coins</b>
            <span>The same contract with a different share.</span>
          </li>
          <li>
            <b>Borrowing</b>
            <span>The first use of one-use accounts, once section 11 has answers.</span>
          </li>
          <li>
            <b>Trading</b>
            <span>The same accounts, on a market that moves faster.</span>
          </li>
        </ol>
        <p>Each step goes into the SDK as it opens. There are no dates here, because a review takes as long as it takes.</p>
        <h3>The fee</h3>
        <p>Yields carries 0.5% going in and 0.5% coming out. The month in section 2 was run before that was set, so it shows only the fee coming out.</p>
        <h3>Still open</h3>
        <p>Whether money earns by itself or only when asked. Which network and which market follow the first.</p>
        <h3>Not claimed</h3>
        <p>
          We do not claim that a position is invisible, that a rate will last, that funds are insured, or that these ideas began with us. Nothing here is an offer, or advice about what to do with your money. Rules on yield and trading products differ between countries, and we will not open one where we may not.
        </p>
        <p className="pp-pull">Settlement stays public. Salaries, yields and strategies need not.</p>
      </Sec>

      <Sec s={S.refs} lede="Holding a share privately is not a new idea, and we make no claim to be ahead of anyone.">
        <p>
          Penumbra keeps staked coins in its shielded pool as delegation tokens with a moving price, which is a share in the sense of section 8 <Cite n={14} />. Aztec Connect batched private users into public markets from 2022 and has since closed <Cite n={15} />. RAILGUN unshields, calls a market and shields the result again in one transaction <Cite n={16} />. What we add is a plain test for which positions can go behind the glass, a statement of what is left in view for each, and a contract path that fits vaults already holding people&#39;s money.
        </p>
        <ol className="pp-refs">
          {REFS.map((r, i) => (
            <li key={r.href} id={`ref-${i + 1}`}>
              <span className="tnum" aria-hidden>
                [{i + 1}]
              </span>
              <a href={r.href}>{r.text}</a>
            </li>
          ))}
        </ol>
        <p className="pp-end">
          Questions and corrections: hello@gloam.trade. The first step, in more detail: <Link href="/whitepaper/private-yield">Private yield</Link>.
        </p>
      </Sec>
    </>
  );
}
