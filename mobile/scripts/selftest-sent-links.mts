/**
 * Claim links shared through the backup (src/money/sentLinks.ts and
 * backupWrite.addLinksToBackup), with made-up links. No network.
 *
 *  - a link this phone sent becomes a whole record in the web's shape
 *  - the backup's links read back like the web reads them: broken records dropped
 *  - links the web sent show in history once, never twice beside the phone's own
 *  - saving adds by code, keeps every link and field already there, and a web
 *    save at the same moment loses nothing
 *  - a moved backup is never written
 *
 * Run: npx tsx scripts/selftest-sent-links.mts
 */
import { addLinksToBackup, MovedBackupError, sealBackup, type BackupServer } from '../src/money/backupWrite';
import { MONEY_NETWORKS } from '../src/money/config';
import { keysFromSecret, openBackup, type BackupPayload } from '../src/money/recovery';
import { codeOfUrl, linkFromNote, linkMoveId, linkMoves, parseLinks, type SentLinkRecord } from '../src/money/sentLinks';
import type { PhoneNote } from '../src/money/vault/seal';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

const base = MONEY_NETWORKS.find((n) => n.name === 'Base')!;
const usdc = base.stables.find((t) => t.symbol === 'USDC')!;
const hex = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const code = (i: number) => `gloam1.${'A'.repeat(20)}${i}`;

const phoneLink = (i: number, over: Partial<PhoneNote> = {}): PhoneNote => ({
  id: `pay-${1_700_000_000_000 + i}`,
  chainId: base.chainId,
  pool: base.pool,
  asset: usdc.address,
  amountWei: String(2_000_000 * (i + 1)),
  commitment: hex(0xc0 + i),
  secret: hex(0x5e + i),
  nullifier: hex(0xa0 + i),
  createdAt: 1_700_000_000_000 + i,
  status: 'open',
  source: 'local',
  sent: { kind: 'out', to: 'Claim link' },
  link: `https://gloam.trade/c#${code(i)}`,
  ...over,
});

// 1. A link this phone sent, as the web's record.
const r0 = linkFromNote(phoneLink(0, { note: 'Dinner\nTuesday' }), 'USDC')!;
ok(r0 && r0.code === code(0) && r0.kind === 'link' && !r0.locked, 'the code comes from the link, a plain claim link');
ok(r0.id === 'pay-1700000000000' && r0.chainId === base.chainId && r0.pool === base.pool && r0.asset === usdc.address, 'id, network, pool and coin carried');
ok(r0.amountWei === '2000000' && r0.symbol === 'USDC' && r0.nullifier === hex(0xa0), 'amount, symbol and nullifier carried');
ok(r0.note === 'Dinner Tuesday', 'the note is kept on one line');
ok(!('secret' in r0) && !('commitment' in r0), 'no note secret beside the code');
ok(linkFromNote(phoneLink(1, { link: `https://gloam.trade/c#gloam1e.${'B'.repeat(20)}` }), 'USDC')!.locked === true, 'a locked code is marked locked');
ok(linkFromNote(phoneLink(1, { link: undefined }), 'USDC') === null, 'a payment without a link is not a link');
ok(linkFromNote(phoneLink(1, { id: 'imp-x' }), 'USDC') === null, 'only links this phone sent');
ok(linkFromNote(phoneLink(1, { link: 'https://gloam.trade/c' }), 'USDC') === null, 'a link without a code is left out');
ok(linkFromNote(phoneLink(1, { link: 'https://gloam.trade/c#not-a-code' }), 'USDC') === null, 'a link with a broken code is left out');
ok(codeOfUrl(`https://gloam.trade/c#${code(3)}`) === code(3) && codeOfUrl('gloam1.x') === null, 'the code is what follows #');

// 2. Reading the backup's links like the web reads them.
const web: SentLinkRecord = { id: 'sl-abc-1', code: code(7), kind: 'link', chainId: base.chainId, pool: base.pool, asset: usdc.address, symbol: 'USDC', amountWei: '5000000', createdAt: 1_700_000_100_000, locked: false };
const read = parseLinks([web, r0, { ...web, id: '' }, { ...web, code: 'nope' }, { ...web, pool: '0x12' }, { ...web, amountWei: '1.5' }, { ...web, createdAt: 0 }, null, 'x', { ...web, id: 'sl-k', code: `gloam2t.${'C'.repeat(10)}`, kind: 'link', locked: true, createdAt: web.createdAt + 1 }]);
ok(read.length === 3, `only whole records are read: ${read.length}`);
ok(read[2].kind === 'address' && read[2].locked === false, 'kind and locked follow the code, never what was stored');
ok(parseLinks(undefined).length === 0 && parseLinks({}).length === 0, 'no links, nothing read');

