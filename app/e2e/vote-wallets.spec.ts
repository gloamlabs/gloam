import { expect, test } from "@playwright/test";

// Only local, injected fixtures. No voting, signatures, RPC or wallet popups.
for (const path of ["/vote", "/vote/private-swaps-next"]) {
  test(`vote wallet choice and disconnect stay local to ${path}`, async ({ page, baseURL }) => {
    test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname));
    if (path !== "/vote") await page.setViewportSize({ width: 375, height: 812 });
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL!).origin) return route.abort();
      if (url.pathname === "/api/vote/me") {
        const { address } = route.request().postDataJSON();
        return route.fulfill({ json: { ok: true, data: { address, votes: {}, name: null } } });
      }
      if (route.request().method() === "POST") return route.abort();
      return route.continue();
    });
    await page.addInitScript(() => {
      localStorage.setItem("gloam.evm.wallet.v1", "app.wallet");
      const calls: string[] = [];
      Object.assign(window, { voteCalls: calls });
      window.addEventListener("eip6963:requestProvider", () => {
        for (const [name, suffix] of [["First", "a1"], ["Second", "b2"]] as const) {
          const provider = {
            async request({ method }: { method: string }) {
              calls.push(name + ":" + method);
              if (method === "eth_chainId") return "0x1";
              if (method === "wallet_requestPermissions") return [];
              if (method === "eth_requestAccounts" || method === "eth_accounts") return ["0x" + suffix.repeat(20)];
              throw Error("Unexpected request");
            },
            on() {}, removeListener() {},
          };
          const info = { name, rdns: name.toLowerCase() + ".wallet", uuid: crypto.randomUUID(), icon: "" };
          window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info, provider } }));
        }
      });
    });
    await page.goto(path);
    const connect = page.getByRole("button", { name: /Connect wallet to/ }).first();
    const picker = page.getByRole("dialog", { name: "Choose a wallet" });
    const calls = () => page.evaluate(() => (window as unknown as { voteCalls: string[] }).voteCalls);
    await connect.click();
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    expect(await calls()).toEqual([]);
    await connect.click();
    await picker.getByRole("button", { name: /Second/ }).click();
    const disconnect = page.getByRole("button", { name: /Disconnect/ }).first();
    await expect(disconnect).toBeVisible();
    await page.reload();
    await expect(disconnect).toBeVisible();
    const before = await calls();
    expect(before.length).toBeGreaterThan(0);
    expect(before.every(c => c.startsWith("Second:eth_"))).toBe(true);
    await disconnect.click();
    await connect.click();
    await picker.getByRole("button", { name: /First/ }).click();
    await expect(disconnect).toBeVisible();
    expect(await calls()).toContain("First:eth_requestAccounts");
    expect(await page.evaluate(() => localStorage.getItem("gloam.evm.wallet.v1"))).toBe("app.wallet");
  });
}
