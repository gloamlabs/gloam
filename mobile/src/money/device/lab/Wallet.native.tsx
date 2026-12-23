import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Image,
  Keyboard,
  TextInput,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { formatUnits } from 'viem';
import { useFonts } from 'expo-font';
import { ProverHost } from '../../prover/ProverHost';
import { paymentReview, savedReview, type Review } from './draft';
import { openLab, type Lab, type Summary } from './session.native';

const base = require('../../../../assets/chains/base.png');
const coin = require('../../../../assets/tokens/usdc.png');
const format = (units: string) => formatUnits(BigInt(units), 6);
const ink = '#121316',
  indigo = '#3B3766';
function Button({
  label,
  action,
  secondary = false,
  disabled = false,
}: {
  label: string;
  action: () => void;
  secondary?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={action}
      style={({ pressed }) => [s.button, secondary && s.alt, { opacity: pressed || disabled ? 0.5 : 1 }]}
    >
      <Text style={[s.action, secondary && { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

export default function TestWallet() {
  const [fonts, error] = useFonts({
    Aeonik: require('../../../../assets/fonts/Aeonik-Regular.ttf'),
    Medium: require('../../../../assets/fonts/Aeonik-Medium.ttf'),
  });
  if (!fonts && !error) return null;
  return (
    <SafeAreaProvider>
      <Home />
      <ProverHost />
    </SafeAreaProvider>
  );
}

function Home() {
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [order, setOrder] = useState<Review>();
  const [state, set] = useState<Summary>();
  const [stage, show] = useState<'locked' | 'home' | 'compose' | 'review'>('locked');
  const [busy, working] = useState('');
  const [message, notice] = useState('');
  const [stale, delay] = useState(false);
  const [expanded, expand] = useState(false);
  const [covered, cover] = useState(false);
  const epoch = useRef(0),
    lab = useRef<Lab | null>(null),
    block = useRef(false);
  const endSession = useCallback(() => {
    epoch.current++;
    lab.current?.close();
    lab.current = null;
    block.current = false;
  }, []);
  const lock = useCallback(() => {
    endSession();
    show('locked');
    working('');
    notice('');
    set(undefined);
    setRecipient('');
    setAmount('');
    setOrder(undefined);
    expand(false);
    delay(false);
  }, [endSession]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (phase) => {
      cover(phase !== 'active');
      if (phase === 'background') lock();
    });
    return () => {
      sub.remove();
      endSession();
    };
  }, [endSession, lock]);
  useEffect(() => {
    if (stage !== 'home' || busy || covered) return;
    const current = lab.current;
    let stopped = false,
      running = false;
    const sync = async () => {
      if (!current || running || block.current) return;
      running = true;
      try {
        const next = await current.refresh();
        if (!stopped && !block.current) {
          set(next);
          delay(false);
        }
      } catch {
        if (!stopped && !block.current) delay(true);
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => void sync(), 10000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [stage, busy, covered]);
  const pending = state?.pending[0];
  function prepare() {
    if (!state || !lab.current || block.current || stale) return;
    Keyboard.dismiss();
    notice('');
    try {
      const next = pending ? savedReview(pending) : paymentReview(recipient, amount, state.units);
      lab.current.prepare(next);
      setOrder(next);
      show('review');
    } catch (e) {
      notice(e instanceof Error ? e.message : 'Check your payment details.');
    }
  }
  function cancel() {
    lab.current?.discard();
    Keyboard.dismiss();
    notice('');
    expand(false);
    setOrder(undefined);
    show(stage === 'review' && !pending ? 'compose' : 'home');
  }
  async function unlock() {
    if (block.current) return;
    block.current = true;
    const mine = ++epoch.current;
    working('Opening test wallet…');
    notice('');
    try {
      const opened = await openLab(() => mine === epoch.current);
      if (mine !== epoch.current) {
        opened.close();
        return;
      }
      lab.current = opened;
      setRecipient('');
      set(opened.initial);
      show('home');
      delay(false);
    } catch (e) {
      if (mine === epoch.current)
        notice(
          e instanceof Error && /^(Set up Face ID|Unlock cancelled|Connect your phone)/.test(e.message)
            ? e.message
            : 'Couldn’t open the test wallet. Keep your Mac on the same Wi-Fi and allow Local Network access.',
        );
    } finally {
      if (mine === epoch.current) {
        block.current = false;
        working('');
      }
    }
  }
  async function pay() {
    const current = lab.current,
      mine = epoch.current;
    if (!current || !order || block.current || stage !== 'review') return;
    block.current = true;
    working(pending ? 'Checking saved payment…' : 'Preparing private payment…');
    notice('');
    let confirmed = false;
    try {
      const result = await current.pay(order);
      confirmed = result.landed === result.count;
      if (mine === epoch.current)
        notice(result.memosPending ? 'Payment confirmed. Delivery pending.' : 'Test payment confirmed.');
    } catch (e) {
      if (mine === epoch.current)
        notice(
          e instanceof Error && e.message === 'Payment cancelled'
            ? 'Payment cancelled.'
            : 'Check activity before trying again.',
        );
    } finally {
      try {
        const next = await current.refresh();
        if (mine === epoch.current) {
          set(next);
          delay(false);
        }
      } catch {
        if (mine === epoch.current) {
          delay(true);
          notice(confirmed ? 'Confirmed. Waiting for sync.' : 'Reconnect to check this payment.');
        }
      }
      if (mine === epoch.current) {
        working('');
        block.current = false;
        show('home');
        setOrder(undefined);
        if (confirmed) {
          setAmount('');
          setRecipient('');
        }
        expand(false);
      }
    }
  }
  const review = stage === 'review' && order;
  const to = order?.recipient;
  return (
    <SafeAreaView style={s.safe}>
      <ScrollView
        contentContainerStyle={s.page}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={s.row}>
          <View style={s.pill}>
            <Image source={base} style={s.mark} />
            <Text style={s.label}>Base Sepolia · Local test</Text>
          </View>
          {stage !== 'locked' && (
            <Pressable accessibilityRole="button" onPress={lock} hitSlop={10}>
              <Text style={s.label}>Lock</Text>
            </Pressable>
          )}
        </View>
        {stage === 'locked' ? (
          <View style={s.lock}>
            <Text style={s.big}>Gloam</Text>
            <Text style={s.copy}>
              Use Face ID to open the test wallet paired with your Mac. Only test USDC is available.
            </Text>
            <Button label="Unlock with Face ID" action={unlock} disabled={!!busy} />
          </View>
        ) : stage === 'compose' ? (
          <View style={{ gap: 12 }}>
            <Text style={s.title}>Send test USDC</Text>
            <Text style={s.small}>{format(state!.units)} USDC available</Text>
            <TextInput
              accessibilityLabel="Test USDC amount"
              value={amount}
              onChangeText={(text) => {
                setAmount(text);
                notice('');
              }}
              placeholder="0.00"
              placeholderTextColor="#73737D"
              keyboardType="decimal-pad"
              style={[s.field, { fontSize: 30 }]}
            />
            <Text style={s.label}>Recipient</Text>
            {recipient && recipient === state?.localRecipient ? (
              <View style={s.field}>
                <Text style={s.label}>Local test recipient</Text>
                <Text style={s.small}>
                  {recipient.slice(0, 18)}…{recipient.slice(-10)}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  style={{ paddingVertical: 12 }}
                  onPress={() => setRecipient('')}
                >
                  <Text style={s.label}>Change</Text>
                </Pressable>
              </View>
            ) : (
              <>
                <TextInput
                  accessibilityLabel="Full Gloam test address"
                  value={recipient}
                  onChangeText={(text) => {
                    setRecipient(text);
                    notice('');
                  }}
                  placeholder="Paste a gloamr2 address"
                  placeholderTextColor="#73737D"
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  multiline
                  style={[s.field, { height: 94, textAlignVertical: 'top' }]}
                />
                <Pressable
                  accessibilityRole="button"
                  style={{ paddingVertical: 12 }}
                  onPress={() => {
                    Keyboard.dismiss();
                    setRecipient(state?.localRecipient ?? '');
                    notice('');
                  }}
                >
                  <Text style={s.label}>Use local test recipient</Text>
                </Pressable>
              </>
            )}
            <Button label="Review payment" action={prepare} disabled={!amount || !recipient.trim()} />
            <Button label="Cancel" secondary action={cancel} />
          </View>
        ) : (
          <>
            <Text style={[s.copy, { marginTop: 48 }]}>{review ? 'Review payment' : 'Private balance'}</Text>
            <Text style={s.big} numberOfLines={1} adjustsFontSizeToFit>
              {format(review ? review.units : state!.units)} <Text style={s.unit}>USDC</Text>
            </Text>
            {review && to ? (
              <View>
                <Text style={s.label}>Test recipient</Text>
                <Text selectable style={s.copy}>
                  {expanded ? to : to.slice(0, 18) + '…' + to.slice(-10)}
                </Text>
                <Pressable hitSlop={8} onPress={() => expand(!expanded)}>
                  <Text style={s.label}>{expanded ? 'Collapse' : 'Show full address'}</Text>
                </Pressable>
                <Button
                  disabled={!!busy}
                  label={pending ? 'Resume with Face ID' : 'Confirm with Face ID'}
                  action={pay}
                />
                <Button
                  disabled={!!busy}
                  secondary
                  label={pending ? 'Cancel' : 'Edit payment'}
                  action={cancel}
                />
              </View>
            ) : (
              <View>
                <Text style={s.copy}>
                  {stale
                    ? 'Sync paused · Last known balance'
                    : pending
                      ? 'Saved payment · Review before continuing'
                      : 'Test funds only'}
                </Text>
                <Button
                  disabled={!!busy || stale || (!pending && BigInt(state!.units) === 0n)}
                  label={pending ? 'Review saved payment' : 'Send'}
                  action={() => {
                    if (pending) return prepare();
                    notice('');
                    setAmount('');
                    setRecipient('');
                    show('compose');
                  }}
                />
              </View>
            )}
          </>
        )}
        {!!busy && (
          <View style={s.pill}>
            <ActivityIndicator color={indigo} />
            <Text style={s.label}>{busy}</Text>
          </View>
        )}
        {!!message && (
          <Text accessibilityLiveRegion="polite" style={s.copy}>
            {message}
          </Text>
        )}
        {stage === 'home' && state && (
          <>
            <Text style={s.title}>Activity</Text>
            {state.events.map((event) => (
              <View key={event.id} style={s.item}>
                <View>
                  <Image style={s.icon} source={coin} />
                  <Image style={s.badge} source={base} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={s.label}>
                    {event.kind === 'send'
                      ? 'Private payment'
                      : event.kind === 'deposit'
                        ? 'Deposit'
                        : event.kind}
                  </Text>
                  <Text style={s.small}>
                    {event.status} ·{' '}
                    {new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </Text>
                </View>
                <Text style={s.label}>{format(event.units)} USDC</Text>
              </View>
            ))}
          </>
        )}
      </ScrollView>
      {covered && <View style={[StyleSheet.absoluteFill, { backgroundColor: '#F4F3EF' }]} />}
    </SafeAreaView>
  );
}
const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F4F3EF' },
  page: { padding: 22, flexGrow: 1, paddingBottom: 50 },
  lock: { flex: 1, justifyContent: 'center', paddingBottom: 72 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pill: {
    backgroundColor: '#fff',
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 8,
    padding: 12,
    borderRadius: 30,
    marginVertical: 12,
  },
  field: {
    backgroundColor: '#fff',
    padding: 16,
    borderRadius: 18,
    fontFamily: 'Aeonik',
    color: ink,
    fontSize: 16,
  },
  label: { fontFamily: 'Medium', color: ink, fontSize: 16 },
  small: { fontFamily: 'Aeonik', color: '#62626D', fontSize: 14, marginTop: 5 },
  mark: { height: 18, width: 18, borderRadius: 5 },
  copy: { fontFamily: 'Aeonik', fontSize: 17, lineHeight: 24, color: '#585864', marginVertical: 12 },
  big: { fontFamily: 'Medium', fontSize: 46, color: ink, letterSpacing: -1.8, marginBottom: 14 },
  unit: { fontSize: 26, color: '#656472' },
  title: { fontFamily: 'Medium', fontSize: 22, marginTop: 38, color: ink, marginBottom: 10 },
  button: {
    paddingVertical: 18,
    alignItems: 'center',
    backgroundColor: ink,
    borderRadius: 36,
    marginTop: 16,
  },
  alt: { backgroundColor: '#E6E5E1' },
  action: { fontFamily: 'Medium', color: '#fff', fontSize: 17 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 15,
    paddingVertical: 17,
    borderBottomColor: '#DDDCD9',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  icon: { height: 40, width: 40, borderRadius: 20 },
  badge: {
    position: 'absolute',
    right: -3,
    bottom: -3,
    width: 18,
    height: 18,
    borderWidth: 2,
    borderColor: '#F4F3EF',
    borderRadius: 6,
  },
});
