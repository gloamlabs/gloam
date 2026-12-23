import { ENGINE_SOURCE } from './engine.generated';
import { RUNNER } from './page';
import { SNARKJS_SOURCE } from './snarkjs.generated';
import { askVault, type VaultQuestion } from './vaultAsk';
import type { EngineAnswer, EngineRequest, PqFileSet, ProveFile, ProveOutput, ProveRequest } from './types';

type PageWindow = Window & {
  gloamProve?: (req: ProveRequest) => Promise<ProveOutput>;
  gloamWarm?: (files: ProveFile[], transfer?: PqFileSet['transfer']) => Promise<{ loaded: number }>;
  gloamEngine?: { handle: (req: EngineRequest) => Promise<unknown> };
  gloamVault?: (q: VaultQuestion) => Promise<boolean>;
};

/** The web preview runs the proving page in the page itself: snarkjs, the runner and the engine go in once. */
function load(): PageWindow {
  const w = window as PageWindow;
  w.gloamVault = askVault;
  if (!w.gloamProve || !w.gloamEngine) {
    const el = document.createElement('script');
    el.textContent = `${SNARKJS_SOURCE}\n${RUNNER}\n${ENGINE_SOURCE}`;
    document.head.appendChild(el);
  }
  if (!w.gloamProve || !w.gloamEngine) throw new Error('The prover did not load');
  return w;
}

export async function run(req: ProveRequest): Promise<ProveOutput> {
  return load().gloamProve!(req);
}

export async function ask<R extends EngineRequest>(req: R): Promise<EngineAnswer[R['op']]> {
  if (req.op === 'warm') return (await load().gloamWarm!(req.files, req.transfer)) as EngineAnswer[R['op']];
  return (await load().gloamEngine!.handle(req)) as EngineAnswer[R['op']];
}
