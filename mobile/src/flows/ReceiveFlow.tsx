import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { Share, View } from 'react-native';

import { Button } from '@/components/Button';
import { AmountPage } from '@/components/AmountPage';
import { Fact } from '@/components/Facts';
import { Skeleton, Waiting } from '@/components/Loaders';
import { QRCard, useQRSide } from '@/components/QRCard';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { sampleCode, usd } from '@/data/mock';
import { networkNamed } from '@/data/networks';
import { ChainReceiveFlow } from '@/flows/ChainReceiveFlow';
import { NetworkList } from '@/flows/NetworkTray';
import { OpenChainAccount } from '@/flows/OpenChainAccount';
import { CHAIN_NETWORK, chainNamed } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import { useSession } from '@/session';
import { MONEY_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { useMoney } from '@/money/MoneyProvider';
import { useReceiveAddress } from '@/money/addresses';
import { PreviewNotice } from '@/components/PreviewNotice';
import { Image } from 'expo-image';

type Step = 'show' | 'network' | 'request' | 'link';

/**
 * Get paid, on any network: the vault networks share one private address, and Solana, Starknet and
 * Stellar show the private account there (ChainReceiveFlow), or open one when there is none.
 */
export function ReceiveFlow({ start, onClose, onAdd, onClaim, onAddPhone }: { /** The network Home is on, when it is one with accounts of its own. */ start?: string; onClose: () => void; onAdd: () => void; onClaim?: () => void; onAddPhone?: () => void }) {
  const [step, setStep] = useState<Step>('show');
  const [typed, setTyped] = useState('0');
  const [copied, setCopied] = useState(false);
  const { startNetwork } = useSession();
  // Which network you'd like to be paid on; starts on the one Home is on, else your default.
  const [netName, setNetName] = useState(start ?? startNetwork);
  const chains = useChains();
  const chain = chainNamed(netName);
  const { status } = useMoney();
  const net = networkNamed(netName);
  const { tag, name } = useReceiveAddress();
  const address = tag ?? '';

  // What the QR and Share hand over: the private receive address, which any Gloam app reads.
  const payMe = [`Pay me privately on Gloam, on ${net.name}.`, ...(name ? [`@${name}`] : []), address].join('\n');
  const value = Number(typed) || 0;

  const copy = async (text: string) => {
    await Clipboard.setStringAsync(text);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  if (step === 'show' && chain && chains.open.includes(chain)) {
    // Funded first, so the account you use is the one shown.
    const funded = (x: { balances: Record<string, bigint> }) => Number(Object.values(x.balances).some((u) => u > 0n));
    const here = chains.accounts.filter((a) => a.chain === chain && a.address).sort((x, y) => funded(y) - funded(x));
    const toNetwork = () => setStep('network');
    if (here.length) return <ChainReceiveFlow key={chain} accounts={here} onNetwork={toNetwork} onClaim={onClaim} onClose={onClose} />;
    const failed = chains.failed.some((f) => f.chain === chain);
    if (failed || chains.unread.includes(chain) || !chains.settled || status === 'opening') {
      return (
        <Tray page title="Receive" stepKey="chain-wait" onClose={onClose} onBack={toNetwork} footer={failed ? <Button label="Try again" large onPress={chains.refresh} /> : undefined}>
          <View style={{ marginTop: 18 }}>
            {failed ? <PreviewNotice title={`${netName} didn't answer`} sub="Your account is safe. Its address shows here once it can be read." /> : <Waiting label={`Opening your ${netName} account`} />}
          </View>
        </Tray>
      );
    }
    return <OpenChainAccount key={chain} only={chain} onAddPhone={onAddPhone} onClose={onClose} onBack={toNetwork} onOpened={() => {}} />;
  }

  if (step === 'show' && (PREVIEW_MONEY || !tag)) {
    return (
      <Tray page title="Receive" stepKey="show" onClose={onClose}>
        {name ? (
          <T size={28} weight="medium" tight style={{ marginTop: 18 }}>
            @{name}
          </T>
        ) : null}
        {MONEY_LIVE ? (
          <PreviewNotice title="Your private address isn't here yet" sub="It shows once your private balance is open on this phone." />
        ) : (
          <PreviewNotice title="Receiving opens soon" sub="Your private address shows here once payments are switched on in the app." />
        )}
        <OtherWays onAdd={onAdd} onClaim={MONEY_LIVE ? onClaim : undefined} />
      </Tray>
    );
  }

  if (step === 'show') {
    // A post-quantum address is too long for a code a camera reads. The @name (only ever one that points
    // at this address) stands in: Gloam's scanner pays an @name.
    const long = address.startsWith('gloamr2.');
    const qrValue = long ? (name ? `@${name}` : null) : address;
    return (
      <Tray
        page
        title="Receive"
        stepKey="show"
        onClose={onClose}
        footer={
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button label={copied ? 'Copied' : 'Copy'} kind="secondary" large flex onPress={() => copy(address)} />
            <Button label="Share" large flex onPress={() => Share.share({ message: payMe }).catch(() => {})} />
          </View>
        }>
        {qrValue ? <QRCard value={qrValue} share={0.32} label={long ? `@${name} as a QR code` : 'Your private address as a QR code'} hint="Long press to copy the address" onLongPress={() => copy(address)} /> : null}
        <T size={28} weight="medium" tight style={{ marginTop: qrValue ? 22 : 18 }}>
          {name ? `@${name}` : 'Your private address'}
        </T>
        <T size={14} tone="soft" style={{ marginTop: 6 }}>
          {name ? 'Anyone on Gloam can pay you here, and nobody can look inside.' : `${address.slice(0, 10)}…${address.slice(-6)}. Anyone on Gloam can pay it, and nobody can look inside.`}
        </T>
        <View style={{ marginTop: 14 }}>
          <Fact
            first
            label="They pay you"
            value={
              <>
                <Image source={net.logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
                <T size={14} weight="medium">
                  {net.asset} on {net.name}
                </T>
              </>
            }
            onPress={() => setStep('network')}
          />
          <Fact label="Ask for an amount" value="Request" onPress={() => setStep('request')} />
          <Fact label="Your own money" value="From a wallet or exchange" onPress={onAdd} />
          {MONEY_LIVE && onClaim ? <Fact label="Someone sent a link" value="Claim it" onPress={onClaim} /> : null}
        </View>
      </Tray>
    );
  }

  if (step === 'network') {
    return (
      <Tray page title="Network" stepKey="network" onClose={onClose} onBack={() => setStep('show')}>
        <NetworkList
          value={net.name}
          also={chains.status === 'off' ? [] : chains.open.map((c) => ({ name: CHAIN_NETWORK[c], sub: chains.accounts.some((a) => a.chain === c) || chains.unread.includes(c) || !chains.settled || status === 'opening' ? undefined : 'No account yet' }))}
          onPick={(n) => {
            setNetName(n);
            setStep('show');
          }}
        />
      </Tray>
    );
  }

  if (step === 'request') {
    return (
      <AmountPage
        title="Request"
        stepKey="request"
        onClose={onClose}
        onBack={() => setStep('show')}
        typed={typed}
        onType={setTyped}
        line={`They pay in ${net.asset} on ${net.name}`}
        label="Make link"
        ready={value > 0}
        onNext={() => setStep('link')}
      />
    );
  }

  if (MONEY_LIVE) return <LiveRequestLink network={net.name} symbol={net.asset} amount={typed} value={value} onClose={onClose} onBack={() => setStep('request')} />;

  // The web app's short request link: gloam.trade/r#<letters and digits>, amount inside.
  const reqLink = `gloam.trade/r#${sampleCode(`req:${address}:${value}`, 28)}`;
  return <RequestPage link={`https://${reqLink}`} value={value} on={`In ${net.asset} on ${net.name}`} onClose={onClose} onBack={() => setStep('request')} />;
}

/** A real request link (gloam.trade/r#...) for this account's Gloam address, made by the money engine. */
function LiveRequestLink({ network, symbol, amount, value, onClose, onBack }: { network: string; symbol: string; amount: string; value: number; onClose: () => void; onBack: () => void }) {
  const { makeRequest } = useMoney();
  const [link, setLink] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!makeRequest) return;
    let live = true;
    makeRequest({ network, symbol, amount: value > 0 ? amount : undefined }).then(
      (l) => live && setLink(l),
      (e) => live && setProblem(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [makeRequest, network, symbol, amount, value]);
  return <RequestPage link={link} problem={problem} value={value} on={`In ${symbol} on ${network}`} onClose={onClose} onBack={onBack} />;
}

/** The request, to show someone standing next to you or send to someone who isn't. */
function RequestPage({ link, problem, value, on, onClose, onBack }: { /** Null while it is being made. */ link: string | null; problem?: string | null; value: number; on: string; onClose: () => void; onBack: () => void }) {
  const [copied, setCopied] = useState(false);
  const side = useQRSide(0.3);
  const amount = `$${usd(value).whole}.${usd(value).cents}`;
  // Past this a camera can't read the code; the link itself still works.
  const scannable = link !== null && link.length <= 1200;
  return (
    <Tray
      page
      title="Request"
      stepKey="link"
      onClose={onClose}
      onBack={onBack}
      footer={
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button
            label={copied ? 'Copied' : 'Copy'}
            kind="secondary"
            large
            flex
            off={!link}
            onPress={async () => {
              if (!link) return;
              await Clipboard.setStringAsync(link);
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              setCopied(true);
            }}
          />
          <Button label="Share" large flex off={!link} onPress={() => link && Share.share({ message: `Pay me ${amount} privately on Gloam: ${link}` }).catch(() => {})} />
        </View>
      }>
      {problem || (link && !scannable) ? null : (
        <QRCard value={link ?? undefined} label="QR code for this request" share={0.3}>
          {link ? undefined : <Skeleton width={side} height={side} radius={12} />}
        </QRCard>
      )}
      <T size={42} weight="medium" tight tnum={false} adjustsFontSizeToFit numberOfLines={1} style={{ marginTop: 22 }}>
        {amount}
      </T>
      <T size={14} tone="soft" style={{ marginTop: 4 }}>
        {problem ? "Couldn't make the request" : link ? on : 'Making the request'}
      </T>
      {problem ? (
        <T size={14} tone="danger" announce style={{ marginTop: 12 }}>
          {problem}
        </T>
      ) : null}
    </Tray>
  );
}

/** What else brings money in: your own from outside, and a link someone sent. */
function OtherWays({ onAdd, onClaim }: { onAdd: () => void; onClaim?: () => void }) {
  return (
    <View style={{ marginTop: 14 }}>
      <Fact first label="Your own money" value="From a wallet or exchange" onPress={onAdd} />
      {onClaim ? <Fact label="Someone sent a link" value="Claim it" onPress={onClaim} /> : null}
    </View>
  );
}
