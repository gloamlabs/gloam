import { expect, test } from "@playwright/test";
import { LOADED, startDemo } from "./helpers";

test.skip(process.env.NEXT_PUBLIC_RASPEL_FUNDS !== "1", "requires the Raspel build flag");

test("proof of funds keeps the same minimum across reloads and readers", async ({ page }) => {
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
