import { ImageResponse } from "next/og";
import { C, contentType as png, loadAssets, Mark, size as card } from "@/lib/docsCard";
import { glassRibs } from "@/lib/glassBand";
import { PAPER } from "@/lib/whitepaper";

export const alt = `Gloam whitepaper: ${PAPER.title}`;
export const size = card;
export const contentType = png;

const BAND = 292;

/** The cover's band as an image, in the card's fixed colours. */
function band(): string {
  const ribs = glassRibs(card.width, BAND, 48)
    .map((g) => `<path d="${g.back}" fill="${C.tint}" fill-opacity=".14"/><path d="${g.front}" fill="url(#f)"/><rect x="${g.x}" width="${g.w}" height="${BAND}" fill="url(#r)"/>`)
    .join("");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${card.width}" height="${BAND}"><defs>` +
    `<linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.tint}" stop-opacity=".95"/><stop offset="1" stop-color="${C.tint}" stop-opacity=".28"/></linearGradient>` +
    `<linearGradient id="r" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${C.ink}" stop-opacity=".5"/><stop offset=".4" stop-color="${C.ink}" stop-opacity=".05"/><stop offset=".75" stop-color="${C.paper}" stop-opacity=".1"/><stop offset="1" stop-color="${C.ink}" stop-opacity=".12"/></linearGradient>` +
    `</defs><rect width="${card.width}" height="${BAND}" fill="${C.surface}"/>${ribs}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export default async function OpenGraphImage() {
  const { light, medium } = await loadAssets();
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: C.ink, color: C.paper, fontFamily: "Aeonik", position: "relative" }}>
        <div style={{ display: "flex", alignItems: "center", padding: "52px 72px 0" }}>
          <Mark />
          <span style={{ marginLeft: 14, fontSize: 29, fontWeight: 500, letterSpacing: "-0.015em" }}>Gloam</span>
          <span style={{ marginLeft: "auto", fontSize: 24, fontWeight: 300, color: C.mute }}>{`Whitepaper ${PAPER.version}`}</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", padding: "44px 72px 0", fontSize: 78, lineHeight: 1.03, fontWeight: 300, letterSpacing: "-0.028em" }}>
          <span>Private finance</span>
          <span>on public chains</span>
        </div>
        { }
        <img src={band()} alt="" width={card.width} height={BAND} style={{ position: "absolute", left: 0, bottom: 0 }} />
      </div>
    ),
    {
      ...card,
      fonts: [
        { name: "Aeonik", data: light, weight: 300, style: "normal" },
        { name: "Aeonik", data: medium, weight: 500, style: "normal" },
      ],
    },
  );
}
