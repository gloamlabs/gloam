import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, SectionList, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '@/session';
import { usePalette } from '@/theme';
import { GLOAM_ORIGIN } from '@/money/config';
import { Amount } from './Amount';
import { Glow } from './Glow';
import { Icon } from './Icon';
import { Press } from './Press';
import { T } from './T';
import { goTab, useBarSpace } from './TabBar';
import { usePhone } from './PhoneLink';
import { Button } from './Button';
import { Tray } from './Tray';
import { Segmented } from './Segmented';
import {
  filterLinks,
  linkFilters,
  linkStatus,
  linkExplanation,
  type LinkFilter,
  byDay,
  clockText,
  dayText,
  quantityText,
} from '@/lib/pairedDisplay';
import type { Entry, Line } from '@/lib/phoneProtocol';
import { PairedRow } from './PairedActivity';
import { WebBackupTray } from '@/flows/WebBackupTray';
import { useMoney } from '@/money/MoneyProvider';
import { CheckAddress } from './CheckAddress';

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
            <T>
              Paired with gloam.trade. You can view your web balance and activity here. Your phone wallet has a
              separate receive address and history.
            </T>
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
              Pair once to see the balance and activity from your web wallet. It updates while that browser has
              Gloam open and unlocked.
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
const routes = {
  wallet: '/app',
  receive: '/app/vault?tab=move&mode=receive',
  send: '/app/vault?tab=move',
  add: '/app/vault?tab=shield',
  cash: '/app/vault?tab=move&mode=cashout',
};

