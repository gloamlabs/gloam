import Link from "next/link";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { AUTHOR, getPost, postHref, relatedPosts } from "@/lib/posts";
import { AuthorAvatar, CoverMorph, PostCard, PostNext } from "./PostCard";
import { PostCover } from "./PostCover";
import { PostToc } from "./PostToc";
import { ShareLine } from "./ShareLine";

const SITE = "https://www.gloam.trade";
const BODY_ID = "post-body";

type LinkItem = { label: string; href: string };

const link =
  "text-foreground underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-foreground";

function LinkList({ title, items }: { title: string; items: LinkItem[] }) {
  return (
    <section aria-label={title} className="mt-16">
      <h2 className="text-[15px] font-medium text-foreground">{title}</h2>
      <ol className="mt-4 space-y-2.5 text-[15px] leading-relaxed text-mute">
        {items.map((s, i) => (
          <li key={s.href} className="flex gap-3">
            <span className="tnum w-5 shrink-0 text-faint">{i + 1}.</span>
            {s.href.startsWith("http") ? (
              <a href={s.href} target="_blank" rel="noreferrer" className={link}>
                {s.label}
              </a>
            ) : (
              <Link href={s.href} className={link}>
                {s.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * The frame every post shares, laid out like a video page: the cover across the
 * main column with the title under it, then who wrote it with Follow and Share,
 * then a box with the date, what the post is about and its key facts. The body,
 * its sources and the post's own next step follow. On wide screens the posts to
 * read next run down the right side, and the post's contents stay in view under
 * them; on a phone the same posts come at the end. The body is plain elements;
 * .article-prose sets its type.
 */
export function ArticleLayout({
  slug,
  lede,
  caption,
  facts,
  sources,
  actions,
  children,
}: {
  slug: string;
  lede: ReactNode;
  /** One line under the cover. */
  caption?: ReactNode;
  /** A few key facts, shown under the lede. */
  facts?: { k: string; v: string }[];
  /** Sources or further reading, numbered after the body. */
  sources?: { title: string; items: LinkItem[] };
  /** The post's own next step (an app or docs link), after the body. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const post = getPost(slug);
  const next = relatedPosts(slug, 5);
  const url = `${SITE}${postHref(post)}`;

  return (
    <div className="flex min-h-screen flex-col text-foreground">
      <Header />

      <main className="mx-auto w-full max-w-[1360px] flex-1 px-6 lg:px-10">
        <div className="post-watch pt-5 sm:pt-7">
          <article className="min-w-0">
            <CoverMorph slug={post.slug}>
              <PostCover id={post.cover} className="post-cover-large" />
            </CoverMorph>
            {caption && <p className="mt-3 max-w-[70ch] text-[13.5px] leading-relaxed text-mute">{caption}</p>}

            <h1 className="mt-6 max-w-[26ch] text-balance text-[30px] leading-[1.14] tracking-[-0.025em] text-foreground sm:text-[40px]">
              {post.title}
            </h1>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
              <div className="flex items-center gap-3">
                <AuthorAvatar size={42} />
                <div className="text-[14px] leading-snug">
                  <p className="font-medium text-foreground">{AUTHOR.name}</p>
                  <p className="mt-0.5 text-mute">{AUTHOR.role}</p>
                </div>
                <a href={AUTHOR.href} target="_blank" rel="noreferrer" className="btn btn-ink btn-sm ml-3">
                  Follow
                </a>
              </div>
              <ShareLine title={post.title} url={url} />
            </div>

            <div className="post-about mt-5">
              <p className="tnum flex flex-wrap gap-x-2 text-[14px] font-medium text-foreground">
                <span>{post.kind}</span>
                <time dateTime={post.date}>{post.dateLabel}</time>
                {post.updated && (
                  <span>
                    Updated <time dateTime={post.updated}>{post.updatedLabel}</time>
                  </span>
                )}
                <span>{post.minutes} min read</span>
              </p>
              <div className="mt-2.5 max-w-[68ch] text-[16.5px] leading-relaxed text-soft">{lede}</div>
              {facts && (
                <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-line-strong pt-5 sm:grid-cols-4">
                  {facts.map((f) => (
                    <div key={f.k} className="min-w-0">
                      <dt className="text-[13px] text-mute">{f.k}</dt>
                      <dd className="mt-1 text-[14.5px] leading-snug text-foreground">{f.v}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>

            <div className="max-w-[700px]">
              <div id={BODY_ID} className="article-prose mt-11">
                {children}
              </div>

              {sources && <LinkList title={sources.title} items={sources.items} />}

              {actions && <div className="mt-12 flex flex-wrap items-center gap-2">{actions}</div>}
            </div>
          </article>

          <aside className="post-side" aria-label="Up next">
            <div className="flex items-baseline justify-between gap-4">
              <h2 className="text-[16px] font-medium text-foreground">Up next</h2>
              <Link href="/blog" className="gl-tap text-[14px] text-mute transition-colors hover:text-foreground">
                All posts
              </Link>
            </div>
            <ul className="mt-4 flex flex-col gap-3.5">
              {next.map((p) => (
                <li key={p.slug}>
                  <PostNext post={p} />
                </li>
              ))}
            </ul>
            <PostToc bodyId={BODY_ID} />
          </aside>
        </div>

        {next.length > 0 && (
          <section aria-labelledby="more-posts" className="mt-16 border-t border-line pt-10 sm:mt-24 sm:pt-12">
            <div className="flex items-end justify-between gap-4">
              <h2 id="more-posts" className="text-[24px] tracking-[-0.015em] text-foreground">
                Keep reading
              </h2>
              <Link href="/blog" className="gl-tap text-[15px] text-soft transition-colors hover:text-foreground">
                All posts
              </Link>
            </div>
            <ul className="post-grid mt-7">
              {next.slice(0, 3).map((p) => (
                <li key={p.slug}>
                  <PostCard post={p} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>

      <div className="mt-24">
        <Footer />
      </div>
    </div>
  );
}