// 3. History: the web's links once, never beside the phone's own copy.
const moves = linkMoves(read, new Set([r0.code]), {});
ok(moves.length === 2, `the phone's own link is not listed twice: ${moves.length}`);
ok(moves[0].id === linkMoveId(read[2]) && moves[0].who === 'Private payment', 'newest first; a Gloam address payment reads as a private payment');
const webMove = moves.find((m) => m.id === linkMoveId(web))!;
ok(webMove.kind === 'out' && webMove.who === 'Claim link' && webMove.usd === 5 && webMove.network === base.name, 'a web claim link reads as a sent claim link');
ok(linkMoves([web, { ...web, id: 'sl-dup' }], new Set(), {}).length === 1, 'the same code twice is listed once');
ok(linkMoves([{ ...web, chainId: 999_999 }], new Set(), {}).length === 0, 'a network the app lacks is left out');

// 4. Saving to the backup.
const keys = keysFromSecret(new Uint8Array(32).fill(9));
function server(start: BackupPayload | null) {
  let held = start ? { c: sealBackup(keys, start), n: 3, t: 1 } : null;
  let puts = 0;
  let before: (() => void) | null = null;
  const api: BackupServer & { puts: () => number; payload: () => BackupPayload & { links?: unknown[] }; raceOnce: (f: () => void) => void } = {
    get: async () => (held ? { ...held } : null),
    put: async (body) => {
      puts++;
      if (before) {
        const f = before;
        before = null;
        f();
      }
      if (held && body.n <= held.n) return { status: 409 };
      held = { c: body.c, n: body.n, t: 2 };
      return { status: 200, data: { n: held.n, t: held.t } };
    },
    puts: () => puts,
    payload: () => openBackup(keys, held!.c) as BackupPayload & { links?: unknown[] },
    raceOnce: (f) => {
      before = f;
    },
  };
  // A web save landing first: it writes its own copy with one more link.
  (api as unknown as { webSaves: (links: unknown[]) => void }).webSaves = (links) => {
    const p = openBackup(keys, held!.c) as BackupPayload & { links?: unknown[] };
    held = { c: sealBackup(keys, { ...p, links: [...links, ...(p.links ?? [])] } as BackupPayload), n: held!.n + 1, t: 3 };
  };
  return api;
}
const start = { v: 1 as const, savedAt: 1, notes: [], links: [web], payroll: [{ id: 'run-1' }], someFutureField: { kept: true } } as unknown as BackupPayload;

const s1 = server(start);
const a1 = await addLinksToBackup(keys, [r0, r0], s1, () => 77);
const p1 = s1.payload() as BackupPayload & { links: SentLinkRecord[]; payroll: unknown[]; someFutureField?: { kept: boolean } };
ok(a1.added === 1 && a1.n === 4 && s1.puts() === 1, `the phone's link added once as version 4: ${JSON.stringify(a1)}`);
ok(p1.links.length === 2 && p1.links[0].code === r0.code && p1.links[1].id === web.id, "new link first, the web's link kept");
ok(JSON.stringify(p1.payroll) === JSON.stringify([{ id: 'run-1' }]) && p1.someFutureField?.kept === true && p1.savedAt === 77, 'every other field kept');
ok(parseLinks(p1.links).length === 2, 'what the phone saved reads back whole');

const a2 = await addLinksToBackup(keys, [r0], s1);
ok(a2.added === 0 && s1.puts() === 1, 'a link already there: nothing saved');
const a3 = await addLinksToBackup(keys, [], s1);
ok(a3.added === 0 && a3.n === null && s1.puts() === 1, 'no links: no read, no save');

// The web saves between the phone's read and write: the phone reads again and both links stay.
const s2 = server(start);
const other = { ...web, id: 'sl-race', code: code(8) };
s2.raceOnce(() => (s2 as unknown as { webSaves: (l: unknown[]) => void }).webSaves([other]));
const a4 = await addLinksToBackup(keys, [r0], s2);
const p2 = s2.payload() as BackupPayload & { links: SentLinkRecord[] };
ok(a4.added === 1 && s2.puts() === 2, 'a refused save is read again and made on top');
ok(new Set(p2.links.map((l) => l.code)).size === 3 && p2.links.some((l) => l.code === other.code) && p2.links.some((l) => l.code === r0.code), "the web's new link and the phone's both survive");

// A moved backup (the phone joined the passkey one) is never written.
const s3 = server({ v: 1, savedAt: 1, notes: [], receive: { current: null, previous: [] }, moved: { v: 1, at: 5 } } as unknown as BackupPayload);
const moved = await addLinksToBackup(keys, [r0], s3).then(() => null, (e) => e);
ok(moved instanceof MovedBackupError && s3.puts() === 0, 'a moved backup is left alone');

console.log(`selftest-sent-links: ${checks} checks passed`);
