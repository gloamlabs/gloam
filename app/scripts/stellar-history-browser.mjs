import { chromium, webkit } from "@playwright/test";
if (!process.argv[2]) throw Error("Pass the compiled benchmark bundle path");
await Promise.all(
  [
    [chromium, 1366],
    [webkit, 375],
  ].map(async ([engine, width]) => {
    const b = await engine.launch();
    try {
      const p = await b.newPage({
        viewport: { width, height: 844 },
        isMobile: width === 375,
        hasTouch: width === 375,
      });
      p.on("console", (m) => console.log(width, m.text()));
      p.on("pageerror", (err) => console.log(width, err.message.slice(0, 160)));
      await p.route("http://localhost:31234/", (r) =>
        r.fulfill({ body: "<html></html>", contentType: "text/html" }),
      );
      await p.goto("http://localhost:31234/");
      await p.addScriptTag({ path: process.argv[2] });
      await p.evaluate(() => HistoryTest.benchmark());
    } catch (e) {
      console.log(width, e.message.slice(0, 330));
      process.exitCode = 1;
    } finally {
      await b.close();
    }
  }),
);
