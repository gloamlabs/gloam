/**
 * Bundles the chains engine (scripts/chains/entry.mjs: Gloam's private accounts
 * on Solana and Starknet from @gloamtrade/sdk) into one browser script and puts
 * it into the app as a string, for its own hidden WebView (src/money/chains).
 * Separate from the money engine: it is large and only loads when a Solana or
 * Starknet account is opened. Runs on postinstall; the output is not committed.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const version = (name) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version;

/**
 * gloam.trade's patch to @heliuslabs/spr (patches/@heliuslabs__spr@0.10.1-alpha.patch
 * on main): the TEE prover's v1 key exchange uses the pure-JS X25519 KEM, the
 * same DHKEM(X25519, HKDF-SHA256) on the wire, because WebCrypto X25519 is
 * missing before Safari 17. Its v2 exchange (X-Wing) is pure JS already.
 */
let patched = false;
const pureX25519 = {
  name: 'spr-pure-x25519',
  setup(b) {
    b.onLoad({ filter: /@heliuslabs[\\/]spr[\\/]dist[\\/]client[\\/]prover[\\/]tee[\\/]encryption\.js$/ }, (args) => {
      const src = readFileSync(args.path, 'utf8');
      const from = 'import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256, } from "@hpke/core";';
      if (!src.includes(from)) throw new Error('vendor-chains: @heliuslabs/spr changed; check the X25519 patch');
      patched = true;
      return {
        contents: src.replace(from, 'import { Aes256Gcm, CipherSuite, HkdfSha256 } from "@hpke/core";\nimport { DhkemX25519HkdfSha256 } from "@hpke/dhkem-x25519";'),
        loader: 'js',
      };
    });
  },
};

/**
 * The SDK's guarded relayed send (build, sign, hand to Gloam's relay, wait,
 * resend one that dropped), exported for the page. The SDK only pays addresses
 * in the registry with it; a claim link's one-time account has no record there
 * and is paid by its shielded address, as gloam.trade pays one. Use the repository's
 * two SDK entry points for receipt pacing. Keep resolving their imports
 * from the phone's pinned SDK package.
 */
const SOLANA_STEPS = ['relayer', 'relaySend', 'land', 'reloadWallet', 'withPriorityFee', 'computeUnitsOf'];
let relayedExported = false;
const relayedSend = {
  name: 'sdk-relayed-send',
  setup(b) {
    b.onLoad({ filter: /@gloamtrade[\\/]sdk[\\/]dist[\\/]solana\.js$/ }, () => {
      const src = readFileSync(join(root, '../packages/sdk/src/solana.ts'), 'utf8');
      if (!src.includes('async function relayed(')) throw new Error('vendor-chains: @gloamtrade/sdk changed its relayed send; check the Solana claim links');
      // The same send in its steps, for a payday: written down on the phone between the signature and the relay (scripts/chains/solanaTeam.mjs).
      const gone = SOLANA_STEPS.filter((f) => !new RegExp(`^(async )?function ${f}\\(`, 'm').test(src));
      if (gone.length || !src.includes('const encodeTx =')) throw new Error(`vendor-chains: @gloamtrade/sdk changed its Solana steps (${gone.join(', ') || 'encodeTx'}); check the paydays from Solana`);
      relayedExported = true;
      return { contents: `${src}\nexport { relayed as solanaRelayedSend };\nexport const solanaPaySteps = { ${[...SOLANA_STEPS, 'encodeTx'].join(', ')} };\n`, loader: 'ts' };
    });
  },
};

/**
 * The SDK's own steps of a Starknet cash out (its relay check, notes, proof and
 * wait), exported for the page. The SDK sends a proven cash out to the plain
 * relay; one to another network goes to the relay with the burn that follows it
 * (scripts/chains/cctpOut.ts). A payday is proven, written down on the phone and
 * only then sent (scripts/chains/starknetTeam.mjs).
 */
const STARKNET_STEPS = ['wired', 'live', 'checkRelay', 'needOpen', 'needPrivate', 'settleSpend', 'execOpts', 'confirm', 'settle', 'spentSince', 'requirement', 'serverActions', 'relayPost'];
let starknetExported = false;
const starknetSteps = {
  name: 'sdk-starknet-steps',
  setup(b) {
    b.onLoad({ filter: /@gloamtrade[\\/]sdk[\\/]dist[\\/]starknet\.js$/ }, () => {
      const src = readFileSync(join(root, '../packages/sdk/src/starknet.ts'), 'utf8');
      const gone = STARKNET_STEPS.filter((f) => !new RegExp(`^(async )?function ${f}\\(`, 'm').test(src));
      if (gone.length) throw new Error(`vendor-chains: @gloamtrade/sdk changed its Starknet steps (${gone.join(', ')}); check the cash out to other networks and paydays`);
      starknetExported = true;
      return { contents: `${src}\nexport const starknetSteps = { ${STARKNET_STEPS.join(', ')} };\n`, loader: 'ts' };
    });
  },
};

const out = await build({
  entryPoints: [join(here, 'chains', 'entry.mjs')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020', 'safari15'],
  minify: true,
  legalComments: 'none',
  write: false,
  conditions: ['browser', 'import'],
  define: {
    'process.env.NODE_ENV': '"production"',
    // The web's Stellar files read their switches from the environment. Here the phone decides (stellar.open), so every one is off.
    'process.env': '{}',
    global: 'globalThis',
  },
  // The web app's own files (app/src/lib, scripts/chains/stellar.ts) have no node_modules beside them here: their packages are the phone's.
  nodePaths: [join(root, 'node_modules')],
  plugins: [pureX25519, relayedSend, starknetSteps],
  logLevel: 'warning',
});
if (!patched) throw new Error('vendor-chains: the X25519 patch found nothing to change in @heliuslabs/spr');
if (!relayedExported) throw new Error('vendor-chains: @gloamtrade/sdk/solana was not found where its relayed send is exported');
if (!starknetExported) throw new Error('vendor-chains: @gloamtrade/sdk/starknet was not found where its Starknet steps are exported');
const code = out.outputFiles[0].text;
const sha = createHash('sha256').update(code).digest('hex');
const sdk = version('@gloamtrade/sdk');
mkdirSync(join(root, 'src', 'money', 'chains'), { recursive: true });
writeFileSync(
  join(root, 'src', 'money', 'chains', 'engine.generated.ts'),
  `// Generated by scripts/vendor-chains.mjs from @gloamtrade/sdk ${sdk}, @heliuslabs/spr ${version('@heliuslabs/spr')}, ` +
    `starknet ${version('starknet')} (sha256 ${sha}). Do not edit.\n` +
    `export const CHAINS_SHA256 = ${JSON.stringify(sha)};\n` +
    `export const CHAINS_SOURCE: string = ${JSON.stringify(code)};\n`,
);
console.log(`vendor-chains: @gloamtrade/sdk ${sdk}, ${code.length} chars, sha256 ${sha.slice(0, 12)}…`);
