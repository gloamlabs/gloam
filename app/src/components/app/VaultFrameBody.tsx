import { VaultTabSkeleton, vaultTabShape } from "./VaultSkeletons";

/** An action's skeleton in the Vault's own layout: while its page loads (app/app/vault/loading), and on the press before that (AppShell). */
export function VaultFrameBody({ tab, mode }: { tab: string | null; mode: string | null }) {
  const shape = vaultTabShape(tab, mode);
  if (shape === "home") return <VaultTabSkeleton shape="home" />;
  return (
    <div className="space-y-6">
      <div id="vault-panel" className="min-w-0">
        <VaultTabSkeleton shape={shape} />
      </div>
    </div>
  );
}