export function PairedHome({ history = false }: { history?: boolean }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const bottom = useBarSpace();
  const { width, fontScale } = useWindowDimensions();
  const { hidden, setHidden } = useSession();
  const phone = usePhone();
  const view = phone?.view;
  const money = useMoney();
  const canRestore =
    view && money.depositAddress?.toLowerCase() === view.owner && money.passkeyBackup && !!money.backUpWithPasskey;
  const showNative = () => {
    open(null);
    phone?.choose(false);
    goTab('/');
  };
  const [sheet, open] = useState<'wallet' | 'filter' | 'recover' | { owner: string; row: Line | Entry } | null>(
    null,
  );
  const selected = sheet && typeof sheet === 'object' && sheet.owner === view?.owner ? sheet.row : null;
  // A claim may settle while the receipt is open.
  const details = selected && 'id' in selected ? view?.history.find((row) => row.id === selected.id) : selected;
  const [linkFilter, setLinkFilter] = useState<LinkFilter>('all');
  const hasLinks = useMemo(() => view?.history.some((row) => !!linkStatus(row.kind)), [view]);
  const scope = hasLinks ? linkFilter : 'all';
  const inspect = (row: Line | Entry) => {
    if (view) open({ owner: view.owner, row });
  };
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<string | null>(null);
  const [today, setToday] = useState(() => new Date());
  const staleAt = view ? view.at + 10 * 60_000 : Infinity;
  useEffect(() => {
    const update = () => setToday(new Date());
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') update();
    });
    const next = new Date(today);
    next.setHours(24, 0, 0, 0);
    const wake = staleAt > today.getTime() ? Math.min(next.getTime(), staleAt) : next.getTime();
    const timer = setTimeout(update, Math.max(1, wake - Date.now()));
    return () => {
      subscription.remove();
      clearTimeout(timer);
    };
  }, [today, staleAt]);
  const networks = useMemo(() => [...new Set(view?.history.map((row) => row.network))], [view]);
  const network = filter && networks.includes(filter) ? filter : null;
  const sections = useMemo(() => {
    if (!history) return [{ title: '', data: view?.history.slice(0, 4) ?? [] }];
    return byDay(filterLinks(view?.history ?? [], scope), network, today);
  }, [view, history, network, today, scope]);
  const lines = view?.lines ?? [];
  const total = lines.every((line) => line.usd !== null)
    ? lines.reduce((n, line) => n + (line.usd ?? 0), 0)
    : null;
  const circle = {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: p.surface,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
  const bar = { flexDirection: 'row', alignItems: 'center', gap: 10 } as const;
  const compact = width / fontScale < 365;
  const gutter = compact ? 16 : 22;
  const stale = !!view && today.getTime() >= staleAt;
  // A fixed route opens the web form. Never pass a recipient, amount or grant.
  const web = (action: keyof typeof routes) => {
    setFailed(false);
    open(null);
    void Linking.openURL(GLOAM_ORIGIN + routes[action]).catch(() => setFailed(true));
  };
  return (
    <View style={{ flex: 1, backgroundColor: p.bg, paddingTop: insets.top + 10 }}>
      <Glow height={420} />
      <View style={{ ...bar, paddingHorizontal: gutter, paddingVertical: 8 }}>
        <View style={{ flex: 1, alignItems: 'flex-start' }}>
          {history ? (
            <T size={26} weight="medium">
              History
            </T>
          ) : (
            <Press
              onPress={() => open('wallet')}
              accessibilityLabel="Web wallet, view only. Wallet and sync details"
              style={{
                ...bar,
                backgroundColor: p.surface,
                paddingHorizontal: 14,
                minHeight: 44,
                borderRadius: 24,
                gap: 7,
              }}
            >
              <Icon name="globe" size={18} color={p.text} />
              <T weight="medium" size={15} style={{ flexShrink: 1 }}>
                Web wallet
              </T>
              <View style={{ transform: [{ rotate: '90deg' }] }}>
                <Icon name="chevron" size={16} color={p.textSoft} />
              </View>
            </Press>
          )}
        </View>
        {history && networks.length > 1 && (
          <Press
            style={{
              ...bar,
              backgroundColor: p.surface,
              borderRadius: 22,
              minHeight: 44,
              paddingHorizontal: 12,
              gap: 5,
              maxWidth: '46%',
            }}
            onPress={() => open('filter')}
            accessibilityLabel="Filter history by network"
          >
            <T size={14} weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>
              {network ?? (compact ? 'All' : 'All networks')}
            </T>
            <View style={{ transform: [{ rotate: '90deg' }] }}>
              <Icon name="chevron" size={15} color={p.textSoft} />
            </View>
          </Press>
        )}
        <Press
          style={circle}
          onPress={() => setHidden(!hidden)}
          accessibilityLabel={hidden ? 'Show amounts' : 'Hide amounts'}
        >
          <Icon name={hidden ? 'eyeOff' : 'eye'} color={p.text} />
        </Press>
        {!history && (
          <Press style={circle} onPress={() => goTab('/settings')} accessibilityLabel="Settings">
            <Icon name="gear" color={p.text} />
          </Press>
        )}
      </View>
      <SectionList<Entry>
        key={(network ?? 'all') + '/' + scope}
        style={{ flex: 1, marginBottom: bottom - 12 }}
        contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: 16 }}
        stickySectionHeadersEnabled={false}
        sections={sections}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={
          <View>
            {history && hasLinks && (
              <View style={{ marginTop: 12 }}>
                <Segmented<LinkFilter> options={[...linkFilters]} value={scope} onChange={setLinkFilter} />
              </View>
            )}
            {!!phone?.issue && (
              <T size={14} accessibilityRole="alert">
                {phone.issue}
              </T>
            )}
            {failed && (
              <T size={14} accessibilityRole="alert">
                Couldn’t open gloam.trade. Try again.
              </T>
            )}
            {stale && (
              <Press onPress={() => open('wallet')} style={{ paddingVertical: 10 }}>
                <T size={14} tone="soft">
                  Last update · {dayText(view.at, today)}, {clockText(view.at)}
                </T>
              </Press>
            )}
            {!history && (
              <>
                <View style={{ marginTop: 26, gap: 8 }}>
                  <View style={bar}>
                    <T tone="soft">Private balance</T>
                    <Press
                      onPress={() => open('wallet')}
                      hitSlop={8}
                      style={{
                        ...bar,
                        gap: 4,
                        backgroundColor: p.surface,
                        paddingHorizontal: 9,
                        paddingVertical: 4,
                        borderRadius: 14,
                      }}
                    >
                      <Icon name="lock" size={13} color={p.textSoft} />
                      <T size={12} tone="soft" weight="medium">
                        View only
                      </T>
                    </Press>
                  </View>
                  {!view ? (
                    <T>Loading balance…</T>
                  ) : total === null ? (
                    <T>Some prices unavailable</T>
                  ) : (
                    <Amount
                      value={total}
                      sealed={hidden}
                      size={Math.min(
                        52,
                        ((width - gutter * 2) / (Math.floor(total).toLocaleString().length + 4)) * 1.4,
                      )}
                    />
                  )}
                </View>
                <View
                  style={{
                    ...bar,
                    marginTop: 24,
                    marginBottom: 30,
                    ...(compact && { flexDirection: 'column', alignItems: 'stretch' }),
                  }}
                >
                  <Button kind="secondary" label="Receive on web" flex={!compact} onPress={() => web('receive')} />
                  <Button label="Send on web" flex={!compact} onPress={() => web('send')} />
                </View>
                {lines.length > 0 && (
                  <View style={{ marginBottom: 12 }}>
                    <T size={20} weight="medium">
                      Holdings
                    </T>
                    {lines.map((line, i) => (
                      <PairedRow
                        key={line.network + '/' + line.symbol + i}
                        item={line}
                        onPress={() => inspect(line)}
                        hidden={hidden}
                        today={today}
                      />
                    ))}
                  </View>
                )}
                <View style={{ ...bar, justifyContent: 'space-between' }}>
                  <T size={20} weight="medium">
                    Activity
                  </T>
                  {!!sections[0].data.length && (
                    <Press onPress={() => goTab('/history')} style={{ ...bar, gap: 4, minHeight: 44 }}>
                      <T size={14} tone="soft">
                        View all
                      </T>
                      <Icon name="chevron" size={16} color={p.textSoft} />
                    </Press>
                  )}
                </View>
              </>
            )}
          </View>
        }
        renderSectionHeader={({ section }) =>
          section.title ? (
            <View style={{ ...bar, marginTop: 22, marginBottom: 4 }}>
              <T size={14} tone="soft" weight="medium" accessibilityRole="header">
                {section.title}
              </T>
              <View style={{ height: 1, flex: 1, backgroundColor: p.line }} />
            </View>
          ) : null
        }
        ListFooterComponent={
          !sections[0]?.data.length ? (
            <T tone="soft" style={{ paddingVertical: 18 }}>
              {!view
                ? 'Loading activity…'
                : scope === 'used'
                  ? 'No confirmed uses'
                  : scope === 'links'
                    ? 'No saved links'
                    : 'No saved activity'}
            </T>
          ) : undefined
        }
        renderItem={({ item }) => (
          <PairedRow item={item} onPress={() => inspect(item)} hidden={hidden} recent={!history} today={today} />
        )}
      />
      {details && (
        <Tray
          title={'kind' in details ? details.kind : details.symbol}
          stepKey="paired-details"
          onClose={() => open(null)}
        >
          <View style={{ paddingVertical: 16, gap: 12 }}>
            <T tone="soft">{details.network}</T>
            <T size={24} weight="medium">
              {hidden ? '••••' : quantityText(details.quantity)} {details.symbol}
            </T>
            {'kind' in details && linkStatus(details.kind) && <T size={15}>{linkExplanation(details.kind)}</T>}
            {'at' in details && clockText(details.at) !== '' && (
              <T tone="soft">
                {'kind' in details && linkStatus(details.kind) ? 'Created ' : ''}
                {new Date(details.at).toLocaleString()}
              </T>
            )}
          </View>
        </Tray>
      )}
      {sheet === 'filter' && (
        <Tray title="Network" stepKey="paired-filter" onClose={() => open(null)}>
          {[null, ...networks].map((name) => (
            <Press
              key={name ?? 'all'}
              onPress={() => {
                setFilter(name);
                open(null);
              }}
              accessibilityState={{ selected: network === name }}
              style={{ ...bar, minHeight: 54, justifyContent: 'space-between' }}
            >
              <T>{name ?? 'All networks'}</T>
              {network === name && <Icon name="check" color={p.text} />}
            </Press>
          ))}
        </Tray>
      )}
      {sheet === 'recover' && canRestore && (
        <WebBackupTray key={view.owner} onClose={() => open('wallet')} onRestored={showNative} />
      )}
      {sheet === 'wallet' && (
        <Tray title="Web wallet" stepKey="paired-status" onClose={() => open(null)}>
          <View style={{ gap: 16, paddingTop: 12 }}>
            {view && (
              <T weight="medium">
                Updated {dayText(view.at, today)} · {clockText(view.at)}
              </T>
            )}
            <T size={15} tone="soft">
              View only. Keep Gloam open and unlocked in the paired browser for updates. Confirm payments there.
            </T>
            <T size={14} tone="soft">
              History includes saved EVM activity. Older entries may be missing. A payment can have both public and
              private entries.
            </T>
            <Button label="Open web wallet" onPress={() => web('wallet')} />
            <View style={bar}>
              <Button flex kind="secondary" label="Add funds" onPress={() => web('add')} />
              <Button flex kind="secondary" label="Cash out" onPress={() => web('cash')} />
            </View>
            {canRestore && (
              <Button label="Open with web passkey" kind="secondary" onPress={() => open('recover')} />
            )}
            {view && <CheckAddress owner={view.owner} onUsePhone={showNative} />}
          </View>
        </Tray>
      )}
    </View>
  );
}
