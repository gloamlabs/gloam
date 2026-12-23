/**
 * Tells iPhones which gloam.trade links open the Gloam app (payment requests and
 * claim links), and that the app may use gloam.trade passkeys. Apple reads it from
 * https://gloam.trade and https://www.gloam.trade, as JSON, and follows no redirect.
 *
 * APPLE_TEAM_ID names the Apple Developer teams that sign trade.gloam.app, comma
 * separated: the Gloam Labs team that signs the App Store app, and the team that
 * signs builds put straight on a phone. Until one is set this answers 404, so no
 * phone ties these links to a team.
 */
import { appIds } from "@/lib/appleAppIds";

export function GET() {
  const apps = appIds(process.env.APPLE_TEAM_ID);
  if (!apps.length) return new Response("Not found", { status: 404 });
  return Response.json(
    {
      applinks: {
        details: [
          {
            appIDs: apps,
            components: [
              { "/": "/r", "#": "?*", comment: "A payment request" },
              { "/": "/c", "#": "?*", comment: "A claim link" },
              { "/": "/", "#": "claim=*", comment: "A claim link in the older form" },
            ],
          },
        ],
      },
      webcredentials: { apps },
    },
    { headers: { "Cache-Control": "public, max-age=3600" } },
  );
}
