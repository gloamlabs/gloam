import { Platform } from 'react-native';

import type { OutDelivery, OutPrice } from './cashOutTo';
import { request } from './host';
import type { ChainsPing, ChainsRequest, Opened, SolanaBalances, SolanaCashedOut, SolanaClaimed, SolanaHistoryRow, SolanaLinkPaid, SolanaLinkRead, SolanaLinkStarted, SolanaPutBack, SolanaSent, SolanaTeamBuilt, SolanaTeamLooked, SolanaTeamSent, SolanaTxState, StarknetBalances, StarknetClaimed, StarknetHistoryTx, StarknetLinkMade, StarknetLinkRead, StarknetLinkStarted, StarknetOutFees, StarknetOutSent, StarknetPayee, StarknetReceived, StarknetRelay, StarknetSent, StarknetTeamBuilt, StarknetTeamLooked, StarknetTeamSent, StellarAccepted, StellarAsked, StellarBalances, StellarCashedOut, StellarClaimed, StellarHistoryRow, StellarLinkPaid, StellarLinkRead, StellarLinkStarted, StellarNetwork, StellarRelay, StellarRequestLinks, StellarSent } from './types';

export type { SolanaCashedOut, SolanaClaimed, SolanaHistoryRow, SolanaLinkPaid, SolanaLinkRead, SolanaLinkStarted, SolanaPutBack, SolanaSent, SolanaTeamBuilt, SolanaTeamLooked, SolanaTeamSent, SolanaTxState, StarknetClaimed, StarknetHistoryTx, StarknetLinkMade, StarknetLinkRead, StarknetLinkStarted, StarknetOutSent, StarknetPayee, StarknetReceived, StarknetRelay, StarknetSent, StarknetTeamBuilt, StarknetTeamLooked, StarknetTeamSent, StellarAccepted, StellarBalances, StellarCashedOut, StellarClaimed, StellarHistoryRow, StellarLinkPaid, StellarLinkRead, StellarLinkStarted, StellarNetwork, StellarRelay, StellarSent } from './types';

let standIn: ((req: ChainsRequest) => Promise<unknown>) | null = null;
/**
 * Development only (app/dev-flows): answer requests from a stand-in, so the
 * sheets can be looked at without an account. Does nothing in any other build:
 * there every answer is the engine's own.
 */
export function previewEngine(answer: ((req: ChainsRequest) => Promise<unknown>) | null) {
  if (__DEV__) standIn = answer;
}

function ask<T>(req: ChainsRequest): Promise<T> {
  if (__DEV__ && standIn) return standIn(req) as Promise<T>;
  if (Platform.OS === 'web') return Promise.reject(new Error('Private accounts on other chains are in the phone app.'));
  return request<T>(req);
}

const HEX32 = /^[0-9a-f]{64}$/;
function seedHex(seed: Uint8Array): string {
  if (seed.length !== 32) throw new Error('A private account key is 32 bytes.');
  const hex = Array.from(seed, (b) => b.toString(16).padStart(2, '0')).join('');
  if (!HEX32.test(hex)) throw new Error('A private account key is 32 bytes.');
  return hex;
}

