import "../src/auth/polyfills.native";
import { registerRootComponent } from "expo";
import React, { useState, useEffect } from "react";
import { View, Text } from "react-native";
import { base64 } from "@scure/base";
import Proof from "../src/components/StellarProof";
import {
  Keypair,
  Transaction,
  Networks,
  Asset,
  TransactionBuilder,
  Operation,
} from "@stellar/stellar-sdk/base";
import { Server } from "@stellar/stellar-sdk/rpc";

import { activate, enableUsdc, ISSUER } from "../src/lib/stellarWallet";
import { execute, scan, statement, type Intent } from "../src/lib/stellarPrivate/flow";
import { openKeys, newBackup } from "../src/lib/stellarPrivate/keys";
import type { RunProof } from "../src/lib/stellarPrivate/prover";

// Explicit standalone entry for an isolated simulator. Never imported by the app.
const asset = process.env.EXPO_PUBLIC_STELLAR_TEST_ASSET;
if (process.env.EXPO_PUBLIC_STELLAR_TESTNET !== "1" || (asset !== "XLM" && asset !== "USDC"))
  throw Error("Explicit testnet and test asset required");
const symbol: "XLM" | "USDC" = asset;
function Harness() {
  const [logs, output] = useState(["Disposable testnet wallets"]);
  const [task, taskset] = useState<React.ComponentProps<typeof Proof> | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const log = (m: string) => {
      output((v) => [...v.slice(-17), m]);
      console.log("SIM_RESULT " + m);
    };
    const prove: RunProof = (job) =>
      new Promise((resolve, reject) =>
        taskset({
          job,
          finish: async (result) => {
            taskset(null);
            if (result) resolve({ proof: base64.decode(result.proof), publicInputs: result.publicInputs });
            else reject(Error("Proof failed"));
          },
        }),
      );
    const make = async () => {
      const key = Keypair.random(),
        address = key.publicKey(),
        code = newBackup(address);
      log("Friendbot");
      await activate(address, signal);
      const restore = () => openKeys(address, code);
      const sign = async (x: string) => {
        const tx = new Transaction(x, Networks.TESTNET);
        if (tx.source !== address || tx.operations.length !== 1 || BigInt(tx.fee) > 20000000n)
          throw Error("Unexpected tx");
        tx.sign(key);
        return tx.toXDR();
      };
      if (symbol === "USDC") await enableUsdc(address, signal, sign);
      return {
        key,
        address,
        restore,
        run: async (intent: Intent) => {
          const tx = await execute(
            {
              keys: restore(),
              intent,
              signal,
              prove,
              progress: log,
              pending: (hash) => log("Pending " + hash),
            },
            sign,
          );
          log(intent.kind + " " + tx);
        },
      };
    };
    async function verify() {
      const a = await make(),
        b = await make();
      if (symbol === "USDC") {
        const server = new Server("https://soroban-testnet.stellar.org");
        if ((await server.getNetwork()).passphrase !== Networks.TESTNET) throw Error("Network");
        const tx = new TransactionBuilder(await server.getAccount(a.address), {
          fee: "1000",
          networkPassphrase: Networks.TESTNET,
        })
          .addOperation(
            Operation.pathPaymentStrictReceive({
              sendAsset: Asset.native(),
              sendMax: "10",
              destination: a.address,
              destAsset: new Asset("USDC", ISSUER),
              destAmount: "1",
              path: [],
            }),
          )
          .setTimeout(120)
          .build();
        tx.sign(a.key);
        const sent = await server.sendTransaction(tx);
        if (sent.status !== "PENDING" || (await server.pollTransaction(sent.hash)).status !== "SUCCESS")
          throw Error("Swap");
        log("Test USDC ready");
      }
      await a.run({ symbol, kind: "shield", amount: 4000000n });
      await a.run({ symbol, kind: "shield", amount: 6000000n });
      await a.run({ symbol, kind: "send", inputs: 2, amount: 7000000n, tag: b.restore().tag });
      // A received payment is not balance until secured: its payer still knows the note's secret.
      const arrived = await statement(b.restore());
      if (arrived.notes.length || arrived.incoming.length !== 1 || arrived.incoming[0].amount !== 7000000n) throw Error("Wrong receipt");
      await b.run({ symbol, kind: "secure", amount: 7000000n, commitment: arrived.incoming[0].commitment });
      log("Secured");
      for (const [user, amount] of [
        [b, 7000000n],
        [a, 3000000n],
      ] as const) {
        const n = await scan(user.restore());
        if (n.length !== 1 || n[0].amount !== amount) throw Error("Wrong receipt");
        await user.run({ symbol, kind: "cash", amount, commitment: n[0].commitment });
        if ((await scan(user.restore())).length !== 0) throw Error("Not empty");
      }
      for (const user of [a, b]) {
        const { activity, notes } = await statement(user.restore());
        const labels = activity.map((x) => x.label).join("/");
        if (
          notes.length ||
          labels !== (user === a ? "Cashed out/Sent/Shielded/Shielded" : "Cashed out/Received") ||
          (user === b && activity[1].status !== "final") ||
          activity[1].amount !== 7000000n ||
          (user === a && activity[1].inputs !== 2)
        )
          throw Error("History failed");
        log(labels);
      }
      log("PASS " + symbol);
    }
    void verify().catch((e) => log("Error " + String(e.message).slice(0, 145)));
    return () => controller.abort();
  }, []);
  return (
    <View style={{ flex: 1, padding: 15, paddingTop: 72, backgroundColor: "white" }}>
      {logs.map((l, i) => (
        <Text key={i} style={{ color: "black", fontSize: 13 }}>
          {l}
        </Text>
      ))}
      {task ? (
        <View style={{ width: 1, height: 1, overflow: "hidden", opacity: 0 }}>
          <Proof {...task} dom={{ style: { width: 1, height: 1 } }} />
        </View>
      ) : null}
    </View>
  );
}
registerRootComponent(Harness);
