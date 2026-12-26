/**
 * Home's chart (src/data/balanceLine.ts, src/money/balanceTrack.ts): the last line is
 * the real balance, the earlier ones come from what the vaults took in and gave out,
 * and what can't be told is a tick, never a guess.
 *
 * Run: npx tsx scripts/selftest-balance-line.mts
 */
import type { TrackPoint } from '../src/data/balanceLine';
import type { Move } from '../src/data/mock';
import type { BackupNote } from '../src/money/recovery';
import type { NoteBlocks } from '../src/money/vaultState';

const { balanceLine, lineHeights, LINES, NO_LINES } = await import('../src/data/balanceLine');
const { balanceTrack } = await import('../src/money/balanceTrack');
const { MONEY_NETWORKS } = await import('../src/money/config');

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}`, detail ?? '');
  }
}

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 26, 12);
let id = 0;
const m = (kind: Move['kind'], daysAgo: number, usd: number, more: Partial<Move> = {}): Move => ({ id: String(id++), kind, who: '@a', at: now - daysAgo * DAY, usd, coin: 'USDC', ...more });
const at = (daysAgo: number, usd: number): TrackPoint => ({ at: now - daysAgo * DAY, usd, network: 'Base' });
const last = <T,>(a: readonly T[]) => a[a.length - 1];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// The vaults: 1000 in 20 days ago, 300 out 10 days ago, 50 in 2 days ago. Balance 750.
{
  const track = [at(20, 1000), at(10, -300), at(2, 50)];
  const line = balanceLine({ balance: 750, track, span: 'month', now });
  check('36 lines', line.length === LINES);
  check('the last line is the balance', last(line) === 750);
  check('before the first note: nothing', line[0] === 0 && line[11] === 0, line);
  check('after the first note', line[13] === 1000, line[13]);
  check('after the cash out', line[25] === 700, line[25]);
  check('after the last note', line[34] === 750, line[34]);
  check('the order given does not matter', same(balanceLine({ balance: 750, track: [...track].reverse(), span: 'month', now }), line));
  check('a change dated after now is left out', same(balanceLine({ balance: 750, track: [...track, at(-1, 90)], span: 'month', now }), line));
}

// Not read yet: only today's line is known.
{
  const line = balanceLine({ balance: 750, track: null, span: 'month', now });
  check('an unread vault is ticks up to today', line.slice(0, -1).every((v) => v === null) && last(line) === 750, line);
}

// Accounts on their own chains, walked back from what they hold.
{
  const moves = [m('add', 20, 1000), m('cashout', 10, 300), m('in', 2, 50)];
  const line = balanceLine({ balance: 750, track: [], rest: { balance: 750, moves }, span: 'month', now });
  check('their payments give the same line', line[0] === 0 && line[13] === 1000 && line[25] === 700 && last(line) === 750, line);

  const both = balanceLine({ balance: 850, track: [at(15, 100)], rest: { balance: 750, moves }, span: 'month', now });
  check('both sides add up', both[13] === 1000 && both[25] === 800 && last(both) === 850, both);

  const short = balanceLine({ balance: 750, track: [], rest: { balance: 750, moves: moves.slice(1) }, span: 'month', now });
  check('payments that don’t add up are not drawn', short.slice(0, -1).every((v) => v === null) && last(short) === 750, short);

  const secret = balanceLine({ balance: 750, track: [], rest: { balance: 750, moves: [...moves, m('in', 5, 0, { hiddenAmount: true })] }, span: 'month', now });
  check('an amount this phone can’t read is not guessed', secret.slice(0, -1).every((v) => v === null), secret);

  const keeps = (name: string, x: Move) => check(name, same(balanceLine({ balance: 750, track: [], rest: { balance: 750, moves: [...moves, x] }, span: 'month', now }), line));
  keeps('a payment on its way', m('add', 1, 90, { state: 'arriving' }));
  keeps('a swap', m('swap', 5, 100, { gave: { symbol: 'USDG', amount: '100' } }));
  keeps('a payment its sender took back', m('in', 5, 100, { account: { fee: null, got: null, explorer: null, sees: '', back: true } }));
  keeps('a claim link taken back', m('out', 5, 100, { account: { fee: null, got: null, explorer: null, sees: '', link: { url: '', account: '', paid: true, used: 'taken' } } }));
}

// Spans.
{
  const track = [at(400, 100), at(100, 100)];
  check('a quiet month is flat', balanceLine({ balance: 200, track, span: 'month', now }).every((v) => v === 200));
  const year = balanceLine({ balance: 200, track, span: 'year', now });
  check('a year reaches back', year[0] === 100 && year[30] === 200, year);
  const all = balanceLine({ balance: 200, track, span: 'all', now });
  check('all starts at the first note', all[0] === 100 && last(all) === 200, all);
  check('all of a new wallet spans a week', balanceLine({ balance: 40, track: [at(1, 40)], span: 'all', now })[10] === 0);
}

// Heights.
{
  const h = lineHeights([null, 0, 50, 100]);
  check('unknown and empty are ticks', h[0] === 6 && h[1] === 6, h);
  check('the most ever held is the tallest', h[3] === 84 && h[2] === 45, h);
  check('an empty wallet is all ticks', lineHeights(balanceLine({ balance: 0, track: [], span: 'month', now })).every((v, i) => v === NO_LINES[i]));
}

// The track itself, from notes and the vault's own record.
{
  const net = MONEY_NETWORKS.find((n) => n.name === 'Base')!;
  const usdc = net.stables.find((t) => t.symbol === 'USDC')!;
  const note = (n: number, usd: number, more: Partial<BackupNote> = {}): BackupNote => ({
    id: `n${n}`,
    chainId: net.chainId,
    pool: net.pool,
    asset: usdc.address,
    amountWei: String(BigInt(usd) * 10n ** BigInt(usdc.decimals)),
    commitment: `0x${n.toString(16).padStart(64, '0')}`,
    nullifier: `0x${(n + 1000).toString(16).padStart(64, '0')}`,
    secret: '0x1',
    createdAt: 0,
    ...more,
  });
  const record: Record<string, NoteBlocks['notes'][number]> = {
    [note(1, 0).commitment]: { taken: 100n, spent: 200n },
    [note(2, 0).commitment]: { taken: 200n, spent: null },
    [note(3, 0).commitment]: { taken: null, spent: null },
    [note(4, 0).commitment]: { taken: 300n, spent: null },
  };
  const askedOf: string[] = [];
  const reads = {
    blocks: (n: { name: string }, notes: readonly { commitment: string }[]) => {
      askedOf.push(...notes.map((x) => x.commitment));
      return { head: 400n, notes: notes.map((x) => record[x.commitment] ?? { taken: null, spent: null }) };
    },
    clock: async () => (b: bigint) => Number(b) * 1000,
  } as unknown as Parameters<typeof balanceTrack>[2];

  // 1 was spent and came back as 2 (change); 3 never landed; pay-4 went to someone else; 5 was never funded; 2 is listed twice.
  const notes = [note(1, 500, { status: 'recovered' }), note(2, 380), note(2, 380, { id: 'again' }), note(3, 70), note(4, 120, { id: 'pay-4' }), note(5, 10, { unfunded: true })];
  const track = await balanceTrack(notes, {}, reads, [net]);
  check('every change, oldest first', same(track.map((t) => [t.at, t.usd]), [[100_000, 500], [200_000, -500], [200_000, 380]]) || same(track.map((t) => [t.at, t.usd]), [[100_000, 500], [200_000, 380], [200_000, -500]]), track);
  check('it ends on what is held', track.reduce((s, t) => s + t.usd, 0) === 380);
  check('a payment to someone else is not ours', !askedOf.includes(note(4, 0).commitment));
  check('named by network', track.every((t) => t.network === 'Base'));

  const throws = async (name: string, r: Partial<typeof reads>) => {
    let threw = false;
    await balanceTrack(notes, {}, { ...reads, ...r } as typeof reads, [net]).catch(() => (threw = true));
    check(name, threw);
  };
  await throws('a vault not read yet: no track at all', { blocks: () => null });
  await throws('a block with no time: no track at all', { clock: async () => () => null });
  check('nothing held, nothing read', same(await balanceTrack([], {}, { ...reads, blocks: () => null } as typeof reads, [net]), []));
}

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
