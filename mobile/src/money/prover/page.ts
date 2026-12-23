import { ENGINE_SOURCE } from './engine.generated';
import { SNARKJS_SOURCE } from './snarkjs.generated';

/**
 * The proving page: snarkjs plus a small runner, the same groth16 fullProve
 * gloam.trade runs in the browser, and the money engine, which makes the
 * post-quantum proofs with the same files and the prover's WebAssembly. On a phone it lives in a hidden WebView
 * (WKWebView / Android WebView have WebAssembly; Hermes does not); on the web
 * preview it runs in the page itself.
 *
 * The runner fetches a circuit's files once, checks each against its SHA-256
 * fingerprint, keeps them in memory, and proves. Inputs and the proof never
 * leave the device; only the public circuit files are downloaded.
 */
export const RUNNER = `
(function () {
  if (window.gloamProve) return;
  var files = new Map();
  function hex(buf) {
    return Array.from(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  // One file. A download that stops moving is given up: a proof waiting for it says so, and the next one starts it afresh.
  function get(url) {
    var ctl = new AbortController();
    var timer;
    var stalled = false;
    function moving() {
      clearTimeout(timer);
      timer = setTimeout(function () {
        stalled = true;
        ctl.abort();
      }, 20000);
    }
    moving();
    return fetch(url, { cache: 'force-cache', signal: ctl.signal }).then(function (res) {
      if (!res.ok) throw new Error('Could not load ' + url + ' (' + res.status + ')');
      if (!res.body || !res.body.getReader) return res.arrayBuffer();
      var reader = res.body.getReader();
      var parts = [];
      var size = 0;
      function next() {
        moving();
        return reader.read().then(function (r) {
          if (!r.done) {
            parts.push(r.value);
            size += r.value.length;
            return next();
          }
          var all = new Uint8Array(size);
          var at = 0;
          parts.forEach(function (part) {
            all.set(part, at);
            at += part.length;
          });
          return all.buffer;
        });
      }
      return next();
    }).then(function (buf) {
      clearTimeout(timer);
      return buf;
    }, function (e) {
      clearTimeout(timer);
      throw stalled ? new Error('Loading the prover stalled. Check your connection and try again.') : e;
    });
  }
  // Kept by address and fingerprint together: a request expecting another fingerprint is checked afresh.
  function load(f) {
    var key = f.url + '#' + f.sha256;
    if (files.has(key)) return files.get(key);
    var p = get(f.url).then(function (buf) {
      return crypto.subtle.digest('SHA-256', buf).then(function (d) {
        if (hex(d) !== f.sha256) throw new Error('Fingerprint mismatch for ' + f.url);
        return new Uint8Array(buf);
      });
    });
    files.set(key, p);
    p.catch(function () { files.delete(key); });
    return p;
  }
  // The money engine proves post-quantum from the same checked files (scripts/engine/entry.mjs pqProverFor).
  window.gloamLoad = load;
  window.gloamWarm = function (list, transfer) {
    // Give the first payment priority over other downloads. The engine and
    // the ordinary loader share the same checked, retryable file promises.
    var start = transfer ? window.gloamEngine.prepareTransfer(transfer) : null;
    return Promise.all([start].concat(list.map(load))).then(function () { return { loaded: list.length }; });
  };
  window.gloamProve = function (req) {
    var t0 = performance.now();
    return Promise.all([load(req.wasm), load(req.zkey)]).then(function (got) {
      var t1 = performance.now();
      var wasm = { type: 'mem', data: got[0] };
      var zkey = { type: 'mem', data: got[1] };
      // Worker threads where the page has them; one thread where it has none, or when they fail to start.
      var one = { singleThread: true };
      var proving = typeof Worker === 'undefined'
        ? snarkjs.groth16.fullProve(req.input, wasm, zkey, undefined, undefined, one)
        : snarkjs.groth16.fullProve(req.input, wasm, zkey).catch(function () {
            return snarkjs.groth16.fullProve(req.input, wasm, zkey, undefined, undefined, one);
          });
      return proving.then(function (out) {
        return { proof: out.proof, publicSignals: out.publicSignals, loadMs: Math.round(t1 - t0), proveMs: Math.round(performance.now() - t1) };
      });
    });
  };
})();
`;

/**
 * The bridge back to the app: a request with an `op` goes to the money engine
 * (scripts/engine/entry.mjs), anything else is a raw proof for the runner.
 */
export const BRIDGE = `
// The engine's questions about one note of a vault go to the app (./vaultAsk), which keeps the vault's own sets.
(function () {
  var asked = new Map();
  var last = 0;
  window.gloamVault = function (q) {
    return new Promise(function (resolve, reject) {
      var n = ++last;
      asked.set(n, [resolve, reject]);
      window.ReactNativeWebView.postMessage(JSON.stringify({ vault: n, q: q }));
    });
  };
  window.gloamVaultAnswer = function (n, ok, value) {
    var w = asked.get(n);
    if (!w) return;
    asked.delete(n);
    if (ok) w[0](value);
    else w[1](new Error(value));
  };
})();
window.gloamRun = function (id, req) {
  var p;
  try {
    p = req && req.op === 'warm' ? window.gloamWarm(req.files, req.transfer) : req && req.op ? window.gloamEngine.handle(req) : window.gloamProve(req);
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

/** The page a WebView loads: snarkjs, the runner, the money engine, and the bridge back to the app. */
export const PROVER_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>${inline(SNARKJS_SOURCE)}</script>
<script>${RUNNER}</script>
<script>${inline(ENGINE_SOURCE)}</script>
<script>${BRIDGE}</script></body></html>`;
