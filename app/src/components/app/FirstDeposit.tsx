"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useSwitchChain } from "wagmi";
import { IntentLink } from "@/components/IntentLink";
import { displayAmount } from "@/lib/amountShort";
import { copyText } from "@/lib/copyText";
import { useAppAccount } from "@/lib/demo";
import { ASK_HREF, offerHref, offerLine, type Offer } from "@/lib/firstDeposit";
import { useHideAmounts } from "@/lib/hideAmounts";
import { getNetwork } from "@/lib/networks";
import { askWalletToSwitch, walletCanBeAsked } from "./AutoSwitchNetwork";
import { useNetwork } from "./NetworkProvider";
import { TokenLogo } from "./TokenLogo";
import { prefetchVaultLink } from "./vaultTabChunks";

/**
 * The steps between a connected wallet and a first deposit (lib/firstDeposit):
 * the wallet's money on another network, the wallet's own address to send money
 * to, and a way in for someone with none.
 */

/** "You have 50.75 USDC on Base", with one button that goes there and opens Add on it. */
export function MoneyElsewhere({ offer, onTake, className = "" }: { offer: Offer; onTake: (offer: Offer) => void; className?: string }) {
  const { setNetworkKey } = useNetwork();
  const { connector, chainId } = useAppAccount();
  const { switchChainAsync } = useSwitchChain();
  const [hidden] = useHideAmounts();
  const router = useRouter();
  // Add is fetched as the button is reached for, as IntentLink does
  const warm = () => {
    router.prefetch(offerHref(offer));
    prefetchVaultLink(offerHref(offer));
  };
  return (
    <section aria-label={`Your money on ${offer.name}`} className={`rounded-[18px] border border-line bg-panel p-5 sm:flex sm:items-center sm:justify-between sm:gap-6 sm:px-7 ${className}`}>
      <div className="flex min-w-0 items-center gap-3">
        {/* the gas coin's id is "eth" on every network; its own mark is by symbol (HYPE, BNB) */}
        <TokenLogo id={offer.id === "eth" ? offer.symbol.toLowerCase() : offer.id} symbol={offer.symbol} size={36} />
        <div className="min-w-0">
          <p className="tnum text-[16px] leading-snug text-foreground">{offerLine(offer, displayAmount(offer.raw, offer.decimals), hidden)}</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-mute">
            {offer.needsFee ? `Adding it takes a little ${offer.needsFee} there for the network fee.` : "Anyone can see it until you make it private."}
          </p>
        </div>
      </div>
      <button
        type="button"
        className="btn btn-ink mt-4 w-full shrink-0 cursor-pointer sm:mt-0 sm:w-auto"
        onMouseEnter={warm}
        onFocus={warm}
        onTouchStart={warm}
        onClick={() => {
          setNetworkKey(offer.key);
          if (chainId !== offer.chainId && walletCanBeAsked(connector)) void askWalletToSwitch(getNetwork(offer.key), switchChainAsync);
          onTake(offer);
        }}
      >
        Add it privately
      </button>
    </section>
  );
}

/** The quiet way in with nothing to add. */
export function AskToBePaid({ className = "" }: { className?: string }) {
  return (
    <IntentLink
      href={ASK_HREF}
      className={`inline-flex min-h-10 items-center rounded-sm text-[13.5px] font-medium text-foreground underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/50 ${className}`}
    >
      Ask someone to pay you
    </IntentLink>
  );
}

/**
 * Add funds with an empty wallet: what to send, on which network, and the
 * wallet's own address in full, to copy or scan. The page watches the wallet
 * and opens the form when the money lands.
 */
export function WalletAddressToFund({ address, what, network, picker, feeCoin }: {
  address: string;
  /** "USDG", or "SOL, USDC or USDT" where the form takes any of them. */
  what: string;
  network: string;
  /** The asset picker, where there is more than one to choose from. */
  picker?: ReactNode;
  /** The coin this wallet still needs for the network fee, or null. */
  feeCoin?: string | null;
}) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const [qr, setQr] = useState<{ of: string; src: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    void import("qrcode")
      .then((QR) => QR.toDataURL(address, { margin: 2, width: 336, color: { dark: "#0a0a0a", light: "#ffffff" } }))
      .then(
        (src) => live && setQr({ of: address, src }),
        () => live && setQr({ of: address, src: null })
      );
    return () => {
      live = false;
    };
  }, [address]);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(null), 2_000);
    return () => window.clearTimeout(t);
  }, [copied]);
  const code = qr?.of === address ? qr : null;

  return (
    <div className="mt-5">
      <div className="flex flex-col items-start gap-3 sm:flex-row-reverse sm:justify-between sm:gap-6">
        {picker}
        <p className="min-w-0 max-w-[48ch] text-[15px] leading-relaxed text-foreground">
          Send {what} on {network} to this address, from an exchange or another wallet.
        </p>
      </div>

      <div className="mt-4 rounded-[16px] bg-surface p-[16px] sm:flex sm:items-center sm:gap-6 sm:p-5">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] text-mute">Your wallet address</p>
          <p className="tnum mt-1.5 select-all break-all text-[15px] leading-relaxed text-foreground">{address}</p>
          <button
            type="button"
            className="btn btn-ink mt-4 w-full cursor-pointer sm:w-auto"
            onClick={() => void copyText(address).then((ok) => setCopied(ok ? "yes" : "no"))}
          >
            <span aria-live="polite">{copied === "yes" ? "Copied" : copied === "no" ? "Select it above to copy" : "Copy address"}</span>
          </button>
        </div>
        {code?.src ? (
          // eslint-disable-next-line @next/next/no-img-element -- made here, never by a third party
          <img src={code.src} alt={`QR code for your wallet address on ${network}`} width={168} height={168} className="mx-auto mt-5 block h-[168px] w-[168px] shrink-0 rounded-[14px] shadow-card sm:mx-0 sm:mt-0" />
        ) : (
          <div className="mx-auto mt-5 grid h-[168px] w-[168px] shrink-0 place-items-center rounded-[14px] bg-panel px-3 text-center text-[12px] leading-snug text-mute sm:mx-0 sm:mt-0">
            {code ? "No QR code this time. Copy the address instead." : "Making QR..."}
          </div>
        )}
      </div>

      <p className="mt-4 text-[13.5px] leading-relaxed text-warn">Use {network} only. Money sent on another network won&apos;t arrive here.</p>
      {feeCoin && <p className="mt-1 text-[13.5px] leading-relaxed text-mute">Send a little {feeCoin} too, for the network fee.</p>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-5 gap-y-1">
        <p className="text-[13.5px] leading-relaxed text-mute">This page updates when it lands.</p>
        <AskToBePaid />
      </div>
    </div>
  );
}

/** Said over the form once the money the page was waiting for is in the wallet. */
export function MoneyLanded({ symbol }: { symbol: string }) {
  return (
    <p role="status" className="mt-4 rounded-[16px] bg-sealed-soft px-4 py-3 text-[14px] leading-relaxed text-sealed">
      Your {symbol} arrived. Add it to make it private.
    </p>
  );
}
