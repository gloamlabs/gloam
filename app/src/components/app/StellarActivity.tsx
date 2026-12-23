"use client";

/**
 * Activity on Stellar: what the private account did and was paid, newest
 * first, drawn as the other networks' lists are. The rows are the vault's
 * history opened on this device. The hour and the transaction come from one
 * list of the whole vault that is the same for everyone, and who was paid from
 * this browser's own sealed notes (lib/stellarPrivate/activity): Stellar is
 * never asked about one of these rows.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { activityDay, activityTime } from "@/lib/activityTime";
import { useHideAmounts } from "@/lib/hideAmounts";
import { activityKinds, buildActivity, type ActivityItem, type ActivityKind, type Known } from "@/lib/stellarPrivate/activity";
import { STELLAR_APP } from "@/lib/stellarPrivate/deployment";
import { stellarTx } from "@/lib/stellarNet";
import { SealDots } from "@/components/ui/SealDots";
import { SidePanel } from "@/components/ui/SidePanel";
import { ActivityIcon } from "./ActivityIcon";
import { STELLAR_TOKEN, shortStellar, useStellar } from "./StellarAccount";
import { stellarAmount } from "./StellarParts";

/** Rows shown at first, and how many more each tap of Show more adds. */
const SHORT = 6;
const MORE = 20;

const WORDS: Record<ActivityKind, { title: string; many: string; icon: Parameters<typeof ActivityIcon>[0]["kind"]; sign: string }> = {
  added: { title: "Added", many: "Added", icon: "vault", sign: "+" },
  received: { title: "Received", many: "Received", icon: "in", sign: "+" },
  paid: { title: "Paid", many: "Paid", icon: "out", sign: "-" },
  cashedOut: { title: "Cashed out", many: "Cashed out", icon: "vault", sign: "-" },
};

const STATUS = { open: "Waiting for you to accept", final: "Accepted", "taken back": "Taken back by its sender" } as const;

/** Both ends of an address: a private one starts like every other, so more of its end shows. */
const who = (a: string) => (/^gst?1\./.test(a) ? `...${a.slice(-8)}` : shortStellar(a));
const awayWords = (network: string) => network || "another network";
export const activityWhen = (i: Pick<ActivityItem, "at" | "exact">) => (i.at === null ? null : i.exact ? activityTime(i.at) : activityDay(i.at));

/** A claim link this account paid, or took back. */
const linkWords = (i: Pick<ActivityItem, "kind" | "name">) => `${i.name ? `Claim link for ${i.name}` : "Claim link"}${i.kind === "received" ? ", taken back" : ""}`;

/** How many people a payroll paid. The vault shows it rounded up, so without this browser's run of it that is the most it can be. */
const peopleWords = (p: NonNullable<ActivityItem["people"]>) => `${p.exact ? "" : "Up to "}${p.n} ${p.n === 1 ? "person" : "people"}`;
const titleOf = (i: Pick<ActivityItem, "kind" | "people">) => (i.people ? "Payroll" : WORDS[i.kind].title);

/** The line under a row's title. */
export function activityLine(i: ActivityItem): string {
  const at = i.network === null ? "" : awayWords(i.network);
  const other = i.name ?? (i.party ? `${who(i.party)}${at && ` on ${at}`}` : at || null);
  const side = i.people ? peopleWords(i.people) : i.link ? linkWords(i) : i.kind === "received" ? (i.status === "final" ? null : STATUS[i.status ?? "open"]) : other && `${i.kind === "added" ? "From" : "To"} ${other}`;
  return [side, activityWhen(i)].filter(Boolean).join(" · ");
}

export function StellarActivity() {
  const st = useStellar();
  const [hidden] = useHideAmounts();
  const rows = st?.activity ?? null;
  const read = st?.known ?? null;
  const [known, setKnown] = useState<Known | null>(null);
  const [looked, setLooked] = useState(false);
  useEffect(() => {
    if (!read || !rows?.length) return;
    let live = true;
    let timer = 0;
    // The rows show at once; what this adds to them comes in behind.
    const look = (again: number) =>
      void read(rows, (k) => live && setKnown((was) => (was ? { ...k, time: was.time, day: was.day } : k)))
        .then((k) => {
          if (!live) return;
          setKnown(k);
          setLooked(true);
          // A move that just landed can be a few seconds ahead of the shared list.
          if (again > 0 && !buildActivity(rows.slice(0, 1), k)[0]!.exact) timer = window.setTimeout(() => look(again - 1), 9_000);
        })
        .catch(() => {});
    look(2);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [read, rows]);
  const items = useMemo(() => rows && buildActivity(rows, known), [rows, known]);
  return <ActivityCard items={items} hidden={hidden} read={looked} />;
}

/** The list for rows already read. Exported for its self-test; the screen uses StellarActivity. */
export function ActivityCard({ items, hidden, read }: { items: readonly ActivityItem[] | null; hidden: boolean; read: boolean }) {
  const [kind, setKind] = useState<ActivityKind | null>(null);
  const [count, setCount] = useState(SHORT);
  const [open, setOpen] = useState<string | null>(null);
  const kinds = items ? activityKinds(items) : [];
  const picked = kind && kinds.includes(kind) ? kind : null;
  const list = items?.filter((i) => !picked || i.kind === picked) ?? [];
  const shown = list.slice(0, count);
  const left = list.length - shown.length;
  const detail = items?.find((i) => i.id === open) ?? null;

  return (
    <section className="gl-card overflow-hidden" aria-labelledby="xlm-activity-title">
      <header className="px-5 pb-3 pt-5 sm:px-6">
        <h2 id="xlm-activity-title" className="text-[17px] text-foreground">
          Activity
        </h2>
        {kinds.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Show">
            {[null, ...kinds].map((k) => (
              <button
                key={k ?? "all"}
                type="button"
                aria-pressed={picked === k}
                onClick={() => {
                  setKind(k);
                  setCount(SHORT);
                }}
                className="gl-chip"
              >
                {k ? WORDS[k].many : "All"}
              </button>
            ))}
          </div>
        )}
      </header>
      {items === null ? (
        <div className="space-y-3 border-t border-line px-5 py-5 sm:px-6" aria-busy="true">
          <div className="gl-skeleton h-9 rounded-xl" />
          <div className="gl-skeleton h-9 rounded-xl" />
        </div>
      ) : items.length === 0 ? (
        <p className="border-t border-line px-5 py-6 text-[14px] text-mute sm:px-6">Nothing yet. What you add, pay and receive shows here, only to you.</p>
      ) : (
        <>
          <ul className="divide-y divide-line border-t border-line">
            {shown.map((i) => (
              <li key={i.id}>
                <Row item={i} hidden={hidden} onOpen={() => setOpen(i.id)} />
              </li>
            ))}
          </ul>
          {(left > 0 || count > SHORT) && (
            <div className="border-t border-line px-5 py-1.5 sm:px-6">
              <button type="button" onClick={() => setCount(left > 0 ? count + MORE : SHORT)} className="btn btn-quiet btn-sm -ml-3 h-10 text-mute">
                {left > 0 ? "Show more" : "Show less"}
              </button>
            </div>
          )}
        </>
      )}
      <SidePanel open={Boolean(detail)} onClose={() => setOpen(null)} title={detail ? titleOf(detail) : ""} closeLabel="Close details">
        {detail && <ActivityDetail item={detail} hidden={hidden} read={read} />}
      </SidePanel>
    </section>
  );
}

