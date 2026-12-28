import { expect, test, type Page } from "@playwright/test";
import { LOADED, startDemo } from "./helpers";


const path = "/app/disclose?mode=funds";
async function form(page: Page, minimum: string, who: string) {
  await page.getByRole("button", { name: /USDG/ }).click();
  await page.getByRole("textbox", { name: "At least", exact: true }).fill(minimum);
  await page.getByLabel("Who is this for?").fill(who);
  await page.getByRole("button", { name: "Review request" }).click();
  await expect(page.getByRole("button", { name: "Save and check" })).toBeVisible();
}
async function save(page: Page) {
  await page.getByRole("button", { name: "Save and check" }).click();
}

test("a short answer is saved before a second reader asks for a smaller amount", async ({page}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await startDemo(page);
  await page.goto(path, LOADED);
  await form(page, "50000", "North Auction");
  await expect(page.getByText(/cannot cover/)).toHaveCount(0);
  await save(page);
  await expect(page.getByText(/cannot cover the minimum/)).toBeVisible();
  await page.reload(LOADED);
  await form(page, "10000", "South Auction");
  await save(page);
  await expect(page.getByText(/Privacy limit reached/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Copy proof"})).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("editing is free, exact reuse across readers works, a changed minimum is blocked", async ({page}) => {
  await startDemo(page);
  await page.goto(path, LOADED);
  await form(page, "12000", "North Auction");
  await page.getByRole("button", {name:"Edit request"}).click();
  await form(page, "10000", "North Auction");
  await save(page);
  await expect(page.getByRole("button",{name:"Copy proof"})).toBeVisible();
  await page.reload(LOADED);
  await form(page, "10,000.00", "South Auction");
  await save(page);
  await expect(page.getByRole("button",{name:"Copy proof"})).toBeVisible();
  await page.reload(LOADED);
  await form(page, "12000", "South Auction");
  await save(page);
  await expect(page.getByText(/Privacy limit reached/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Copy proof"})).toHaveCount(0);
});

test("missing worker blocks both outcomes", async ({page}) => {
  await startDemo(page);
  await page.goto(path, LOADED);
  await page.route("**/raspel/v1/raspel.wasm", route => route.abort());
  for (const amount of ["10000","50000"]) {
    await form(page,amount,"North Auction");
    await save(page);
    await expect(page.getByText(/could not complete this check/)).toBeVisible();
    await expect(page.getByRole("button",{name:"Copy proof"})).toHaveCount(0);
    await expect(page.getByText(/cannot cover the minimum/)).toHaveCount(0);
    await page.getByRole("button", {name:"Edit request"}).click();
  }
});

test("a minimum receipt blocks an overlapping funds check", async ({ page }) => {
  await startDemo(page);
  await page.evaluate(() => {
    const data = JSON.parse(sessionStorage.getItem("gloam_demo_state")!);
    data.notes.find((n: {id:string}) => n.id === "demo-robinhood-0").id = "imp-demo-received";
    sessionStorage.setItem("gloam_demo_state", JSON.stringify(data));
  });
  await page.goto("/app/disclose?mode=payment", LOADED);
  await page.getByText("Only show it was at least", {exact:false}).first().click();
  await page.getByRole("textbox", { name: "At least", exact: true }).fill("30000");
  await page.getByLabel("Who is this for?").fill("Lender");
  await save(page);
  await expect(page.getByRole("button", {name:"Copy proof"})).toBeVisible();
  await page.goto(path, LOADED);
  await form(page, "33000", "Another reader");
  await save(page);
  await expect(page.getByText(/Privacy limit reached/)).toBeVisible();
  await expect(page.getByRole("button", {name:"Copy proof"})).toHaveCount(0);
});

test("overlapping questions serialize and denial never charges unrelated notes", async ({page}) => {
  await page.goto(path, LOADED);
  const results = await page.evaluate(async () => {
    function ask(markers: string, id: string) {
      return new Promise<string>((resolve, reject) => {
        const worker = new Worker("/raspel/v1/worker.js", {type:"module"});
        worker.onmessage = ({ data }) => { worker.terminate(); resolve(data); };
        worker.onerror = () => { worker.terminate(); reject(new Error("worker failed")); };
        worker.postMessage({ op: "predicate", config: {
          subjects: Array.from(markers, m => m.repeat(64)), predicate: id.repeat(64),
        } });
      });
    }
    const race = await Promise.all([ask("ab","1"), ask("b","2")]);
    return [race.sort(), await ask("cd","3"), await ask("d","4"), await ask("fe","5"),
      await ask("ef","5"), await ask("ae","6"), await ask("ec","7"),
      await ask("0e","8"), await ask("0","9")];
  });
  expect(results).toEqual([["denied","verified"], "verified","denied","verified",
    "verified","denied","denied","denied","verified"]);
});

test("an unavailable history stops funds checks before either outcome", async ({page}) => {
  await startDemo(page);
  await page.goto(path, LOADED);
  // A newer database cannot be opened by the v1 worker. Only this test
  // context has that database. No worker response is mocked.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const db = indexedDB.open("raspel.browser", 2);
    db.onsuccess = () => { db.result.close(); resolve(); };
    db.onerror = () => reject(db.error);
  }));
  for (const minimum of ["10000", "50000"]) {
    await form(page, minimum, "Reader");
    await save(page);
    await expect(page.getByText(/could not complete this check/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy proof" })).toHaveCount(0);
    await expect(page.getByText(/cannot cover the minimum/)).toHaveCount(0);
    await page.getByRole("button", { name: "Edit request" }).click();
  }
});
