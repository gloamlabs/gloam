import type { NextConfig } from "next";
import path from "node:path";
import {
  CLAIM_PAGE_SOURCES,
  CSP_BANNER,
  CSP_CLAIM_ENFORCED,
  CSP_REPORT_ONLY,
  CSP_SITE_ENFORCED,
  REPORTING_ENDPOINTS,
} from "./csp.config.mjs";

/** The status page's own host (app/status). */
const STATUS_HOST = [{ type: "host" as const, value: "status.gloam.trade" }];

/**
 * When this package is the Vercel Root Directory (`app`), keep tracing
 * inside the monorepo without pointing output at a broken `.next` path.
 */
const nextConfig: NextConfig = {
  // Compile the same public RPC allowlists into the proxy. Its runtime need
  // not have the SDK source files that csp.config.mjs reads at build time.
  env: {
    GLOAM_SITE_POLICY: CSP_SITE_ENFORCED,
    GLOAM_CLAIM_POLICY: CSP_CLAIM_ENFORCED,
  },
  outputFileTracingRoot: path.join(__dirname, ".."),
  // Compile the workspace SDK from source so there is no build-order dependency
  // (Vercel builds only `app`). @gloamtrade/sdk exports TS source; Next transpiles it.
  transpilePackages: ["@gloamtrade/sdk"],
  // Compile in a worker process that exits before the type check. Next turns this
  // off by default when there is a custom `webpack` hook (below), which left the
  // whole compile's memory held while TypeScript ran: on Vercel's 8 GB build
  // machine a build that could not reuse the cached type check ran out of memory.
  experimental: {
    webpackBuildWorker: true,
  },
  // no "X-Powered-By: Next.js" on responses
  poweredByHeader: false,
  images: {
    formats: ["image/avif", "image/webp"],
  },
  // Static documents keep the full allowlist. Dynamic wallet documents
  // get a fresh script nonce from src/proxy.ts in addition to these rules.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=(), accelerometer=(), gyroscope=(), magnetometer=()" },
          { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
        ],
      },
      {
        // Override the CDN wildcard on site pages. Do not change CORS on
        // APIs, the hosted MCP server, association files or public assets.
        source: "/((?!api(?:/|$)|mcp(?:/|$)|_next/|_vercel/|.*\\.).*)",
        headers: [{ key: "Access-Control-Allow-Origin", value: "https://www.gloam.trade" }],
      },
      {
        // A Wallet X-ray page has the wallet in its path. Search engines stay out of
        // the page and its preview image, and nothing it links to learns the address.
        // Not a robots.txt rule: that would stop X's crawler reading the preview card.
        source: "/xray/:wallet+",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        // proving files: a day in the browser and on the CDN. The integrity check
        // revalidates each one (lib/circuitArtifacts), so a regenerated file is still caught.
        source: "/circuits/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
      {
        // Aeonik: every page loads it, and the default for files in public/
        // (max-age=0) made each full page load ask for every face again. A week in
        // the browser, then a month served while it checks, so a replaced face
        // reaches everyone within the week.
        source: "/fonts/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" }],
      },
      {
        // token, network and partner logos: a day in the browser, like the proving files
        source: "/brand/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
      {
        source: "/((?!pitch(?:/|$)).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Content-Security-Policy",
            value: process.env.NODE_ENV === "production"
              ? CSP_SITE_ENFORCED
              : "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
          },
          // production only: dev builds evaluate code for hot reload and would flood the console
          ...(process.env.NODE_ENV === "production" ? [{ key: "Content-Security-Policy-Report-Only", value: CSP_REPORT_ONLY }] : []),
          ...(process.env.NODE_ENV === "production" ? [{ key: "Reporting-Endpoints", value: REPORTING_ENDPOINTS }] : []),
        ],
      },
      ...(process.env.NODE_ENV === "production"
        ? [{ source: "/marketing/testnet-banner.html", headers: [{ key: "Content-Security-Policy", value: CSP_BANNER }] }]
        : []),
      // Claims and proofs have a smaller allowlist, even with embedded wallets off.
      ...(process.env.NODE_ENV === "production"
        ? CLAIM_PAGE_SOURCES.map((source) => ({ source, headers: [{ key: "Content-Security-Policy", value: CSP_CLAIM_ENFORCED }] }))
        : []),
    ];
  },
  async redirects() {
    return [
      // Apex and retired page redirects depend on the method (src/proxy.ts).
      // status.gloam.trade is the status page alone: its root shows it (rewrites, below),
      // and any other page asked for there opens on www. Files the page itself loads,
      // the API and Next's own paths stay.
      { source: "/status", has: STATUS_HOST, destination: "/", permanent: false },
      {
        source:
          "/:path((?!_next/|_vercel/|__nextjs|\\.well-known/|api/|fonts/|brand/|favicon|apple-touch-icon|icon\\.png|manifest\\.webmanifest|robots\\.txt).+)",
        has: STATUS_HOST,
        destination: "https://www.gloam.trade/:path",
        permanent: false,
      },
    ];
  },
  async rewrites() {
    return {
      // before the pages, so the status host's "/" is the status page, not the home page
      beforeFiles: [{ source: "/", has: STATUS_HOST, destination: "/status" }],
      // The pitch deck is one static page in public/pitch.
      afterFiles: [
        { source: "/pitch", destination: "/pitch/index.html" },
        { source: "/pitch/report", destination: "/pitch/report.html" },
      ],
      fallback: [],
    };
  },
  webpack: (config, { dev, isServer, webpack }) => {
    // A production build keeps no webpack cache. It had grown to 2.6 GB, which a
    // build on Vercel reads back, holds and writes again beside the compile itself:
    // on 23 December 2026 that ran the 8 GB machine out of memory (#658).
    if (!dev) config.cache = false;
    // WalletConnect optional deps — silence missing optional modules
    config.externals.push("pino-pretty", "encoding");
    // Two libraries import a module by a computed name: web-worker's Node shim
    // (under snarkjs) and ox's Tempo address miner (worker_threads). Webpack can't
    // follow either and says so on every build; dropping the notice changes nothing
    // in the output. Only these two are dropped, so a new one from anywhere else shows.
    config.ignoreWarnings = [
      ...(config.ignoreWarnings || []),
      {
        module: /node_modules[\\/](web-worker[\\/]cjs[\\/]node\.js|ox[\\/]_esm[\\/]tempo[\\/]internal[\\/]virtualMasterPool\.js)/,
        message: /Critical dependency: the request of a dependency is an expression/,
      },
    ];
    // mlkem (under @heliuslabs/spr's prover client) reads WebCrypto from "node:crypto"
    // on Node 18 and older. A browser always has globalThis.crypto and never gets there,
    // but webpack has to resolve the import and knows no "node:" in a browser build, so
    // the build stopped. That one import becomes an empty module there.
    if (!isServer) {
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(/^node:crypto$/, (resource: { context: string; request: string }) => {
          if (/[\\/]node_modules[\\/]mlkem[\\/]/.test(resource.context)) resource.request = path.join(__dirname, "src/lib/emptyModule.ts");
        }),
      );
    }
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      net: false,
      tls: false,
    };
    // @gloamtrade/sdk ships NodeNext TS source (".js" import specifiers). Let webpack
    // resolve those to the ".ts" sources when transpiling the workspace package.
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias || {}),
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    // The SDK has its own viem install (packages/sdk/node_modules), an older
    // version than the app's. Compiled from source, its `import "viem"` put that
    // second copy of viem next to the app's on every page that uses the SDK.
    // Its imports now resolve from the app's node_modules first, so one viem
    // ships; anything the app does not install resolves as before.
    config.module.rules.push({
      test: /[\\/]packages[\\/]sdk[\\/]src[\\/]/,
      resolve: { modules: [path.join(__dirname, "node_modules"), "..."] },
    });
    return config;
  },
};

export default nextConfig;
