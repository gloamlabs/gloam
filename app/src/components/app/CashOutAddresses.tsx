"use client";

import { useEffect, useState } from "react";
import { frequentRecipients, type CashOutReceipt, type RecipientFamily } from "@/lib/cashOutRecipients";

type Props = {
  family: RecipientFamily;
  own: string;
  load: () => Promise<CashOutReceipt[]>;
  disabled: boolean;
  onSelect: (to: string) => void;
};

export function CashOutAddresses({ family, own, load, disabled, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ source: Props["load"]; rows: CashOutReceipt[] }>();
  useEffect(() => {
    let live = true;
    if (!disabled) {
      void load().then(rows => {
        if (live) setList({ source: load, rows });
      }).catch(() => { /* Locked or unavailable storage leaves manual entry intact. */ });
    }
    return () => { live = false; };
  }, [load, disabled]);

  if (!list || list.source !== load) return null;
  const items = frequentRecipients(family, list.rows, own);
  if (!items.length) return null;
  return (
    <div>
      <button type="button" className="min-h-11 text-[13px] font-medium" disabled={disabled}
        aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide recent addresses" : "Recent addresses"}
      </button>
      {open && (
        <div className="mb-3">
          <p className="mb-1 text-[12px] text-mute">Reusing an address can link cash outs. Check the full address.</p>
          {items.map(({ to, count }) => (
            <button type="button" key={to} disabled={disabled}
              className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-2 py-3 text-left hover:bg-black/5"
              onClick={() => { onSelect(to); setOpen(false); }}>
              <span className="min-w-0 break-all font-mono text-[13px]">{to}</span>
              <span className="shrink-0 text-[12px] text-mute">{count}×</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
