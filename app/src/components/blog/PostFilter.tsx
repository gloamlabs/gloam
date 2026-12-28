"use client";

import { useState, type ReactNode } from "react";

export type FilterKey = "all" | "Announcement" | "Research" | "Paper" | "networks" | "agents";

const FILTERS: readonly { key: FilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "Announcement", label: "Announcements" },
  { key: "Research", label: "Research" },
  { key: "Paper", label: "Papers" },
  { key: "networks", label: "Networks" },
  { key: "agents", label: "Agents" },
];

/**
 * The grid on /blog with its filter. The cards are rendered on the server, each
 * tagged with what it is (data-tags); picking a filter only sets data-filter on
 * the grid, and CSS hides the others.
 */
export function PostFilter({ children }: { children: ReactNode }) {
  const [filter, setFilter] = useState<FilterKey>("all");
  return (
    <>
      <div role="group" aria-label="Show posts" className="post-filters">
        {FILTERS.map((f) => {
          const on = f.key === filter;
          return (
            <button key={f.key} type="button" aria-pressed={on} onClick={() => setFilter(f.key)} className={`post-filter ${on ? "post-filter-on" : ""}`}>
              {f.label}
            </button>
          );
        })}
      </div>
      <ul data-filter={filter} className="post-grid mt-7">
        {children}
      </ul>
    </>
  );
}
