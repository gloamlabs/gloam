import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { EndPage, FlatPage } from '@/components/EndPage';
import { OnItsWay } from '@/components/OnItsWay';
import { CoinOn } from '@/components/Picks';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { ofCoin } from '@/data/amounts';
import { networkNamed } from '@/data/networks';
import { AddFlow } from '@/flows/AddFlow';
import { SwapFlow } from '@/flows/SwapFlow';
import { farAt, farEndTitle, farSteps } from '@/money/farBuy';
import { useFarBuys } from '@/money/FarBuyProvider';
import { tokenLogo } from '@/money/tokenLogo';
import { useSession } from '@/session';

/** A buy paid for from another network, or a coin sold from one: on its way, or how it ended. From the slide, or from its row in Activity. */
export function FarBuyPage({ id, onClose }: { id: string; onClose: () => void }) {
  const far = useFarBuys();
  const { hidden } = useSession();
  const [next, setNext] = useState<'buy' | 'add' | null>(null);
  const over = far.ended[id];
  const r = far.list.find((x) => x.id === id) ?? over?.r;
  const end = over?.end ?? r?.end;
  // How it ended is said on this page, so its row has done its job once this closes.
  const { seen } = far;
  const told = end !== undefined;
  useEffect(() => {
    if (told) return () => seen(id);
  }, [told, seen, id]);

  if (!r) return <FlatPage title="It's done" sub="Your private balance has it." onClose={onClose} />;
  if (next === 'buy') return <SwapFlow trade={{ side: 'buy', coin: r.to.coin, name: r.to.name, on: [r.to.network] }} onClose={onClose} />;
  if (next === 'add') return <AddFlow onClose={onClose} />;

  if (end?.state === 'bought') {
    return (
      <EndPage
        landed
        big
        front={<CoinOn logo={tokenLogo(r.to.coin)} badge={networkNamed(r.to.network).logo} size={92} />}
        title={hidden ? '••••' : `${ofCoin(end.got, r.to.coinDecimals, r.to.coin)} ${r.to.coin}`}
        sub="Bought, and in your private balance"
        onClose={onClose}
      />
    );
  }
  if (end?.state === 'sold') {
    return (
      <EndPage
        landed
        big
        front={<CoinOn logo={tokenLogo(r.to.cash)} badge={networkNamed(r.to.network).logo} size={92} />}
        title={hidden ? '••••' : `${ofCoin(end.got, r.to.decimals, r.to.cash)} ${r.to.cash}`}
        sub="Sold, and in your private balance"
        onClose={onClose}
      />
    );
  }
  if (end) {
    // The money is somewhere it can be used from: the next thing to do with it is one tap.
    const act = end.state === 'cash' ? { label: `Buy ${r.to.coin} now`, go: () => setNext('buy') } : end.state === 'address' ? { label: r.back ? 'Make it private' : 'Look again', go: () => far.again(r.id) } : end.state === 'wallet' || end.state === 'back' ? { label: 'Make it private', go: () => setNext('add') } : null;
    return (
      <FlatPage
        title={farEndTitle(r, end.state)}
        sub={end.why}
        onClose={onClose}
        footer={
          act ? (
            <View style={{ gap: 6 }}>
              <Button label={act.label} large onPress={act.go} />
              <Button label="Later" kind="quiet" onPress={onClose} />
            </View>
          ) : undefined
        }
      />
    );
  }

  const stuck = far.stuck[r.id];
  return (
    <Tray page title={r.stage === 'returning' ? (r.sale ? 'Not sold' : 'Not bought') : `${r.sale ? 'Selling' : 'Buying'} ${r.to.name}`} stepKey="far-way" onClose={onClose} footer={<Button label="Keep it in the background" kind="secondary" large onPress={onClose} />}>
      <OnItsWay logo={networkNamed(r.from.network).logo} from={`${hidden ? '••••' : ofCoin(BigInt(r.from.amount), r.from.decimals, r.from.symbol)} ${r.from.symbol} from ${r.from.network}`} stages={farSteps(r)} at={farAt(r)} since={r.at} />
      <T size={13} tone="soft" announce={Boolean(stuck)} style={{ marginTop: 18 }}>
        {stuck ?? (r.stage === 'returning' ? `The bridge couldn’t take it. Your ${r.from.symbol} is going back to your private balance on ${r.from.network}.` : null) ?? 'You can close this page. Keep Gloam open until it’s done. If you leave, it carries on when you come back.'}
      </T>
    </Tray>
  );
}
