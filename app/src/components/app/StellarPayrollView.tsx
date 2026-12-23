"use client";

/**
 * Payroll on Stellar, laid out as on the other networks: the team on the left, this run's total,
 * the private balance and the one action on the right. Paste or upload a list, check every row,
 * then up to 25 people are paid by each transaction (lib/stellarPrivate/payroll). A run is saved
 * in this browser before each one is sent, so a closed tab resumes where it stopped without
 * paying anyone twice. A list can be saved with its paydays: when one comes, the page says so and
 * loads it, and paying is one click (nobody but this browser holds the keys, so nothing pays alone).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Spinner } from "@/components/ui/Spinner";
import { isoDay } from "@/lib/payrollSchedule";
import { newSchedule, paydayToRun, peopleFromRows, scheduleListText, withPaid, type StarknetSchedule } from "@/lib/starknetPrivacy/payrollSchedule";
import { stellarNet, stellarTx } from "@/lib/stellarNet";
import { STELLAR_APP, currentVault } from "@/lib/stellarPrivate/deployment";
import { recipient } from "@/lib/stellarPrivate/keys";
import {
  PAYROLL_MAX_ROWS,
  aboutTime,
  checkRows,
  closeRun,
  newRun,
  parseStellarPayroll,
  resultsCsv,
  runAsList,
  runCounts,
  runOpen,
  runPayroll,
  shortTag,
  summarize,
  type PayrollRun,
  type RowStatus,
} from "@/lib/stellarPrivate/payroll";
import type { StellarPayrollStore } from "@/lib/stellarPrivate/payrollStore";
import { StarknetDueLine, StarknetScheduleList, StarknetScheduleSave, useStarknetSchedules } from "./StarknetPayrollSchedules";
import { STELLAR_TOKEN, useStellar, type StellarPayrollEngine } from "./StellarAccount";
import { StellarGate, StellarPaused, relayStop, stellarAmount } from "./StellarParts";
import { TokenLogo } from "./TokenLogo";

const { symbol } = STELLAR_TOKEN;
const TEMPLATE = "name,address,amount\nAda Obi,PASTE_THEIR_STELLAR_PRIVATE_ADDRESS,250\nTunde Bello,PASTE_THEIR_STELLAR_PRIVATE_ADDRESS,180";

const STATUS: Record<RowStatus, string> = {
  queued: "Waiting",
  sending: "Paying",
  checking: "Checking",
  paid: "Paid",
  skipped: "Skipped",
  not_paid: "Not paid",
};

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
/** A new run, stamped now. */
const freshRun = (args: Omit<Parameters<typeof newRun>[0], "id" | "now">) => newRun({ ...args, id: crypto.randomUUID(), now: Date.now() });
const freshSchedule = (args: Omit<Parameters<typeof newSchedule>[0], "id" | "now">) => newSchedule({ ...args, id: crypto.randomUUID(), now: Date.now() });

function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
const exportRun = (r: PayrollRun) => download(`gloam-stellar-payroll-${new Date(r.createdAt).toISOString().slice(0, 10)}.csv`, resultsCsv(r, STELLAR_TOKEN));

/** Payroll on Stellar: the open-your-account card until the private account is open. */
export function StellarPayrollPage() {
  const st = useStellar();
  if (!st || !STELLAR_APP) return null;
  if (!st.payroll) return <StellarGate />;
  return <StellarPayrollView key={st.payroll.own} engine={st.payroll} />;
}

