import { useRef, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { WebView } from 'react-native-webview';

import { GLOAM_ORIGIN } from '../config';
import { answer, attach, detach, isWanted, subscribeWanted } from './host';
import { chainsHtml } from './page';

// The package types its props as WebViewProps & P with P = undefined, which is never; give P a real type.
const Web = WebView<object>;

/**
 * A hidden WebView for Solana and Starknet private accounts. Mounted once at the
 * root, it loads only when one is first opened. Its page is the app's own, under
 * gloam.trade's origin, so the SDKs reach Gloam's routes as gloam.trade does and
 * have WebAssembly and WebCrypto.
 */
export function ChainsHost() {
  const wanted = useSyncExternalStore(subscribeWanted, isWanted, isWanted);
  const ref = useRef<WebView<object>>(null);
  const [life, setLife] = useState(0);
  if (!wanted) return null;
  return (
    <View style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} pointerEvents="none">
      <Web
        key={life}
        ref={ref}
        source={{ html: chainsHtml(), baseUrl: `${GLOAM_ORIGIN}/` }}
        originWhitelist={['https://*']}
        javaScriptEnabled
        onMessage={(e) => {
          if (answer(e.nativeEvent.data) === 'ready') attach((js) => ref.current?.injectJavaScript(js));
        }}
        onContentProcessDidTerminate={() => {
          detach('Solana and Starknet stopped. Try again.');
          ref.current?.reload();
        }}
        onRenderProcessGone={() => {
          detach('Solana and Starknet stopped. Try again.');
          setLife((n) => n + 1);
        }}
        onShouldStartLoadWithRequest={(r) => r.url === 'about:blank' || r.url.startsWith(GLOAM_ORIGIN)}
      />
    </View>
  );
}
