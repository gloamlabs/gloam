/**
 * What each Vault tab looks like while its code and data are on their way: the
 * form itself, with its real labels, its fields where they will be and a muted
 * 0.00 in each amount, and a soft sheen only where a figure (a balance, a
 * price) will land. Shown by the server and before hydration (vault page,
 * loading.tsx, VaultHub) and while a tab's chunk loads, so the page opens on
 * the shape it keeps and nothing jumps when the live form takes over. Until
 * 22 Dec 2026 every tab opened on two blank cards (founder review: "why the
 * delay?"). No hooks: it renders the same on the server and in the browser.
 */

export type VaultTabShape = "shield" | "pay" | "cashout" | "receive" | "swap" | "other" | "home";

/** The shape for a URL's ?tab= and ?mode= (lib/vaultHub reads the same two). */
export function vaultTabShape(tab: string | null, mode: string | null): VaultTabShape {
  if (!tab) return "home";
  if (tab === "shield") return "shield";
  if (tab === "swap") return "swap";
  if (tab === "move") return mode === "cashout" ? "cashout" : mode === "receive" ? "receive" : "pay";
  return "other";
}

function Sheen({ className }: { className: string }) {
  return <span aria-hidden className={`gl-skeleton inline-block ${className}`} />;
}

/**
 * A big amount card: its label, where the balance shows, a muted 0.00 on its
 * underline, and the token pill. An output (Swap's You receive) has no field
 * and no underline; `chips` adds the 25% to Max row under it.
 */
function AmountCard({
  label,
  size = "big",
  pill = true,
  output = false,
  chips = false,
}: {
  label: string;
  size?: "big" | "mid";
  pill?: boolean;
  output?: boolean;
  chips?: boolean;
}) {
  return (
    <div className={output ? "rounded-[20px] bg-surface p-5 sm:p-6" : "gl-inputcard p-5 sm:p-6"}>
      <div className="flex min-h-5 items-center justify-between gap-3 text-[13px]">
        <span className="text-mute">{label}</span>
        <Sheen className="h-3.5 w-24" />
      </div>
      <div className="mt-2 flex items-center gap-3">
        <span
          className={`${output ? "" : "gl-amount-input "}tnum min-w-0 flex-1 font-light tracking-[-0.02em] text-faint ${
            size === "big" ? "text-[40px] leading-[1.15] sm:text-[46px]" : "text-[32px] leading-[1.25]"
          }`}
        >
          0.00
        </span>
        {pill && <Sheen className="h-10 w-[7.5rem] rounded-full!" />}
      </div>
      {chips ? (
        <div className="mt-4 flex justify-end gap-1.5">
          {["25%", "50%", "75%", "Max"].map((c) => (
            <span key={c} className="gl-chip gl-chip-raised">
              {c}
            </span>
          ))}
        </div>
      ) : (
        <p className="mt-1 min-h-5" />
      )}
    </div>
  );
}

/** Swap's flip button between its two cards. */
function Flip() {
  return (
    <div aria-hidden className="relative z-[1] flex h-2 items-center justify-center">
      <span className="grid h-11 w-11 place-items-center rounded-full border border-line bg-panel text-faint shadow-card ring-[5px] ring-panel">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
          <path d="M8 4v15m0 0-4-4m4 4 4-4M16 20V5m0 0-4 4m4-4 4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </div>
  );
}

