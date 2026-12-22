import { expect, test } from "@playwright/test";
import { LOADED, startDemo } from "./helpers";

const mode = process.env.NEXT_PUBLIC_RASPEL_FUNDS;

test("proof of funds keeps the same minimum across reloads and readers", async ({ page }) => {
  test.skip(mode !== "1", "requires local history");
  await startDemo(page);
  await page.goto("/app/disclose?mode=funds", LOADED);
  const amount = page.getByRole("textbox", { name: "At least", exact: true });
  const reader = page.getByLabel("Who is this for?");
  const create = page.getByRole("button", { name: "Create proof" });
  const copy = page.getByRole("button", { name: "Copy proof" });
  await expect(page.getByText(/Raspel remembers/)).toBeVisible();
  await amount.fill("1");
  await reader.fill("First reader");
  await create.click();
  await expect(copy).toBeVisible();
  await page.reload(LOADED);
  await amount.fill("1.1");
  await reader.fill("Another reader");
  await create.click();
  await expect(page.getByText(/overlap an earlier proof/)).toBeVisible();
  await expect(copy).toHaveCount(0);
  await amount.fill("1.00");
  await create.click();
  await expect(copy).toBeVisible();
  await page.getByRole("button", { name: "Make another" }).click();
  await page.route("**/raspel/v1/raspel.wasm", route => route.abort());
  await create.click();
  await expect(page.getByText(/could not check and save/)).toBeVisible();
  await expect(copy).toHaveCount(0);
});

test("witnessed funds cannot be copied when the companion is absent", async ({ page }) => {
  test.skip(mode !== "witnessed", "requires witnessed history");
  await startDemo(page);
  await page.goto("/app/disclose?mode=funds", LOADED);
  await expect(page.getByText(/desktop companion also saves/)).toBeVisible();
  await page.getByRole("textbox", { name: "At least", exact: true }).fill("1");
  await page.getByLabel("Who is this for?").fill("First reader");
  await page.getByRole("button", { name: "Create proof" }).click();
  await expect(page.getByText(/could not confirm your proof history/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy proof" })).toHaveCount(0);
});
