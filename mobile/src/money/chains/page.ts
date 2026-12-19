import { CHAINS_SOURCE } from './engine.generated';

/** The bridge back to the app: every request goes to the chains engine. */
const BRIDGE = `
window.gloamRun = function (id, req) {
  var p;
  try {
    p = window.gloamChains.handle(req);
  } catch (e) {
    p = Promise.reject(e);
  }
  p.then(function (result) {
    window.ReactNativeWebView.postMessage(JSON.stringify({ id: id, ok: true, result: result }));
  }, function (e) {
    window.ReactNativeWebView.postMessage(JSON.stringify({ id: id, ok: false, error: String((e && e.message) || e) }));
  });
};
window.ReactNativeWebView.postMessage(JSON.stringify({ ready: true }));
`;

const inline = (js: string) => js.replace(/<\/script/gi, '<\\/script');

let html: string | undefined;

/** The page the chains WebView loads: the engine and the bridge back to the app. Built on first use (4 MB). */
export function chainsHtml(): string {
  html ??= `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>${inline(CHAINS_SOURCE)}</script>
<script>${BRIDGE}</script></body></html>`;
  return html;
}
