const BUNDLE_ID = "trade.gloam.app";

/**
 * The app IDs for trade.gloam.app from APPLE_TEAM_ID: comma separated team IDs,
 * each kept once, in order, anything that isn't a team ID left out.
 */
export function appIds(raw: string | undefined): string[] {
  const teams = (raw ?? "").split(",").map((t) => t.trim());
  return [...new Set(teams.filter((t) => /^[A-Z0-9]{10}$/.test(t)))].map((t) => `${t}.${BUNDLE_ID}`);
}
