// Start the local testnet app first, then run node scripts/stellar-browser.mjs testnet.
// The adapter replaces wallet prompts only. Real proofs, signatures and settlement
// use disposable Friendbot accounts. No screenshots or key material are saved.
import { chromium, webkit, expect } from "@playwright/test";
import { Keypair, Networks, Transaction } from "@stellar/stellar-sdk/base";
if (process.argv[2] !== "testnet") throw Error("Pass testnet explicitly.");
const site = "http://localhost:3000";
const browsers = [];
async function start(engine, width) {
  const b = await engine.launch();
  browsers.push(b);
  const p = await b.newPage({
    viewport: { width, height: 860 },
    isMobile: width < 500,
    hasTouch: width < 500,
  });
  p.setDefaultTimeout(100000);
  const kp = Keypair.random(),
    addr = kp.publicKey();
  await p.exposeFunction("testSign", (x) => {
    const tx = new Transaction(x, Networks.TESTNET);
    if (
      tx.source !== addr ||
      tx.operations.length !== 1 ||
      tx.operations[0].type !== "invokeHostFunction" ||
      BigInt(tx.fee) > 20000000n
    )
      throw Error("Unexpected transaction");
    tx.sign(kp);
    console.log("test signature", width, Buffer.from(tx.hash()).toString("hex"));
    return tx.toXDR();
  });
  await p.addInitScript(
    ({ addr, networkPassphrase }) => {
      if (location.origin !== "http://localhost:3000") return;
      window.addEventListener("message", async ({ data: m, source: eventSource, origin }) => {
        if (
          eventSource !== window ||
          origin !== location.origin ||
          m?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST"
        )
          return;
        const answer = {
          source: "FREIGHTER_EXTERNAL_MSG_RESPONSE",
          messagedId: m.messageId,
          publicKey: addr,
          isConnected: true,
          networkDetails: {
            network: "TESTNET",
            networkPassphrase,
            networkUrl: "https://horizon-testnet.stellar.org",
          },
          networkPassphrase,
          network: "TESTNET",
        };
        if (m.type === "SUBMIT_TRANSACTION" && m.networkPassphrase === networkPassphrase) {
          answer.signedTransaction = await window.testSign(m.transactionXdr);
          answer.signerAddress = addr;
        }
        window.postMessage(answer, location.origin);
      });
    },
    { addr, networkPassphrase: Networks.TESTNET },
  );
  await p.goto(site + "/app/stellar", { waitUntil: "domcontentloaded" });
  await p.waitForLoadState("load");
  const click = async (text) => p.getByRole("button", { name: text, exact: true }).click();
  await click("Essential only");
  await p.waitForTimeout(1500);
  await click("Connect Freighter");

  await click("Get test XLM from Friendbot");
  await click("Create private backup");
  const code = await p.locator("main code").innerText();
  await click("I saved my backup");
  await click("Unlock private notes");
  await p.getByText("Receive privately", { exact: true }).click();
  const tag = await p.getByLabel("Private receive code").inputValue();
  await p.getByText("Receive privately", { exact: true }).click();
  console.log(
    width,
    "ready",
    tag.length,
    await p.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  );
  return { p, click, tag, code };
}
async function check({ p }, status) {
  await p.getByText(status, { exact: true }).waitFor({ timeout: 280000 });
  await p.getByText("Refresh notes", { exact: true }).waitFor();
  console.log("verified", status);
}
try {
  const a = await start(chromium, 1366);
  const b = await start(webkit, 375);
  await a.p.getByLabel("Amount", { exact: true }).fill("0.1");
  await a.click("Review shield");
  await a.click("Confirm shield");
  await check(a, "Shield confirmed · 0.1 XLM");
  await a.p.getByLabel("Amount", { exact: true }).fill("0.11");
  await a.click("Review shield");
  await a.click("Confirm shield");
  await check(a, "Shield confirmed · 0.11 XLM");
  await a.click("Send");
  await a.p.getByLabel("Recipient code").fill(b.tag);
  await a.p.getByLabel("Amount", { exact: true }).fill("0.17");
  await a.click("Review send");
  await a.click("Confirm send");
  await check(a, "Send confirmed · 0.17 XLM");
  for (const [u, value] of [
    [b, "0.17"],
    [a, "0.04"],
  ]) {
    await u.click("Lock");
    await u.p.getByLabel("Stellar testnet backup").fill(u.code);
    await u.click("Unlock private notes");
    await u.p.getByText(value + " XLM", { exact: true }).waitFor();
    await u.click("Cash out");
    await u.p
      .getByRole("button", { name: new RegExp("^Cash out " + value.replace(".", "[.]") + " XLM") })
      .click();
    await u.click("Confirm cash out");
    await check(u, "Cash out confirmed · " + value + " XLM");
    await u.p.getByText("0 XLM", { exact: true }).waitFor();
  }
  for (const u of [b, a]) {
    await u.click("Lock");
    await u.p.getByLabel("Stellar testnet backup").fill(u.code);
    await u.click("Unlock private notes");
    await u.click("XLM history · " + (u === b ? 2 : 4));
    await u.p.getByText(u === b ? "Received" : "Sent · 2 notes", { exact: true }).waitFor();
    expect(await u.p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  }
  console.log("both browsers empty after restore and cash out");
} catch (e) {
  console.error("Stopped", e.name, e.message.split("\n")[0].slice(0, 85));
  for (const b of browsers)
    for (const p of b.contexts().flatMap((c) => c.pages())) {
      console.log(
        "alerts",
        (await p.getByRole("alert").allInnerTexts()).map((v) => v.slice(0, 155)),
        await p.getByRole("status").allInnerTexts(),
      );
    }
  process.exitCode = 1;
} finally {
  for (const b of browsers) await b.close();
}
