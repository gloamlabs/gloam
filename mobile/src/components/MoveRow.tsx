import { useEffect, useState } from 'react';
import { useMoney } from '@/money/MoneyProvider';
import { usageLabel, type Usage } from '@/money/linkUsage';
import { Image, useWindowDimensions, View } from 'react-native';

import { SmallAmount, spokenAmount } from '@/components/Amount';
import { Icon, type IconName } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { chainLogo } from '@/data/chainLogos';
import type { Coin, Move } from '@/data/mock';
import { time, whenLabel } from '@/data/time';
import { Avatar } from '@/flows/SendFlow';
import { tokenLogo } from '@/money/tokenLogo';
import { usePalette } from '@/theme';

export const KIND: Record<Move['kind'], { icon: IconName; sign?: '+' | '−'; verb: string }> = {
  in: { icon: 'down', sign: '+', verb: 'Received' },
  out: { icon: 'up', sign: '−', verb: 'Sent' },
  add: { icon: 'plus', sign: '+', verb: 'Added' },
  cashout: { icon: 'bank', sign: '−', verb: 'Cashed out' },
  // a swap moves value between coins: no sign, the amount is what came in
  swap: { icon: 'exchange', verb: 'Swapped' },
};

const FAMILY: Record<string, Coin> = { USDC: 'USDC', 'USDC.e': 'USDC', USDT: 'USDT', USDT0: 'USDT', USDG: 'USDG' };

/** The logo to show for a move's coin: none for a token the app has no logo for (EURC, ETH, pathUSD). */
export function moveCoin(m: Move): Coin | undefined {
  return m.symbol ? FAMILY[m.symbol] : m.coin;
}

/** What a row is called: the person, the link, or what happened. Adds and cash outs name the other end underneath. */
export function moveTitle(m: Move) {
  if (m.claimed) return `Claimed @${m.claimed}`;
  if (m.who.startsWith('@') || m.who === 'Claim link') return m.who;
  if (m.kind === 'cashout') return 'Cash out';
  if (m.kind === 'add') return 'Added';
  return m.who.replace(/^From /, '');
}

/** What a screen reader says for a payment: what happened, how much (or hidden), when, and its note. */
export function spokenMove(m: Move, sealed: boolean, when: string): string {
  const who = m.who.replace(/^(From|To) /, '');
  const what = m.claimed
    ? `Claimed by @${m.claimed}`
    : m.account?.back
    ? 'A payment taken back by its sender'
    : m.who === 'Claim link'
      ? m.kind === 'in'
        ? 'Claimed a link'
        : 'Sent as a claim link'
      : m.kind === 'in'
        ? `Received from ${who}`
        : m.kind === 'out'
          ? `${m.state === 'arriving' && !m.parts ? 'Sending' : 'Sent'} to ${who}`
          : m.kind === 'add'
            ? `Added from ${who}`
            : m.kind === 'cashout'
              ? `Cashed out to ${who}`
              : 'Swapped';
  const hidden = sealed || m.hiddenAmount;
  const coin = m.symbol ?? m.coin;
  const amount = hidden ? 'amount hidden' : `${spokenAmount(m.usd)}${coin ? ` ${coin}` : ''}`;
  return [what, amount, when, m.note].filter(Boolean).join(', ');
}

/** Where money went from and to, as two network marks, the one it landed on in front. */
function Hop({ from, to }: { from?: number; to?: number }) {
  const p = usePalette();
  const mark = { width: 26, height: 26, borderRadius: 8 };
  return (
    <View style={{ width: 40, height: 40 }}>
      {from ? <Image source={from} style={mark} /> : null}
      {to ? <Image source={to} style={[mark, { position: 'absolute', right: -2, bottom: -2, width: 28, height: 28, borderRadius: 9, borderWidth: 2, borderColor: p.bg }]} /> : null}
    </View>
  );
}

