import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { GLOAM_ORIGIN } from './config';
import { pageLife, type PageLife } from './pageLife';

// The package types its props as WebViewProps & P with P = undefined, which is never; give P a real type.
const Web = WebView<object>;

/** The queue on the app's side of a hidden page (prover/host, chains/host). */
export type PageHost = {
  subscribeWanted: (fn: () => void) => () => void;
  isWanted: () => boolean;
  attach: (run: (js: string) => void) => void;
  detach: (reason: string) => void;
  answer: (raw: string) => 'ready' | void;
  ping: () => void;
  busy: () => boolean;
};

const PAGE_URL = `${GLOAM_ORIGIN}/`;

/**
 * A WebView nobody sees, running a page of the app's own under gloam.trade's
 * origin. It mounts the first time something is asked of it.
 *
 * When its page goes (iOS ends hidden pages while the app is in the background,
 * Android's renderer dies, or it stops answering: ./pageLife) a new WebView takes
 * its place. Never reload(): the page came from a string, and a reload doesn't
 * bring it back (on iOS 27 the page after one has no gloamRun), so it would never
 * say it is ready and everything asked of it would wait for good.
 */
export function HiddenPage({ host, html, stopped }: { host: PageHost; html: () => string; stopped: string }) {
  const wanted = useSyncExternalStore(host.subscribeWanted, host.isWanted, host.isWanted);
  const ref = useRef<WebView<object>>(null);
  const watch = useRef<PageLife | null>(null);
  const [life, setLife] = useState(0);
  const current = useRef(0);

  // Once per page: its end can be told by the system and noticed here too.
  const gone = useCallback(
    (which: number) => {
      if (which !== current.current) return;
      current.current = which + 1;
      host.detach(stopped);
      setLife(which + 1);
    },
    [host, stopped],
  );

  useEffect(() => {
    if (!wanted) return;
    const w = pageLife({ ping: host.ping, busy: host.busy, lost: () => gone(life) });
    watch.current = w;
    w.front(AppState.currentState !== 'background');
    const timer = setInterval(w.tick, 2_000);
    const sub = AppState.addEventListener('change', (s) => w.front(s !== 'background'));
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [wanted, life, host, gone]);

  if (!wanted) return null;
  return (
    <View style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} pointerEvents="none">
      <Web
        key={life}
        ref={ref}
        source={{ html: html(), baseUrl: PAGE_URL }}
        originWhitelist={['https://*']}
        javaScriptEnabled
        onMessage={(e) => {
          if (life !== current.current) return;
          if (host.answer(e.nativeEvent.data) === 'ready') {
            watch.current?.ready();
            host.attach((js) => ref.current?.injectJavaScript(js));
          } else watch.current?.heard();
        }}
        onContentProcessDidTerminate={() => gone(life)}
        onRenderProcessGone={() => gone(life)}
        // Never navigates anywhere: the page is ours and stays put.
        onShouldStartLoadWithRequest={(r) => r.url === 'about:blank' || r.url === PAGE_URL}
      />
    </View>
  );
}
