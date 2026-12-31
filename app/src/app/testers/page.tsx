import type { Metadata } from "next";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { X_HANDLE } from "@/lib/gloamX";
import { Testers } from "./Testers";

const title = "Test the Gloam app";
const description =
  "Apply to test Gloam on your iPhone or Android phone before it reaches the app stores. It runs on live networks with real money, so use small amounts.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/testers" },
  openGraph: { title, description, url: "/testers", siteName: "Gloam", type: "website" },
  twitter: { card: "summary_large_image", title, description, site: X_HANDLE },
};

export default function TestersPage() {
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />
      <main className="mx-auto max-w-[1240px] px-5 pb-16 pt-12 sm:px-7 sm:pb-24 sm:pt-20">
        <Testers />
      </main>
      <Footer />
    </div>
  );
}
