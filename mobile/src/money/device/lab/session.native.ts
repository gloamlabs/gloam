import type { Review } from './draft';
import { rememberVersions } from '../versions';
// Separate entry point for a disposable local fork. Never loaded by the app router.
import { File, Paths } from 'expo-file-system';
import { applicationId } from 'expo-application';
import * as Auth from 'expo-local-authentication';
import { Platform } from 'react-native';
import { Buffer } from 'buffer';
import { createPublicClient, custom } from 'viem';
import { whilePrompting } from '../../../security/prompting';
import { digest } from '../../../lib/phoneProtocol';
import { MONEY_NETWORKS, type MoneyNetwork } from '../../config';
import { engine } from '../../engine';
import { CIRCUITS, PQ_CIRCUITS } from '../../prover/artifacts';
import { request } from '../../prover/host';
import type { EngineAnswer, PageRequest } from '../../prover/types';
import { createNativeKeyStore } from '../../vault/keyStore.native';
import { asyncStorage } from '../../vault/notes';
import type { SpendEngine } from '../../spend';
import { chainId, pool, usdc } from '../approval';
import { testPhone, openNativeTestWallet, waitForForeground } from '../phone.native';
import { labTransport, type Setup } from '../labTransport';
import { linkMessage, type SignedPair } from '../channel';
import { readMirror } from '../mirror';
import type { Event } from '../activity';
import { portfolio } from '../balance';

