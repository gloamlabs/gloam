"use client";

import { useEffect, useState } from "react";
import { ensureShortAddress, shortAddressesOn } from "@/lib/shortAddress";

/**
 * The short form (gloamr3.…) of this account's post-quantum address, once its
 * keys read back from Base (lib/shortAddress ensureShortAddress), else null and
 * the full address is shown. Always null with NEXT_PUBLIC_SHORT_ADDRESSES off.
 * A short form made for an earlier address never shows for a new one.
 */
export function useShortAddress(tag: string | null | undefined): string | null {
  const [made, setMade] = useState<{ tag: string; short: string } | null>(null);
  useEffect(() => {
    if (!tag || !shortAddressesOn()) return;
    let live = true;
    void ensureShortAddress(tag).then((short) => {
      if (live && short) setMade({ tag, short });
    });
    return () => {
      live = false;
    };
  }, [tag]);
  return made && made.tag === tag ? made.short : null;
}
