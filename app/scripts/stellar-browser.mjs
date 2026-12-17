// Start the local testnet app first, then run node scripts/stellar-browser.mjs testnet.
// The adapter replaces wallet prompts only. Real proofs, signatures and settlement
// use disposable Friendbot accounts. No screenshots or key material are saved.
import { chromium, webkit, expect } from "@playwright/test";
import { Server } from "@stellar/stellar-sdk/rpc";
import {
  Keypair,
  Networks,
  Transaction,
  Asset,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk/base";
if (process.argv[2] !== "testnet") throw Error("Pass testnet explicitly.");
const symbol = process.argv[3] ?? "XLM";
if (!["XLM", "USDC"].includes(symbol)) throw Error("Expected XLM or USDC");
const usdc = symbol === "USDC";
const issuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

// Buy exactly the test USDC for two deposits with a disposable Friendbot balance.
async function fundUsdc(kp) {
  const rpc = new Server("https://soroban-testnet.stellar.org");
  expect((await rpc.getNetwork()).passphrase).toBe(Networks.TESTNET);
  const tx = new TransactionBuilder(await rpc.getAccount(kp.publicKey()), {
    fee: "1000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: "10",
        destination: kp.publicKey(),
        destAsset: new Asset("USDC", issuer),
        destAmount: "0.21",
        path: [],
      }),
    )
    .setTimeout(120)
    .build();
  tx.sign(kp);
  const result = await rpc.sendTransaction(tx);
  expect(result.status).toBe("PENDING");
  expect((await rpc.pollTransaction(result.hash)).status).toBe("SUCCESS");
}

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
  // A Next dev rebuild can otherwise reload the page during a real payment.
  // Only isolate the development server's hot reload socket.
  await p.routeWebSocket(
    /^ws:\/\/localhost:3000\/_next\/webpack-hmr/,
    () => {},
  );
  p.on("framenavigated", (frame) => {
    if (frame === p.mainFrame()) console.log(width, "document loaded");
  });
  p.setDefaultTimeout(100000);
  const kp = Keypair.random(),
    addr = kp.publicKey();
  await p.exposeFunction("testSign", (x) => {
    const tx = new Transaction(x, Networks.TESTNET);
    const op = tx.operations[0];
    const trust =
      usdc &&
      op?.type === "changeTrust" &&
      op.line.getCode() === "USDC" &&
      op.line.getIssuer() === issuer &&
      tx.fee === "100";
    if (
      tx.source !== addr ||
      tx.operations.length !== 1 ||
      (!trust && op?.type !== "invokeHostFunction") ||
      BigInt(tx.fee) > 20000000n
    )
      throw Error("Unexpected transaction");
    tx.sign(kp);
    console.log(
      "test signature",
      width,
      Buffer.from(tx.hash()).toString("hex"),
    );
    return tx.toXDR();
  });
  await p.addInitScript(
    ({ addr, networkPassphrase }) => {
      if (location.origin !== "http://localhost:3000") return;
      window.addEventListener(
        "message",
        async ({ data: m, source: eventSource, origin }) => {
          if (
            eventSource !== window ||
            origin !== location.origin ||
            m?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST"
          )
            return;
          if (window.rejectSignature && m.type === "SUBMIT_TRANSACTION") {
            window.postMessage(
              {
                source: "FREIGHTER_EXTERNAL_MSG_RESPONSE",
                messagedId: m.messageId,
                error: "Rejected",
              },
              location.origin,
            );
            return;
          }
          const answer = {
            source: "FREIGHTER_EXTERNAL_MSG_RESPONSE",
            messagedId: m.messageId,
            publicKey: addr,
            isConnected: true,
            networkDetails: {
              network: "TESTNET",
              networkPassphrase: window.wrongNetwork
                ? "wrong"
                : networkPassphrase,
              networkUrl: "https://horizon-testnet.stellar.org",
            },
            networkPassphrase,
            network: "TESTNET",
          };
          if (
            m.type === "SUBMIT_TRANSACTION" &&
            m.networkPassphrase === networkPassphrase
          ) {
            answer.signedTransaction = await window.testSign(m.transactionXdr);
            answer.signerAddress = addr;
          }
          window.postMessage(answer, location.origin);
        },
      );
    },
    { addr, networkPassphrase: Networks.TESTNET },
  );
  await p.goto(site + "/app/stellar", { waitUntil: "domcontentloaded" });
  await p.waitForLoadState("load");
  const click = async (text) => {
    console.log(width, "click", text);
    await p.getByRole("button", { name: text, exact: true }).click();
  };
  await click("Essential only");
  await p.waitForTimeout(1500);
  if (usdc) {
    await p.evaluate(() => {
      window.wrongNetwork = true;
    });
    await click("Connect Freighter");
    await p
      .getByText("Switch Freighter to Testnet and reconnect.", { exact: true })
      .waitFor({ timeout: 15000 });
    await p.evaluate(() => {
      window.wrongNetwork = false;
    });
    console.log(width, "rejected wrong network");
  }
  await click("Connect Freighter");

  await click("Get test XLM from Friendbot");
  if (usdc) {
    let submissions = 0;
    p.on("request", (req) => {
      if (req.method() === "POST" && req.url().endsWith("/transactions"))
        submissions++;
    });
    await p.evaluate(() => {
      window.rejectSignature = true;
    });
    await click("Sign to enable test USDC");
    await p
      .getByRole("alert")
      .filter({ hasText: /Freighter|sign|reject|cancel/i })
      .first()
      .waitFor({ timeout: 25000 });
    expect(submissions).toBe(0);
    console.log(width, "rejected signing without submission");
    await p.evaluate(() => {
      window.rejectSignature = false;
    });
    await click("Refresh");
    await click("Sign to enable test USDC");
    await p
      .locator("dl dd")
      .nth(1)
      .filter({ hasText: /^0(\.0+)?$/ })
      .waitFor();
    expect(submissions).toBe(1);
    if (width < 500) {
      await fundUsdc(kp);
      await click("Refresh");
      await p
        .locator("dl dd")
        .nth(1)
        .filter({ hasText: /^0\.210*$/ })
        .waitFor();
    }
  }
  await click("Create private backup");
  const code = await p.locator("main code").innerText();
  await click("I saved my backup");
  await click("Unlock private notes");
  if (usdc) await click(symbol);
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
  const desktop = await start(chromium, 1366);
  const phone = await start(webkit, 375);
  const [a, b] = usdc ? [phone, desktop] : [desktop, phone];
  await a.p.getByLabel("Amount in " + symbol, { exact: true }).fill("0.1");
  await a.click("Review shield");
  await a.click("Confirm shield");
  await check(a, "Shield confirmed · 0.1 " + symbol);
  await a.p.getByLabel("Amount in " + symbol, { exact: true }).fill("0.11");
  await a.click("Review shield");
  await a.click("Confirm shield");
  await check(a, "Shield confirmed · 0.11 " + symbol);
  await a.click("Send");
  await a.p.getByLabel("Recipient code").fill(b.tag);
  await a.p.getByLabel("Amount in " + symbol, { exact: true }).fill("0.17");
  await a.click("Review send");
  await a.click("Confirm send");
  await check(a, "Send confirmed · 0.17 " + symbol);
  for (const [u, value] of [
    [b, "0.17"],
    [a, "0.04"],
  ]) {
    // Reconnect after a full reload as well as verifying the lock control.
    if (
      await u.p.getByRole("button", { name: "Lock", exact: true }).isVisible()
    )
      await u.click("Lock");
    await u.p.reload({ waitUntil: "load" });
    await u.click("Connect Freighter");
    await u.p.getByRole("button", { name: "Create private backup" }).waitFor();
    await u.p.getByLabel("Stellar testnet backup").fill(u.code);
    await u.click("Unlock private notes");
    await u.p.getByText("Refresh notes", { exact: true }).waitFor();
    if (usdc) await u.click(symbol);
    await u.p.getByText(value + " " + symbol, { exact: true }).waitFor();
    await u.click("Cash out");
    await u.p
      .getByRole("button", {
        name: new RegExp(
          "^Cash out " + value.replace(".", "[.]") + " " + symbol,
        ),
      })
      .click();
    await u.click("Confirm cash out");
    await check(u, "Cash out confirmed · " + value + " " + symbol);
    await u.p.getByText("0 " + symbol, { exact: true }).waitFor();
  }
  for (const u of [b, a]) {
    await u.click("Lock");
    await u.p.getByRole("button", { name: "Create private backup" }).waitFor();
    await u.p.getByLabel("Stellar testnet backup").fill(u.code);
    await u.click("Unlock private notes");
    await u.p.getByText("Refresh notes", { exact: true }).waitFor();
    if (usdc) await u.click(symbol);
    await u.click(symbol + " history · " + (u === b ? 2 : 4));
    await u.p
      .getByText(u === b ? "Received" : "Sent · 2 notes", { exact: true })
      .waitFor();
    expect(
      await u.p.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBe(0);
  }
  console.log("both browsers empty after restore and cash out");
} catch (e) {
  console.error(
    "Stopped",
    e.name,
    e.message.split("\n").slice(0, 5).join(" ").slice(0, 320),
  );
  for (const b of browsers)
    for (const p of b.contexts().flatMap((c) => c.pages())) {
      console.log(
        "alerts",
        (await p.getByRole("alert").allInnerTexts()).map((v) =>
          v.slice(0, 155),
        ),
        await p.getByRole("status").allInnerTexts(),
      );
    }
  process.exitCode = 1;
} finally {
  for (const b of browsers) await b.close();
}
