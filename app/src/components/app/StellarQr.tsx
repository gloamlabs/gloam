"use client";

/**
 * A QR code made on this device, never by a third party. A public address is a
 * small one. A private address or a request that holds one is `dense`: about
 * 121 modules a side, so it takes the whole width it is given, up to 344 px,
 * where a phone camera held close reads it. Drawn as an SVG, so no module is
 * blurred by scaling.
 */
import { useEffect, useState } from "react";

export function StellarQr({ text, alt, dense = false, className = "" }: { text: string; alt: string; dense?: boolean; className?: string }) {
  const [made, setMade] = useState<{ text: string; src: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    void import("qrcode")
      .then((QR) => QR.toString(text, { type: "svg", margin: 4, errorCorrectionLevel: dense ? "L" : "M", color: { dark: "#0a0a0a", light: "#ffffff" } }))
      .then((svg) => live && setMade({ text, src: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` }))
      .catch(() => live && setMade({ text, src: null }));
    return () => {
      live = false;
    };
  }, [text, dense]);
  const src = made?.text === text ? made.src : undefined;
  const size = `aspect-square shrink-0 rounded-[14px] ${dense ? "w-full max-w-[344px]" : "w-[136px]"} ${className}`;
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- made here, never by a third party
    <img src={src} alt={alt} width={dense ? 344 : 136} height={dense ? 344 : 136} className={`${size} h-auto shadow-card`} />
  ) : (
    <div className={`${size} grid place-items-center bg-panel px-3 text-center text-[12px] leading-snug text-mute`}>{src === null ? "QR code not available. Copy it instead." : "Making QR..."}</div>
  );
}
