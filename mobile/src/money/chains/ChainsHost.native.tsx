import { HiddenPage } from '../HiddenPage';
import * as host from './host';
import { chainsHtml } from './page';

/**
 * The hidden page for Solana and Starknet private accounts. Mounted once at the
 * root; it loads only when one is first opened. It is under gloam.trade's origin,
 * so the SDKs reach Gloam's routes as gloam.trade does and have WebAssembly and
 * WebCrypto.
 */
export function ChainsHost() {
  return <HiddenPage host={host} html={chainsHtml} stopped="Solana and Starknet stopped." />;
}
