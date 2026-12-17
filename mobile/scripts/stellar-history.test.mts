import { test } from "node:test";
import { benchmark } from "./stellar-history-bench";

test("encrypted history scales to 1,000 records and bounds refresh page counts", async () => {
  await benchmark([100, 1000]);
});
