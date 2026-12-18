import { useEffect, useRef } from 'react';
import { FlatList, Linking, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '@/session';
import { usePalette } from '@/theme';
import { GLOAM_ORIGIN } from '@/money/config';
import { Amount, SmallAmount } from './Amount';
import { Glow } from './Glow';
import { Icon } from './Icon';
import { Press } from './Press';
import { T } from './T';
import { goTab } from './TabBar';
import { usePhone } from './PhoneLink';
import { Button } from './Button';
import { Tray } from './Tray';

export function PairTray({ onClose }: { onClose: () => void }) {
  const phone = usePhone();
  // Arriving back from the browser after approval should land in the
  // paired view. Opening this tray later must leave its controls accessible.
  const awaiting = useRef(false);
  useEffect(() => {
    if (phone?.pending) awaiting.current = true;
    if (awaiting.current && phone?.linked && phone.selected) {
      awaiting.current = false;
      onClose();
      goTab('/');
    }
  }, [phone?.pending, phone?.linked, phone?.selected, onClose]);
  if (!phone) return null;
  const close = () => {
    if (phone.busy) return;
    phone.cancel();
    onClose();
  };
  return (
    <Tray title="Web wallet" stepKey="phone" onClose={close}>
      <View style={{ gap: 14, paddingTop: 12 }}>
        {phone.linked ? (
          <>
            <T>Paired with gloam.trade. You can view your web balance and activity here. Your phone wallet has a separate receive address and history.</T>
            <Button
              label="Show web balance and history"
              onPress={() => {
                phone.choose(true);
                close();
                goTab('/');
              }}
            />
            <Button
              kind="quiet"
              label="Use separate phone wallet"
              onPress={() => {
                phone.choose(false);
                close();
                goTab('/');
              }}
            />
            <Button label="Disconnect web wallet" kind="secondary" busy={phone.busy} onPress={phone.stop} />
          </>
        ) : phone.pending ? (
          <>
            <T>
              Open gloam.trade with your existing wallet. Enter this code there, check the wallet, sign the pairing
              message and return here.
            </T>
            <T size={32} weight="medium">
              {phone.pending.code}
            </T>
            <T tone="soft" size={14}>
              Expires in five minutes. Never send this code to anyone.
            </T>
            <Button label="Open gloam.trade" onPress={phone.open} />
            <Button label="Cancel" kind="quiet" busy={phone.busy} onPress={close} />
          </>
        ) : (
          <>
            <T>
              Pair once to see the balance and activity from your web wallet. It updates while that browser has Gloam
              open and unlocked.
            </T>
            <T tone="soft" size={15}>
              Read only. Your phone wallet stays separate. You won’t need to import a backup.
            </T>
            <Button label="Pair this phone" busy={phone.busy} onPress={phone.begin} />
          </>
        )}
        {!!phone.issue && (
          <T size={14} accessibilityRole="alert">
            {phone.issue}
          </T>
        )}
      </View>
    </Tray>
  );
}

// Only a display model crosses this boundary. Never feed these rows to
// MoneyProvider, note selection, receive addresses or a signing flow.
export function PairedHome({ history = false }: { history?: boolean }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { hidden, setHidden } = useSession();
  const phone = usePhone();
  const view = phone?.view;
  const lines = view?.lines ?? [];
  const total = lines.every((l) => l.usd !== null) ? lines.reduce((n, l) => n + (l.usd ?? 0), 0) : null;
  const rows = view?.history ?? [];
  const circle = {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: p.surface,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
  const row = { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13 } as const;
  return (
    <View style={{ flex: 1, backgroundColor: p.bg, paddingTop: insets.top + 10 }}>
      <Glow height={520} />
      <View style={{ ...row, paddingHorizontal: 22 }}>
        <View style={{ flex: 1 }}>
          <T size={18} weight="medium">
            {history ? 'History' : 'Web wallet'}
          </T>
        </View>
        <Press
          style={circle}
          onPress={() => setHidden(!hidden)}
          accessibilityLabel={hidden ? 'Show amounts' : 'Hide amounts'}
        >
          <Icon name={hidden ? 'eyeOff' : 'eye'} color={p.text} />
        </Press>
        <Press style={circle} onPress={() => goTab('/settings')} accessibilityLabel="Settings">
          <Icon name="gear" color={p.text} />
        </Press>
      </View>
      <FlatList
        contentContainerStyle={{ paddingHorizontal: 22, paddingBottom: insets.bottom + 120 }}
        data={history ? rows : rows.slice(0, 4)}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={
          <View style={{ gap: 10, paddingTop: 20 }}>
            {!history && (
              <>
                <T tone="soft">Private balance</T>
                {!view ? (
                  <T>Loading balance…</T>
                ) : total === null ? (
                  <T>Some prices unavailable</T>
                ) : (
                  <Amount value={total} sealed={hidden} size={total >= 100000 ? 38 : 50} />
                )}
              </>
            )}
            <T tone="soft" size={14}>
              Read only{view ? ' · Web updated ' + new Date(view.at).toLocaleString() : ''}
            </T>
            {view && !lines.length && !rows.length && (
              <T size={14} tone="soft">The paired browser reported no holdings or activity. Open your existing web wallet in that browser and unlock it.</T>
            )}
            {!!phone?.issue && (
              <T size={14} accessibilityRole="alert">
                {phone.issue}
              </T>
            )}
            {!history && (
              <>
                {lines.map((line, i) => (
                  <View key={i} style={row}>
                    <View style={{ flex: 1 }}>
                      <T weight="medium">{hidden ? line.symbol : line.quantity + ' ' + line.symbol}</T>
                      <T tone="soft" size={14}>
                        {line.network}
                      </T>
                    </View>
                    {line.usd !== null && <SmallAmount value={line.usd} sealed={hidden} />}
                  </View>
                ))}
                <Button
                  label="Open web wallet"
                  onPress={() => void Linking.openURL(GLOAM_ORIGIN + '/app').catch(() => {})}
                />
                <View style={row}>
                  <View style={{ flex: 1 }}>
                    <T size={20} weight="medium">
                      Activity
                    </T>
                  </View>
                  <Press onPress={() => goTab('/history')} style={{ paddingVertical: 12 }}>
                    <T>View all</T>
                  </Press>
                </View>
              </>
            )}
            {history && (
              <T size={14} tone="soft">
                Saved EVM activity. Public transfers and private entries can show two sides of one payment. Older
                records may be missing.
              </T>
            )}
          </View>
        }
        ListEmptyComponent={<T tone="soft">{view ? 'No saved activity' : 'Loading activity…'}</T>}
        renderItem={({ item }) => (
          <View style={row}>
            <View style={{ flex: 1 }}>
              <T weight="medium">{item.kind}</T>
              <T size={13} tone="soft">
                {item.network}
                {item.at ? ' · ' + new Date(item.at).toLocaleString() : ''}
              </T>
            </View>
            <View style={{ maxWidth: '48%' }}>
              <T weight="medium">
                {hidden ? '••••' : item.quantity} {item.symbol}
              </T>
            </View>
          </View>
        )}
      />
    </View>
  );
}
