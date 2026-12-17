// No funding or signing. Use Node 24 with the local testnet app running.
import { chromium, webkit, expect } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk/base";
import { TEST_VAULT } from "../src/lib/stellarPrivate/deployment.ts";
const { owner } = TEST_VAULT;
for (const [engine, width] of [
  [chromium, 1366],
  [webkit, 320],
]) {
  const browser = await engine.launch();
  try {
    const p = await browser.newPage({
      viewport: { width, height: 760 },
      isMobile: width === 320,
      hasTouch: width === 320,
    });
    const click = async (name) =>
      p.getByRole("button", { name, exact: true }).click();
    const enter = async (value) => {
      await p.getByLabel("View a public address").fill(value);
      await click("View balances");
    };
    await p.goto("http://localhost:3000/app/stellar", { waitUntil: "load" });
    await click("Essential only");
    await enter("0x" + "a".repeat(40));
    await p.getByText(/Enter a valid Stellar public address/).waitFor();
    await enter(Keypair.random().publicKey());
    await p.getByText(/hasn’t been activated/).waitFor();
    await expect(p.getByText("Get test XLM from Friendbot")).toHaveCount(0);
    await click("Disconnect");
    await enter(owner);
    await p.locator("dl dd").first().waitFor();
    await expect(
      p.getByRole("button", {
        name: /enable test USDC|private backup|Friendbot|Unlock private/,
      }),
    ).toHaveCount(0);
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBe(0);
    await p.route("https://horizon-testnet.stellar.org/**", (route) =>
      route.abort(),
    );
    await click("Refresh");
    await p.getByRole("alert").filter({ hasText: /./ }).first().waitFor();
    await expect(p.locator("dl dd")).toHaveCount(0);
    console.log(
      width,
      "PASS invalid address, unfunded, view-only, narrow layout, offline",
    );
  } finally {
    await browser.close();
  }
}