function Amount({ item, hidden, className }: { item: ActivityItem; hidden: boolean; className: string }) {
  const back = item.status === "taken back";
  return (
    <span className={`tnum ${className} ${back ? "text-mute line-through" : "text-foreground"}`}>
      {hidden ? <SealDots n={4} className="text-foreground/60" /> : `${back ? "" : WORDS[item.kind].sign}${stellarAmount(item.amount)} ${STELLAR_TOKEN.symbol}`}
    </span>
  );
}

function Row({ item, hidden, onOpen }: { item: ActivityItem; hidden: boolean; onOpen: () => void }) {
  const line = activityLine(item);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      className="flex min-h-[64px] w-full cursor-pointer items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-surface/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/50 sm:px-6"
    >
      <ActivityIcon kind={WORDS[item.kind].icon} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] text-foreground">{titleOf(item)}</span>
        {line && <span className="tnum block truncate text-[12.5px] text-mute">{line}</span>}
      </span>
      <Amount item={item} hidden={hidden} className="shrink-0 text-[14px]" />
    </button>
  );
}

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-6 py-3.5">
      <dt className="shrink-0 text-[13px] text-mute">{name}</dt>
      <dd className="tnum min-w-0 text-right text-[14px] text-foreground">{children}</dd>
    </div>
  );
}

/** One row, opened. `read`: what this device keeps has been looked at, so "not known" can be said. Exported for its self-test. */
export function ActivityDetail({ item, hidden, read }: { item: ActivityItem; hidden: boolean; read: boolean }) {
  const [copied, setCopied] = useState(false);
  const { party, name, network } = item;
  const when = activityWhen(item);
  return (
    <>
      <Amount item={item} hidden={hidden} className="block text-[30px] font-light tracking-[-0.02em]" />
      <dl className="mt-5 divide-y divide-line border-y border-line">
        {item.status && <Part name="Status">{STATUS[item.status]}</Part>}
        {when && <Part name="When">{when}</Part>}
        {item.people ? (
          <Part name="To">{peopleWords(item.people)}</Part>
        ) : item.link ? (
          <Part name={item.kind === "received" ? "From" : "To"}>{linkWords(item)}</Part>
        ) : item.kind === "received" ? (
          <Part name="From">
            <span className="text-mute">Private, even to you</span>
          </Part>
        ) : party ? (
          <Part name={item.kind === "added" ? "From" : "To"}>
            <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
              <span className="min-w-0 truncate">{name ? `${name}, ${who(party)}` : who(party)}{network && ` on ${network}`}</span>
              <button
                type="button"
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(party)
                    .then(() => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1600);
                    })
                    .catch(() => {})
                }
                className="gl-chip"
              >
                {copied ? "Copied" : "Copy"}
              </button>
            </span>
          </Part>
        ) : (
          read && (
            <Part name="To">
              <span className="text-mute">{network === null ? "Not known on this device" : "Another network"}</span>
            </Part>
          )
        )}
      </dl>
      {item.kind === "paid" && read && (
        <p className="mt-4 text-[13px] leading-relaxed text-mute">
          {item.link
            ? "Whoever has the link can claim it. Your links are in Pay, under As a claim link."
            : item.people && !item.people.exact
            ? "Stellar shows about how many were paid, never who. Only the browser that sent it keeps that."
            : item.people
            ? "Who was paid is kept in this browser only. Stellar doesn't show it."
            : party
            ? "Who you paid is kept in this browser only. Stellar doesn't show it."
            : "Stellar doesn't show who was paid. Only the browser that sent it keeps that."}
        </p>
      )}
      {item.tx && STELLAR_APP ? (
        <a href={stellarTx(STELLAR_APP, item.tx)} target="_blank" rel="noreferrer" className="btn btn-ghost btn-block mt-6">
          View on explorer
        </a>
      ) : (
        read && <p className="mt-4 text-[13px] leading-relaxed text-mute">Its link isn&apos;t available right now.</p>
      )}
    </>
  );
}
