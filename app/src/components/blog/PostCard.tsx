import Image from "next/image";
import Link from "next/link";
import { ViewTransition, type ReactNode } from "react";
import { AUTHOR, postHref, type Paper, type Post } from "@/lib/posts";
import { PostCover } from "./PostCover";

/**
 * A post's cover, named for the view transition: the same cover on /blog and
 * on the post morphs from one place to the other when you open it, so moving
 * between the two reads as one page. The child is one element, so the name
 * lands on exactly one box, and a cover may carry it once on a page.
 */
export function CoverMorph({ slug, children }: { slug: string; children: ReactNode }) {
  return (
    <ViewTransition name={`post-cover-${slug}`} share="post-morph" default="none">
      <div>{children}</div>
    </ViewTransition>
  );
}

export function AuthorAvatar({ size = 24 }: { size?: number }) {
  return (
    <Image
      src={AUTHOR.avatar}
      alt=""
      width={size * 2}
      height={size * 2}
      className="shrink-0 rounded-full bg-surface"
      style={{ width: size, height: size }}
    />
  );
}

/** What kind of post, and when. */
export function PostMeta({ post, className = "" }: { post: Pick<Post | Paper, "kind" | "date" | "dateLabel">; className?: string }) {
  return (
    <span className={`tnum flex flex-wrap items-center gap-x-1.5 text-mute ${className}`}>
      <span>{post.kind}</span>
      <span aria-hidden>·</span>
      <time dateTime={post.date}>{post.dateLabel}</time>
    </span>
  );
}

const hrefOf = (p: Post | Paper) => ("slug" in p ? postHref(p) : p.href);

/** One post in the grid: the cover with its reading time, then the title, the kind and the date. */
export function PostCard({ post, headingLevel = 3 }: { post: Post | Paper; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  const cover = <PostCover id={post.cover} minutes={post.minutes} />;
  return (
    <Link href={hrefOf(post)} className="post-card group block rounded-[14px] outline-offset-4">
      {"slug" in post ? <CoverMorph slug={post.slug}>{cover}</CoverMorph> : cover}
      <H className="mt-3.5 line-clamp-2 text-pretty text-[17px] font-medium leading-[1.35] tracking-[-0.01em] text-foreground">{post.title}</H>
      <PostMeta post={post} className="mt-1.5 text-[14px] leading-snug" />
    </Link>
  );
}

/** One post beside another: a small cover on the left, the title and the kind on the right. */
export function PostNext({ post }: { post: Post | Paper }) {
  return (
    <Link href={hrefOf(post)} className="post-card group grid grid-cols-[168px_minmax(0,1fr)] gap-3 rounded-[10px] outline-offset-4">
      <PostCover id={post.cover} minutes={post.minutes} className="post-cover-small" />
      <span className="min-w-0 pt-0.5">
        <span className="line-clamp-3 text-pretty text-[14.5px] font-medium leading-[1.35] text-foreground">{post.title}</span>
        <span className="mt-1 block text-[13px] text-mute">{post.kind}</span>
      </span>
    </Link>
  );
}
