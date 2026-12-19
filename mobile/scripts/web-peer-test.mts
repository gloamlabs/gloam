import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { mailbox } from './device-mailbox.mts';
import { publicPart, digest } from '../src/lib/phoneProtocol';
import { linkMessage, type SignedPair } from '../src/money/device/channel';
import { selection } from '../src/money/device/mirror';
import type { testDevices } from './device-test-kit.mts';
import type { MoneyNetwork } from '../src/money/config';
import type { PhoneNote } from '../src/money/vault/seal';
import type { Event } from '../src/money/device/activity';
import type { BackupServer } from '../src/money/backupWrite';
import { baseScope } from '../src/money/device/scopes';

async function bundle(web: string) {
  const lib = join(web, 'src/lib');
  const compiled = await build({
    entryPoints: ['scripts/web-peer-browser.mjs'],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'lab',
    nodePaths: [resolve('node_modules')],
    logLevel: 'silent',
    alias: { site: lib, '@/data/flags': resolve('src/data/flags'), '@': join(web, 'src') },
    define: { 'process.env': '{"NEXT_PUBLIC_PQ_ADDRESSES":"1"}', 'process.env.NODE_ENV': '"production"' },
    loader: { '.png': 'dataurl', '.svg': 'dataurl' },
    plugins: [
      {
        name: 'isolated-browser-test',
        setup(b) {
          // Only the disposable runtime gains access to the private test helpers.
          b.onLoad({ filter: /\/lib\/recovery\.ts$/ }, (a) => {
            if (a.path === join(lib, 'recovery.ts'))
              return {
                loader: 'ts',
                contents: readFileSync(a.path, 'utf8') + '\nexport {seal as fixtureSeal, open as fixtureOpen};',
              };
          });
          b.onResolve({ filter: /^assert$/ }, () => ({ namespace: 'assert', path: 'assert' }));
          b.onLoad({ filter: /.*/, namespace: 'assert' }, () => ({
            contents: "export default function assert(value){if(!value)throw Error('Assertion failed')}",
          }));
        },
      },
    ],
  });
  return compiled.outputFiles[0].text;
}

type Fixture = {
  phone?: { device: string; expires: number };
  root: string;
  dir: string;
  devices: Awaited<ReturnType<typeof testDevices>>;
  raw: (method: string, params: unknown[]) => Promise<unknown>;
  net: MoneyNetwork;
  inputs: PhoneNote[];
  deposits: Event[];
};

