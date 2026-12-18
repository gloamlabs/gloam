import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import * as web from "../src/lib/phoneProtocol";

process.env.GLOAM_PARTNERS_STORE = "memory";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
const { POST } = await import("../src/app/api/phone-view/route");
const phone: typeof web = process.env.PHONE_MODULE ? await import(pathToFileURL(process.env.PHONE_MODULE).href) : web;
const ownerKey = privateKeyToAccount(generatePrivateKey());
const owner = ownerKey.address.toLowerCase();
const at = Date.now();
const device = randomBytes(32),
  browser = randomBytes(32);
const request = at + "." + phone.publicPart(device);
assert.equal(web.validRequest(request, at + web.lifetime), false);
assert.throws(() => web.message(owner, request + "x"));
async function challenge(mod: typeof web) {
  const sig = await ownerKey.signMessage({ message: mod.message(owner, request) });
  return mod.proof(request, sig.slice(2, 66), sig.slice(66, 130));
}
const { write, salt, code } = await challenge(phone);
assert.equal(code.length, 8);
assert.deepEqual({ write, salt, code }, await challenge(web));
const pub = web.publicPart(browser);
const g = { owner, write, pub, key: web.shared(browser, request.slice(14), salt) };
const receiver = { owner, write, pub, key: phone.shared(device, pub, salt) };
assert.equal(receiver.key, g.key);
const id = phone.digest(write);
const send = (op: string, packet?: web.Envelope, token = write, after = 0) =>
  POST(
    new Request("https://example.invalid/api/phone-view", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op, id, packet, write: op === "read" ? undefined : token, after }),
    }),
  );
const view = {
  owner,
  at,
  lines: [{ network: "Base", symbol: "USDC", quantity: "99.23", usd: 99.23 }],
  history: Array.from({ length: 5000 }, (_, i) => ({
    network: "Base",
    symbol: "USDC",
    quantity: "0.01",
    at: at - i,
    id: web.digest("tx" + i),
    kind: "Public · Received",
  })),
};
const initial = web.encryptView(g, view, randomBytes(12));
assert.equal((await send("read")).status, 404);
assert.equal((await send("start", initial, web.digest("bad"))).status, 403);
assert.equal((await send("start", initial)).status, 200);
assert.equal((await send("start", initial)).status, 409);
const data = await (await send("read")).json();
assert.equal(data.v, 1);
for (const privateText of ["Base", "USDC", owner, write, g.key])
  assert.ok(!JSON.stringify(data).includes(privateText));
assert.deepEqual(phone.decryptView(receiver, data.packet, 0), view);
assert.throws(() => phone.decryptView(receiver, data.packet, at));
assert.throws(() => phone.decryptView({ ...receiver, owner: "other" }, data.packet, 0));
assert.throws(() => phone.decryptView({ ...receiver, key: web.digest("wrong") }, data.packet, 0));
assert.throws(() => phone.decryptView(receiver, { ...initial, at: at + 1 }, 0));
assert.throws(() => phone.decryptView(receiver, { ...initial, blob: "!!" + initial.blob.slice(2) }, 0));
assert.equal((await (await send("read", undefined, write, at)).json()).same, true);
const empty = { owner, at: at + 1, lines: [], history: view.history };
const next = web.encryptView(g, empty, randomBytes(12));
assert.equal((await send("update", next)).status, 200);
assert.deepEqual(phone.decryptView(receiver, (await (await send("read")).json()).packet, at), empty);
assert.equal((await send("update", initial)).status, 409);
assert.equal((await send("stop", undefined, web.digest("bad"))).status, 403);
assert.equal((await send("stop")).status, 200);
assert.equal((await send("read")).status, 410);
assert.equal((await send("update", next)).status, 410);
assert.equal((await send("start", next)).status, 410);
console.log(
  "Phone pairing passed with 5,000 rows, zero balance, tamper and replay rejection, expiry and revocation.",
);
