import { useEffect, useRef, useState } from "react";
import { type Balances, type SignTrust, WalletError } from "../stellarWallet";
import type { StellarAccess } from "../stellarAccess";
import { display, execute, outcome, parseAmount, statement, type Intent, type Request, type SymbolName } from "./flow";
import { selectNotes, maximum } from "./selection";
import { newBackup, openKeys, recipient, type Keys } from "./keys";
import { TEST_VAULT, type StellarVault } from "./deployment";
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
export const label = { shield: "Shield", send: "Send", cash: "Cash out", secure: "Secure", arrange: "Arrange" };
export function usePrivate({ address, funds, session, sign, refresh }: PrivateProps, options: Options) {
  const [backup, setBackup] = useState("");
  const [entry, setEntry] = useState("");
  const [keys, setKeys] = useState<Keys | null>(null);
  const [wallet, setWallet] = useState<Awaited<ReturnType<typeof statement>> | null>(null);
  const notes = wallet?.notes ?? null;
  const [shown, setShown] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [hash, setHash] = useState("");
  const [mode, setMode] = useState<Mode>("shield");
  const [symbol, setSymbol] = useState<SymbolName>("XLM");
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  // This page pays one person at a time and makes no claim links (both are the app's: components/app/StellarPayrollView, StellarLinks).
  const [review, setReview] = useState<Exclude<Intent, { kind: "claim" | "payroll" }> | null>(null);
  const lock = useRef<AbortController | null>(null);
  const pendingKey = (vault: StellarVault) => "stellar.testnet.pending/" + vault.contract + "/" + address;
  const key = pendingKey(keys?.vault ?? TEST_VAULT);
  const available = notes?.filter(n => n.asset === TEST_VAULT.assets[symbol]) ?? [];
  // Received payments their payer can still take back: not balance until secured.
  const incoming = wallet?.incoming.filter(n => n.asset === TEST_VAULT.assets[symbol]) ?? [];
  const total = available.reduce((sum, n) => sum + n.amount, 0n);
  useEffect(() => () => lock.current?.abort(), []);

  function reset() {
    lock.current?.abort();
    lock.current = null;
    setShown(0); setKeys(null); setEntry(""); setBackup(""); setWallet(null); setError(""); setHash("");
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

  async function reconcile(key: string) {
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
      setWallet(null);
      const unlocked = keys ?? openKeys(address, entry);
      setKeys(unlocked); setEntry(""); setBackup("");
      if (unlocked.legacy) setMode("cash");
      await reconcile(pendingKey(unlocked.vault));
      const restored = await statement(unlocked, signal);
      if (!signal.aborted) setWallet(restored);
    });
  }

  function prepare(note?: Note) {
    setError(""); setInfo(""); setHash("");
    try {
      if (!keys || !notes || lock.current) return;
      if (symbol === "USDC" && funds.usdc === null && mode !== "send") throw new WalletError("Enable test USDC in the public wallet first.");
      if (mode === "cash") {
        if (note && (available.includes(note) || incoming.includes(note))) setReview({ kind: mode, symbol, commitment: note.commitment, amount: note.amount });
        return;
      }
      const value = parseAmount(amount.trim(), mode === "send");
      if (mode === "shield") {
        const balance = symbol === "XLM" ? funds.xlm : funds.usdc!;
        const [whole, decimal = ""] = balance.split(".");
        if (value > BigInt(whole!) * 10000000n + BigInt(decimal.padEnd(7, "0"))) throw new WalletError("Insufficient public balance.");
        setReview({ kind: mode, symbol, amount: value });
      } else {
        recipient(to);
        if (to.trim() === keys.tag) throw new WalletError("Choose a different recipient.");
        const inputs = selectNotes(available, TEST_VAULT.assets[symbol], value).length;
        if (inputs !== 1 && inputs !== 2) throw new WalletError("Choose an amount covered by up to two private notes.");
        setReview({ kind: mode, symbol, amount: value, tag: to.trim(), inputs });
      }
    } catch (e) { setError(e instanceof WalletError ? e.message : "Check the payment details."); }
  }

  function confirm() {
    if (!review || !keys) return;
    return run(async signal => {
      if (options.authorize && !(await options.authorize())) return;
      if (signal.aborted) return;
      setReview(null); setWallet(null); setHash("");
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
      try {
        if (sign) await execute(request, sign);
        else if (session) await session.pay(request);
        else throw new WalletError("Reconnect your wallet.");
      } catch (err) {
        // Show what the vault holds now, so a payment taken back reads as such.
        if (review.kind === "secure" && !signal.aborted)
          await statement(keys, signal).then(next => { if (!signal.aborted) setWallet(next); }, () => {});
        throw err;
      }
      if (signal.aborted) return;
      await options.store(key, null);
      setInfo(review.kind === "secure" ? "Payment secured · " + display(review.amount) + " " + review.symbol
        : label[review.kind] + " confirmed · " + display(review.amount) + " " + review.symbol);
      setAmount(""); setTo(""); setBusy("Refreshing private notes…");
      const next = await statement(keys, signal);
      if (!signal.aborted) { setWallet(next); void refresh(); }
    });
  }

  const rows = wallet?.activity.filter(row => row.asset === TEST_VAULT.assets[symbol]) ?? [];
  const fees = review?.kind === "shield" ? "One transaction, up to 0.5 test XLM."
    : review?.kind === "cash" ? "Stage and cash out in two transactions, up to 0.75 test XLM total."
    : review?.kind === "secure" ? "Stage and move in two transactions, up to 2.25 test XLM total."
    : review?.inputs === 2 ? "Combine two notes in one payment. Two staging transactions, verification and settlement cost up to 2.75 test XLM total. Only settlement spends your notes."
    : "Send from one note in two transactions, up to 2.25 test XLM total.";
  return {
    maximum: display(maximum(available)), fees,
    activity: rows.slice(0, shown), historyCount: rows.length, more: () => setShown(shown + 5), hide: () => setShown(0),
    backup, entry, setEntry, legacy: !!keys?.legacy, tag: keys?.tag, busy, error, info, hash, notes, available, total: display(total),
    incoming, incomingTotal: display(incoming.reduce((sum, n) => sum + n.amount, 0n)),
    secure: (note: Note) => {
      setError(""); setInfo(""); setHash("");
      if (keys && !keys.legacy && !lock.current && incoming.includes(note))
        setReview({ kind: "secure", symbol, commitment: note.commitment, amount: note.amount });
    },
    mode, symbol, amount, setAmount, to, setTo, review, prepare, confirm, reload, reset,
    create: () => { setBackup(newBackup(address)); setError(""); setEntry(""); },
    saved: () => { setEntry(backup); setBackup(""); },
    edit: () => setReview(null),
    choose: (next: Mode, asset: SymbolName) => {
      setShown(0); setMode(keys?.legacy ? "cash" : next); setSymbol(asset); setReview(null); setError(""); setAmount(""); setTo("");
    },
  };
}
