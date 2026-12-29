import type { Metadata } from "next";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { Mark } from "@/components/Logo";
import { WhitepaperToc } from "@/components/whitepaper/WhitepaperToc";
import { PAPER_SECTIONS, PaperBody } from "@/components/whitepaper/paper/PaperBody";
import { GlassBand } from "@/components/whitepaper/paper/PaperFigures";
import { PAPER } from "@/lib/whitepaper";
import "./paper.css";

export const metadata: Metadata = {
  title: "Whitepaper",
  alternates: { canonical: "/whitepaper" },
  description: `${PAPER.title}. ${PAPER.line}`,
};

/**
 * Print: one section starts on each page, with its number and name in the top
 * corner. CSS cannot read a heading into a page margin, so each section gets a
 * named page of its own.
 */
const PRINT_PAGES = PAPER_SECTIONS.map(
  (s) => `@page wp${s.n} { @top-right { content: "${s.n} / ${s.short}"; } }\n@media print { #${s.id} { page: wp${s.n}; } }`,
).join("\n");

/**
 * The whitepaper. The PDF is this page printed (scripts/print-whitepaper.mjs), so
 * the two always say the same thing.
 */
export default function WhitepaperPage() {
  return (
    <div className="pp-page relative min-h-screen bg-panel text-foreground">
      <style>{PRINT_PAGES}</style>
      <div className="pp-screen">
        <Header />
      </div>

      <main className="mx-auto max-w-[1240px] px-6">
        <section className="pp-cover pt-14 sm:pt-20">
          <div className="pp-print pp-cover-mark">
            <Mark size={26} />
            <span>Gloam</span>
          </div>
          <p className="pp-cover-kind text-[14px] text-mute">Whitepaper</p>
          <h1 className="t-display-xl mt-5 max-w-[14ch]">{PAPER.title}</h1>
          <p className="pp-cover-line mt-7 max-w-[44ch] text-pretty text-[19px] leading-relaxed text-soft sm:text-[21px]">{PAPER.line}</p>
          <div className="pp-cover-band mt-12 h-[240px] overflow-hidden rounded-[24px] sm:mt-14 sm:h-[340px]">
            <GlassBand />
          </div>
          <dl className="pp-meta">
            <div>
              <dt>{PAPER.author}</dt>
              <dd>{PAPER.date}</dd>
            </div>
            <div>
              <dt>Version {PAPER.version}</dt>
              <dd>Public draft</dd>
            </div>
            <div className="pp-screen sm:ml-auto">
              <a href={PAPER.pdf} className="btn btn-ink">
                Download the PDF
              </a>
            </div>
          </dl>
        </section>

        <div className="pp-frame lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-x-20">
          <WhitepaperToc sections={PAPER_SECTIONS.map((s) => ({ id: s.id, n: s.n, title: s.short }))} />
          <article className="pp min-w-0 max-w-[700px]">
            <PaperBody />
          </article>
        </div>
      </main>

      <div className="pp-screen mt-28">
        <Footer />
      </div>
    </div>
  );
}
