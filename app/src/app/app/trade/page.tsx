import { redirect } from "next/navigation";

/**
 * Runs per request (it reads the query) as a function: in Frankfurt, like the Vault
 * page it sends people to. It only redirects; it reads no store.
 */
export const preferredRegion = "fra1";

// Trade now lives in the Vault hub. Preserve market/path/side params.
export default async function TradePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (typeof v === "string") params.set(k, v);
  }
  params.set("tab", "trade");
  redirect(`/app/vault?${params.toString()}`);
}
