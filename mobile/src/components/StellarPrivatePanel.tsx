import AsyncStorage from '@react-native-async-storage/async-storage';
import { base64 } from '@scure/base';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { StellarInput } from './StellarForm';
import { Keyboard, Linking, View } from 'react-native';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { useStellarScan } from './useStellarScan';
import StellarProof from '@/components/StellarProof';
import { label, usePrivate, type PrivateProps } from '@/lib/stellarPrivate/usePrivate';
import { display } from '@/lib/stellarPrivate/flow';
import type { Job, RunProof } from '@/lib/stellarPrivate/prover';
import { WalletError } from '@/lib/stellarWallet';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Task = {
  job: Job;
  finish: (result: { proof: string; publicInputs: string[] } | null) => Promise<void>;
};

export function StellarPrivatePanel(props: PrivateProps) {
  const colors = usePalette();
  const { prefs } = useSession();
  const [task, setTask] = useState<Task | null>(null);
  const [copy, setCopy] = useState('Copy receive code');
  const [receiving, setReceiving] = useState(false);
  const prove = (signal: AbortSignal): RunProof => async job => new Promise((resolve, reject) => {
    const fail = () => {
      stop();
      reject(new WalletError('Local proof unavailable. Check the connection and retry.'));
    };
    const timer = setTimeout(fail, 240000);
    function stop() {
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      setTask(null);
    }
    if (signal.aborted) return fail();
    signal.addEventListener('abort', fail, { once: true });
    setTask({ job, finish: async result => {
      if (!result || signal.aborted) return fail();
      try {
        const proof = base64.decode(result.proof);
        stop();
        resolve({ proof, publicInputs: result.publicInputs });
      } catch { fail(); }
    } });
  });
  const { accelerate, engine } = useStellarScan();
  const p = usePrivate(props, {
    accelerate,
    prove,
    load: key => AsyncStorage.getItem(key),
    store: async (key, value) => {
      if (value === null) await AsyncStorage.removeItem(key);
      else await AsyncStorage.setItem(key, value);
    },
    authorize: async () => !prefs.faceId || await confirmWithBiometrics('Approve the Stellar testnet payment'),
  });
  const input = { color: colors.text, fontSize: 16, padding: 14, borderRadius: 16, backgroundColor: colors.surface };
  const review = p.review;
  return (
    <View style={{ paddingTop: 20, borderTopWidth: 1, borderColor: colors.line, gap: 14 }}>
      <T size={23} weight="medium">Private payments</T>
      {engine}
      {task ? <View pointerEvents="none" style={{ width: 1, height: 1, overflow: 'hidden', opacity: 0 }}>
        <StellarProof job={task.job} finish={task.finish} dom={{ style: { width: 1, height: 1 } }} />
      </View> : null}
      {!p.tag ? p.backup ? (
        <>
          <T tone="soft">Save this testnet backup in a password manager. It lets anyone spend your notes. You’ll need it after closing this screen.</T>
          <T selectable>{p.backup}</T>
          <Button label="I saved my backup" onPress={p.saved} />
          <Button label="Cancel" kind="quiet" onPress={p.reset} />
        </>
      ) : (
        <>
          <T tone="soft">Use the same Stellar testnet backup on desktop and phone. Gloam sign-in alone won’t restore your private funds.</T>
          <StellarInput style={input} placeholderTextColor={colors.textSoft} accessibilityLabel="Stellar testnet backup"
            placeholder="gst-key1.…" secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" value={p.entry} onChangeText={p.setEntry} />
          {p.entry ? <Button label="Unlock private notes" busy={!!p.busy} onPress={p.reload} />
            : <Button label="Create private backup" busy={!!p.busy} onPress={p.create} />}
        </>
      ) : review ? (
        <>
          <T size={22}>{label[review.kind]} {display(review.amount)} {review.symbol}</T>
          <T tone="soft">{review.kind === 'shield' ? 'From your public wallet into a private note.' :
            review.kind === 'cash' ? 'Return this whole note to your public wallet.' :
            review.kind === 'secure' ? 'Moves this payment into a note only your backup can spend. Until it lands, the sender can still take it back.' :
            'To this receive code. Change returns to your private balance.'}</T>
          {review.kind !== 'secure' ? <T size={14}>{review.kind === 'send' ? review.tag.slice(0, 20) + '…' + review.tag.slice(-20) : props.address}</T> : null}
          <T size={14} tone="soft">{p.fees} No vault fee.</T>
          <Button label={review.kind === 'secure' ? 'Secure payment' : 'Confirm ' + label[review.kind].toLowerCase()} busy={!!p.busy} onPress={p.confirm} />
          <Button label="Edit" kind="quiet" busy={!!p.busy} onPress={p.edit} />
        </>
      ) : !p.busy ? (
        <>
          {p.notes ? (
            <>
              <T size={26} weight="medium">{p.total} {p.symbol}</T>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                {(['XLM', 'USDC'] as const).map(s => (
                  <Button key={s} flex label={s} kind={s === p.symbol ? 'primary' : 'secondary'} onPress={() => p.choose(p.mode, s)} />
                ))}
              </View>
              {p.incoming.length > 0 ? (
                <View style={{ gap: 8, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: colors.line }}>
                  <T weight="medium">Received, not secured · {p.incomingTotal} {p.symbol}</T>
                  <T size={14} tone="soft">{p.legacy ? 'The sender can take these back until you cash them out.' :
                    'The sender can take these back until you secure them. Securing moves each one into a note only your backup can spend.'}</T>
                  {!p.legacy ? p.incoming.map(n => <Button key={String(n.commitment)} kind="secondary"
                    label={'Secure ' + display(n.amount) + ' ' + p.symbol + ' · #' + n.index} onPress={() => p.secure(n)} />) : null}
                </View>
              ) : null}
              {p.legacy ? <T tone="soft">Previous testnet vault. Cash out each note, then lock and create a new backup to use the new vault.</T> : <>
              <Button kind="secondary" label={receiving ? 'Hide receive code' : 'Receive privately'} onPress={() => setReceiving(!receiving)} />
              {receiving ? (
                <>
                  <T size={14} tone="soft">Share this code with the payer. Refresh after they send, then secure the payment.</T>
                  <T selectable style={input}>{p.tag}</T>
                  <Button kind="quiet" label={copy} onPress={async () => {
                    try { setCopy(await Clipboard.setStringAsync(p.tag!) ? 'Copied' : 'Copy failed'); }
                    catch { setCopy('Copy failed'); }
                  }} />
                </>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {(['shield', 'send', 'cash'] as const).map(m => (
                  <Button key={m} label={label[m]} kind={m === p.mode ? 'primary' : 'secondary'} onPress={() => p.choose(m, p.symbol)} />
                ))}
              </View>
              </>}
              {p.mode === 'cash' ? (
                <>
                  <T tone="soft">{p.available.length + p.incoming.length ? 'Choose one note to cash out.' : 'No spendable notes in this asset.'}</T>
                  {[...p.available, ...p.incoming].map(n => <Button key={String(n.commitment)}
                    label={'Cash out ' + display(n.amount) + ' ' + p.symbol + ' · #' + n.index + (p.incoming.includes(n) ? ' · not secured' : '')} onPress={() => p.prepare(n)} />)}
                </>
              ) : (
                <>
                  {p.mode === 'send' ? (
                    <>
                      <StellarInput style={[input, { height: 78 }]} placeholderTextColor={colors.textSoft} accessibilityLabel="Recipient code"
                        placeholder="Recipient’s gst1.… code" multiline autoCapitalize="none" autoCorrect={false} value={p.to} onChangeText={p.setTo} />
                      <T size={14} tone="soft">Available from up to two notes · {p.maximum} {p.symbol}</T>
                    </>
                  ) : null}
                  <StellarInput style={input} placeholderTextColor={colors.textSoft} accessibilityLabel="Amount" placeholder={'0.00 ' + p.symbol}
                    keyboardType="decimal-pad" value={p.amount} onChangeText={v => p.setAmount(v.replace(',', '.'))} />
                  <T size={14} tone="soft">{p.mode === 'send' ? 'Send up to 100' : 'Shield up to 10'} test {p.symbol} at a time.</T>
                  <Button label={'Review ' + label[p.mode].toLowerCase()} onPress={() => { Keyboard.dismiss(); p.prepare(); }} />
                </>
              )}
            </>
          ) : null}
          {p.historyCount > 0 ? (
            <>
              <Button kind="secondary" label={p.activity.length ? 'Hide history' : p.symbol + ' history · ' + p.historyCount}
                onPress={p.activity.length ? p.hide : p.more} />
              {p.activity.map((row, i) => (
                <View key={i} style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <View><T>{row.label}{row.inputs === 2 ? ' · 2 notes' : ''}{row.status === 'open' ? ' · not secured' : ''}{row.status === 'taken back' ? ' · taken back by the sender' : ''}</T><T tone="soft" size={13}>Ledger {row.ledger}</T></View>
                  <T>{display(row.amount)} {p.symbol}</T>
                </View>
              ))}
              {p.activity.length > 0 && p.activity.length < p.historyCount ? <Button kind="quiet" label="Show older" onPress={p.more} /> : null}
            </>
          ) : null}
          <Button kind="secondary" label="Refresh notes" onPress={p.reload} />
          <Button kind="quiet" label="Lock private notes" onPress={() => { p.reset(); setReceiving(false); setCopy('Copy receive code'); }} />
        </>
      ) : null}
      {p.busy ? <T announce tone="soft">{p.busy}</T> : null}
      {task ? <Button label="Cancel proof and lock" kind="quiet" onPress={() => {
        p.reset(); setReceiving(false); setCopy('Copy receive code');
      }} /> : null}
      {p.info ? <T announce>{p.info}</T> : null}
      {p.error ? <T announce tone="danger">{p.error}</T> : null}
      {p.hash ? <Button label="Check transaction" kind="quiet" onPress={() => void Linking.openURL('https://stellar.expert/explorer/testnet/tx/' + p.hash)} /> : null}
      <T size={14} tone="soft">Testnet only. Deposits, cash-outs and signing accounts are public. Private sends hide the amount and recipient. History is stored in the vault. A testnet reset can erase it.</T>
    </View>
  );
}
