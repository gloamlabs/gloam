"use client";

/**
 * Counts a visit from a link Gloam posted (lib/linkTags), and whether that
 * visit opened the app. The tag lives in this page's memory only: nothing is
 * written to the browser, so a reload or a new tab is a stranger again. It is
 * taken out of the address once read, so a copied link carries no tag.
 */
import { useEffect } from "react";
import { readDemo } from "@/lib/demoFlag";
import { isAppPath, readTag, type LinkTag, type TagStep } from "@/lib/linkTags";

function send(t: LinkTag, s: TagStep) {
  try {
    const body = JSON.stringify({ t, s });
    if (navigator.sendBeacon?.("/api/link", new Blob([body], { type: "application/json" }))) return;
    void fetch("/api/link", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {
    /* counting never gets in the way */
  }
}

/** This visit's tag, and whether it has opened the app. */
let visit: { tag: LinkTag; app: boolean } | null = null;

function openedApp() {
  if (!visit || visit.app) return;
  visit.app = true;
  send(visit.tag, "app");
}

export function LinkTagCount() {
  useEffect(() => {
    const found = readTag(window.location.href);
    if (found) {
      window.history.replaceState(window.history.state, "", found.clean);
      if (!visit && !readDemo()) {
        visit = { tag: found.tag, app: false };
        send(found.tag, "visit");
        if (isAppPath(window.location.pathname)) openedApp();
      }
    }
    if (!visit) return;
    const onClick = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (a && isAppPath(a.getAttribute("href") ?? "")) openedApp();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
