import { SealedField } from "@/components/ui/SealedField";
import type { TesterPhone } from "@/lib/appTesters";

/**
 * A phone rising out of the sealed field, drawn from plain shapes: a hidden
 * balance and three payments. The corners and the camera change with the phone
 * picked in the form. Decoration only.
 */
export function PhonePicture({ phone, className = "" }: { phone: TesterPhone | null; className?: string }) {
  const android = phone === "android";
  const eased = "transition-all duration-500 ease-[var(--ease-out)] motion-reduce:transition-none";
  return (
    <div aria-hidden className={`gl-panel h-[300px] max-w-[460px] border border-line ${className}`}>
      <SealedField tone="soft" />
      <div
        className={`absolute left-1/2 top-10 h-[420px] w-[214px] -translate-x-1/2 border border-line-strong bg-panel p-5 shadow-card ${eased} ${
          android ? "rounded-[30px]" : "rounded-[44px]"
        }`}
      >
        <span className={`mx-auto block rounded-full bg-line-strong ${eased} ${android ? "h-3 w-3" : "h-[18px] w-[62px]"}`} />
        <span className={`flex justify-center gap-2.5 ${eased} ${android ? "mt-[46px]" : "mt-10"}`}>
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className="h-3.5 w-3.5 rounded-full bg-sealed" />
          ))}
        </span>
        <span className="mt-10 flex flex-col gap-5">
          {["w-16", "w-11", "w-14"].map((w) => (
            <span key={w} className="flex items-center gap-3">
              <span className="h-7 w-7 rounded-full bg-surface-2" />
              <span className={`h-2 rounded-full bg-surface-2 ${w}`} />
              <span className="ml-auto flex gap-1">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="h-1.5 w-1.5 rounded-full bg-line-strong" />
                ))}
              </span>
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}