/** The chains engine, in its own hidden WebView (ChainsHost). */
export const chains = {
  ping: () => ask<ChainsPing>({ op: 'ping' }),
  solana: {
    open: (id: string, seed: Uint8Array, snapshot?: string) => ask<Opened>({ op: 'solana.open', id, seed: seedHex(seed), ...(snapshot ? { snapshot } : {}) }),
    balances: (id: string) => ask<SolanaBalances>({ op: 'solana.balances', id }),
    history: (id: string) => ask<{ rows: SolanaHistoryRow[] }>({ op: 'solana.history', id }).then((r) => r.rows),
    /** What a claim link holds (read only; its one-time account stays open in the page until claimed). */
    readLink: (link: string) => ask<SolanaLinkRead>({ op: 'solana.readLink', link }),
    /** A locked link opened with its phrase: the unlocked link (wrong phrase: it throws). */
    unlockLink: (link: string, phrase: string) => ask<{ link: string }>({ op: 'solana.unlockLink', link, phrase }).then((r) => r.link),
    /** Claim an unlocked link into account `id`. */
    claimLink: (id: string, link: string) => ask<SolanaClaimed>({ op: 'solana.claimLink', id, link }),
    /** Make a claim link of `amount`. Nothing is sent: keep it first, then linkGo. */
    linkStart: (id: string, asset: string, amount: bigint) => ask<SolanaLinkStarted>({ op: 'solana.linkStart', id, asset, amount: amount.toString() }),
    /** Pay a link made here (only once the link is kept). */
    linkGo: (id: string, link: string) => ask<SolanaLinkPaid>({ op: 'solana.linkGo', id, link }),
    pay: (id: string, to: string, asset: string, amount: bigint) => ask<SolanaSent>({ op: 'solana.pay', id, to, asset, amount: amount.toString() }),
    cashOut: (id: string, to: string, asset: string, amount: bigint) => ask<SolanaCashedOut>({ op: 'solana.cashOut', id, to, asset, amount: amount.toString() }),
    /** How much of a listed token sits at an address, in the open (base units; dust and frozen money left out). */
    at: (address: string, asset: string) => ask<{ amount: string }>({ op: 'solana.at', address, asset }).then((r) => BigInt(r.amount)),
    /** What sits at account `id`'s own address, not private yet: each listed asset, base units (what one putBack of it moves). */
    waiting: (id: string) => ask<{ waiting: Record<string, string> }>({ op: 'solana.waiting', id }).then((r) => r.waiting),
    /** Make what sits at account `id`'s own address private. Gloam pays the fee. */
    putBack: (id: string, asset: string) => ask<SolanaPutBack>({ op: 'solana.putBack', id, asset }),
    status: (signature: string, blockhash: string) => ask<SolanaTxState>({ op: 'solana.status', signature, blockhash }),
    /** Which of these addresses have a private account to be paid at. */
    canPay: (id: string, owners: readonly string[]) => ask<{ ready: Record<string, boolean> }>({ op: 'solana.canPay', id, owners: [...owners] }).then((r) => r.ready),
    /** Up to 15 people in one private transfer, signed and not sent. Write down what it says, then teamSend. */
    teamBuild: (id: string, asset: string, people: readonly { to: string; amount: bigint; link?: string }[]) =>
      ask<SolanaTeamBuilt>({ op: 'solana.teamBuild', id, asset, people: people.map((x) => ({ to: x.to, amount: x.amount.toString(), ...(x.link ? { link: x.link } : {}) })) }),
    teamSend: (id: string, batch: string) => ask<SolanaTeamSent>({ op: 'solana.teamSend', id, batch }),
    teamDrop: (id: string, batch: string) => ask<{ dropped: true }>({ op: 'solana.teamDrop', id, batch }),
    teamLook: (id: string, b: { nullifiers: readonly string[]; blockhash: string; message: string; signature?: string }) =>
      ask<SolanaTeamLooked>({ op: 'solana.teamLook', id, nullifiers: [...b.nullifiers], blockhash: b.blockhash, message: b.message, ...(b.signature ? { signature: b.signature } : {}) }),
    close: (id: string) => ask<{ closed: true }>({ op: 'solana.close', id }),
  },
  starknet: {
    open: (id: string, seed: Uint8Array) => ask<Opened>({ op: 'starknet.open', id, seed: seedHex(seed) }),
    balances: (id: string) => ask<StarknetBalances>({ op: 'starknet.balances', id }),
    relay: (id: string) => ask<StarknetRelay>({ op: 'starknet.relay', id }),
    payee: (id: string, to: string, asset: string) => ask<StarknetPayee>({ op: 'starknet.payee', id, to, asset }),
    /** `fresh`: read it again even if the engine read it a moment ago (the balance moved). */
    /** What a claim link holds (read only). */
    readLink: (link: string) => ask<StarknetLinkRead>({ op: 'starknet.readLink', link }),
    /** A locked link opened with its phrase: the unlocked link (wrong phrase: it throws). */
    unlockLink: (link: string, phrase: string) => ask<{ link: string }>({ op: 'starknet.unlockLink', link, phrase }).then((r) => r.link),
    /** Claim an unlocked link into account `id`. */
    claimLink: (id: string, link: string) => ask<StarknetClaimed>({ op: 'starknet.claimLink', id, link }),
    /** Add `amount` of what sits at the account's own address to its private balance (Gloam's fee comes from it). */
    add: (id: string, asset: string, amount: bigint, maxFee?: bigint, approved = false) =>
      ask<StarknetSent>({ op: 'starknet.add', id, asset, amount: amount.toString(), ...(approved ? { approved } : {}), ...(maxFee !== undefined ? { maxFee: maxFee.toString() } : {}) }),
    /** Hand over money sent here from another network. It lands on the account's own address: add it next. Safe to ask twice. */
    receive: (id: string, p: { message: string; attestation: string; maxFee: bigint }) =>
      ask<StarknetReceived>({ op: 'starknet.receive', id, message: p.message, attestation: p.attestation, maxFee: p.maxFee.toString() }),
    /** Start a claim link of `amount`: the link, before anything is sent. Keep it, then linkGo (or linkStop). */
    linkStart: (id: string, amount: bigint, maxFee?: bigint) =>
      ask<StarknetLinkStarted>({ op: 'starknet.linkStart', id, amount: amount.toString(), ...(maxFee !== undefined ? { maxFee: maxFee.toString() } : {}) }),
    /** Open the started link's account and pay it (only once the link is kept). */
    linkGo: (id: string, pending: string) => ask<StarknetLinkMade>({ op: 'starknet.linkGo', id, pending }),
    /** Send nothing for a started link. */
    linkStop: (pending: string) => ask<{ stopped: true }>({ op: 'starknet.linkStop', pending }),
    history: (id: string, fresh = false) => ask<{ txs: StarknetHistoryTx[]; done: boolean }>({ op: 'starknet.history', id, ...(fresh ? { fresh } : {}) }).then((r) => r.txs),
    pay: (id: string, to: string, asset: string, amount: bigint, maxFee?: bigint) =>
      ask<StarknetSent>({ op: 'starknet.pay', id, to, asset, amount: amount.toString(), ...(maxFee !== undefined ? { maxFee: maxFee.toString() } : {}) }),
    cashOut: (id: string, to: string, asset: string, amount: bigint, maxFee?: bigint) =>
      ask<StarknetSent>({ op: 'starknet.cashOut', id, to, asset, amount: amount.toString(), ...(maxFee !== undefined ? { maxFee: maxFee.toString() } : {}) }),
    /** The other networks a cash out can go to now, with what each costs. */
    outFees: () =>
      ask<StarknetOutFees>({ op: 'starknet.outFees' }).then((r) => ({
        on: r.on,
        burnFee: BigInt(r.burnFee),
        prices: Object.fromEntries(Object.entries(r.prices).map(([k, v]) => [Number(k), { fastBps: v.fastBps, deliver: BigInt(v.deliver) }])) as Record<number, OutPrice>,
      })),
    /** Cash out to an address on another network. `maxSpent` and `arrives` are what the review said: past them nothing is sent. */
    cashOutTo: (id: string, p: { chainId: number; to: string; amount: bigint; maxFee?: bigint; maxSpent: bigint; arrives: bigint }) =>
      ask<StarknetOutSent>({
        op: 'starknet.cashOutTo',
        id,
        chainId: p.chainId,
        to: p.to,
        amount: p.amount.toString(),
        maxSpent: p.maxSpent.toString(),
        arrives: p.arrives.toString(),
        ...(p.maxFee !== undefined ? { maxFee: p.maxFee.toString() } : {}),
      }),
    /** One look at whether it arrived there (only while its sheet is open). */
    delivery: (tx: string) => ask<OutDelivery>({ op: 'starknet.delivery', tx }),
    /** How each of these addresses can be paid privately: not at all, for the first time, or as before. */
    canPay: (id: string, asset: string, owners: readonly string[]) => ask<{ reach: Record<string, StarknetPayee['state']> }>({ op: 'starknet.canPay', id, asset, owners: [...owners] }).then((r) => r.reach),
    /** As many of these people as one proof takes, proven and not sent. Write down what it says, then teamSend. */
    teamBuild: (id: string, asset: string, people: readonly { to: string; amount: bigint; link?: string; openedAt?: number }[], maxFee: bigint) =>
      ask<StarknetTeamBuilt>({ op: 'starknet.teamBuild', id, asset, people: people.map((x) => ({ ...x, amount: x.amount.toString() })), maxFee: maxFee.toString() }),
    teamSend: (id: string, batch: string) => ask<StarknetTeamSent>({ op: 'starknet.teamSend', id, batch }),
    teamDrop: (id: string, batch: string) => ask<{ dropped: true }>({ op: 'starknet.teamDrop', id, batch }),
    teamLook: (id: string, asset: string, b: { spends: readonly string[]; change: readonly string[]; provedAt: number; pays: readonly [string, string][]; signature?: string }) =>
      ask<StarknetTeamLooked>({ op: 'starknet.teamLook', id, asset, spends: [...b.spends], change: [...b.change], provedAt: b.provedAt, pays: [...b.pays], ...(b.signature ? { signature: b.signature } : {}) }),
    /** A claim link of `amount`, with nothing sent for it. Keep it, open its account, then pay it in a teamBuild. */
    teamLink: (id: string, asset: string, amount: bigint) => ask<{ url: string; address: string }>({ op: 'starknet.teamLink', id, asset, amount: amount.toString() }),
    /** Opens its one-time account and says since which block. Safe to ask twice. */
    teamLinkOpen: (id: string, link: string) => ask<{ block: number }>({ op: 'starknet.teamLinkOpen', id, link }).then((r) => r.block),
    close: (id: string) => ask<{ closed: true }>({ op: 'starknet.close', id }),
  },
  /** gloam.trade's own Stellar engine (scripts/chains/stellar.ts). Every account says which network it is on. */
  stellar: {
    open: (id: string, seed: Uint8Array, network: StellarNetwork) => ask<Opened & { network: StellarNetwork }>({ op: 'stellar.open', id, seed: seedHex(seed), network }),
    balances: (id: string) => ask<StellarBalances>({ op: 'stellar.balances', id }),
    relay: (id: string) => ask<StellarRelay>({ op: 'stellar.relay', id }),
    /** Why `to` can't be paid privately, or cashed out to, or null. Nothing is sent. */
    destination: (id: string, to: string, kind: 'pay' | 'cashout') => ask<{ problem: string | null }>({ op: 'stellar.destination', id, to, kind }).then((r) => r.problem),
    /** This account's private address as a link (and for a QR code), asking for `amount` or for any. */
    request: (id: string, amount?: bigint) => ask<StellarRequestLinks>({ op: 'stellar.request', id, ...(amount === undefined ? {} : { amount: amount.toString() }) }),
    readRequest: (id: string, text: string) => ask<StellarAsked>({ op: 'stellar.readRequest', id, text }),
    pay: (id: string, to: string, asset: string, amount: bigint) => ask<StellarSent>({ op: 'stellar.pay', id, to, asset, amount: amount.toString() }),
    /** Up to 25 people in one transaction: all of them are paid or none is. */
    payTeam: (id: string, people: readonly { to: string; amount: bigint }[]) =>
      ask<StellarSent>({ op: 'stellar.payTeam', id, people: people.map((p) => ({ to: p.to, amount: p.amount.toString() })) }),
    /** `feeBps`: the fee the review showed. If the vault asks more by then, nothing is sent. */
    cashOut: (id: string, to: string, asset: string, amount: bigint, feeBps: number) => ask<StellarCashedOut>({ op: 'stellar.cashOut', id, to, asset, amount: amount.toString(), feeBps }),
    /** Make a payment that waits this account's own: until then its sender can take it back. */
    accept: (id: string, payment: string) => ask<StellarAccepted>({ op: 'stellar.accept', id, payment }),
    history: (id: string) => ask<{ rows: StellarHistoryRow[] }>({ op: 'stellar.history', id }).then((r) => r.rows),
    /** What a claim link holds now. `id`: the open account it would go into, which already has most of the vault's history. */
    readLink: (link: string, id?: string) => ask<StellarLinkRead>({ op: 'stellar.readLink', link, ...(id ? { id } : {}) }),
    unlockLink: (link: string, phrase: string, id?: string) => ask<{ link: string }>({ op: 'stellar.unlockLink', link, phrase, ...(id ? { id } : {}) }).then((r) => r.link),
    claimLink: (id: string, link: string) => ask<StellarClaimed>({ op: 'stellar.claimLink', id, link }),
    /** Make a claim link. Nothing is sent: keep the link, then linkGo. */
    linkStart: (id: string, amount: bigint) => ask<StellarLinkStarted>({ op: 'stellar.linkStart', id, amount: amount.toString() }),
    linkGo: (id: string, link: string) => ask<StellarLinkPaid>({ op: 'stellar.linkGo', id, link }),
    close: (id: string) => ask<{ closed: true }>({ op: 'stellar.close', id }),
  },
};
