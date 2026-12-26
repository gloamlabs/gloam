import { usePhone } from '@/components/PhoneLink';
import { PairedHome } from '@/components/PairedHome';
import { MONEY_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { useMoney } from '@/money/MoneyProvider';
import { useMemo, useState } from 'react';
import { ScrollView, SectionList, TextInput, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useActivity } from '@/activity';
import { useBarSpace } from '@/components/TabBar';
import { DayLines } from '@/components/DayLines';
import { EdgeFade } from '@/components/EdgeFade';
import { Icon } from '@/components/Icon';
import { Lead } from '@/components/Lead';
import { Lines } from '@/components/Lines';
import { SkeletonRows } from '@/components/Loaders';
import { MoveRow } from '@/components/MoveRow';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { WordTabs } from '@/components/WordTabs';
import { startOfDay } from '@/data/days';
import type { Move } from '@/data/mock';
import { dayLabel } from '@/data/time';
import { ReceiptTray } from '@/flows/ReceiptTray';
import { useSession } from '@/session';
import { font, MARGIN, usePalette } from '@/theme';

type Filter = 'all' | Move['kind'];

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'in', label: 'Received' },
  { value: 'out', label: 'Sent' },
  { value: 'add', label: 'Added' },
  { value: 'cashout', label: 'Cashed out' },
  { value: 'swap', label: 'Swapped' },
];

const FLAT = Array.from({ length: 36 }, () => 2);

