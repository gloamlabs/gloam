"use client";

/**
 * Testers, top to bottom: who applied to test the phone app, with their emails
 * by phone, then the testnet round that came before it.
 */
import { useState } from "react";
import { CopyButton } from "@/components/ui/CodeBlock";
import { TESTER_PHONES, TESTER_PHONE_LABEL, TESTER_USE_LABEL, type AppTesterApplication, type TesterPhone } from "@/lib/appTesters";
import { shortAddress } from "@/lib/chain";
import { useAdminResource } from "../data";
import { DayChart } from "../dayChart";
import { agoMs, fmtUsd, lastDays, n, utcDay } from "../format";
import { BigFigures, CsvLink, DataTable, LoadError, Note, Notice, Panel, PanelSkeleton, Segmented } from "../ui";

type TestnetRow = {
  id: string;
  name: string;
  telegram: string;
  x: string | null;
  address: string;
  network: "both" | "tempo" | "robinhood";
  setup: string | null;
  note: string | null;
  paid?: boolean;
  createdAt: number;
};

type TestersData = { backend: string; app: AppTesterApplication[]; testnet: { cap: number; applications: TestnetRow[] } };

const TESTNET_NETWORK: Record<TestnetRow["network"], string> = { both: "Any", tempo: "Tempo", robinhood: "Robinhood Chain" };

const link = "underline decoration-line-strong underline-offset-4 hover:decoration-foreground";
const none = <span className="text-faint">None</span>;

function Handle({ site, name }: { site: "t.me" | "x.com"; name: string | null }) {
  if (!name) return none;
  return (
    <a href={`https://${site}/${name}`} target="_blank" rel="noreferrer" className={link}>
      @{name}
    </a>
  );
}

function Cut({ text }: { text: string | null }) {
  return (
    <span title={text ?? undefined} className="block max-w-[260px] truncate">
      {text ?? none}
    </span>
  );
}

export function TestersTab() {
  const res = useAdminResource<TestersData>("/api/testers", "Testers");
  if (res.err && !res.data) return <LoadError message={res.err} onRetry={res.reload} />;
  const data = res.data;
  if (!data) return <PanelSkeleton label="Loading testers" />;
  return (
    <>
      {res.err && <Notice tone="danger">{res.err}. Showing the last answer.</Notice>}
      <PhoneApp apps={data.app} backend={data.backend} now={res.loadedAt} />
      <TestnetRound apps={data.testnet.applications} cap={data.testnet.cap} />
    </>
  );
}

function PhoneApp({ apps, backend, now }: { apps: AppTesterApplication[]; backend: string; now: number }) {
  const [phone, setPhone] = useState<TesterPhone | "all">("all");
  const count = (p: TesterPhone) => apps.filter((a) => a.phone === p).length;
  const shown = phone === "all" ? apps : apps.filter((a) => a.phone === phone);
  const newest = apps.reduce((m, a) => Math.max(m, a.createdAt), 0);
  const days = lastDays(30, now).map((day) => {
    const on = apps.filter((a) => utcDay(a.createdAt) === day);
    const iphone = on.filter((a) => a.phone === "iphone").length;
    return { day, value: on.length, detail: [["iPhone", n(iphone)], ["Android", n(on.length - iphone)]] as [string, string][] };
  });

  return (
    <>
      <BigFigures
        items={[
          { label: "Phone app applications", value: n(apps.length) },
          { label: "iPhone", value: n(count("iphone")) },
          { label: "Android", value: n(count("android")) },
          { label: "Last 24 hours", value: n(apps.filter((a) => a.createdAt > now - 86_400_000).length) },
        ]}
      />
      {newest > 0 && <Note>The newest came {agoMs(newest, now)}.</Note>}

      <Panel title="Applications by day" sub="The phone app, last 30 days, UTC">
        <DayChart
          days={days}
          format={(v) => `${n(v)} ${v === 1 ? "application" : "applications"}`}
          axis={n}
          whole
          caption="Phone app applications a day, last 30 days"
          empty="No applications in the last 30 days"
        />
      </Panel>

      <Panel
        title="Phone app testers"
        sub="Newest first. Pick a phone, then copy those emails to send invites."
        action={<CsvLink href="/api/testers?format=csv">Download CSV</CsvLink>}
      >
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Segmented
            label="Phone"
            value={phone}
            onChange={setPhone}
            options={[{ id: "all" as const, label: "All" }, ...TESTER_PHONES.map((p) => ({ id: p, label: TESTER_PHONE_LABEL[p] }))]}
          />
          {shown.length > 0 && (
            <CopyButton
              key={phone}
              text={shown.map((a) => a.email).join(", ")}
              label={`Copy ${n(shown.length)} ${shown.length === 1 ? "email" : "emails"}`}
            />
          )}
        </div>
        <DataTable
          headers={["Name", "Phone", "Model", "Email", "Telegram", "X", "Would use it for", "Note", "Applied"]}
          rows={shown.map((a) => [
            a.name,
            TESTER_PHONE_LABEL[a.phone],
            a.model ?? none,
            <a key="e" href={`mailto:${a.email}`} className={link}>
              {a.email}
            </a>,
            <Handle key="t" site="t.me" name={a.telegram} />,
            <Handle key="x" site="x.com" name={a.x} />,
            a.uses.map((u) => TESTER_USE_LABEL[u]).join(", "),
            <Cut key="n" text={a.note} />,
            new Date(a.createdAt).toLocaleString("en-US"),
          ])}
          empty={
            backend === "none"
              ? "Tester storage is not configured (set Upstash Redis)."
              : phone === "all"
                ? "No applications yet"
                : `No ${TESTER_PHONE_LABEL[phone]} applications yet`
          }
          minWidth={1240}
          label="Phone app testers"
        />
        <Note>These emails are for the invite only. Store: {backend}.</Note>
      </Panel>
    </>
  );
}

function TestnetRound({ apps, cap }: { apps: TestnetRow[]; cap: number }) {
  const paid = apps.filter((a) => a.paid !== false).length;
  const volunteers = apps.length - paid;
  return (
    <Panel
      title="Testnet round, closed"
      sub={`${n(apps.length)} applied: ${n(paid)} of ${n(cap)} paid spots and ${n(volunteers)} ${volunteers === 1 ? "volunteer" : "volunteers"}. Rewards are $10 a paid tester, ${fmtUsd(paid * 10)} in all.`}
      action={<CsvLink href="/api/testers?format=csv&round=testnet">Download CSV</CsvLink>}
    >
      <DataTable
        headers={["Name", "Spot", "Telegram", "X", "EVM address", "Network", "Device and wallet", "Note", "Applied"]}
        rows={apps.map((a) => [
          a.name,
          a.paid !== false ? "Paid" : "Volunteer",
          <Handle key="t" site="t.me" name={a.telegram} />,
          <Handle key="x" site="x.com" name={a.x} />,
          <span key="a" title={a.address}>
            {shortAddress(a.address, 4)}
          </span>,
          TESTNET_NETWORK[a.network] ?? a.network,
          a.setup ?? none,
          <Cut key="note" text={a.note} />,
          new Date(a.createdAt).toLocaleString("en-US"),
        ])}
        empty="No applications from the testnet round"
        minWidth={1180}
        label="Testnet round applications"
      />
      <Note>The CSV has full addresses for paying rewards.</Note>
    </Panel>
  );
}
