import { useState } from 'react';
import { View } from 'react-native';

import { Explorer } from '@/components/Explorer';
import { MoneyFlow } from '@/components/MoneyFlow';
import { StageList } from '@/components/OnItsWay';
import { T } from '@/components/T';
import { chainLogo } from '@/data/chainLogos';
import { usd } from '@/data/mock';
import { CROSSING_SURE_MS, crossingPage, crossingSteps, type Crossing } from '@/money/crossing';
import { tokenLogo } from '@/money/tokenLogo';
import { useCrossing } from '@/money/useCrossing';

const dollars = (n: number) => `${usd(n).whole}.${usd(n).cents}`;

/**
 * A cash out to another network, drawn: what left, the money crossing, and what
 * arrives. It says "arrived" only once the bridge has. `arrived`: known another
 * way (Starknet's, which Circle carries). An order from before the app kept
 * them says it was sent on, and no more.
 */
export function CrossingCard({ crossing, from, to, at, moveId, sealed, arrived, wait }: {
  crossing: Crossing;
  from: { symbol: string; network: string; usd: number };
  /** The address it lands on, shortened. */
  to: string;
  /** When it left, ms. */
  at: number;
  moveId?: string;
  sealed: boolean;
  arrived?: boolean;
  /** What to say while it is still crossing. */
  wait?: string;
}) {
  const seen = useCrossing(crossing, moveId);
  const [opened] = useState(() => Date.now());
  const { chain } = crossing;
  const end = arrived ? 'done' : seen.end;
  /** Whether anything will say it arrived: the bridge's order, or the page it was sent from. */
  const followed = Boolean(crossing.order) || arrived !== undefined;
  const late = !end && followed && opened - at > CROSSING_SURE_MS;
  const back = end === 'refunded' || end === 'failed';
  const moving = followed && !end && !late;
  const got = crossing.got && crossing.symbol && crossing.decimals !== undefined ? `${end === 'done' ? '' : 'About '}${dollars(Number(crossing.got) / 10 ** crossing.decimals)} ${crossing.symbol}` : null;
  const left = `${dollars(from.usd)} ${from.symbol}`;
  // From a private account on Solana a refund goes to that account's own address, in the open.
  const own = from.network === 'Solana' ? from.network : undefined;
  const steps = crossingSteps(chain, to, back ? end : null, own);
  const page = crossingPage(chain, seen.tx);
  const says = end === 'done' ? `arrived on ${chain}` : back ? `didn't cross to ${chain}` : followed ? `crossing to ${chain}` : `sent on to ${chain}`;
  return (
    <View>
      <MoneyFlow
        state={end === 'done' ? 'there' : back || late || !followed ? 'still' : 'crossing'}
        from={{ logo: tokenLogo(from.symbol), badge: chainLogo(from.network), amount: sealed ? '••••' : left, where: from.network }}
        to={{
          logo: crossing.symbol ? tokenLogo(crossing.symbol) : chainLogo(chain),
          badge: crossing.symbol ? chainLogo(chain) : undefined,
          amount: got ? (sealed ? '••••' : got) : chain,
          where: got ? chain : to,
        }}
        spoken={`${sealed ? 'Amount hidden' : left} from ${from.network}, ${says}${got && !sealed ? `, ${got}` : ''}`}
      />
      <View style={{ marginTop: 6 }}>
        {followed ? (
          <StageList stages={steps} at={end === 'done' || end === 'refunded' ? 3 : end === 'failed' ? 2 : 1} now={late ? 'Not confirmed' : 'Now'} />
        ) : (
          <StageList stages={[steps[0], `Sent on to ${chain}`]} at={2} />
        )}
      </View>
      {moving && wait ? (
        <T size={13} tone="soft" style={{ marginTop: 6 }}>
          {wait}
        </T>
      ) : null}
      {late ? (
        <T size={13} tone="soft" style={{ marginTop: 6 }}>
          {`The bridge hasn't said it arrived. Look at the address on ${chain}. If it couldn't cross, it comes back to your ${own ? `${own} address` : 'Gloam wallet'}.`}
        </T>
      ) : null}
      {own && end === 'refunded' ? (
        <T size={13} tone="soft" style={{ marginTop: 6 }}>
          It isn’t private there. Home shows it once it’s back, so you can add it to your balance again.
        </T>
      ) : null}
      {page && end === 'done' ? <Explorer url={page} /> : null}
    </View>
  );
}
