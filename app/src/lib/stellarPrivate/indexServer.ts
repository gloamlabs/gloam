// Public discovery only. Never take a wallet, URL or cursor from the client.
import { Account, Operation, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";
import { Api, Server } from "@stellar/stellar-sdk/rpc";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { stellarNet } from "../stellarNet";
import { TEST_VAULT, type StellarVault } from "./deployment";
import { directoryValid, MAX_RECORDS, recordId, rowId, type Directory } from "./recordBatch";

const zero = "0".repeat(64);
export type Progress = { target: number; newest: string[]; cursor: string };
export type State = { complete?: Directory; progress?: Progress };

export async function publicPage(server: Server, cursor: string, vault: StellarVault = TEST_VAULT) {
  const tx = new TransactionBuilder(new Account(vault.owner, "0"), { networkPassphrase: stellarNet(vault.network).passphrase, fee: "1000" })
    .addOperation(Operation.invokeContractFunction({ contract: vault.contract, function: "history",
      args: [xdr.ScVal.scvBytes(hexToBytes(cursor))] })).setTimeout(180).build();
  const r = await server.simulateTransaction(tx);
  if (!Api.isSimulationSuccess(r) || Api.isSimulationRestore(r) || !r.result) throw Error("History unavailable");
  const [count, , rows, next] = scValToNative(r.result.retval);
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_RECORDS || !Array.isArray(rows) ||
      rows.length > 8 || !(next instanceof Uint8Array) || next.length !== 32) throw Error("Invalid page");
  return { count, ids: rows.map(rowId) as string[], next: bytesToHex(next) };
}

// If retained, events can bootstrap the key list in a few reads. They never
// supply wallet history. Only an exact match to the journal tip is usable.
async function discover(server: Server, count: number, head: string[], vault: StellarVault) {
  const ids: string[] = [];
  const filters = [{ type: "contract" as const, contractIds: [vault.contract] }];
  let cursor: string | undefined;
  for (let i = 0; i < 12 && ids.length < count; i++) {
    const page: Api.GetEventsResponse = await server.getEvents({ filters, limit: 1000,
      ...(cursor ? { cursor } : { startLedger: vault.ledger }) });
    for (const e of page.events) {
      if (e.inSuccessfulContractCall === false) continue;
      if (e.type !== "contract" || e.contractId?.contractId() !== vault.contract || e.ledger < vault.ledger)
        throw Error("Unexpected event scope");
      const name = scValToNative(e.topic[0]!);
      if (name === "shielded" || name === "unshielded")
        ids.push(recordId(name === "shielded" ? 0 : 2, scValToNative(e.topic[1]!)));
      if (name === "combined" || name === "transferred") ids.push(recordId(1, scValToNative(e.value).payment));
      if (name === "paid_many") ids.push(recordId(3, scValToNative(e.value).payments[0]));
    }
    if (!page.cursor || page.cursor === cursor || !page.events.length) break;
    cursor = page.cursor;
  }
  const result = { vault: vault.contract, ids };
  return ids.length === count && head.every((id, i) => ids[count - 1 - i] === id) && directoryValid(result, vault)
    ? result : undefined;
}

// A cursor points to an immutable record even if the vault has since grown.
// Resume bounded walks across requests once the RPC has pruned old events.
export async function advanceIndex(server: Server, state: State, load?: (id: string) => ReturnType<typeof publicPage>, vault: StellarVault = TEST_VAULT) {
  const page = load ?? ((id: string) => publicPage(server, id, vault));
  const [network, health] = await Promise.all([server.getNetwork(), server.getHealth()]);
  if (network.passphrase !== stellarNet(vault.network).passphrase || health.status !== "healthy" || health.latestLedger < vault.ledger)
    throw Error("Wrong network, or one that was reset");
  const front = await page(zero);
  let previous = state.complete;
  if (previous && (!directoryValid(previous, vault) || previous.ids.length > front.count)) previous = undefined;
  if (previous && previous.ids.length === front.count) {
    if (front.ids.every((id, i) => previous!.ids[front.count - i - 1] === id)) return { complete: previous };
    previous = undefined;
  }
  let work = state.progress;
  if (!previous && !work && health.oldestLedger <= vault.ledger) {
    const found = await discover(server, front.count, front.ids, vault).catch(() => undefined);
    if (found) return { complete: found };
  }
  if (!work || work.target > front.count) work = { target: front.count, newest: front.ids, cursor: front.next };
  else work = { ...work, newest: work.newest.slice() };
  for (let i = 0; ; i++) {
    const remaining = work.target - work.newest.length;
    if (remaining < 0 || (remaining === 0) !== (work.cursor === zero)) throw Error("Incomplete directory");
    if (!remaining || previous?.ids[remaining - 1] === work.cursor) {
      const ids = (previous?.ids.slice(0, remaining) ?? []).concat(work.newest.reverse());
      const complete = { vault: vault.contract, ids };
      if (!directoryValid(complete, vault)) throw Error("Invalid directory");
      return { complete };
    }
    if (i === 12) return { complete: previous, progress: work };
    const older = await page(work.cursor);
    if (older.count < work.target || older.ids[0] !== work.cursor) throw Error("Invalid journal cursor");
    work.newest.push(...older.ids);
    work.cursor = older.next;
  }
}
