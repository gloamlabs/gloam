import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { AuthorAvatar, CoverMorph, PostCard, PostMeta } from "@/components/blog/PostCard";
import { PostCover } from "@/components/blog/PostCover";
import { PostFilter } from "@/components/blog/PostFilter";
import { X_HANDLE, X_URL } from "@/lib/gloamX";
import { AUTHOR, PAPERS, POSTS, postHref } from "@/lib/posts";
import { SITE_MAINNET_NAMES } from "@/lib/siteMainnets";

const title = "Blog";
const description =
  "Writing by Duke, founder of Gloam, on private finance: why money on public chains needs privacy, how it works, and what we ship.";

export const metadata: Metadata = {
  title,
  description,
  authors: [{ name: "Duke", url: "https://x.com/dukedotsol" }],
  alternates: { canonical: "/blog" },
  openGraph: { title: "The Gloam blog", description, url: "/blog", siteName: "Gloam", type: "website" },
};

/** The long reads on the site that explain Gloam itself. The papers are in the grid. */
const EXPLAINED: { href: string; label: string; line: string }[] = [
  { href: "/mainnet", label: "Mainnet launch", line: `Gloam live on ${SITE_MAINNET_NAMES}` },
  { href: "/docs/privacy-model", label: "What stays private", line: "What an explorer still shows, and what stays hidden" },
  { href: "/docs/threat-model", label: "Threat model", line: "Who can do what, including us, and the gaps we know about" },
  { href: "/docs/compare", label: "How Gloam compares", line: "Against Zama, Arcium, Tempo Zones, Helius Privacy and Railgun" },
  { href: "/token", label: "The $GLOAM token", line: "What it does, how buybacks work, and what comes next" },
];

/**
 * /blog: the newest post large at the top, then every other post and paper as
 * covers in a grid, with a filter, then the site's long reads.
 */
export default function BlogPage() {
  const [latest, ...rest] = POSTS;
  // Papers sit after the newest of the other posts, so a post stays first in the grid.
  const cards = [...PAPERS, ...rest].sort((a, b) => b.date.localeCompare(a.date));

  return (
    <div className="flex min-h-screen flex-col">
      <Header />
      <main className="mx-auto w-full max-w-[1360px] flex-1 px-6 lg:px-10">
        <header className="flex flex-wrap items-center justify-between gap-x-8 gap-y-5 pt-10 sm:pt-14">
          <div>
            <h1 className="text-[36px] leading-[1.1] tracking-[-0.03em] text-foreground sm:text-[48px]">Blog</h1>
            <p className="mt-2.5 text-balance text-[15.5px] text-mute">Private Finance on Public Chains, and what we ship.</p>
          </div>
          <a href={X_URL} target="_blank" rel="noreferrer" className="btn btn-ink max-sm:hidden">
            Follow {X_HANDLE}
          </a>
        </header>

        {latest && (
          <section aria-label="Newest post" className="mt-9 sm:mt-12">
            <Link href={postHref(latest)} className="post-card post-lead group rounded-[18px] outline-offset-4">
              <CoverMorph slug={latest.slug}>
                <PostCover id={latest.cover} minutes={latest.minutes} />
              </CoverMorph>
              <div className="min-w-0">
                <h2 className="text-balance text-[28px] leading-[1.15] tracking-[-0.025em] text-foreground sm:text-[36px] xl:text-[42px]">{latest.title}</h2>
                <p className="mt-4 max-w-[46ch] text-pretty text-[16.5px] leading-relaxed text-soft">{latest.summary}</p>
                <div className="mt-6 flex items-center gap-3">
                  <AuthorAvatar size={40} />
                  <div className="text-[14px] leading-snug">
                    <p className="font-medium text-foreground">{AUTHOR.name}</p>
                    <PostMeta post={latest} className="mt-0.5" />
                  </div>
                </div>
              </div>
            </Link>
          </section>
        )}

        <section aria-label="All posts" className="mt-12 sm:mt-16">
          <PostFilter>
            {cards.map((p) => (
              <li key={"slug" in p ? p.slug : p.href} data-tags={[p.kind, ...("topics" in p && p.topics ? p.topics : [])].join(" ")}>
                <PostCard post={p} headingLevel={2} />
              </li>
            ))}
          </PostFilter>
        </section>

        <section aria-labelledby="explained" className="mt-20 border-t border-line pt-12 sm:mt-28 sm:pt-14">
          <h2 id="explained" className="text-[24px] tracking-[-0.015em] text-foreground">
            Gloam, explained
          </h2>
          <ul className="mt-6 grid grid-cols-1 gap-x-10 sm:grid-cols-2 lg:grid-cols-3">
            {EXPLAINED.map((d) => (
              <li key={d.href} className="border-t border-line">
                <Link href={d.href} className="group flex h-full items-start justify-between gap-4 py-5">
                  <span>
                    <span className="block text-[16px] text-foreground">{d.label}</span>
                    <span className="mt-1 block text-[14px] leading-relaxed text-mute">{d.line}</span>
                  </span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden
                    className="mt-1 shrink-0 text-faint transition-[color,transform] duration-200 group-hover:translate-x-0.5 group-hover:text-foreground"
                  >
                    <path d="M6 3.5L10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </main>
      <div className="mt-24">
        <Footer />
      </div>
    </div>
  );
}
