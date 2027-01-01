/**
 * Self-test: a Gloam address in a line of text (lib/tagShort). Every gloamr1 address starts with
 * the same 36 characters, so those are left out and two addresses never read the same.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-tag-short.mts
 */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { tagEnds } from "../src/lib/tagShort";

const tags: string[] = [];
for (let i = 0; i < 40; i++) {
  const k = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  tags.push(`gloamr1.${Buffer.from(await webcrypto.subtle.exportKey("spki", k.publicKey)).toString("base64url")}`);
}
const key = (t: string) => t.slice("gloamr1.".length);
assert.ok(tags.every((t) => key(t).slice(0, 36) === key(tags[0]!).slice(0, 36)), "every address starts the same");
assert.equal(new Set(tags.map((t) => tagEnds(t).split("…")[1])).size, tags.length, "the start shown is its own");
const t = tags[0]!;
assert.equal(tagEnds(t), `gloamr1…${key(t).slice(36, 44)}…${t.slice(-8)}`);
// made to match the old short form, its first 12 characters and its last 6
const made = `${t.slice(0, 50)}${"A".repeat(t.length - 56)}${t.slice(-6)}`;
assert.ok(made.slice(0, 12) === t.slice(0, 12) && made.slice(-6) === t.slice(-6));
assert.notEqual(tagEnds(made), tagEnds(t), "a look-alike reads differently");
assert.equal(tagEnds("gloamr3.AQabcdefghijklmnopqrstuvwxyz"), "gloamr3…AQabcdef…stuvwxyz");
assert.equal(tagEnds("gloamr3.short"), "gloamr3.short");
assert.equal(tagEnds("@yomi"), "@yomi");
console.log("tag short: ok");
