/**
 * @lightprotocol/hasher.rs (the Poseidon hasher Privacy Rings needs) with only
 * its SIMD WebAssembly build, inlined. Its default browser build carries both the
 * SIMD and the plain build as base64 (4 MB); every WebView the app runs in
 * (iOS 16.4+, Android System WebView 91+) has WebAssembly SIMD.
 */
import { WasmFactory as Slim, hasWasmSimd } from '../../node_modules/@lightprotocol/hasher.rs/dist/browser-slim/es/index_browser_slim.js';
import simd from '../../node_modules/@lightprotocol/hasher.rs/dist/hasher_wasm_simd_bg.wasm';

const options = (o) => ({ ...o, simd: true, wasm: { simd, sisd: undefined } });

function needSimd() {
  if (!hasWasmSimd()) throw new Error('This phone is too old for Gloam on Solana (no WebAssembly SIMD).');
}

export class WasmFactory {
  static loadModule(o) {
    needSimd();
    return Slim.loadModule(options(o));
  }
  static loadHasher(o) {
    needSimd();
    return Slim.loadHasher(options(o));
  }
  static resetModule() {
    Slim.resetModule();
  }
  static getInstance() {
    return Slim.getInstance();
  }
}
export { hasWasmSimd };
