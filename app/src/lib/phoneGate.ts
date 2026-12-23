import { accountShown, boundAccount, scopedKey } from "./accountSlot";

export function hasPhone() {
  try {
    const key = scopedKey("gloam.phone-view.v1");
    return !!key && !!boundAccount() && accountShown() && !!localStorage.getItem(key);
  } catch {
    return false;
  }
}
export function phoneReceipt(
  owner: string | undefined,
  row: { id: string; chainId: number; asset: string; amountWei: string; createdAt: number; kind: string },
) {
  if (!owner || owner.toLowerCase() !== boundAccount() || !hasPhone()) return;
  // Nothing here is awaited by the payment. Never close over the ticket.
  void import("./phonePublisher").then((m) => m.refreshPhone(owner.toLowerCase(), undefined, row)).catch(() => {});
}
