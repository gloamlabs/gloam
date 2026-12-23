import { expect, test } from "@playwright/test";
import { LOADED, settle, startDemo } from "./helpers";
import { formatUsd, formatUsdCompact } from "../src/lib/markets";

test("USD balances keep cents and small amounts", () => {
  expect(formatUsd(1234.5)).toBe("$1,234.50");
  expect(formatUsdCompact(10.01)).toBe("$10.01");
  expect(formatUsd(0.003)).toBe("<$0.01");
  expect(formatUsdCompact(Number.NaN)).toBe("Unavailable");
});

test("signed-out Home skips portfolio prices and vault reads", async ({ page }) => {
  const requests: string[] = [];
  await page.route(/\/api\/(markets|token-marks|rpc\/\d+)(\?|$)/, async (route) => {
    requests.push(new URL(route.request().url()).pathname);
    await route.fulfill({ status: 503 });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/app", LOADED);
  await expect(page.getByText(/to see your balance\./).first()).toBeVisible();
  await settle(page);
  expect(requests).toEqual([]);
});

for (const width of [375, 390]) {
  test(`signed-out money pages at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    const tabs = page.getByRole("navigation", { name: "App tabs" });
    await page.goto("/app");
    await expect(tabs.getByRole("link", { name: "Add funds" })).toBeVisible();
    const chip = page.locator("header.gl-mobilebar").getByRole("button", { name: /^Network:/ });
    await expect(page.locator("header.gl-mobilebar").getByRole("button", { name: /^(Sign in|Connect wallet)$/ })).toBeVisible();
    await chip.click();
    const menu = page.getByRole("menu", { name: "Select network" });
    await expect(menu.getByText("Owner-only proofs").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await page.locator("footer").scrollIntoViewIfNeeded();
    const bottom = await page.locator("footer").getByRole("link").last().boundingBox();
    const bar = await tabs.boundingBox();
    expect(bottom!.y + bottom!.height).toBeLessThanOrEqual(bar!.y);
    for (const [action, detail] of [["Add funds", "deposit amount"], ["Pay", "Pay from your private balance"]]) {
      await tabs.getByRole("link", {name: action, exact: true}).click();
      await expect(page.getByRole("main").getByText(new RegExp(detail))).toBeVisible();
      await expect(page.getByRole("main").getByRole("button", { name: /Sign in|Connect wallet/ }).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.goto("/app/disclose");
    await expect(page.getByText(/may already be spent/)).toBeVisible();
    await expect(page.getByRole("link", { name: /encrypted backup/ })).toHaveAttribute("href", "/app/settings#backup");
    await page.getByRole("tab", { name: "Payment" }).click();
    await expect(page.getByText(/rule out a self-payment/)).toBeVisible();
  });
}

test("payroll waits for a relay result before reporting an outage", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/relay", async route => {
    await gate;
    await route.fulfill({json: {ok:true, networks:[]}});
  });
  await page.goto("/app/payroll", { waitUntil: "domcontentloaded" });
  const toggle = page.getByRole("switch", { name: /Hide my wallet/ });
  await expect(page.getByText("Checking relay availability…")).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(page.getByText(/Relay unavailable/)).toHaveCount(0);
  release();
  await expect(page.getByText(/Relay unavailable/)).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(page.getByRole("button", { name: "Pay with wallet visible" })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("Solana remains selected when navigating to Pay from the phone tabs", async ({page}) => {
  test.skip(process.env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED !== "1", "Requires the Solana interface");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/app/solana");
  const header = page.locator("header.gl-mobilebar");
  const active = header.getByRole("button", { name: /^Network: Solana/ });
  await expect(active).toBeVisible();
  await active.click();
  const menu = page.getByRole("menu", { name: "Select network" });
  const selected = menu.getByRole("menuitemradio", { name: /^Solana / });
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAttribute("aria-checked", "true");
  await expect(selected.locator("..")).toContainText("Network privacy pool");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  const icons = page.locator('aside[aria-labelledby="sol-assets-title"] li img');
  await expect(icons.first()).toBeVisible();
  await icons.last().scrollIntoViewIfNeeded();
  await expect.poll(() => icons.evaluateAll(list => list.every(img => (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await expect(page).toHaveURL(/\/app\/solana$/);
  await expect(header.getByRole("button", {name:"Connect wallet"})).toBeVisible();
  await page.getByRole("navigation",{name:"App tabs"}).getByRole("link",{name:"Pay",exact:true}).click();
  await expect(page).toHaveURL(/tab=move/);
  await expect(active).toBeVisible();
  await expect(header.getByRole("button", {name:"Connect wallet"})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("Home shows private balance sources only when amounts are visible", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await startDemo(page);
  await page.goto("/app");
  const home = page.getByRole("region", { name: "Private balance", exact: true });
  const wallet = page.getByRole("region", { name: "Public wallet" });
  const networks = page.getByRole("region", { name: "Private balance by network" });
  const sources = networks.getByRole("button");
  await expect(sources.first()).toBeVisible();
  await expect(home).not.toContainText("Estimated in US dollars");
  await expect(home.getByRole("button", { name: "View breakdown" })).toBeVisible();
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 });
    const top = await wallet.boundingBox();
    const below = await networks.boundingBox();
    expect(below!.x).toBeCloseTo(top!.x, 0);
    expect(below!.width).toBeCloseTo(top!.width, 0);
    expect(below!.y - top!.y - top!.height).toBeCloseTo(16, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await home.getByRole("button", { name: "Hide amounts" }).click();
  await expect(networks).toHaveCount(0);
  await home.getByRole("button", { name: "Show amounts" }).click();
  await sources.first().click();
  await expect(page.getByRole("dialog").filter({ hasText: /private balance/i })).toBeVisible();
});

test("phone header keeps the network readable and the wallet menu on screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await startDemo(page);
  await page.goto("/app", { waitUntil: "domcontentloaded" });
  const header = page.locator("header.gl-mobilebar");
  const network = header.getByRole("button", { name: /^Network: Robinhood Chain/ });
  const account = header.getByRole("button", { name: /^0x/ });
  await expect(account).toBeVisible();
  await expect(network).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 360, 375, 390, 430, 460]) {
    await page.setViewportSize({ width, height: 812 });
    await expect(network.getByText("Testnet", { exact: true })).toBeVisible();
    expect(await network.evaluate(el => el.scrollWidth <= el.clientWidth &&
      Array.from(el.querySelectorAll("span")).every(s => s.clientWidth === 0 || s.scrollWidth <= s.clientWidth)
    ), `network label fits at ${width}px`).toBe(true);
    await account.click();
    const menu = header.getByRole("menu", { name: "Wallet" });
    await expect(menu).toBeVisible();
    const box = await menu.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
});
