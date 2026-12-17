import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { T } from '@/components/T';
import { checkMemoHistoryRestart } from '@/dev/memoHistoryRestart';

let running: Promise<string> | undefined;
export default function MemoHistoryTest() {
  const [result, setResult] = useState('Checking isolated memo history…');
  useEffect(() => {
    if (!__DEV__) return;
    let live = true;
    running ??= checkMemoHistoryRestart();
    running.then(value => { if (live) setResult(value); }, error => { if (live) setResult(`FAIL: ${error instanceof Error ? error.message : String(error)}`); });
    return () => { live = false; };
  }, []);
  if (!__DEV__) return <Redirect href="/" />;
  return <ScrollView contentContainerStyle={{ flexGrow: 1, backgroundColor: '#F4F3EF', padding: 28, paddingTop: 80, gap: 20 }}>
    <T size={24} weight="medium">Message history recovery</T>
    <T size={14}>Development fixture. Two ranges per process. Simulated history only.</T>
    <T size={16} announce>{result}</T>
  </ScrollView>;
}
