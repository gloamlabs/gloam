import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Header } from "@/components/Header";
import { HuntGate } from "@/components/hunt/HuntGate";
import { huntPagePath, huntRiddle } from "@/lib/hunt";

/**
 * The treasure hunt's hidden page (lib/hunt). Built at deploy at the one path
 * set in the server environment (HUNT_PATH_2), and at no path while the hunt is
 * off. Every other path here gets the built 404 page from the CDN, so guessing
 * paths runs no function: on 14 December 2026 about 13,000 guesses in an hour
 * each ran one while this page rendered on every request. A firewall rule
 * limits /hunt/* per IP as well. The path is in the deployment's own build
 * output, never in the repository or a script sent to the browser. A visit is
 * counted by HuntGate through /api/hunt.
 */
export const dynamicParams = false;

export function generateStaticParams(): { slug: string }[] {
  const slug = huntPagePath();
  return slug ? [{ slug }] : [];
}

export const metadata: Metadata = { robots: { index: false, follow: false, nocache: true } };

export default async function HuntPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const riddle = huntRiddle();
  if (!riddle || slug !== huntPagePath()) notFound();
  return (
    <div className="min-h-screen bg-panel text-foreground">
      <Header />
      <main className="mx-auto max-w-[640px] px-4 pb-16 pt-16 sm:px-6 sm:pt-24">
        <HuntGate path={slug} title={riddle.title} riddle={riddle.riddle} />
      </main>
    </div>
  );
}
