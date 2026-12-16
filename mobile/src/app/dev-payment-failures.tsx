import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { T } from '@/components/T';
import { checkPaymentFailures } from '@/dev/paymentFailures';
import { asyncStorage } from '@/money/vault/notes';

let running: Promise<string[]> | undefined;
export default function PaymentFailureTest() {
  const [result, setResult] = useState('Running isolated native storage checks…');
  useEffect(() => {
    if (!__DEV__) return;
    let live = true;
    running ??= checkPaymentFailures(asyncStorage());
    running.then(checks => {
      if (live) setResult(`PASS — ${checks.length} recovery checks\n\n${checks.join('\n\n')}`);
    }, error => {
      if (live) setResult(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    });
    return () => { live = false; };
  }, []);
  if (!__DEV__) return <Redirect href="/" />;
  return <ScrollView contentContainerStyle={{ flexGrow: 1, backgroundColor: '#F4F3EF', padding: 28, paddingTop: 80, gap: 20 }}>
    <T size={24} weight="medium">Payment failure checks</T>
    <T size={14}>Development fixtures. Public test key. Native storage. No wallet keys, RPC or transactions.</T>
    <T size={16} announce>{result}</T>
  </ScrollView>;
}