/** One line per payment: who (or what), one thing about it, and the amount. The network and the time are on its receipt. */
export function MoveRow({ move, sealed, onPress, clock }: { move: Move; sealed: boolean; onPress?: () => void; /** Under a day header: show the time, not the day again. */ clock?: boolean }) {
  const p = usePalette();
  // At the accessibility text sizes the amount moves under the name, so neither gets cut short.
  const stack = useWindowDimensions().fontScale >= 1.3;
  const k = KIND[move.kind];
  const person = move.who.startsWith('@') && !move.claimed;
  const link = move.who === 'Claim link';
  const { sentLink, depositAddress } = useMoney();
  const [checked, setChecked] = useState<{ owner: string; id: string; state: Usage }>();
  const outgoing = link && move.kind === 'out';
  // A link from an account on its own chain keeps what this phone saw of it; the vaults' links are looked up.
  const own = outgoing ? move.account?.link : undefined;
  useEffect(() => {
    if (!outgoing || own || !sentLink || !depositAddress) return;
    let active = true;
    const set = (state: Usage) => {
      if (active) setChecked({ owner: depositAddress, id: move.id, state });
    };
    void sentLink(move.id).then(result => set(result?.state ?? 'unknown'), () => set('unknown'));
    return () => { active = false; };
  }, [move.id, outgoing, own, sentLink, depositAddress]);
  const state: Usage | undefined = own ? own.used : outgoing && sentLink && checked?.id === move.id && checked.owner === depositAddress ? checked.state : undefined;
  const unpaid = Boolean(own && !own.paid && !own.used);
  const usage = unpaid ? 'Not confirmed' : state ? usageLabel[state] : '';
  // A link taken back left and came back: no minus, the amount crossed out. One not seen paid has no minus either.
  // Nor a plus on a payment its sender took back before it was accepted.
  const back = state === 'taken' || Boolean(move.account?.back);
  const sign = back || unpaid ? undefined : k.sign;
  const when = move.state === 'arriving' ? (move.kind === 'out' && !move.parts ? (move.eta ?? 'Sending') : move.account?.accept || move.kind === 'add' || move.kind === 'swap' ? (move.eta ?? 'Arriving') : 'Arriving') : clock ? time(move.at) : whenLabel(move.at);
  // One thing under the name: what it still waits for, the other end, or its note. The time only when there is nothing else to say.
  const sub =
    usage ||
    (move.state === 'arriving'
      ? when
      : move.crossing
        ? `${move.network ?? ''} to ${move.crossing.chain}${move.crossing.end === 'refunded' ? ', came back' : ''}`
      : move.kind === 'cashout'
        ? move.who.replace(/^To /, '')
        : move.kind === 'add'
          ? move.who
          : move.kind === 'swap' && move.gave
            ? sealed
              ? 'Hidden'
              : `For ${move.gave.amount} ${move.gave.symbol}`
            : move.note || when);
  const coin = move.kind === 'add' || move.kind === 'swap' ? tokenLogo(move.symbol ?? move.coin) : undefined;
  const mark: IconName = link ? 'link' : move.claimed ? 'person' : move.kind === 'cashout' ? 'up' : k.icon;
  const amount = <SmallAmount value={move.usd} sealed={sealed || move.hiddenAmount} sign={sign} struck={back} strong />;
  return (
    <Press
      haptic="select"
      scaleTo={0.985}
      onPress={onPress}
      accessibilityLabel={spokenMove(move, sealed, usage ? usage + ' · ' + when : when) + (move.network ? `, on ${move.network}` : '')}
      accessibilityHint="Opens the receipt"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, paddingVertical: stack ? 10 : 0 }}>
      {person ? (
        <Avatar name={move.who.slice(1)} size={40} />
      ) : move.crossing ? (
        <Hop from={chainLogo(move.network ?? '')} to={chainLogo(move.crossing.chain)} />
      ) : coin ? (
        <Image source={coin} style={{ width: 40, height: 40, borderRadius: 20 }} />
      ) : (
        <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={mark} size={18} color={p.text} />
        </View>
      )}
      <View style={{ flex: 1 }}>
        <T size={15} weight="medium" numberOfLines={stack ? 2 : 1}>
          {moveTitle(move)}
        </T>
        <T size={13} tone="soft" numberOfLines={stack ? 3 : 1}>
          {sub}
        </T>
        {stack ? <View style={{ alignSelf: 'flex-start', marginTop: 4 }}>{amount}</View> : null}
      </View>
      {stack ? null : amount}
    </Press>
  );
}
