// Local Chrome Native Messaging integration. All wallets, credentials, TLS
// identities, servers and the browser profile are disposable test fixtures.
// Playwright intercepts the application origin. No live Gloam page is loaded.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  child = require("node:child_process");
const { chromium } = require("@playwright/test");
const ts = require("typescript");
const app = path.resolve(__dirname, "..");
const binaries = path.resolve(process.argv[2] || path.resolve(app, "../../raspel/continuity/target/debug"));
const assert = require("node:assert/strict");
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "raspel-chrome-")));
const profile = dir + "/profile",
  extension = path.resolve(app, "../raspel-extension");
const services = [];
const witness = path.join(binaries, "raspel-witness");
const bridge = dir + "/raspel-bridge";
const cmd = (cwd, ...args) => child.execFileSync("openssl", args, { cwd, stdio: "pipe" });
async function start(i) {
  const w = dir + "/w" + i,
    c = dir + "/" + i;
  fs.mkdirSync(w);
  fs.mkdirSync(c);
  cmd(
    w,
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "1",
    "-subj",
    "/CN=fixture" + i,
    "-addext",
    "basicConstraints=critical,CA:TRUE",
  );
  cmd(w, "x509", "-in", "ca.pem", "-outform", "der", "-out", "ca.der");
  fs.copyFileSync(w + "/ca.der", c + "/ca.der");
  for (const d of [w, c]) {
    const name = d === w ? "witness.test" : "client.test";
    cmd(
      d,
      "req",
      "-new",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      "private.pem",
      "-out",
      "req.pem",
      "-subj",
      "/CN=" + name,
    );
    fs.writeFileSync(d + "/ext", "subjectAltName=DNS:" + name + "\nbasicConstraints=CA:FALSE\n");
    cmd(
      d,
      "x509",
      "-req",
      "-in",
      "req.pem",
      "-CA",
      w + "/ca.pem",
      "-CAkey",
      w + "/ca.key",
      "-CAcreateserial",
      "-days",
      "1",
      "-extfile",
      "ext",
      "-outform",
      "der",
      "-out",
      "cert.der",
    );
    cmd(d, "pkcs8", "-topk8", "-nocrypt", "-in", "private.pem", "-outform", "der", "-out", "key.der");
    fs.copyFileSync(d + "/cert.der", (d === w ? c : w) + "/peer.der");
  }
  const db = child
    .execFileSync(witness, ["init", w + "/db"])
    .toString()
    .trim();
  fs.writeFileSync(
    c + "/session.bin",
    Buffer.concat([Buffer.from(db, "hex"), require("node:crypto").randomBytes(64)]),
  );
  const proc = child.spawn(witness, ["serve-tls", w + "/db", "127.0.0.1:0", w], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  services.push(proc);
  const addr = await new Promise((ok, bad) => {
    proc.stdout.once("data", (buf) => ok(buf.toString().trim()));
    proc.once("error", bad);
    proc.once("exit", (code) => bad(new Error("witness exited " + code)));
  });
  fs.appendFileSync(dir + "/members", addr + " witness.test\n");
}
async function stop(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const stopped = new Promise((resolve) => proc.once("exit", resolve));
  if (proc.kill()) await stopped;
}
let context;
async function run() {
  const { statement, repeat, next } = JSON.parse(
    child.execFileSync(
      path.join(app, "../mcp/node_modules/.bin/tsx"),
      ["--tsconfig", "tsconfig.json", "scripts/selftest-raspel-funds.mts", "--emit-fixture"],
      { cwd: app, encoding: "utf8" },
    ),
  );
  fs.copyFileSync(path.join(binaries, "raspel-bridge"), bridge);
  assert.match(cmd(dir, "version").toString(), /^OpenSSL [34]\./);
  for (let i = 0; i < 4; i++) await start(i);
  child.execFileSync(bridge, ["--enroll"], { env: { ...process.env, RASPEL_ROSTER: dir } });
  const registry = profile + "/NativeMessagingHosts";
  fs.mkdirSync(registry, { recursive: true });
  fs.writeFileSync(
    dir + "/host",
    `#!/bin/sh
set -eu
export RASPEL_ROSTER="$(dirname "$0")"
exec "$RASPEL_ROSTER/raspel-bridge" "$@"
`,
    { mode: 0o700 },
  );
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
      "--disable-background-networking",
    ],
  });
  const sw =
    context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker", { timeout: 10000 }));
  const id = new URL(sw.url()).hostname;
  fs.writeFileSync(
    registry + "/org.raspel.gloam.json",
    JSON.stringify({
      name: "org.raspel.gloam",
      description: "Local synthetic Raspel test",
      type: "stdio",
      path: dir + "/host",
      allowed_origins: ["chrome-extension://" + id + "/"],
    }),
  );
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://gloam.trade") return route.abort();
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Offline fixture</title>",
      });
    if (url.pathname === "/index.js" || url.pathname === "/witness.js") {
      const file = url.pathname === "/index.js" ? "browser.ts" : "witness.ts";
      const source = fs.readFileSync(path.join(app, "src/lib/raspel", file), "utf8");
      const body = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      return route.fulfill({ contentType: "text/javascript", body });
    }
    if (["/worker.js", "/raspel.wasm"].includes(url.pathname))
      return route.fulfill({ path: path.join(app, "public/raspel/v1", url.pathname) });
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto("https://gloam.trade/");
  const call = (request) =>
    page.evaluate(
      async ({ id, request }) => {
        const { Raspel } = await import("/index.js"),
          { admitWitnessedPredicate } = await import("/witness.js");
        return admitWitnessedPredicate(new Raspel("/worker.js"), request, id);
      },
      { id, request },
    );
  assert.equal(await call(statement), true);
  console.log("ALLOW via Chromium extension, native host and four TLS witnesses");
  await page.evaluate(
    () =>
      new Promise((ok, bad) => {
        const d = indexedDB.deleteDatabase("raspel.browser");
        d.onsuccess = () => ok(true);
        d.onerror = bad;
      }),
  );
  await stop(services[0]);
  assert.equal(await call(next), false);
  console.log("DENY changed question after browser reset and one witness outage");
  assert.equal(await call(repeat), true);
  console.log("ALLOW original immediately after denial with three witnesses");
  await stop(services[1]);
  await assert.rejects(call(repeat), /Missing or mismatched Raspel decision/);
  console.log("BLOCK with two witnesses");
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await context?.close();
    } finally {
      await Promise.all(services.map(stop));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
