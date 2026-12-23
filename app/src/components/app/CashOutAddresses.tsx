"use client";

/**
 * Addresses to send to again, under the address field: the ones saved with a
 * name first, then the ones used most from this browser. With an address in
 * the field: what it is saved as, or a way to save it, and a warning when it
 * only looks like one of them.
 */
import { useCallback, useEffect, useId, useState } from "react";
import { frequentRecipients, type CashOutReceipt } from "@/lib/cashOutRecipients";
import { MAX_NAME, familyOf, lookAlike, savedAddresses, savedAddressText, shortAddress, type AddressKind, type SavedAddress } from "@/lib/savedAddresses";

type Props = {
  kind: AddressKind;
  /** This account's own address, never offered. */
  own: string;
  /** What the address field holds. */
  value: string;
  /** What this browser sent, from its sealed records. */
  load: () => Promise<CashOutReceipt[]>;
  disabled: boolean;
  onSelect: (to: string) => void;
};

const noNames: SavedAddress[] = [];

export function CashOutAddresses({ kind, own, value, load, disabled, onSelect }: Props) {
  const [used, setUsed] = useState<{ source: Props["load"]; rows: CashOutReceipt[] }>();
  const [names, setNames] = useState<SavedAddress[]>(noNames);
  // Saving needs a signed-in account to keep it for (lib/savedAddresses).
  const [canSave, setCanSave] = useState(false);
  useEffect(() => {
    let live = true;
    if (!disabled) {
      void load().then(rows => {
        if (live) setUsed({ source: load, rows });
      }).catch(() => { /* Locked or unavailable storage leaves manual entry intact. */ });
    }
    return () => { live = false; };
  }, [load, disabled]);
  const readNames = useCallback(async () => {
    const store = savedAddresses();
    const list = store ? await store.load() : noNames;
    return { on: store !== null, list: list.filter((s) => s.kind === kind) };
  }, [kind]);
  useEffect(() => {
    let live = true;
    void readNames().then((r) => {
      if (!live) return;
      setNames(r.list);
      setCanSave(r.on);
    }).catch(() => {});
    return () => { live = false; };
  }, [readNames]);
  const again = async () => {
    const r = await readNames();
    setNames(r.list);
  };

  const rows = used && used.source === load ? used.rows : [];
  const to = savedAddressText(kind, value);
  const saved = to ? (names.find((s) => s.to === to) ?? null) : null;

  // Your own wallet in the field (some cash outs start with it) needs no name, and the others stay in reach.
  const mine = to !== null && to === savedAddressText(kind, own);
  if (value.trim() !== "" && !mine) {
    if (!to) return null;
    const near = lookAlike(kind, value, [...names.map((s) => s.to), ...rows.map((r) => r.to)]);
    if (near) {
      const name = names.find((s) => s.to === near)?.name;
      return (
        <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-warn">
          This looks like {name ?? "an address you used"}, but it is a different one. Check every character.
        </p>
      );
    }
    if (saved) {
      return (
        <p className="mt-1 flex min-h-11 items-center gap-2 text-[13px] text-mute">
          <span className="min-w-0 truncate">Saved as {saved.name}</span>
          <button
            type="button"
            disabled={disabled}
            className="min-h-11 shrink-0 font-medium text-foreground underline decoration-line-strong underline-offset-4 hover:decoration-foreground"
            onClick={() => void savedAddresses()?.remove(saved).then(again).catch(() => {})}
          >
            Remove
          </button>
        </p>
      );
    }
    return canSave ? <SaveAddress key={to} kind={kind} to={to} disabled={disabled} onSaved={again} /> : null;
  }

  const taken = new Set(names.map((s) => s.to));
  const often = frequentRecipients(familyOf(kind), rows, own).filter((r) => {
    const a = savedAddressText(kind, r.to);
    return a !== null && !taken.has(a);
  });
  const items = [
    ...names.map((s) => ({ to: s.to, top: s.name, under: shortAddress(kind, s.to) })),
    ...often.map((r) => ({ to: r.to, top: shortAddress(kind, r.to), under: r.count === 1 ? "Used once" : `Used ${r.count} times` })),
  ];
  if (!items.length) return null;
  return (
    <ul aria-label="Saved and recent addresses" className="mt-3 flex flex-wrap gap-2">
      {items.map((i) => (
        <li key={i.to} className="min-w-0">
          <button
            type="button"
            disabled={disabled}
            title={i.to}
            onClick={() => onSelect(i.to)}
            className="flex min-h-[52px] max-w-[220px] flex-col items-start justify-center rounded-[14px] border border-line px-3.5 py-2 text-left transition-colors hover:border-line-strong hover:bg-surface"
          >
            <span className="max-w-full truncate text-[13.5px] font-medium leading-snug text-foreground">{i.top}</span>
            <span className="max-w-full truncate text-[12px] leading-snug text-mute">{i.under}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function SaveAddress({ kind, to, disabled, onSaved }: { kind: AddressKind; to: string; disabled: boolean; onSaved: () => Promise<void> }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <button type="button" disabled={disabled} onClick={() => setOpen(true)} className="mt-1 min-h-11 text-[13px] font-medium text-foreground underline decoration-line-strong underline-offset-4 hover:decoration-foreground">
        Save this address
      </button>
    );
  }
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const store = savedAddresses();
      if (!store) throw new Error("Sign in to save an address.");
      await store.save(kind, to, name);
      await onSaved();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "It didn't save in this browser.");
      setBusy(false);
    }
  };
  return (
    <div className="mt-2">
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="sr-only">
          Name for {shortAddress(kind, to)}
        </label>
        <input
          id={id}
          autoFocus
          value={name}
          maxLength={MAX_NAME}
          autoComplete="off"
          disabled={disabled}
          aria-invalid={Boolean(problem) || undefined}
          placeholder={`Name for ${shortAddress(kind, to)}`}
          onChange={(e) => {
            setName(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => {
            // These fields sit in larger forms: Enter saves the name and nothing else.
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            } else if (e.key === "Escape") setOpen(false);
          }}
          className="gl-input min-w-0 flex-1"
        />
        <button type="button" disabled={disabled || busy} onClick={() => void save()} className="gl-chip h-12! shrink-0 px-4! text-[14px]! text-foreground!">
          Save
        </button>
      </div>
      {problem && (
        <p role="alert" className="mt-1.5 text-[13px] text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}
