/**
 * Moving a balance left in an old vault into the network's new vault, with
 * real money on: the web's "Move to the new vault" (components/app/MoveToNewVault),
 * in its words. Each note is proved on the phone (the old vault's unshield and
 * the new vault's post-quantum deposit), saved before it is sent, and sent by
 * the Gloam relay in one transaction (money/move). With MONEY_SEND_LIVE off each
 * is proved and stops there.
 */
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { formatUnits } from 'viem';

import { Button } from '@/components/Button';
import { DotMatrix, Orbit } from '@/components/Loaders';
import { Seal, SuccessMark } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { BIO_NAME } from '@/data/platform';
import { networkNamed } from '@/data/networks';
import { feePercent } from '@/money/spend';
import { tokenOf } from '@/money/balance';
import type { MoveGroup, MoveItem } from '@/money/move';
import { useMoney } from '@/money/MoneyProvider';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'reading' | 'review' | 'moving' | 'done';

/** An amount, two decimals at most, cut down. */
function amount(v: bigint, decimals: number): string {
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, decimals > 6 ? 4 : 2).replace(/0+$/, '');
  return cut ? `${Number(whole).toLocaleString('en-US')}.${cut}` : Number(whole).toLocaleString('en-US');
}

/** "Base", "Base and Tempo", "Base, Tempo and Ethereum". */
function names(list: string[]): string {
  return list.length < 3 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

const LABEL: Record<MoveItem['status'], string> = {
  waiting: 'Waiting',
  proving: 'Proving',
  sending: 'Sending',
  landing: 'Landing',
  done: 'Moved',
  checked: 'Proved',
  retired: 'Nothing to move',
  held: 'Waiting',
  failed: 'Not moved',
};

export function MoveFlow({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { movable, moveToNew } = useMoney();
  const { prefs } = useSession();
  const [step, setStep] = useState<Step>('reading');
  const [groups, setGroups] = useState<MoveGroup[] | null>(null);
  const [readError, setReadError] = useState(false);
  const [readTry, setReadTry] = useState(0);
  const [items, setItems] = useState<MoveItem[]>([]);
  const [denied, setDenied] = useState(0);
  const started = useRef(false);

  const canRead = Boolean(movable);
  useEffect(() => {
    if (!movable) return;
    let live = true;
    movable().then(
      (g) => {
        if (!live) return;
        setGroups(g);
        setStep('review');
      },
      () => live && setReadError(true),
    );
    return () => {
      live = false;
    };
  }, [canRead, readTry]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = groups?.reduce((n, g) => n + g.notes.length, 0) ?? 0;

  useEffect(() => {
    if (step !== 'moving' || !groups || !moveToNew || started.current) return;
    started.current = true;
    setItems([]);
    moveToNew(groups, (item, i) =>
      setItems((now) => {
        const next = [...now];
        next[i] = item;
        return next;
      }),
    ).then(
      (done) => {
        setItems(done);
        if (done.some((d) => d.status === 'done')) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setStep('done');
      },
      () => setStep('done'),
    );
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  if (step === 'reading' || !groups) {
    return (
      <Tray title="Move to the new vault" stepKey="reading" onClose={onClose}>
        {readError ? (
          <View style={{ marginTop: 16, gap: 16 }}>
            <T size={14} tone="danger" announce>
              {"Couldn't read the old vault. Check your connection and try again."}
            </T>
            <Button
              label="Try again"
              kind="secondary"
              onPress={() => {
                setReadError(false);
                setReadTry((n) => n + 1);
              }}
            />
          </View>
        ) : (
          <View style={{ alignItems: 'center', paddingVertical: 28 }}>
            <Orbit size={36} />
          </View>
        )}
      </Tray>
    );
  }

  if (step === 'review') {
    if (total === 0) {
      return (
        <Tray title="Move to the new vault" stepKey="empty" onClose={onClose}>
          <View style={{ marginTop: 16, padding: 16, borderRadius: 20, backgroundColor: p.surface, gap: 4 }}>
            <T size={16} weight="medium">
              Nothing left in the old vault
            </T>
            <T size={14} tone="soft">
              Your balance is in the new vault and ready to use.
            </T>
          </View>
        </Tray>
      );
    }
    const where = names(groups.map((g) => g.net.name));
    const fees = groups.filter((g) => (g.feeBps ?? 0) > 0);
    return (
      <Tray title="Move to the new vault" stepKey="review" onClose={onClose}>
        <T size={14} tone="soft" style={{ marginTop: 6 }}>
          {`Your ${where} balance is in the old vault. Move it once to keep using it. The new vault checks post-quantum proofs.`}
        </T>
        <ScrollView style={{ maxHeight: 300, marginTop: 14 }} showsVerticalScrollIndicator={false}>
          {groups.flatMap((g) =>
            g.totals.map((t, i) => {
              const token = tokenOf(g.net, t.asset)?.token;
              return (
                <View key={`${g.net.chainId}:${t.asset}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line }}>
                  <Image source={networkNamed(g.net.name).logo} style={{ width: 28, height: 28, borderRadius: 8 }} />
                  <View style={{ flex: 1 }}>
                    <T size={16}>{token?.symbol ?? 'A coin'}</T>
                    <T size={14} tone="soft">
                      {`On ${g.net.name}`}
                    </T>
                  </View>
                  {token ? (
                    <T size={14}>{`${amount(t.movesWei, token.decimals)} ${token.symbol}`}</T>
                  ) : null}
                </View>
              );
            }),
          )}
        </ScrollView>
        {fees.length ? (
          <T size={13} tone="soft" style={{ marginTop: 10 }}>
            {`The old vault keeps its ${feePercent(fees[0].feeBps!)} cash-out fee on the way out.`}
          </T>
        ) : null}
        <T size={13} tone="soft" style={{ marginTop: 6, marginBottom: 14 }}>
          {total === 1 ? 'One move, proved on this phone.' : `${total} moves, one after another, each proved on this phone.`}
        </T>
        {denied > 0 ? (
          <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center', marginBottom: 10 }}>
            {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
          </T>
        ) : null}
        <SlideToConfirm
          key={denied}
          label="Slide to move"
          onDone={async () => {
            if (prefs.faceId && !(await confirmWithBiometrics('Confirm moving to the new vault'))) {
              setDenied((d) => d + 1);
              return;
            }
            started.current = false;
            setStep('moving');
          }}
        />
      </Tray>
    );
  }

  const settled = items.filter((it) => it && !['waiting', 'proving', 'sending', 'landing'].includes(it.status)).length;
  const moved = items.filter((it) => it?.status === 'done').length;
  const checked = items.filter((it) => it?.status === 'checked').length;
  const left = items.filter((it) => it && (it.status === 'failed' || it.status === 'held'));

  if (step === 'moving') {
    return (
      <Tray title="Move to the new vault" stepKey="moving" onClose={onClose} locked>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <DotMatrix size={48} />
          <T size={18} weight="medium">
            {`Moving ${Math.min(settled + 1, total)} of ${total}`}
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            Keep the app open. Each one takes a few seconds to prove.
          </T>
        </View>
        <Rows items={items} groups={groups} />
      </Tray>
    );
  }

  // done
  const allMoved = moved > 0 && left.length === 0 && checked === 0;
  return (
    <Tray bare stepKey="done" onClose={onClose}>
      <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
        {allMoved ? <Seal done size={76} /> : <SuccessMark size={64} tone="plain" haptic={!MONEY_SEND_LIVE} />}
        <T size={20} weight="bold">
          {allMoved ? 'Moved to the new vault' : checked > 0 && !MONEY_SEND_LIVE ? 'Checked, not sent' : moved > 0 ? `${moved} of ${total} moved` : 'Not moved yet'}
        </T>
        <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
          {allMoved
            ? 'Your balance is in the new vault and ready to use.'
            : checked > 0 && !MONEY_SEND_LIVE
              ? 'Each move was proved on this phone. Sending is off in this build, so nothing moved.'
              : 'What is left stays in the old vault. Try again in a minute.'}
        </T>
      </View>
      <Rows items={items} groups={groups} />
      <View style={{ marginTop: 18, gap: 10 }}>
        {left.length > 0 && MONEY_SEND_LIVE ? (
          <Button
            label="Try again"
            kind="secondary"
            onPress={() => {
              setGroups(null);
              setItems([]);
              setStep('reading');
              setReadTry((n) => n + 1);
            }}
          />
        ) : null}
        <Button label="Done" onPress={onClose} />
      </View>
    </Tray>
  );
}

function Rows({ items, groups }: { items: MoveItem[]; groups: MoveGroup[] }) {
  const p = usePalette();
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  return (
    <ScrollView style={{ maxHeight: 220, marginTop: 16 }} showsVerticalScrollIndicator={false}>
      {shown.map((it, i) => {
        const net = groups.find((g) => g.net.chainId === it.chainId)?.net;
        const token = net ? tokenOf(net, it.asset)?.token : undefined;
        return (
          <View key={it.id} style={{ paddingVertical: 10, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line, gap: 2 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
              <T size={14}>{token ? `${amount(BigInt(it.amountWei), token.decimals)} ${token.symbol} on ${net!.name}` : (net?.name ?? 'A note')}</T>
              <T size={14} tone={it.status === 'failed' ? 'danger' : it.status === 'done' ? 'seal' : 'soft'}>
                {LABEL[it.status]}
              </T>
            </View>
            {it.reason && it.status !== 'done' ? (
              <T size={12} tone="soft">
                {it.reason}
              </T>
            ) : null}
          </View>
        );
      })}
    </ScrollView>
  );
}