/** Every payment, newest first, a section per day. Tap one for its receipt. */
export default function History({ start }: { /** Opens on this payment's receipt (dev-home). */ start?: string }) {
  const phone = usePhone();
  const barSpace = useBarSpace();
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { moves } = useActivity();
  const money = useMoney();
  const issue = PREVIEW_MONEY ? 'Read-only snapshot' : !MONEY_LIVE ? '' : money.error ? 'Activity may be out of date' : money.status === 'nobackup' ? 'Restore your balance on Home' : '';
  const { hidden, setHidden } = useSession();
  const [filter, setFilter] = useState<Filter>('all');
  // One day alone, picked on the lines.
  const [day, setDay] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [receipt, setReceipt] = useState<Move | null>(() => (start && moves.find((m) => m.id === start)) || null);

  // A chip for each kind the history has: one that would show nothing isn't offered.
  const chips = useMemo(() => FILTERS.filter((f) => f.value === 'all' || moves.some((m) => m.kind === f.value)), [moves]);
  // a chip that went away (its last payment moved on) falls back to All
  const current: Filter = chips.some((c) => c.value === filter) ? filter : 'all';
  const loading = MONEY_LIVE && !PREVIEW_MONEY && !money.error && money.status !== 'ready' && money.status !== 'nobackup' && moves.length === 0;

  const listed = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^@/, '');
    return moves
      .filter((m) => current === 'all' || m.kind === current)
      .filter((m) => !q || m.who.toLowerCase().includes(q) || (m.note ?? '').toLowerCase().includes(q))
      .sort((a, b) => b.at - a.at);
  }, [moves, current, query]);
  const sections = useMemo(() => {
    const out: { title: string; data: Move[] }[] = [];
    // A hidden wallet's lines are glass, so no day can be picked, and one picked before is let go of.
    for (const m of day === null || hidden ? listed : listed.filter((x) => startOfDay(x.at) === day)) {
      const title = dayLabel(m.at);
      const last = out[out.length - 1];
      if (last && last.title === title) last.data.push(m);
      else out.push({ title, data: [m] });
    }
    return out;
  }, [listed, day, hidden]);

  // Nothing to search or filter until there is a first payment.
  const tools = moves.length > 0;
  if (phone?.selected && !MONEY_LIVE) return <PairedHome history />;

  return (
    <View style={{ flex: 1, backgroundColor: p.bg, paddingTop: insets.top + 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: MARGIN, height: 56 }}>
        <T size={32} weight="medium" tight accessibilityRole="header">
          Activity
        </T>
        <View style={{ flexDirection: 'row', marginRight: -11 }}>
          {tools ? (
            <Press
              haptic="select"
              onPress={() => {
                setSearching(!searching);
                setQuery('');
                setDay(null);
              }}
              accessibilityLabel={searching ? 'Stop searching' : 'Search'}
              style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name={searching ? 'close' : 'search'} size={22} color={p.text} />
            </Press>
          ) : null}
          <Press haptic="select" onPress={() => setHidden(!hidden)} accessibilityLabel={hidden ? 'Show amounts' : 'Hide amounts'} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={hidden ? 'eyeOff' : 'eye'} size={22} color={p.text} />
          </Press>
        </View>
      </View>

      {phone?.linked && !MONEY_LIVE ? (
        <Press onPress={() => phone.choose(true)} style={{ paddingHorizontal: MARGIN, paddingVertical: 14 }}>
          <T size={15}>Showing phone activity · View web history</T>
        </Press>
      ) : MONEY_LIVE && moves.length > 0 && (issue || (money.backupKey === 'signature' && !money.joined) || (money.joined && !money.webWallet)) ? (
        <T size={14} tone="soft" style={{ paddingHorizontal: MARGIN, marginTop: 12 }}>
          {issue ||
            (money.backupKey === 'signature' && !money.joined
              ? 'Used Gloam on the web? Add this phone in Settings.'
              : 'Add this phone again in Settings to list your web activity.')}
        </T>
      ) : null}
      {tools && searching ? (
        <Animated.View entering={FadeIn.duration(200)} style={{ paddingHorizontal: MARGIN, marginTop: 8 }}>
          <View style={{ height: 48, borderRadius: 18, paddingHorizontal: 16, justifyContent: 'center', backgroundColor: p.surface }}>
            <TextInput
              maxFontSizeMultiplier={1.5}
              autoFocus
              value={query}
              onChangeText={setQuery}
              placeholder="Names or notes"
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Search names or notes"
              style={{ height: 48, fontFamily: font.regular, fontSize: 16, color: p.text }}
            />
          </View>
        </Animated.View>
      ) : null}

      <View style={{ flex: 1 }}>
      <SectionList
        sections={sections}
        keyExtractor={(m) => m.id}
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: MARGIN, paddingBottom: barSpace }}
        ListHeaderComponent={
          tools ? (
            <View style={{ paddingTop: 14 }}>
              {searching ? null : <DayLines moves={listed} sealed={hidden} day={hidden ? null : day} onDay={setDay} />}
              {chips.length > 2 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -MARGIN }} contentContainerStyle={{ paddingHorizontal: MARGIN }}>
                  <WordTabs
                    value={current}
                    options={chips}
                    onChange={(v) => {
                      setFilter(v);
                      setDay(null);
                    }}
                  />
                </ScrollView>
              ) : null}
            </View>
          ) : undefined
        }
        renderSectionHeader={({ section }) =>
          // One day alone is already named under the lines.
          day !== null && !hidden ? <View style={{ height: 10 }} /> : (
            <T size={13} weight="medium" tone="soft" style={{ marginTop: 16, marginBottom: 2 }}>
              {section.title}
            </T>
          )
        }
        renderItem={({ item }) => (
          <Animated.View entering={FadeIn.duration(220)}>
            <MoveRow move={item} sealed={hidden} clock onPress={() => setReceipt(item)} />
          </Animated.View>
        )}
        ListEmptyComponent={
          loading ? (
            <View style={{ paddingTop: 8 }}>
              <SkeletonRows count={6} />
            </View>
          ) : (
          <View style={{ paddingTop: tools ? 28 : 48 }}>
            <Lines heights={FLAT} lit={() => false} height={40} />
            <Lead title={issue || (moves.length === 0 ? 'No payments yet' : 'Nothing here')} sub={issue ? 'History needs an open wallet backup.' : moves.length === 0 ? 'Only you will see them here.' : 'Try another kind, or another word.'} />
          </View>
          )
        }
      />
      {tools ? <EdgeFade /> : null}
      </View>

      {receipt ? <ReceiptTray move={receipt} sealed={hidden} onClose={() => setReceipt(null)} /> : null}
    </View>
  );
}