/** The arrow between two cards (Add). */
function Between() {
  return (
    <div
      aria-hidden
      className="relative z-10 mx-auto -my-3 grid h-9 w-9 place-items-center rounded-full border-4 border-panel bg-surface text-mute"
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
        <path d="M12 5v14m0 0l-5-5m5 5l5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

/** Where the main button will be: its height, no words (they depend on what is read). */
function ButtonSpot() {
  return <Sheen className="block h-12 w-full rounded-full!" />;
}

/** A labelled row: a balance picker, an address. */
function Row({ label, tall = false }: { label: string; tall?: boolean }) {
  return (
    <div>
      <p className="text-[13px] text-mute">{label}</p>
      <div className={`mt-2 flex items-center gap-3 rounded-[16px] border border-line px-4 ${tall ? "h-[68px]" : "h-12"}`}>
        {tall && <Sheen className="h-8 w-8 rounded-full!" />}
        <Sheen className={`h-4 ${tall ? "w-40" : "w-56 max-w-full"}`} />
      </div>
    </div>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="gl-card min-w-0 p-5 sm:p-7">{children}</div>;
}

function ShieldShape() {
  return (
    <Card>
      <div className="mt-0">
        <AmountCard label="You add" />
        <Between />
        <div className="rounded-[16px] bg-surface p-[16px] sm:p-5">
          <div className="flex items-center justify-between gap-3 text-[13px]">
            <span className="min-w-0 text-mute">Into your private balance</span>
            <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium text-sealed">
              <span className="h-1.5 w-1.5 rounded-full bg-sealed" aria-hidden />
              Only you
            </span>
          </div>
          <p className="tnum mt-3 text-[28px] font-light leading-none tracking-[-0.02em] text-faint">0.00</p>
        </div>
      </div>
      <div className="mt-5">
        <ButtonSpot />
      </div>
      <p className="mt-4 text-center text-[12.5px] text-mute">Adding money is public. What you do after stays private.</p>
    </Card>
  );
}

function SwapShape() {
  return (
    <div className="grid items-start gap-6">
      <Card>
        <div className="min-w-0 pb-6">
          <p className="text-[14px] leading-relaxed text-mute">
            Who swapped stays private. The tokens and amounts show, like any trade.
          </p>
        </div>
        <AmountCard label="You pay" chips />
        <Flip />
        <AmountCard label="You receive" output />
        <div className="mt-4 flex min-h-6 items-center">
          <Sheen className="h-3.5 w-44" />
        </div>
        <div className="mt-5">
          <ButtonSpot />
        </div>
      </Card>
      <div className="gl-card min-w-0 px-5 py-4 text-[13.5px] sm:px-7">
        <p className="font-medium text-foreground">Good to know</p>
        <p className="mt-1 text-[13px] text-mute">How to keep a swap from linking back to you.</p>
      </div>
    </div>
  );
}

function PayShape({ cashout }: { cashout: boolean }) {
  return (
    <Card>
      <PayFieldsSkeleton cashout={cashout} />
    </Card>
  );
}

/**
 * Pay's and Cash out's fields while the private balance is read on this device
 * (MoveView): in place of "Nothing in your private balance yet", which showed
 * for a moment on every visit before the form took its place.
 */
export function PayFieldsSkeleton({ cashout, className = "" }: { cashout: boolean; className?: string }) {
  return (
    <div aria-busy="true" aria-label="Reading your private balance" inert className={className}>
      <div className="space-y-6">
        <div>
          <Row label={cashout ? "Cash out from" : "Pay from"} tall />
          <Sheen className="mt-2 block h-3 w-60 max-w-full" />
        </div>
        {cashout ? (
          <>
            <div className="gl-inputcard p-[16px] sm:p-5">
              <p className="text-[13px] text-mute">Amount</p>
              <div className="mt-2 flex items-center gap-3">
                <span className="gl-amount-input gl-amount-plain tnum min-w-0 flex-1 text-[32px] font-light leading-[1.25] tracking-[-0.02em] text-faint">
                  0.00
                </span>
                <Sheen className="h-4 w-12" />
              </div>
              <div className="mt-3 flex gap-1.5">
                {["25%", "50%", "75%", "Max"].map((c) => (
                  <span key={c} className="gl-chip gl-chip-raised">
                    {c}
                  </span>
                ))}
              </div>
              <div className="mt-4 border-t border-line pt-4">
                <p className="text-[13px] text-mute">You get</p>
                <p className="tnum mt-1 text-[22px] font-light leading-tight text-faint">0.00</p>
              </div>
            </div>
            <div>
              <p className="text-[13px] text-mute">To</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Choice />
                <Choice />
              </div>
            </div>
          </>
        ) : (
          <>
            <div>
              <p className="text-[13px] text-mute">To</p>
              <div className="mt-2 space-y-2">
                <Choice />
                <Choice />
              </div>
            </div>
            <div>
              <p className="text-[13px] text-mute">Amount</p>
              <div className="gl-inputcard mt-2 flex items-center gap-3 py-2 pl-4 pr-4">
                <span className="gl-amount-input tnum min-w-0 flex-1 text-[32px] font-light leading-[1.25] tracking-[-0.02em] text-faint">
                  0.00
                </span>
                <Sheen className="h-4 w-12" />
              </div>
            </div>
          </>
        )}
        <ButtonSpot />
      </div>
    </div>
  );
}

/** One of the To choices (a Gloam address or a claim link; my wallet or another address). */
function Choice() {
  return (
    <div className="flex min-h-[66px] items-start gap-3 rounded-[16px] border border-line px-4 py-3.5">
      <span className="mt-0.5 h-5 w-5 shrink-0 rounded-full border border-line-strong" />
      <span className="min-w-0 flex-1 space-y-2">
        <Sheen className="block h-3.5 w-24 max-w-full" />
        <Sheen className="block h-3 w-32 max-w-full" />
      </span>
    </div>
  );
}

function ReceiveShape() {
  return (
    <Card>
      <div className="space-y-5">
        <Sheen className="block h-5 w-48" />
        <Sheen className="block h-12 w-full" />
        <Sheen className="block h-28 w-full" />
      </div>
    </Card>
  );
}

function OtherShape() {
  return (
    <Card>
      <div className="space-y-5">
        <AmountCard label="Amount" size="mid" />
        <ButtonSpot />
      </div>
    </Card>
  );
}

/** The overview: the balances card, then the actions. */
function HomeShape() {
  return (
    <div className="space-y-6">
      <div className="gl-card h-[260px] motion-safe:animate-pulse" />
      <div className="gl-card h-[380px] motion-safe:animate-pulse xl:h-[190px]" />
    </div>
  );
}

/** One tab's form, as it will stand, while it loads. */
export function VaultTabSkeleton({ shape }: { shape: VaultTabShape }) {
  if (shape === "home") {
    return (
      <div aria-busy="true" aria-label="Loading the vault">
        <HomeShape />
      </div>
    );
  }
  return (
    // inert: it looks like the form, so nothing in it takes a tap or a tab until the form is there
    <div aria-busy="true" aria-label="Loading" inert className="min-w-0">
      {shape === "shield" ? (
        <ShieldShape />
      ) : shape === "swap" ? (
        <SwapShape />
      ) : shape === "pay" ? (
        <PayShape cashout={false} />
      ) : shape === "cashout" ? (
        <PayShape cashout />
      ) : shape === "receive" ? (
        <ReceiveShape />
      ) : (
        <OtherShape />
      )}
    </div>
  );
}
