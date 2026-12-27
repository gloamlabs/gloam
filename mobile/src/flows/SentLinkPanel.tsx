/**
 * On the receipt of a claim link sent from a Gloam vault (real money): the link
 * again, whether anyone used it, and the way to take it back (./TakeBackPage).
 */
import { useEffect, useState } from 'react';

import { LinkCard } from '@/components/LinkCard';
import { provesOnPhone } from '@/money/config';
import { useMoney } from '@/money/MoneyProvider';
import type { SentLink } from '@/money/spend';

const STATE: Record<SentLink['state'], string> = {
  open: 'Not used yet',
  claimed: 'Used',
  unknown: "Couldn't check it",
  taken: 'You took it back',
  pending: 'On its way',
};
const NOTE: Partial<Record<SentLink['state'], string>> = {
  claimed: 'Nothing is left in it',
  unknown: 'Open this again in a moment',
};

export function SentLinkPanel({ moveId, onState, onTake }: { moveId: string; onState: (state: SentLink['state']) => void; onTake: (link: SentLink) => void }) {
  const { sentLink } = useMoney();
  // Undefined while it is read; null when this phone has no such link.
  const [link, setLink] = useState<SentLink | null | undefined>(undefined);

  useEffect(() => {
    if (!sentLink) return;
    let live = true;
    sentLink(moveId).then(
      (l) => {
        if (!live) return;
        setLink(l);
        // The receipt's headline follows the link: taken back reads as such.
        if (l) onState(l.state);
      },
      () => live && setLink(null),
    );
    return () => {
      live = false;
    };
  }, [moveId, sentLink]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!sentLink) return null;
  if (link === undefined) return <LinkCard state="Checking the link" note="Whether anyone has used it" url="" share={false} />;
  // Taken back, the link is dead: the receipt above says so, and there is nothing left to copy or share.
  if (!link || link.state === 'taken') return null;
  return (
    <LinkCard
      state={STATE[link.state]}
      note={NOTE[link.state]}
      url={link.url}
      share={link.state === 'open' || link.state === 'pending'}
      onTake={link.state === 'open' && provesOnPhone(link.net) ? () => onTake(link) : undefined}
    />
  );
}
