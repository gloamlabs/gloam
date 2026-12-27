/**
 * A read-only look at a wallet that lives on gloam.trade: the amounts as they
 * were when the browser sent them here, or as the saved backup has them.
 * Nothing on it can be sent, and it never says more than it knows.
 */
import { useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';

import { useActivity } from '@/activity';
import { useAuth } from '@/auth/Auth';
import { Button } from '@/components/Button';
import { HoldingRow } from '@/components/HoldingRow';
import { Lead } from '@/components/Lead';
import { Waiting } from '@/components/Loaders';
import { Tray } from '@/components/Tray';
import { LINES } from '@/data/balanceLine';
import { NETWORKS } from '@/data/networks';
import { split } from '@/data/split';
import { fullDate } from '@/data/time';
import { tokenLogo } from '@/money/tokenLogo';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { SmallAmount, spokenAmount } from './Amount';
import { BalanceHero } from './BalanceHero';
import { HERO_H } from './BalanceLines';
import { T } from './T';
import { goTab } from './TabBar';

// Mounted per authenticated wallet. Cancel pending reads when leaving Home.
export function SavedHome({ onClose }: { onClose?: () => void }) {
  const { address, readBalance, createView } = useAuth();
  const { hidden, setHidden, prefs } = useSession();
  const { saved, save } = useActivity();
  const [busy, wait] = useState(false);
  const [error, report] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);

  const [syncing, setSyncing] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => { stop.current?.(); }, []);

  async function sync() {
    if (!createView || request.current || stop.current) return;
    setSyncing(true);
    report('');
    let closed = false;
    let view: Awaited<ReturnType<typeof createView>> | undefined;
    let listener: ReturnType<typeof Linking.addEventListener> | undefined;
    const finish = (message = '') => {
      if (closed) return;
      stop.current?.();
      setSyncing(false);
      report(message);
    };
    const timer = setTimeout(() => finish('Nothing came back from your browser. Start again from this phone.'), 180000);
    stop.current = () => {
      closed = true;
      clearTimeout(timer);
      listener?.remove();
      view?.close();
      stop.current = null;
    };
    try {
      if (prefs.faceId && !(await confirmWithBiometrics('Sync your private balance'))) return finish();
      if (closed) return;
      view = await createView();
      if (closed) return view.close();
      listener = Linking.addEventListener('url', ({ url }) => {
        try {
          const snapshot = view?.receive(url.replace('gloam://balance-sync/#', 'gloam://balance-sync#'));
          if (!snapshot || closed) return;
          save(snapshot);
          finish();
        } catch {
          finish('Couldn’t verify it. Check that both are the same wallet, and start again.');
        }
      });
      await Linking.openURL(view.url);
    } catch { finish('Couldn’t start. Check your sign-in and connection.'); }
  }

  async function load() {
    if (!readBalance || request.current || stop.current) return;
    const task = new AbortController();
    request.current = task;
    wait(true);
    report('');
    const timeout = setTimeout(() => {
      if (request.current !== task) return;
      task.abort();
      request.current = null;
      wait(false);
      report('The backup took too long to open. Try again.');
    }, 45000);
    try {
      if (prefs.faceId && !(await confirmWithBiometrics('View your private balance'))) return;
      if (task.signal.aborted) return;
      const result = await readBalance(task.signal);
      if (task.signal.aborted) return;
      if (!result) {
        save(undefined);
        report('No backup found. Sync from the browser that shows your balance.');
      } else if (result.owner === address) {
        save(result);
      }
    } catch {
      if (!task.signal.aborted) report('Couldn’t open your backup. Check your connection, or sign in again.');
    } finally {
      clearTimeout(timeout);
      if (request.current === task) {
        request.current = null;
        wait(false);
      }
    }
  }

  const lines = saved?.lines ?? [];
  const priced = lines.filter((l) => l.usd != null);
  // The lines are the split, as on Cash: the largest holding's share in ink.
  const shares = split(priced.map((l) => l.usd ?? 0), LINES, HERO_H - 100);
  const most = priced.reduce((m, l, i) => ((l.usd ?? 0) > (priced[m]?.usd ?? 0) ? i : m), 0);
  const lit = shares.parts[most];
  const canLoad = Boolean(readBalance) && !saved?.fromWeb;

  return (
    <Tray
      page
      title="Read only"
      stepKey="snapshot"
      onClose={onClose ?? (() => goTab('/settings'))}
      footer={
        <View style={{ gap: 12 }}>
          {error ? (
            <T size={14} tone="danger" announce>
              {error}
            </T>
          ) : null}
          {syncing ? (
            <>
              <Waiting inline label="Tap Send balance in your browser" />
              <Button label="Cancel" kind="quiet" onPress={() => { stop.current?.(); setSyncing(false); }} />
            </>
          ) : busy ? (
            <Waiting inline label="Opening your backup" />
          ) : (
            <View style={{ gap: 6 }}>
              {createView ? <Button label="Sync from gloam.trade" large onPress={() => void sync()} /> : null}
              {canLoad ? <Button label={saved ? 'Read the backup again' : 'Use my saved backup'} kind="quiet" onPress={() => void load()} /> : null}
            </View>
          )}
        </View>
      }>
      {saved ? (
        <View style={{ paddingTop: 18 }}>
          <BalanceHero
            title={saved.partial ? 'Private balance, in part' : 'Private balance'}
            value={lines.length && !priced.length ? null : priced.reduce((n, l) => n + (l.usd ?? 0), 0)}
            sealed={hidden}
            heights={shares.heights}
            lit={lit ? [lit.from, lit.to] : undefined}
            onSeal={setHidden}
            instead={
              <T size={28} weight="medium" tight>
                No prices for it now
              </T>
            }
          />
          <T size={13} tone="soft" style={{ marginTop: 14 }}>
            {`${saved.fromWeb ? 'As it was' : 'From your backup of'} ${fullDate(saved.savedAt)}. Payments since then are not in it.`}
          </T>
          <T size={13} weight="medium" style={{ marginTop: 26, marginBottom: 4 }}>
            {lines.length ? 'Where it sits' : 'Nothing in it'}
          </T>
          {lines.map((l) => (
            <HoldingRow
              key={`${l.network}/${l.symbol}`}
              logo={tokenLogo(l.symbol)}
              badge={NETWORKS.find((n) => n.name === l.network)?.logo}
              name={hidden ? l.symbol : `${l.quantity} ${l.symbol}`}
              sub={`On ${l.network}`}
              spoken={l.usd != null ? spokenAmount(l.usd, hidden) : 'No price'}
              right={
                l.usd != null ? (
                  <SmallAmount value={l.usd} sealed={hidden} strong />
                ) : (
                  <T size={13} tone="soft">
                    No price
                  </T>
                )
              }
            />
          ))}
          {saved.partial ? (
            <T size={13} tone="soft" style={{ marginTop: 14 }}>
              Some of it couldn’t be read or priced, and is left out.
            </T>
          ) : null}
        </View>
      ) : (
        <Lead title={'See your web\nbalance here'} sub="Your browser and this phone each sign a message. No money moves, and nothing can be sent from it." />
      )}
    </Tray>
  );
}
