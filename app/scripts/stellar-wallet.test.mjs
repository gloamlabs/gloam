// node --experimental-strip-types --test scripts/stellar-wallet.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, Networks, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk/base";
import {
  balances, connectEmbedded, enableEmbedded, enableUsdc, ISSUER, validateAddress, XLM_ACCOUNT,
} from "../src/lib/stellarWallet.ts";

const key = Keypair.random();
const address = key.publicKey();
const account = { ...XLM_ACCOUNT, address };
const wallet = { walletId: "chosen", accounts: [account] };
const signal = new AbortController().signal;
const other = Keypair.random();
const state = {
  account_id: address, sequence: "27036054624141312", balances: [
    { asset_type: "native", balance: "10000.0000000" },
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: other.publicKey(), balance: "4.0000000" },
  ],
};
function offline(t, value = state) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    if (init.method === "POST") return Response.json({ successful: false }, { status: 400 });
    return value instanceof Response ? value : Response.json(value);
  });
  return requests;
}

test("only public G addresses with valid checksums reach Horizon", async t => {
  const requests = offline(t);
  for (const bad of [key.secret(), address.slice(0, 55) + (address.endsWith("A") ? "B" : "A"), "0x" + "a".repeat(40), "M" + address.slice(1)]) {
    await assert.rejects(balances(bad, signal), /valid Stellar/);
  }
  assert.equal(requests.length, 0);
  assert.equal(validateAddress(address), address);
});

test("balance precision, testnet host, issuer pin and no duplicate trustline request", async t => {
  const requests = offline(t, { ...state, balances: [...state.balances, {
    ...state.balances[1], asset_issuer: ISSUER, balance: "0.0000001",
  }] });
  assert.deepEqual(await enableUsdc(address, signal, assert.fail), {
    xlm: "10000", usdc: "0.0000001", sequence: state.sequence,
  });
  assert.equal(requests[0].url, "https://horizon-testnet.stellar.org/accounts/" + address);
  assert.equal(requests.length, 1);
});

test("404 is inactive", async t => {
  offline(t, new Response(null, { status: 404 }));
  assert.equal(await balances(address, signal), null);
});
test("outages do not become zero balances", async t => {
  offline(t, new Response(null, { status: 503 }));
  await assert.rejects(balances(address, signal), /verify/);
});
test("reject a response for a different address", async t => {
  offline(t);
  await assert.rejects(balances(other.publicKey(), signal), /verify/);
});

test("use existing XLM key or refresh only the selected wallet after concurrent creation", async () => {
  assert.equal(await connectEmbedded({ wallet }, signal), address);
  let created;
  const session = {
    wallet: { ...wallet, accounts: [] }, organizationId: "org",
    client: { createWalletAccounts: async data => { created = data; throw Error("already exists"); } },
    refresh: async () => [{ ...wallet, walletId: "wrong" }, wallet],
  };
  assert.equal(await connectEmbedded(session, signal), address);
  assert.deepEqual(created, { organizationId: "org", walletId: "chosen", accounts: [XLM_ACCOUNT] });
  assert.equal(XLM_ACCOUNT.path, "m/44'/148'/0'");
  await assert.rejects(connectEmbedded({ ...session, refresh: async () => [{ ...wallet, walletId: "wrong" }] }, signal));
});

for (const scenario of ["wrong key", "public network", "modified envelope", "disconnected"]) {
  test(scenario + " cannot submit", async t => {
    const requests = offline(t);
    const controller = new AbortController();
    await assert.rejects(enableUsdc(address, controller.signal, async envelope => {
      const tx = scenario === "modified envelope"
        ? new TransactionBuilder(new Account(address, state.sequence), { networkPassphrase: Networks.TESTNET, fee: "200" })
          .addOperation(Operation.changeTrust({ asset: new Asset("USDC", ISSUER) })).setTimeout(120).build()
        : new Transaction(envelope, scenario === "public network" ? Networks.PUBLIC : Networks.TESTNET);
      tx.sign(scenario === "wrong key" ? other : key);
      if (scenario === "disconnected") controller.abort();
      return tx.toXDR();
    }), /did not match|wallet changed/);
    assert.equal(requests.length, 1);
  });
}

test("real Ed25519 signature, one fixed operation, reject a failed Horizon submission", async t => {
  const requests = offline(t);
  const session = {
    wallet, organizationId: "org", refresh: async () => [wallet],
    client: { signRawPayload: async req => {
      assert.equal(req.hashFunction, "HASH_FUNCTION_NOT_APPLICABLE");
      assert.equal(req.signWith, address);
      const sig = Buffer.from(key.sign(Buffer.from(req.payload, "hex"))).toString("hex");
      return { r: sig.slice(0, 64), s: sig.slice(64) };
    } },
  };
  await assert.rejects(enableEmbedded(session, address, signal), /confirm/);
  assert.equal(requests.length, 2);
  const { url, init } = requests[1];
  assert.equal(url, "https://horizon-testnet.stellar.org/transactions");
  const tx = new Transaction(new URLSearchParams(init.body).get("tx"), Networks.TESTNET);
  assert.equal(tx.source, address);
  assert.equal(tx.fee, "100");
  assert.equal(tx.operations.length, 1);
  assert.equal(tx.operations[0].type, "changeTrust");
  assert.equal(tx.operations[0].line.getIssuer(), ISSUER);
  assert.equal(tx.operations[0].line.getCode(), "USDC");
  assert.equal(key.verify(tx.hash(), tx.signatures[0].signature), true);
});
