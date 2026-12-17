// Generate the same synthetic notes for both native platforms. No signing keys or RPC.
import { writeFileSync } from "node:fs";
import { base64 } from "@scure/base";
import { fixture } from "./stellar-history-bench";
const text = JSON.stringify(fixture([100, 1000, 5000]), (_, v) => {
  if (typeof v === "bigint") return "int:" + v;
  if (v instanceof Uint8Array) return "bytes:" + base64.encode(v);
  return v;
});
writeFileSync(new URL("./stellar-history-fixture.local.json", import.meta.url), JSON.stringify({text}), {mode: 0o600});
