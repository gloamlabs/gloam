"use client";

import { useEffect } from "react";

/** What already takes a click on its own inside a card: left alone. */
const OWN_CONTROL = "a, button, input, select, textarea, label, summary, [role='button'], [role='combobox'], [role='listbox'], [role='option'], [contenteditable='true']";

/**
 * The big amount cards (.gl-inputcard: Add, Pay, Cash out, Swap, Top-ups and
 * the rest) are fields, so a press anywhere on one that is not on a control of
 * its own puts the caret in its field, at the end of what is typed (founder
 * review, 22 Dec 2026: people read the amount as printed text). One listener
 * for every card in the app, mounted once in the app's layout, so a card needs
 * nothing more than its class.
 */
export function AmountCardFocus() {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.defaultPrevented) return;
      const target = e.target as Element | null;
      const card = target?.closest?.(".gl-inputcard");
      if (!card || target!.closest(OWN_CONTROL)) return;
      const field = card.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        "input:not([type='hidden']):not([type='checkbox']):not([type='radio']):not(:disabled), textarea:not(:disabled)"
      );
      if (!field || field.readOnly) return;
      // keep the focus where it goes: a press on plain text would otherwise blur the field first
      e.preventDefault();
      field.focus({ preventScroll: true });
      const end = field.value.length;
      try {
        field.setSelectionRange(end, end);
      } catch {
        /* a type without a caret (number): focused is enough */
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);
  return null;
}