function StellarPayrollView({ engine }: { engine: StellarPayrollEngine }) {
  const { privateBalance, relay, task } = useStellar()!;
  const vault = currentVault(STELLAR_APP!)!;
  const [store, setStore] = useState<StellarPayrollStore | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [run, setRun] = useState<PayrollRun | null>(null);
  const [lastDone, setLastDone] = useState<PayrollRun | null>(null);
  const [text, setText] = useState("");
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);
  const [today] = useState(() => isoDay());
  const [openSchedules] = useState(() => engine.schedules);
  const sched = useStarknetSchedules(openSchedules);
  /** The schedule whose list is loaded, and the payday a run of it covers (null: none owed yet). */
  const [loaded, setLoaded] = useState<{ id: string; payday: string | null } | null>(null);
  const known = useRef<StarknetSchedule[]>([]);
  useEffect(() => {
    known.current = sched.list ?? [];
  }, [sched.list]);

  // This account's runs: an open one comes back to resume.
  const opened = useRef(engine);
  useEffect(() => {
    let live = true;
    void opened.current
      .store()
      .then(async (s) => {
        const [latest] = await s.load();
        if (!live) return;
        setStore(s);
        if (latest && runOpen(latest)) setRun(latest);
        else setLastDone(latest ?? null);
      })
      .catch(() => live && setLoadError(true));
    return () => {
      live = false;
    };
  }, []);

  // Leaving the page pauses the run after the payment it is on; closing the tab asks first.
  useEffect(
    () => () => {
      stop.current = true;
    },
    []
  );
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const parsed = useMemo(() => {
    const read = (v: string) => {
      try {
        recipient(v, vault);
        return v.trim();
      } catch {
        return null;
      }
    };
    const list = parseStellarPayroll(text, STELLAR_TOKEN, read);
    return { ...list, rows: checkRows(list.rows, engine.own, stellarNet(vault.network).maxSend, STELLAR_TOKEN.decimals, symbol) };
  }, [text, vault, engine.own]);
  const { rows } = parsed;
  const balance = privateBalance ?? 0n;
  const summary = summarize(rows, balance);

  const execute = async (from: PayrollRun, saved: StellarPayrollStore) => {
    setError(null);
    setStopping(false);
    stop.current = false;
    const sleep = (ms: number) =>
      new Promise<void>((done) => {
        const until = Date.now() + ms;
        const tick = () => (stop.current || Date.now() >= until ? done() : void setTimeout(tick, 400));
        tick();
      });
    const ran = await engine.alone(async () => {
      setRunning(true);
      try {
        // The stored copy is the truth: another tab may have paid part of it since this one loaded.
        const fresh = (await saved.load()).find((r) => r.id === from.id) ?? from;
        const show = (r: PayrollRun) => setRun({ ...r, rows: [...r.rows] });
        show(fresh);
        const ended = await runPayroll(fresh, {
          ...(await engine.deps()),
          save: (r) => saved.save(r),
          sleep,
          now: () => Date.now(),
          stopRequested: () => stop.current,
          onChange: show,
        });
        show(ended);
        // A run of a schedule's payday that finished: that payday is paid.
        const of = ended.state === "done" && ended.schedule ? known.current.find((s) => s.id === ended.schedule!.id) : undefined;
        if (of) await sched.save(withPaid(of, ended.schedule!.payday, ended.id, Date.now())).catch(() => undefined);
      } catch (e) {
        setError(await engine.message(e));
      } finally {
        setRunning(false);
        setStopping(false);
        void engine.sync().catch(() => undefined);
      }
    });
    if (!ran) setError("Something else is paying from this balance. Let it finish, then resume here.");
  };

  const start = async () => {
    if (!store || running || starting) return;
    setError(null);
    setStarting(true);
    try {
      const { short } = summarize(rows, await engine.sync());
      if (short > 0n) return setError(`Your private balance is ${stellarAmount(short)} ${symbol} short. Add more first.`);
      const r = freshRun({ network: vault.network, vault: vault.contract, rows, ...(loaded?.payday ? { schedule: { id: loaded.id, payday: loaded.payday } } : {}) });
      await store.save(r);
      setRun(r);
      setText("");
      setLoaded(null);
      setStarting(false);
      await execute(r, store);
    } catch (e) {
      setError(await engine.message(e));
    } finally {
      setStarting(false);
    }
  };

  const close = async (r: PayrollRun) => {
    try {
      const closed = closeRun(r);
      await store?.save(closed);
      setLastDone(closed);
      setRun(null);
      setClosing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't close the run.");
    }
  };

  const loadSchedule = (s: StarknetSchedule) => {
    setText(scheduleListText(s, STELLAR_TOKEN));
    setLoaded({ id: s.id, payday: paydayToRun(s, today) });
  };
  const saveSchedule = async (name: string, cadence: StarknetSchedule["cadence"], startsOn: string) => {
    const s = freshSchedule({ name, network: vault.network, owner: vault.contract, token: symbol, cadence, startsOn, people: peopleFromRows(rows) });
    await sched.save(s);
    setLoaded({ id: s.id, payday: paydayToRun(s, today) });
  };

  if (loadError) {
    return (
      <div className="gl-card p-5 sm:p-6">
        <h2 className="text-[17px] text-foreground">Payroll</h2>
        <p role="alert" className="mt-3 text-[13px] leading-relaxed text-warn">
          This browser can&apos;t keep a payroll run. Try another browser.
        </p>
      </div>
    );
  }
  if (!store) {
    return (
      <div className={GRID} aria-busy="true">
        <div className="gl-card h-[420px] motion-safe:animate-pulse" />
        <div className="gl-card h-[320px] motion-safe:animate-pulse" />
      </div>
    );
  }

  // A run: watch it, resume it, download it.
  if (run) {
    const c = runCounts(run);
    const done = run.state === "done" && !runOpen(run);
    const of = c.paid + c.toPay;
    return (
      <div className={GRID}>
        <section className="gl-card min-w-0 p-5 sm:p-6">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-[17px] text-foreground">{done ? "Payroll done" : "This payroll"}</h2>
            <span className="tnum text-[13px] text-mute">{people(run.rows.length)}</span>
          </div>
          <ul className={LIST}>
            {run.rows.map((r, i) => (
              <Row
                key={i}
                name={r.name}
                address={r.address}
                amount={r.status === "skipped" ? "" : `${stellarAmount(BigInt(r.amount))} ${symbol}`}
                problem={r.status === "paid" ? undefined : r.reason}
                status={r.status}
                idle={!running}
                href={r.hash ? stellarTx(run.network, r.hash) : undefined}
              />
            ))}
          </ul>
        </section>
        <aside className="gl-card min-w-0 self-start p-5 sm:p-6">
          <h2 className="text-[17px] text-foreground">This run</h2>
          <Total value={c.paidAmount} />
          <p className="tnum mt-2 text-[13.5px] text-mute" aria-live="polite">
            Paid {c.paid} of {of}, of {stellarAmount(c.total)} {symbol}
            {c.skipped > 0 ? `. ${c.skipped} skipped` : ""}
          </p>
          <Bar share={of > 0 ? Math.round((c.paid / of) * 100) : 0} className="mt-4 bg-surface-2" />
          {running && !stopping && c.toPay > 0 && <p className="mt-4 text-[13px] text-mute">Keep this tab open, {aboutTime(c.toPay)} left.</p>}
          {run.error && !running && (
            <p role="alert" className="mt-4 rounded-[16px] bg-warn-soft px-4 py-3 text-[13px] leading-relaxed text-warn">
              {run.error}
            </p>
          )}
          {done && c.paid > 0 && <p className="mt-4 text-[13px] leading-relaxed text-mute">Each person sees their pay on Receive, to accept. It is theirs once they do.</p>}
          <div className="mt-5 space-y-2">
            {running ? (
              <button
                type="button"
                className="btn btn-ghost btn-block"
                disabled={stopping}
                onClick={() => {
                  stop.current = true;
                  setStopping(true);
                }}
              >
                {stopping ? "Pausing after this payment" : "Pause"}
              </button>
            ) : done ? (
              <button
                type="button"
                className="btn btn-ink btn-block"
                onClick={() => {
                  setLastDone(run);
                  setRun(null);
                }}
              >
                Done
              </button>
            ) : (
              <button type="button" className="btn btn-ink btn-lg btn-block" disabled={Boolean(relayStop(relay)) || Boolean(task)} onClick={() => void execute(run, store)}>
                Resume
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-block" onClick={() => exportRun(run)}>
              Download results
            </button>
            {!running && !done && !run.inflight && (
              <button type="button" className={`btn btn-quiet btn-block ${closing ? "text-warn" : ""}`} onClick={() => (closing ? void close(run) : setClosing(true))}>
                {closing ? `Close it. ${people(c.toPay)} won't be paid` : "Close this run"}
              </button>
            )}
          </div>
          {!running && !done && <StellarPaused />}
          <Problem text={error} />
        </aside>
      </div>
    );
  }

  // A new run.
  const paused = relayStop(relay);
  const can = summary.ready > 0 && summary.short === 0n && privateBalance !== null && !paused && !task && !parsed.error;
  const use = balance > 0n ? Math.min(100, Number((summary.total * 100n) / balance)) : summary.total > 0n ? 100 : 0;
  return (
    <div className={GRID}>
      <div className="min-w-0 space-y-5 self-start">
        {sched.list && !loaded && <StarknetDueLine schedules={sched.list} today={today} token={STELLAR_TOKEN} onLoad={loadSchedule} />}
        <section className="gl-card min-w-0 p-5 sm:p-6">
          <div className="mb-4 flex items-baseline justify-between gap-3">
            <h2 className="text-[17px] text-foreground">Your team</h2>
            <button type="button" onClick={() => download("gloam-stellar-payroll-template.csv", TEMPLATE)} className="btn btn-quiet btn-sm -mr-3 text-mute hover:text-foreground">
              Template
            </button>
          </div>
          <TeamInput
            text={text}
            onText={(v) => {
              setText(v);
              // Emptied: the next list is its own, not the schedule's.
              if (!v) setLoaded(null);
            }}
            onError={setError}
            last={lastDone && lastDone.rows.some((r) => r.status !== "skipped") ? () => setText(runAsList(lastDone, STELLAR_TOKEN.decimals)) : null}
          />
          <Problem text={parsed.error} />
          {rows.length > 0 && (
            <ul className={LIST}>
              {rows.map((r) => (
                <Row
                  key={r.line}
                  name={r.name}
                  address={r.address || `Line ${r.line}`}
                  amount={r.amount !== null ? `${stellarAmount(r.amount)} ${symbol}` : r.amountInput}
                  problem={r.error ?? undefined}
                  note={r.note}
                  status={r.error ? "skipped" : undefined}
                />
              ))}
            </ul>
          )}
        </section>
        {sched.list && (
          <StarknetScheduleList schedules={sched.list} today={today} token={STELLAR_TOKEN} loadedId={loaded?.id ?? null} onLoad={loadSchedule} onSave={sched.save} onRemove={sched.remove} />
        )}
        {sched.error && <p className="px-1 text-[12.5px] text-warn">{sched.error}</p>}
      </div>
      <aside className="gl-card min-w-0 self-start p-5 sm:p-6">
        <h2 className="text-[17px] text-foreground">This run</h2>
        <Total value={summary.total} />
        <p className="tnum mt-2 text-[13.5px] text-mute">
          {summary.ready > 0
            ? `${people(summary.ready)}${summary.skipped ? `, ${summary.skipped} skipped` : ""}, ${aboutTime(summary.ready)}`
            : "Add your team to see the total"}
        </p>
        <div className="mt-5 rounded-[16px] bg-surface p-4">
          <div className="flex items-baseline justify-between gap-3 text-[13.5px]">
            <span className="text-mute">Private balance</span>
            <span className="tnum text-foreground">{privateBalance === null ? "Reading" : `${stellarAmount(balance)} ${symbol}`}</span>
          </div>
          <Bar share={use} warn={summary.short > 0n} className="mt-3 bg-surface-2" />
          {summary.short > 0n && privateBalance !== null && (
            <p className="mt-3 text-[12.5px] leading-relaxed text-warn">
              {stellarAmount(summary.short)} {symbol} short. Add more first.
            </p>
          )}
        </div>
        <p className="mt-4 text-[12.5px] leading-relaxed text-mute">Everyone is paid together, each in private. The explorer shows about how many, never who or how much. Gloam&apos;s fee: Free.</p>
        <StellarPaused />
        <button type="button" className="btn btn-ink btn-lg btn-block mt-5" aria-busy={starting || undefined} disabled={!can && !starting} onClick={() => can && void start()}>
          {starting && <Spinner />}
          {starting ? "Getting ready" : summary.ready ? `Pay ${people(summary.ready)} privately` : "Pay privately"}
        </button>
        <Problem text={error} />
        {sched.list && !loaded && summary.ready > 0 && <StarknetScheduleSave today={today} count={summary.ready} onSave={saveSchedule} />}
        {lastDone && (
          <button type="button" className="btn btn-quiet btn-sm mt-3 h-10 w-full text-mute" onClick={() => exportRun(lastDone)}>
            Download your last run&apos;s results
          </button>
        )}
      </aside>
    </div>
  );
}

const GRID = "grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-6";
const LIST = "mt-4 max-h-[460px] divide-y divide-line overflow-y-auto overscroll-contain border-y border-line pr-2";

/** Where the list comes from: a file, a paste, or the last run's people. */
function TeamInput({ text, onText, onError, last }: { text: string; onText: (v: string) => void; onError: (v: string | null) => void; last: (() => void) | null }) {
  const [pasting, setPasting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const load = useCallback(
    async (f: File | undefined) => {
      if (!f) return;
      if (f.size > 1024 * 1024) return onError("That file is too large for a payroll list.");
      onError(null);
      onText(await f.text());
    },
    [onError, onText]
  );
  const drop = {
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      void load(e.dataTransfer.files?.[0]);
    },
  };
  const edge = `rounded-[16px] border border-dashed transition-colors duration-200 ${dragging ? "border-foreground bg-surface" : "border-line-strong bg-surface/50"}`;
  return (
    <>
      {text || pasting ? (
        <div {...drop} className={`${edge} p-3`}>
          <label htmlFor="xlm-payroll-list" className="text-[13px] text-mute">
            Paste a list or drop a CSV: name, address, amount
          </label>
          <textarea
            id="xlm-payroll-list"
            value={text}
            onChange={(e) => onText(e.target.value)}
            rows={5}
            spellCheck={false}
            wrap="off"
            placeholder={TEMPLATE}
            className="gl-input tnum mt-2 h-auto resize-y overflow-x-auto whitespace-pre py-3 font-mono text-[12.5px] leading-[1.7]"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn btn-ghost btn-sm h-10" onClick={() => file.current?.click()}>
              Choose a file
            </button>
            <button
              type="button"
              className="btn btn-quiet btn-sm h-10"
              onClick={() => {
                onText("");
                setPasting(false);
              }}
            >
              Clear
            </button>
          </div>
        </div>
      ) : (
        <div {...drop} className={`${edge} flex flex-col items-center justify-center px-5 py-10 text-center sm:py-12`}>
          <p className="text-[17px] text-foreground">{dragging ? "Drop it here" : "Drop your team’s CSV"}</p>
          <p className="mt-1.5 max-w-[42ch] text-[13.5px] leading-relaxed text-mute">
            Name, private address on Stellar, amount. One line per person, up to {PAYROLL_MAX_ROWS}.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            <button type="button" onClick={() => file.current?.click()} className="btn btn-ink btn-sm h-10">
              Choose a file
            </button>
            <button type="button" onClick={() => setPasting(true)} className="btn btn-quiet btn-sm h-10">
              Paste a list
            </button>
            {last && (
              <button type="button" onClick={last} className="btn btn-quiet btn-sm h-10">
                Pay the last team again
              </button>
            )}
          </div>
        </div>
      )}
      <input
        ref={file}
        type="file"
        accept=".csv,text/csv,text/plain"
        className="hidden"
        onChange={(e) => {
          void load(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </>
  );
}

function Row(p: { name: string; address: string; amount: string; problem?: string; note?: string; status?: RowStatus; idle?: boolean; href?: string }) {
  const { status } = p;
  const busy = status === "sending" || status === "checking";
  const tone = status === "paid" ? "bg-sealed-soft text-foreground" : status === "skipped" || status === "not_paid" ? "bg-warn-soft text-warn" : "bg-surface text-soft";
  return (
    <li className="flex items-start justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="truncate text-[14px] text-foreground">{p.name}</p>
        <p className="truncate font-mono text-[12px] text-mute">{shortTag(p.address)}</p>
        {p.problem && <p className="mt-0.5 text-[12px] leading-snug text-warn">{p.problem}</p>}
        {!p.problem && p.note && <p className="mt-0.5 text-[12px] leading-snug text-mute">{p.note}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <span className="tnum text-[14px] text-foreground">{p.amount}</span>
        <span className="flex items-center gap-1">
          {p.href && (
            <a href={p.href} target="_blank" rel="noreferrer" className="inline-flex h-6 items-center rounded-full px-2 text-[12px] text-mute underline-offset-2 hover:text-foreground hover:underline">
              View
            </a>
          )}
          {status && (
            <span className={`inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium ${tone}`}>
              {busy && !p.idle && <Spinner className="h-3 w-3" />}
              {busy && p.idle ? "To check" : STATUS[status]}
            </span>
          )}
        </span>
      </div>
    </li>
  );
}

function Total({ value }: { value: bigint }) {
  return (
    <p className="tnum mt-4 flex items-center gap-2.5 text-[34px] font-light leading-none tracking-[-0.02em] text-foreground">
      {stellarAmount(value)}
      <TokenLogo id="usdc" symbol={symbol} size={26} />
    </p>
  );
}

function Bar({ share, warn = false, className }: { share: number; warn?: boolean; className: string }) {
  return (
    <div className={`h-1.5 overflow-hidden rounded-full ${className}`} aria-hidden>
      <div className={`h-full rounded-full transition-[width] duration-500 ${warn ? "bg-warn" : "bg-foreground"}`} style={{ width: `${share}%` }} />
    </div>
  );
}

function Problem({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" className="mt-4 text-[13px] leading-relaxed text-warn">
      {text}
    </p>
  );
}
