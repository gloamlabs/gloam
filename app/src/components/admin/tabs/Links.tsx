"use client";

/** Links, top to bottom: make a tagged link to post, then what each one brought in over the last 30 days. */
import { useState } from "react";
import { CopyButton } from "@/components/ui/CodeBlock";
import { HowItWorks } from "@/components/ui/HowItWorks";
import { Select } from "@/components/ui/Select";
import { CHANNEL_KEYS, IDEA_KEYS, TAG_CHANNELS, TAG_IDEAS, tagName, taggedLink, type TagChannel, type TagIdea } from "@/lib/linkTags";
import type { TagRow } from "@/lib/linkTagStore";
import { useAdminResource } from "../data";
import { fmtDay, n } from "../format";
import { DataTable, LoadError, Notice, Panel, PanelSkeleton } from "../ui";

type LinksData = { days: number; rows: TagRow[] };

/** The pages worth sending people to. */
const PAGES = [
  { value: "/payroll", label: "Payroll" },
  { value: "/send-usdc-privately", label: "Send USDC privately" },
  { value: "/xray", label: "Wallet X-ray" },
  { value: "/", label: "Homepage" },
  { value: "/agents", label: "Agents" },
  { value: "/app", label: "The app" },
  { value: "/docs/quickstart", label: "Quickstart" },
];

export function LinksTab() {
  const [page, setPage] = useState(PAGES[0].value);
  const [channel, setChannel] = useState<TagChannel>("x");
  const [idea, setIdea] = useState<TagIdea>("payroll");
  const res = useAdminResource<LinksData>("/api/admin/links", "Links");
  const link = taggedLink(page, channel, idea);
  const rows = res.data?.rows ?? [];
  const sum = rows.reduce((t, r) => ({ visit: t.visit + r.visit, app: t.app + r.app }), { visit: 0, app: 0 });

  return (
    <>
      <Panel title="Make a link" sub="Post this one instead of the plain address, so its visits are counted.">
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label="Page" value={page} onChange={setPage} options={PAGES} className="w-full" />
          <Select label="Where you post it" value={channel} onChange={setChannel} options={CHANNEL_KEYS.map((k) => ({ value: k, label: TAG_CHANNELS[k] }))} className="w-full" />
          <Select label="What it is about" value={idea} onChange={setIdea} options={IDEA_KEYS.map((k) => ({ value: k, label: TAG_IDEAS[k] }))} className="w-full" />
        </div>
        <div className="mt-3 flex items-center gap-3 rounded-[14px] bg-surface py-2 pl-4 pr-2">
          <span className="tnum min-w-0 flex-1 text-[14px] text-foreground [overflow-wrap:anywhere]">{link}</span>
          <CopyButton text={link} />
        </div>
      </Panel>

      {res.err && !res.data ? (
        <LoadError message={res.err} onRetry={res.reload} />
      ) : !res.data ? (
        <PanelSkeleton label="Reading the link counts" />
      ) : (
        <Panel title={`Last ${res.data.days} days`} sub="Most visits first">
          {res.err && <Notice tone="danger">{res.err}. Showing the last answer.</Notice>}
          <DataTable
            headers={["Link", "Visits", "Opened the app", "Last visit"]}
            label="Visits by link"
            minWidth={460}
            empty="No tagged link has been opened yet"
            rows={[
              ...rows.map((r) => [
                <span key="t">
                  {tagName(r.tag)} <span className="text-mute">{r.tag}</span>
                </span>,
                n(r.visit),
                n(r.app),
                fmtDay(r.last),
              ]),
              ...(rows.length > 1 ? [["All links", n(sum.visit), n(sum.app), ""]] : []),
            ]}
          />
          <HowItWorks
            title="How links are counted"
            items={[
              "One visit each time a tagged link opens. The same person opening it twice is two visits: nothing is kept in their browser to tell.",
              "Opened the app: that same visit then pressed a link into the app, or landed in it.",
              "Deposits are not tied to links. Gloam cannot say which visitor became a depositor, and does not try.",
              "Visits with no tag are not here: a plain address, a search, or a link somebody else wrote.",
            ]}
          />
        </Panel>
      )}
    </>
  );
}
