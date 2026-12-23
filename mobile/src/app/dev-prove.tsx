import { Redirect } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { chains } from '@/money/chains';
import { backupCodeFor, secretFromBackupCode, seedFromRoot } from '@/money/chains/keys';
import { MONEY_NETWORKS, oldVaultNetwork } from '@/money/config';
import { engine } from '@/money/engine';
import { poolOf } from '@/money/spend';
import { prove } from '@/money/prover';
import { UNSHIELD_EXPECTED, UNSHIELD_FIXTURE } from '@/money/prover/fixture';
import { usePalette } from '@/theme';

type Run = { n: number; loadMs: number; proveMs: number; ok: boolean };

/**
 * Development and test builds only: makes a real Gloam cash-out proof on this device with
 * made-up inputs, and shows how long fetching the circuit files and proving took.
 */
export default function DevProve() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [runs, setRuns] = useState<Run[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [engineLine, setEngineLine] = useState<string | null>(null);
  const [swapLine, setSwapLine] = useState<string | null>(null);
  const [chainsLine, setChainsLine] = useState<string | null>(null);

  // Debug builds, or a test build made with EXPO_PUBLIC_DEV_TOOLS=1 (never a store build).
  if (!__DEV__ && process.env.EXPO_PUBLIC_DEV_TOOLS !== '1') return <Redirect href="/" />;

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await prove('unshield', UNSHIELD_FIXTURE);
      const ok = out.publicSignals.includes(UNSHIELD_EXPECTED.root) && out.publicSignals.includes(UNSHIELD_EXPECTED.nullifier);
      setRuns((r) => [...r, { n: r.length + 1, loadMs: out.loadMs, proveMs: out.proveMs, ok }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // The money engine on this device: a note for 1 USDC on Base, opened again, and its deposit proof.
  const checkEngine = async () => {
    setBusy(true);
    setError(null);
    try {
      const usdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
      const pong = await engine.ping();
      const note = await engine.makeNote(1_000_000n, usdc);
      const again = await engine.openNote(note.secret, 1_000_000n, usdc);
      const proof = await engine.proveShield(note, 1_000_000n, usdc, 'pq');
      const base = poolOf(MONEY_NETWORKS.find((n) => n.chainId === 8453)!);
      const t0 = Date.now();
      const { leaves } = await engine.readTree(base);
      const t1 = Date.now();
      await engine.readTree(base);
      const tree = `Base tree, ${leaves} notes: ${t1 - t0} ms, again ${Date.now() - t1} ms. `;
      const fits = again.commitment === note.commitment && proof.publicSignals[0] === BigInt(note.commitment).toString();
      setEngineLine(`${tree}SDK ${pong.sdk}: post-quantum note ${fits ? 'opens and proves' : 'does not match'}. Files ${Math.round(proof.loadMs)} ms, proof ${Math.round(proof.proveMs)} ms. Proof ${proof.pq?.proofBytes ?? '?'} bytes, WASM allocation ${proof.pq ? (proof.pq.wasmBytes / 1048576).toFixed(1) : '?'} MiB. This checks output binding, not on-chain acceptance or total app memory.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // Private swaps on this device, read only: the router's coins on Robinhood Chain and a live quote for 10 USDG.
  const checkSwaps = async () => {
    setBusy(true);
    setError(null);
    try {
      const rh = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
      const usdg = rh.stables[0];
      const gloam = rh.priced.find((t) => t.symbol === 'GLOAM')!;
      const t0 = Date.now();
      const { assets, routerVersion } = await engine.swapAssets(rh.chainId);
      const known = [...rh.stables, ...rh.priced].filter((t) => assets.includes(t.address.toLowerCase())).map((t) => t.symbol);
      // The router the engine bundles serves the old vault (the post-quantum routers need post-quantum proofs, money/pq).
      const q = await engine.swapQuote({ chainId: rh.chainId, pool: oldVaultNetwork(rh)!.pool, rpc: rh.rpc }, usdg.address, gloam.address, 10_000_000n);
      const said = 'id' in q && !q.stop ? `10 USDG gets about ${(Number(q.amountOut) / 1e18).toFixed(2)} GLOAM` : `stopped: ${'stop' in q && q.stop ? q.stop.message : 'no quote'}`;
      setSwapLine(`Router v${routerVersion ?? '?'} on Robinhood Chain takes ${known.join(', ') || 'nothing the app knows'}; ${said} (${Date.now() - t0} ms)`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // Solana and Starknet on this device, read only: a throwaway private account on each (never registered), synced and read.
  const checkChains = async () => {
    setBusy(true);
    setError(null);
    try {
      const t0 = Date.now();
      const pong = await chains.ping();
      // Throwaway accounts opened the way a typed backup code opens them (money/chains/keys); never kept or registered.
      const typed = (chain: 'solana' | 'starknet') => {
        const secret = secretFromBackupCode(backupCodeFor(globalThis.crypto.getRandomValues(new Uint8Array(16))));
        if (!secret) throw new Error('A backup code did not read back');
        return seedFromRoot(chain, secret, 'code');
      };
      const sol = await chains.solana.open('check-sol', typed('solana'));
      const t1 = Date.now();
      const sb = await chains.solana.balances('check-sol');
      const rows = await chains.solana.history('check-sol');
      const t2 = Date.now();
      const sn = await chains.starknet.open('check-sn', typed('starknet'));
      const nb = await chains.starknet.balances('check-sn');
      const t3 = Date.now();
      await Promise.all([chains.solana.close('check-sol'), chains.starknet.close('check-sn')]);
      setChainsLine(
        `Engine up in ${t1 - t0} ms (WebAssembly ${pong.wasm ? 'yes' : 'no'}, WebCrypto ${pong.subtle ? 'yes' : 'no'}). ` +
          `Solana ${sol.address.slice(0, 6)}… USDC ${sb.balances.usdc ?? '?'}, ${rows.length} moves, synced in ${t2 - t1} ms. ` +
          `Starknet ${sn.address.slice(0, 8)}… USDC ${nb.balances.usdc?.private ?? '?'} private, ${nb.balances.usdc?.public ?? '?'} public, read in ${t3 - t2} ms.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: p.bg }} contentContainerStyle={{ padding: 20, paddingTop: insets.top + 20, gap: 16 }}>
      <T size={20} weight="bold">
        Prover check
      </T>
      <T size={14} tone="soft">
        A real cash-out proof with made-up inputs. The first run fetches the circuit files.
      </T>
      <Button label={busy ? 'Proving' : 'Make a proof'} busy={busy} onPress={go} />
      <Button label="Check post-quantum proving" kind="secondary" busy={busy} onPress={checkEngine} />
      <Button label="Check swaps" kind="secondary" busy={busy} onPress={checkSwaps} />
      <Button label="Check Solana and Starknet" kind="secondary" busy={busy} onPress={checkChains} />
      {chainsLine ? (
        <T size={14} testID="chains-line">
          {chainsLine}
        </T>
      ) : null}
      {swapLine ? (
        <T size={14} testID="swap-line">
          {swapLine}
        </T>
      ) : null}
      {engineLine ? (
        <T size={14} testID="engine-line">
          {engineLine}
        </T>
      ) : null}
      {runs.map((r) => (
        <View key={r.n} testID={`run-${r.n}`} style={{ padding: 14, borderRadius: 16, backgroundColor: p.surface, gap: 4 }}>
          <T size={14}>{`Run ${r.n}: ${r.ok ? 'proof checks out' : 'wrong public signals'}`}</T>
          <T size={12} tone="soft">{`Files ${r.loadMs} ms, proof ${r.proveMs} ms`}</T>
        </View>
      ))}
      {error ? (
        <T size={14} tone="danger">
          {error}
        </T>
      ) : null}
    </ScrollView>
  );
}
