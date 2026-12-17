import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { T } from '@/components/T';
import { checkKeychainRestart } from '@/dev/keychainRestart';

let running: Promise<string> | undefined;
export default function KeychainRestartTest() {
  const [result, setResult] = useState('Checking isolated native key storage…');
  useEffect(() => {
    if (!__DEV__) return;
    let live = true;
    running ??= checkKeychainRestart();
    running.then(value => { if (live) setResult(value); }, error => {
      if (live) setResult(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    });
    return () => { live = false; };
  }, []);
  if (!__DEV__) return <Redirect href="/" />;
  return <ScrollView contentContainerStyle={{ flexGrow: 1, backgroundColor: '#F4F3EF', padding: 28, paddingTop: 80, gap: 20 }}>
    <T size={24} weight="medium">Native key storage test</T>
    <T size={14}>Development fixture. Public test keys in separate services. No wallet keys.</T>
    <T size={16} announce>{result}</T>
  </ScrollView>;
}
