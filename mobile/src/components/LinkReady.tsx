import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Share, View } from 'react-native';

import { Button } from '@/components/Button';
import { DoneGlass } from '@/components/DoneGlass';
import { CoinOn, Pick, PickIcon, Picks } from '@/components/Picks';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { networkNamed } from '@/data/networks';
import { tokenLogo } from '@/money/tokenLogo';
import { usePalette } from '@/theme';

/** A coin and the network it is on, as a small picture and a line of words. */
export function CoinLine({ text, symbol, network }: { /** "60 USDC", or dots while amounts are hidden. */ text: string; symbol: string; network: string }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <CoinOn logo={tokenLogo(symbol)} badge={networkNamed(network).logo} size={24} on={p.bg} />
      <T size={15} weight="medium" style={{ flex: 1 }} numberOfLines={1} adjustsFontSizeToFit>
        {`${text} on ${network}`}
      </T>
    </View>
  );
}

/**
 * A claim link just made: the money behind the glass with its coin and network, the link to
 * copy with a tap, and Share. The link itself isn't spelled out, so a picture of this page
 * gives nobody the money.
 */
export function LinkReady({ amount, coins, symbol, network, link, hidden, note, landed, onClose }: { /** As it was typed: "$60". */ amount: string; /** In the coin: "60 USDC". */ coins: string; symbol: string; network: string; link: string; hidden?: boolean; /** Anything still to say about it. */ note?: string; /** Gives the success tap. */ landed?: boolean; onClose: () => void }) {
  const p = usePalette();
  const [copied, setCopied] = useState(false);
  return (
    <Tray page title="Claim link" stepKey="link-ready" onClose={onClose} footer={<Button label="Share" icon="share" large onPress={() => Share.share({ message: link }).catch(() => {})} />}>
      <DoneGlass landed={landed}>
        <View accessible accessibilityLabel={hidden ? `Hidden amount of ${symbol} on ${network}` : `${coins} on ${network}`} style={{ alignItems: 'center', gap: 18 }}>
          <CoinOn logo={tokenLogo(symbol)} badge={networkNamed(network).logo} size={76} on={p.bg} />
          <T size={52} weight="medium" tight tnum={false} adjustsFontSizeToFit numberOfLines={1}>
            {hidden ? '••••' : amount}
          </T>
        </View>
      </DoneGlass>
      <View style={{ marginTop: 22, gap: 6 }}>
        <T size={28} weight="medium" tight announce>
          Ready to send
        </T>
        <T size={15} tone="soft">
          {`${hidden ? symbol : coins} on ${network}, for whoever opens the link.`}
        </T>
      </View>
      <View style={{ marginTop: 18 }}>
        <Picks>
          <Pick
            first
            picture={<PickIcon name={copied ? 'check' : 'link'} />}
            title={copied ? 'Copied' : 'Copy the link'}
            sub="Treat it like cash"
            spoken={copied ? 'Link copied' : 'Copy the link'}
            hint="Whoever has it can take the money"
            right={<View />}
            onPress={async () => {
              await Clipboard.setStringAsync(link);
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              setCopied(true);
            }}
          />
        </Picks>
      </View>
      <T size={13} tone="soft" style={{ marginTop: 14 }}>
        {note ?? 'Until someone opens it, you can take it back from Activity.'}
      </T>
    </Tray>
  );
}
