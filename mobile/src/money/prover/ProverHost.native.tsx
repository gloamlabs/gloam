import { HiddenPage } from '../HiddenPage';
import * as host from './host';
import { PROVER_HTML } from './page';

const html = () => PROVER_HTML;

/**
 * The hidden page that makes proofs. Mounted once at the root; it loads only when
 * the first proof is asked for. It is under gloam.trade's origin so it can fetch
 * the circuit files and use WebCrypto.
 */
export function ProverHost() {
  return <HiddenPage host={host} html={html} stopped="The prover stopped. Nothing was sent. Try again." />;
}
