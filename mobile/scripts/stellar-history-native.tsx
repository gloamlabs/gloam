// Offline Expo entry point for a disposable simulator build only.
import "../src/auth/polyfills.native";
import { registerRootComponent } from "expo";
import React, { useState, useEffect } from "react";
import { View, Text } from "react-native";
import { benchmark } from "./stellar-history-bench";

function Harness() {
  const [lines, setLines] = useState(["Offline Stellar history"]);
  useEffect(() => {
    const report = (line: string) => {
      console.log("HISTORY_BENCH " + line);
      setLines(prev => [...prev, line]);
    };
    benchmark(undefined, report).then(() => report("Finished"), error => report("Failure " + error.message));
  }, []);
  return <View style={{ flex: 1, paddingTop: 90, paddingHorizontal: 18, backgroundColor: "#fff" }}>
    {lines.map((line, i) => <Text key={i} style={{ marginBottom: 12, color: "#111" }}>{line}</Text>)}
  </View>;
}
registerRootComponent(Harness);
