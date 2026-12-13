"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "@/hooks/useModalFocus";

const noop = () => () => {};

/**
 * Detail on demand: a panel on the right from a tablet up, a sheet up from the
 * bottom on a phone (the same breakpoint as components/vote/ResultsDrawer).
 * Escape, the close button or a tap outside shuts it; focus starts on the close
 * button, stays inside while it is open, and goes back to what opened it. The
 * page behind it doesn't scroll. Motion is the shared gl-sheet, still for
 * reduced motion.
 */
export function SidePanel({
  open,
  onClose,
  title,
  sub,
  closeLabel,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  /** A line under the title. */
  sub?: ReactNode;
  /** The close button's name for a screen reader ("Close breakdown"). */
  closeLabel: string;
  children: ReactNode;
}) {
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  const panel = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [leaving, setLeaving] = useState(false);

  const close = () => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return onClose();
    setLeaving(true);
    window.setTimeout(() => {
      setLeaving(false);
      onClose();
    }, 170);
  };

  useModalFocus(panel, close, { initial: closeBtn, open: open && mounted });

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open || !mounted) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-end justify-center sm:items-stretch sm:justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="side-panel-title"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        data-leaving={leaving}
        onClick={close}
        className="gl-backdrop absolute inset-0 cursor-default bg-black/40"
      />
      <div
        ref={panel}
        tabIndex={-1}
        data-leaving={leaving}
        className="gl-sheet relative z-[1] flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-[24px] border-t border-line bg-panel outline-none sm:max-h-none sm:w-[min(480px,100vw)] sm:rounded-none sm:rounded-l-[24px] sm:border-l sm:border-t-0"
      >
        <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-line-strong sm:hidden" aria-hidden />
        <div className="flex shrink-0 items-start justify-between gap-4 px-5 pb-3 pt-3 sm:px-7 sm:pt-7">
          <div className="min-w-0">
            <h2 id="side-panel-title" className="text-[20px] leading-tight tracking-[-0.01em] text-foreground">
              {title}
            </h2>
            {sub && <div className="mt-1.5">{sub}</div>}
          </div>
          <button
            ref={closeBtn}
            type="button"
            onClick={close}
            aria-label={closeLabel}
            className="-mr-2 -mt-1 grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-full text-mute transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/50"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[max(24px,env(safe-area-inset-bottom))] pt-2 sm:px-7">
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}
