import { useEffect, useRef, useState } from "react";
import { type Balances, type SignTrust, WalletError } from "../stellarWallet";
import type { StellarAccess } from "../stellarAccess";
import { display, execute, outcome, parseAmount, scan, type Intent, type Request, type SymbolName } from "./flow";
import { newBackup, openKeys, recipient, type Keys } from "./keys";
import { TEST_VAULT } from "./deployment";
import type { Note } from "./note";
import type { RunProof } from "./prover";

export type PrivateProps = {
  address: string;
  funds: Balances;
  session: StellarAccess | null;
  sign?: SignTrust;
  refresh: () => unknown;
};

// The only durable local record is the pending public transaction hash and expiry.
// A crash after signing must not cause a silent retry. Note keys live in memory.
type Options = {
  prove: (signal: AbortSignal) => RunProof;
  load: (key: string) => Promise<string | null>;
  store: (key: string, data: string | null) => Promise<void>;
  authorize?: () => Promise<boolean>;
};
type Mode = "shield" | "send" | "cash";
export const label = { shield: "Shield", send: "Send", cash: "Cash out" };
export function usePrivate({ address, funds, session, sign, refresh }: PrivateProps, options: Options) {
  const [backup, setBackup] = useState("");
  const [entry, setEntry] = useState("");
  const [keys, setKeys] = useState<Keys | null>(null);
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [hash, setHash] = useState("");
  const [mode, setMode] = useState<Mode>("shield");
  const [symbol, setSymbol] = useState<SymbolName>("XLM");
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [review, setReview] = useState<Intent | null>(null);
  const lock = useRef<AbortController | null>(null);
  const key = "stellar.testnet.pending/" + TEST_VAULT.contract + "/" + address;
  const available = notes?.filter(n => n.asset === TEST_VAULT.assets[symbol]) ?? [];
  const total = available.reduce((sum, n) => sum + n.amount, 0n);
  useEffect(() => () => lock.current?.abort(), []);

  function reset() {
    lock.current?.abort();
    lock.current = null;
    setKeys(null); setEntry(""); setBackup(""); setNotes(null); setError(""); setHash("");
    setInfo(""); setReview(null); setAmount(""); setTo(""); setBusy(""); setMode("shield");
  }
  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (lock.current) return;
    const controller = new AbortController();
    lock.current = controller;
    setError(""); setInfo(""); setBusy("Checking testnet…");
    try { await work(controller.signal); }
    catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof WalletError ? e.message : "Couldn’t verify the testnet result. Check your connection and refresh.");
      }
    } finally {
      if (lock.current === controller) { lock.current = null; setBusy(""); }
    }
  }

  async function reconcile() {
    const pending = await options.load(key);
    if (!pending) return;
    const record = JSON.parse(pending);
    if (!/^[a-f0-9]{64}$/.test(record.hash) || !Number.isSafeInteger(record.expiry))
      throw new WalletError("Cannot verify the last transaction. Keep your backup.");
    setHash(record.hash);
    const status = await outcome(record.hash, record.expiry);
    if (status === "unknown") throw new WalletError("Still waiting for confirmation. Refresh before another payment.");
    await options.store(key, null);
    setInfo("Last transaction " + status + ".");
  }

  function reload() {
    return run(async signal => {
      setNotes(null);
      const unlocked = keys ?? openKeys(address, entry);
      setKeys(unlocked); setEntry(""); setBackup("");
      await reconcile();
      const restored = await scan(unlocked);
      if (!signal.aborted) setNotes(restored);
    });
  }

  function prepare(note?: Note) {
    setError(""); setInfo(""); setHash("");
    try {
      if (!keys || !notes || lock.current) return;
      if (symbol === "USDC" && funds.usdc === null && mode !== "send") throw new WalletError("Enable test USDC in the public wallet first.");
      if (mode === "cash") {
        if (note && available.includes(note)) setReview({ kind: mode, symbol, commitment: note.commitment, amount: note.amount });
        return;
      }
      const value = parseAmount(amount.trim());
      if (mode === "shield") {
        const balance = symbol === "XLM" ? funds.xlm : funds.usdc!;
        const [whole, decimal = ""] = balance.split(".");
        if (value > BigInt(whole!) * 10000000n + BigInt(decimal.padEnd(7, "0"))) throw new WalletError("Insufficient public balance.");
        setReview({ kind: mode, symbol, amount: value });
      } else {
        recipient(to);
        if (to.trim() === keys.tag) throw new WalletError("Choose a different recipient.");
        if (!available.some(n => n.amount >= value)) throw new WalletError("Choose an amount covered by one private note.");
        setReview({ kind: mode, symbol, amount: value, tag: to.trim() });
      }
    } catch (e) { setError(e instanceof WalletError ? e.message : "Check the payment details."); }
  }

  function confirm() {
    if (!review || !keys) return;
    return run(async signal => {
      if (options.authorize && !(await options.authorize())) return;
      if (signal.aborted) return;
      setReview(null); setNotes(null); setHash("");
      if (await options.load(key)) throw new WalletError("Check the last transaction by refreshing first.");
      const request: Request = {
        keys, intent: review, signal, prove: options.prove(signal),
        progress: message => { if (!signal.aborted) setBusy(message); },
        pending: async (tx, stage, expiry) => {
          if (signal.aborted || stage) return;
          if (!Number.isSafeInteger(expiry) || expiry <= 0) throw new WalletError("Missing expiry. Nothing submitted.");
          await options.store(key, JSON.stringify({ hash: tx, expiry }));
          if (!signal.aborted) setHash(tx);
        },
      };
      if (sign) await execute(request, sign);
      else if (session) await session.pay(request);
      else throw new WalletError("Reconnect your wallet.");
      if (signal.aborted) return;
      await options.store(key, null);
      setInfo(label[review.kind] + " confirmed · " + display(review.amount) + " " + review.symbol);
      setAmount(""); setTo(""); setBusy("Refreshing private notes…");
      const next = await scan(keys);
      if (!signal.aborted) { setNotes(next); void refresh(); }
    });
  }

  return {
    backup, entry, setEntry, tag: keys?.tag, busy, error, info, hash, notes, available, total: display(total),
    mode, symbol, amount, setAmount, to, setTo, review, prepare, confirm, reload, reset,
    create: () => { setBackup(newBackup(address)); setError(""); setEntry(""); },
    saved: () => { setEntry(backup); setBackup(""); },
    edit: () => setReview(null),
    choose: (next: Mode, asset: SymbolName) => {
      setMode(next); setSymbol(asset); setReview(null); setError(""); setAmount(""); setTo("");
    },
  };
}
