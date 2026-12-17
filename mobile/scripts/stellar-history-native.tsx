// Offline Expo entry point for a disposable simulator build only.
import "../src/auth/polyfills.native";
import { registerRootComponent } from "expo";
import React, { useState, useEffect } from "react";
import { View, Text } from "react-native";
import { useStellarScan } from "../src/components/useStellarScan";
import { benchmark, unpack } from "./stellar-history-bench";

function Harness() {
  const { accelerate, engine } = useStellarScan();
  const [lines, setLines] = useState(["Offline Stellar history"]);
  useEffect(() => {
    const report = (line: string) => {
      console.log("HISTORY_BENCH " + line);
      setLines(prev => [...prev, line]);
    };
    if (!accelerate) throw Error("Run the bundled release harness");
    // Generated offline by stellar-history-fixture.mts. No funded accounts.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const data = unpack(require("./stellar-history-fixture.local.json").text);
    benchmark(data.sizes, report, accelerate, data).then(() => report("Finished"), error => report("Failure " + error.message));
  }, [accelerate]);
  return <View style={{ flex: 1, paddingTop: 90, paddingHorizontal: 18, backgroundColor: "#fff" }}>
    {engine}
    {lines.map((line, i) => <Text key={i} style={{ fontSize: 12, marginBottom: 8, color: "#111" }}>{line}</Text>)}
  </View>;
}
registerRootComponent(Harness);
