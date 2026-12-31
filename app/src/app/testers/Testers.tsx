"use client";

import { useState } from "react";
import type { TesterPhone } from "@/lib/appTesters";
import { PhonePicture } from "./PhonePicture";
import { TestersForm } from "./TestersForm";

/** The pitch and the form side by side. The drawn phone follows the one picked in the form. */
export function Testers() {
  const [phone, setPhone] = useState<TesterPhone | null>(null);
  return (
    <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[1fr_minmax(0,540px)] lg:gap-20">
      <div className="lg:sticky lg:top-24">
        <h1 className="t-display-xl max-w-[10ch]">Test Gloam on your phone.</h1>
        <p className="mt-6 max-w-[42ch] text-balance text-[16px] leading-relaxed text-soft sm:text-[17px]">
          Try the app before it reaches the app stores, and tell us what breaks.
        </p>
        <p className="mt-3 max-w-[42ch] text-balance text-[15px] leading-relaxed text-mute">
          It runs on live networks with real money, so use small amounts.
        </p>
        <PhonePicture phone={phone} className="mt-10 max-lg:hidden" />
      </div>

      <div className="gl-card p-5 sm:p-8">
        <TestersForm onPhone={setPhone} />
      </div>
    </div>
  );
}