const credentials = createNativeKeyStore('gloam.testnet.qa.setup.v1');
type Saved = { setup: Setup; grant: SignedPair };
const net: MoneyNetwork = {
  name: 'Base Sepolia · local',
  key: 'base',
  chainId,
  pool,
  deployBlock: 72341821n,
  proofSystem: 'pq',
  vault: 'new',
  legacy: null,
  moveRouter: null,
  routers: [],
  rpc: [],
  stables: [{ symbol: 'USDC', address: usdc, decimals: 6 }],
  priced: [],
  memo: { address: '0x01b3172d9900cb26d57e986429b9b23854c74598', deployBlock: 72341821n },
  logSpan: 1000n,
  lookbackSec: 3600,
};
export type Summary = {
  localRecipient: string;
  units: string;
  events: Event[];
  pending: { id: string; units: string; recipient?: string }[];
};
export async function openLab(active: () => boolean) {
  if (applicationId !== 'trade.gloam.walletlab') throw Error('Use the separate QA app');
  const check = () => {
    if (!active()) throw Error('Locked');
  };
  if (
    !(await Auth.hasHardwareAsync()) ||
    !(await Auth.isEnrolledAsync()) ||
    (Platform.OS === 'ios' &&
      !(await Auth.supportedAuthenticationTypesAsync()).includes(Auth.AuthenticationType.FACIAL_RECOGNITION))
  )
    throw Error('Set up Face ID on this phone first.');
  check();
  const result = await whilePrompting(() =>
    Auth.authenticateAsync({
      promptMessage: 'Unlock Gloam QA',
      disableDeviceFallback: true,
      biometricsSecurityLevel: 'strong',
      cancelLabel: 'Cancel',
    }),
  );
  if (!result.success) throw Error('Unlock cancelled.');
  await waitForForeground();
  check();
  const file = new File(Paths.document, 'wallet-lab.json');
  const bytes = await credentials.get();
  const saved: Saved | undefined = bytes ? JSON.parse(Buffer.from(bytes).toString('utf8')) : undefined;
  bytes?.fill(0);
  const setup: Setup = file.exists ? JSON.parse(await file.text()) : saved?.setup;
  if (!setup || setup.expires <= Date.now())
    throw Error('Connect your phone to the Mac for a new test session.');
  const restoring = saved?.setup.key === setup.key;
  const transport = labTransport(setup, active);
  const phone = testPhone(setup.owner, setup.address, active, 'native');
  const { device } = await phone.begin(restoring);
  const grant = restoring ? saved!.grant : await transport.enroll(device);
  check();
  if (!grant.pair.native || !grant.pair.portfolio || grant.pair.expires !== setup.expires)
    throw Error('Review the new pairing.');
  const id = digest(linkMessage(grant.pair));
  const storage = asyncStorage();
  // Persist the highest acknowledged revision per opaque slot. A cold start
  // may advance it, but must never silently accept an older encrypted record.
  const server = rememberVersions(transport.server, storage, id);
  const c = await phone.connect(grant, server);
  try {
    c.check();
    if (!restoring) await credentials.set(Buffer.from(JSON.stringify({ setup, grant })));
    if (file.exists) file.delete();
    MONEY_NETWORKS.splice(0, MONEY_NETWORKS.length, net);
    const client = createPublicClient({
      transport: custom(
        {
          request: async ({ method, params }) => {
            // Yield before sealing a large simulation so starting the Face ID
            // prompt doesn't wait on the JS encoding of the entire proof.
            if (method === 'eth_call' && Array.isArray(params) && params[0]?.data?.length > 100_000)
              await new Promise<void>(resolve => setTimeout(resolve, 0));
            return transport.call('rpc', { method, params: params ?? [] });
          },
        },
        { retryCount: 0 },
      ),
      cacheTime: 0,
      pollingInterval: 250,
    });
    const reader = { net, client, openNote: engine.openNote };
    const prover: SpendEngine = {
      ...engine,
      proveSend: async (ref, kind, note, opts = {}) => {
        const path = await transport.call('path', note.commitment);
        c.check();
        return request<EngineAnswer['proveSend']>({
          op: 'proveSend',
          ...ref,
          kind,
          note,
          path,
          ...opts,
          amountPayWei: opts.amountPayWei?.toString(),
          files: CIRCUITS.transfer,
          pq: PQ_CIRCUITS,
        } as PageRequest);
      },
    };
    const wallet = openNativeTestWallet(c, {
      ...reader,
      engine: prover,
      sealTransfer: transport.sealTransfer,
      relay: { post: (body) => transport.call('relay', body) },
    });
    let preview: { order: Review; draft: ReturnType<typeof wallet.prepare> } | undefined;
    function discard() {
      preview?.draft.cancel();
      preview = undefined;
    }
    const feed = portfolio(c);
    const status = (event: string) => transport.call('status', event).catch(() => undefined);
    const refresh = async (): Promise<Summary> => {
      const [merged, view, pending] = await Promise.all([
        feed.sync({ snapshots: [], events: await wallet.localEvents() }),
        readMirror(c, reader),
        wallet.pending(),
      ]);
      c.check();
      return { units: view.units, events: merged.events, pending, localRecipient: setup.recipient };
    };
    const initial = await refresh();
    // Share the checked transfer files with proveSend. No note or payment is
    // prepared here. A failed preload can be retried on demand.
    void request<EngineAnswer['warm']>({
      op: 'warm',
      files: Object.values(PQ_CIRCUITS.transfer),
      transfer: PQ_CIRCUITS.transfer,
    }).catch(() => undefined);
    void status(restoring ? 'reopened' : 'opened');
    return {
      initial,
      refresh,
      restoring,
      prepare: (order: Review) => {
        discard();
        if (!order.runId) preview = { order, draft: wallet.prepare(order.recipient, order.units) };
      },
      discard,
      close: () => { discard(); transport.clearPrepared(); c.close(); },
      pay: async ({ units, recipient, runId }: Review) => {
        c.check();
        if (runId) {
          const saved = (await wallet.pending()).find((r) => r.id === runId);
          if (!saved || saved.recipient !== recipient || saved.units !== units)
            throw Error('Review saved payment');
        }
        void status('review');
        const ready = preview;
        preview = undefined;
        if (!runId && (!ready || ready.order.recipient !== recipient || ready.order.units !== units)) {
          ready?.draft.cancel();
          throw Error('Review the payment again');
        }
        const paid = await (runId ? wallet.resume(runId) : ready!.draft.confirm()).finally(transport.clearPrepared);
        if (paid.landed !== paid.count) throw Error('Review saved payment');
        void status(runId ? 'restored' : 'confirmed');
        return paid;
      },
    };
  } catch (error) {
    c.close();
    throw error;
  }
}
export type Lab = Awaited<ReturnType<typeof openLab>>;
