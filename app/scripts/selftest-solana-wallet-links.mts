/**
 * "Open in Phantom / Solflare" on a phone with no Solana wallet (lib/solanaWalletLinks):
 * each link in the format its wallet documents, the page sent as origin and path
 * only (never a claim link's #secret or a request's ?query), and no links on a
 * desktop or for a page a wallet app can't open (http, localhost, a bare IP).
 *
 *   ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-solana-wallet-links.mts
 */
import assert from "node:assert/strict";
import { solanaWalletLinks } from "../src/lib/solanaWalletLinks";

let failures = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n     ${(e as Error).message}`);
  }
}

const at = (href: string) => {
  const u = new URL(href);
  return { protocol: u.protocol, hostname: u.hostname, origin: u.origin, pathname: u.pathname };
};

check("Phantom and Solflare, in their documented browse formats", () => {
  const links = solanaWalletLinks(at("https://gloam.trade/app/solana"), true);
  assert.deepEqual(
    links.map((l) => [l.name, l.href]),
    [
      ["Phantom", "https://phantom.com/ul/browse/https%3A%2F%2Fgloam.trade%2Fapp%2Fsolana?ref=https%3A%2F%2Fgloam.trade"],
      ["Solflare", "https://solflare.com/ul/v1/browse/https%3A%2F%2Fgloam.trade%2Fapp%2Fsolana?ref=https%3A%2F%2Fgloam.trade"],
    ]
  );
});

check("a claim link's secret and a request's query never leave in the link", () => {
  const links = solanaWalletLinks(at("https://gloam.trade/claim?network=solana&amount=5#k=secret-claim-key"), true);
  assert.equal(links.length, 2);
  for (const l of links) {
    const decoded = decodeURIComponent(l.href);
    assert.ok(!decoded.includes("secret-claim-key"), l.href);
    assert.ok(!decoded.includes("amount=5"), l.href);
    assert.ok(decoded.includes("https://gloam.trade/claim?ref="), l.href);
  }
});

check("a desktop gets no links (it installs an extension instead)", () => {
  assert.deepEqual(solanaWalletLinks(at("https://gloam.trade/app"), false), []);
});

check("pages a wallet app can't open get no links", () => {
  for (const href of ["http://gloam.trade/app", "https://localhost:3000/app", "https://app.localhost/app", "https://192.168.1.5/app", "https://[::1]/app"]) {
    assert.deepEqual(solanaWalletLinks(at(href), true), [], href);
  }
});

check("a preview host keeps its own origin as ref", () => {
  const [p] = solanaWalletLinks(at("https://gloam-git-x.vercel.app/app"), true);
  assert.ok(p!.href.endsWith("?ref=https%3A%2F%2Fgloam-git-x.vercel.app"), p!.href);
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall Solana wallet link checks passed");
