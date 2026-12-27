/**
 * On the receipt of a claim link this phone made from a Solana, Starknet or
 * Stellar account: the link again, whether anyone used it (read from the link's
 * one-time account now), and the way to take it back (./TakeBackPage).
 */
import { useEffect, useState } from 'react';

import { LinkCard } from '@/components/LinkCard';
import { chains as engine } from '@/money/chains';
import { useChains } from '@/money/chains/ChainsProvider';
import { claimLinkIn } from '@/money/chains/claimLinks';
import type { ChainKey } from '@/money/chains/keys';
import { linkUsed } from '@/money/chains/moves';

type State = 'reading' | 'waiting' | 'unpaid' | 'claimed' | 'taken' | 'unknown';
type Held = 'locked' | 'waiting' | 'used' | 'empty';

export const linkChain = (url: string): ChainKey => claimLinkIn(url)?.chain ?? 'starknet';

/** What the link's one-time account holds, read now. */
async function heldIn(chain: ChainKey, url: string, account: string): Promise<Held> {
  if (chain === 'stellar') {
    const r = await engine.stellar.readLink(url, account);
    if (r.locked) return 'locked';
    return BigInt(r.holds) > 0n ? 'waiting' : r.used ? 'used' : 'empty';
  }
  if (chain === 'solana') {
    const r = await engine.solana.readLink(url);
    if (r.locked) return 'locked';
    if (Object.values(r.unspent).some((v) => BigInt(v) > 0n)) return 'waiting';
    return r.notes > 0 ? 'used' : 'empty';
  }
  const r = await engine.starknet.readLink(url);
  if (r.locked) return 'locked';
  return BigInt(r.balance) > 0n ? 'waiting' : r.open ? 'used' : 'empty';
}

const STATE: Record<State, string> = {
  reading: 'Checking the link',
  waiting: 'Not used yet',
  unpaid: 'Nothing in it yet',
  claimed: 'Used',
  taken: 'You took it back',
  unknown: "Couldn't check it",
};
const NOTE: Partial<Record<State, string>> = {
  claimed: 'Nothing is left in it',
  unpaid: 'Its payment may still be on the way',
  unknown: 'Open this again in a moment',
};

export function ChainLinkPanel({ link, onTake }: { link: { url: string; account: string; paid: boolean; used?: 'claimed' | 'taken' }; onTake: () => void }) {
  const chains = useChains();
  const chain = linkChain(link.url);
  const [state, setState] = useState<State>(link.used ?? 'reading');

  // What the link's account holds now. Used is written down only once the payment into it was seen to land.
  useEffect(() => {
    if (link.used) return;
    let live = true;
    (chain === 'stellar' ? chains.act(link.account, () => heldIn(chain, link.url, link.account), false) : heldIn(chain, link.url, link.account)).then(
      (held) => {
        if (!live || held === 'locked') return;
        if (held === 'waiting') return setState('waiting');
        // A link's account that ever held money was paid; a Starknet one can be open before its payment lands.
        if (held === 'used' && (chain !== 'starknet' || link.paid)) {
          setState('claimed');
          void chains.edit(link.account, (l) => linkUsed(l, link.url, 'claimed')).catch(() => {});
          return;
        }
        setState('unpaid');
      },
      () => live && setState('unknown'),
    );
    return () => {
      live = false;
    };
    // once per receipt
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.url]);

  if (state === 'taken') return null;
  return <LinkCard state={STATE[state]} note={NOTE[state]} url={link.url} share={state === 'waiting' || state === 'unknown'} onTake={state === 'waiting' ? onTake : undefined} />;
}