export async function browserPeer(f: Fixture) {
  const web = join(f.root, 'app');
  const code = await bundle(web);
  const { chromium } = createRequire(join(web, 'package.json'))('@playwright/test');
  const browser = await chromium.launch({ headless: true });
  let sync = mailbox(join(f.dir, 'browser-sync.db')),
    archive = mailbox(join(f.dir, 'browser-archive.db'));
  async function close() {
    await browser.close();
    sync.close();
    archive.close();
  }
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        ctap2Version: 'ctap2_1',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
        hasPrf: true,
      },
    });
    const origin = 'http://localhost:4041/';
    await ctx.route(
      '**/*',
      (route: {
        request: () => { url: () => string };
        fulfill: (x: unknown) => unknown;
        abort: () => unknown;
      }) =>
        route.request().url() === origin
          ? route.fulfill({
              contentType: 'text/html',
              body: '<!DOCTYPE html><body>Wallet integration test</body>',
            })
          : route.abort(),
    );
    let expired = false;
    const db = (which: string) => {
      if (which === 'archive') return archive.server;
      assert.ok(!expired, 'Expired sync accessed');
      return sync.server;
    };
    await page.exposeFunction('retainSlot', (id: string, expiry: number) => sync.retention.start(id, expiry));
    await page.exposeFunction('readRetained', (id: string) => sync.retention.get(id));
    await page.exposeFunction('dbRead', (kind: string, id: string) => db(kind).get(id));
    await page.exposeFunction('dbSave', (kind: string, body: Parameters<BackupServer['put']>[0]) =>
      db(kind).put(body),
    );
    await page.exposeFunction('vaultRead', (method: string, params: unknown[]) => {
      assert.ok(['eth_chainId', 'eth_getBlockByNumber', 'eth_call'].includes(method));
      return f.raw(method, params);
    });
    const { owner, phoneKey, identity } = f.devices;
    const device = f.phone?.device ?? publicPart(phoneKey),
      expires = f.phone?.expires ?? Date.now() + 3600000;
    const load = async () => {
      await page.goto(origin);
      await page.addScriptTag({ content: code });
      await page.evaluate('if(typeof lab?.create!=="function") throw Error("Browser bundle unavailable")');
    };
    await load();
    const { address, mark } = await page.evaluate((data: unknown) => (globalThis as any).lab.create(data), {
      identity,
      notes: f.inputs,
    });
    const options = {
      account: owner,
      device,
      expires,
      address,
      net: { ...f.net, deployBlock: '0', memo: { address: f.net.memo!.address }, rpc: [] },
    };
    let signatures = 0;
    await page.exposeFunction('testApprove', async (message: string) => {
      const key = /^Browser ([a-f0-9]{64})$/m.exec(message)?.[1];
      assert.ok(key);
      const expected = linkMessage({
        browser: key,
        device,
        expires,
        owner,
        wallet: digest(address),
        native: selection(f.inputs),
        portfolio: true,
        retainChange: true,
      });
      assert.ok(message === expected && signatures++ === 0);
      return f.devices.sign(message);
    });
    const enrolled = await page.evaluate((data: unknown) => (globalThis as any).lab.connect(data), {
      ...options,
      selected: f.inputs.map(({ amountWei, commitment }) => ({ amountWei, commitment })),
    });
    const grant: SignedPair = enrolled.grant;
    assert.equal(enrolled.available, '7000000');
    const link = {
      ...baseScope,
      kind: 'link',
      id: 'local-test-link',
      amountWei: '1000',
      createdAt: Date.now(),
      code: 'fixture-never-forward',
    };
    const initial = await page.evaluate((data: unknown) => (globalThis as any).lab.sync(data), {
      events: f.deposits,
      links: f.phone ? [] : [link],
    });
    assert.equal(initial.events, f.phone ? 2 : 3);
    if (f.phone) {
      await page.exposeFunction('testObserved', (events: number, payments: number) => {
        if (Number.isSafeInteger(events) && Number.isSafeInteger(payments))
          console.log('Browser observed', events, 'events. Confirmed test payments', payments);
      });
      await page.evaluate('lab.watch(5000)');
    } else await page.goto('about:blank');
    console.log(
      'ok Chromium WebAuthn test credential, web-encrypted recovery, matching gloamr3, one signed device enrollment',
    );
    async function reopen(units: string, payments: number) {
      await load();
      const restored = await page.evaluate((data: unknown) => (globalThis as any).lab.connect(data), options);
      assert.equal(restored.available, units);
      const result = await page.evaluate((data: unknown) => (globalThis as any).lab.sync(data), {
        links: [{ ...link, usedAt: Date.now() }],
      });
      assert.equal(result.mark, mark);
      assert.equal(result.payments, payments);
      assert.equal(signatures, 1);
      await page.evaluate('lab.watch()');
    }
    async function verify(units: string, payments: number) {
      await page.waitForFunction(
        ([amount, count]: string[]) =>
          document.body.dataset.balance === amount && document.body.dataset.payments === count,
        [units, String(payments)],
        { timeout: 15000 },
      );
      await page.evaluate('lab.lock()');
      await page.goto('about:blank');
    }
    async function expire() {
      assert.equal(page.url(), 'about:blank');
      const clock = Date.now;
      try {
        Date.now = () => expires + 1000;
        assert.equal(sync.purgeExpired().changes, 1);
      } finally {
        Date.now = clock;
      }
      sync.close();
      sync = mailbox(join(f.dir, 'browser-sync.db'));
      expired = true;
      await page.clock.setFixedTime(new Date(expires + 1000));
    }
    async function recover(units: string) {
      await load();
      assert.ok((await page.evaluate('Date.now()')) > expires);
      const restored = await page.evaluate((data: unknown) => (globalThis as any).lab.recover(data), options);
      assert.equal(restored.units, units);
      assert.equal(restored.mark, mark);
      assert.equal(signatures, 1);
      console.log('ok independent browser recovery from passkey checkpoint without phone or device channel');
    }
    return { close, reopen, verify, expire, recover, grant, server: sync.server };
  } catch (error) {
    await close();
    throw error;
  }
}
