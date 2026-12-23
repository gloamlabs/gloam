/**
 * A balance that hasn't been read is never called empty (lib/balanceWords), on every network's Vault
 * and Home: while it loads, Solana and Starknet told people with money to send some first.
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-balance-words.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BALANCE_READING, BALANCE_UNREAD, nextUnread, privateNote } from "../src/lib/balanceWords";

assert.equal(privateNote({ read: false, failed: false, has: false }), BALANCE_READING);
assert.equal(privateNote({ read: false, failed: true, has: false }), BALANCE_UNREAD);
assert.match(privateNote({ read: true, failed: false, has: false }), /^Nothing here yet/);
assert.match(privateNote({ read: true, failed: true, has: true }), /^Read and decrypted/);
for (const failed of [false, true]) {
  assert.equal(nextUnread(failed).action, null);
  for (const t of [nextUnread(failed).text, privateNote({ read: false, failed, has: false })]) assert.doesNotMatch(t, /nothing|send|empty|0\.00/i);
}

const file = (name: string) => readFileSync(new URL(`../src/components/app/${name}.tsx`, import.meta.url), "utf8");
for (const net of ["Solana", "Starknet", "Stellar"]) {
  const vault = file(`${net}Vault`), home = file(`${net}PortfolioView`);
  assert.match(vault, /note=\{privateNote\(/, `${net}: the Vault's line knows whether the balance was read`);
  assert.match(vault, /nextUnread\(/, `${net}: and so does its next step`);
  assert.match(home, /BALANCE_UNREAD/, `${net}: Home says when the balance couldn't be read`);
}
assert.match(file("VaultHome"), /privateLoading\s*\? BALANCE_READING/, "the EVM networks too");
console.log("selftest-balance-words: ok");
