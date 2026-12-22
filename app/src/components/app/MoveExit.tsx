"use client";

/**
 * The way out for a move's money stuck at its escrow (lib/vaultMoveExit): a move
 * through the router with an exit whose old note is spent and whose new note
 * can't land. Shown only once the chain says the escrow is unopened and holds
 * something. The money goes to an address in the clear, so the card says that
 * before anything goes.
 */
import { useEffect, useState } from "react";
import { isAddress, type Address, type Hex } from "viem";
import { useConfig } from "wagmi";
import { writeContract as writeContractNow } from "wagmi/actions";
import { VAULT_MOVE_ROUTER2_ABI } from "@gloamtrade/sdk";
import type { GloamNetwork } from "@/lib/networks";
import { onNotesSaved, unlockNoteVault } from "@/lib/noteVault";
import { assetLabel, formatAssetAmount, loadWalletNotes } from "@/lib/shield";
import { appMoveExitEnv } from "@/lib/vaultMoveApp";
import { exitVaultMove, movesWithExit, moveExitTargetProblem, stuckMoves, type StuckMove } from "@/lib/vaultMoveExit";

/** This account's moves on `network` whose money waits at the escrow now, read from the chain. */
export function useStuckMoves(address: string | null | undefined, network: GloamNetwork) {
  const [stuck, setStuck] = useState<StuckMove[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const env = network.moveRouter2 ? appMoveExitEnv(network) : null;
    const read = () => {
      const notes = env && address ? loadWalletNotes(address, network) : [];
      if (!env || movesWithExit(notes, network).length === 0) {
        void Promise.resolve().then(() => live && setStuck([]));
        return;
      }
      void stuckMoves(env, notes)
        .then((s) => live && setStuck(s))
        .catch(() => {});
    };
    read();
    void unlockNoteVault().then(() => live && read());
    const off = onNotesSaved(read);
    return () => {
      live = false;
      off();
    };
  }, [address, network, tick]);
  return { stuck, refresh: () => setTick((t) => t + 1) };
}

export function MoveExit({ move, network, onDone }: { move: StuckMove; network: GloamNetwork; onDone: () => void }) {
  const wagmiConfig = useConfig();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ hash: Hex; landed: boolean } | null>(null);

  const amount = `${formatAssetAmount(move.state.held, move.key.asset)} ${assetLabel(move.key.asset)}`;
  const clean = to.trim();
  const valid = isAddress(clean);
  const problem = !clean ? null : moveExitTargetProblem(network, clean, { escrow: move.state.escrow, router: move.router, asset: move.key.asset });

  const send = async () => {
    if (!valid || problem || busy) return;
    setBusy(true);
    setError(null);
    try {
      const env = appMoveExitEnv(network, ({ to: router, args }) =>
        writeContractNow(wagmiConfig, {
          address: router,
          abi: VAULT_MOVE_ROUTER2_ABI,
          functionName: "exit",
          args,
          chainId: network.chainId as never,
        }) as Promise<Hex>
      );
      if (!env) throw new Error("This move has no exit here.");
      const r = await exitVaultMove(env, move.fresh, clean as Address);
      setSent({ hash: r.hash, landed: r.status === "done" });
      if (r.status === "done") onDone();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The exit didn't go through. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <p className="tnum mt-3 text-[13px] text-foreground" role="status">
        {sent.landed ? `${amount} sent to ${clean}.` : "Sent. Still landing. Check again in a minute."}{" "}
        <a href={network.explorerTx(sent.hash)} target="_blank" rel="noreferrer" className="text-mute underline underline-offset-4">
          View
        </a>
      </p>
    );
  }

  return (
    <div className="mt-3 rounded-[16px] bg-surface px-4 py-3">
      <p className="tnum text-[13.5px] text-foreground">{amount} waits at this move&apos;s escrow</p>
      <p className="mt-0.5 text-[12.5px] leading-relaxed text-mute">
        {move.state.finishable ? "It may still move into the new vault later." : "It can't land in the new vault."} You can take it out to a wallet
        address instead.
      </p>
      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className="mt-1 min-h-10 text-[12.5px] font-medium text-foreground underline underline-offset-4">
          Take it out
        </button>
      ) : (
        <div className="mt-2 max-w-sm space-y-2">
          <p className="text-[12.5px] text-mute">
            It arrives at that address in the clear. Anyone can see the address and the amount next to this move. A wallet you have never used keeps the
            rest of your balance apart from it.
          </p>
          <label className="block text-[12.5px] text-mute">
            Wallet address
            <input
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="0x…"
              autoComplete="off"
              spellCheck={false}
              className="mt-1 min-h-10 w-full rounded-lg border border-line bg-transparent px-3 text-[13px] text-foreground"
            />
          </label>
          {(problem || error) && <p className="text-[12.5px] text-warn">{problem ?? error}</p>}
          <button type="button" onClick={() => void send()} disabled={!valid || Boolean(problem) || busy} className="btn btn-ink btn-sm">
            {busy ? "Taking it out…" : "Take it out, in public"}
          </button>
        </div>
      )}
    </div>
  );
}
