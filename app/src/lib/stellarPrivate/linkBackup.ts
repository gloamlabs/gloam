/**
 * Claim links on Stellar in the recovery backup (lib/recovery).
 *
 * The private account itself needs no backup: signing in opens it again (./account). A link it sent
 * does: until someone claims it, its secret is the only thing that can take the money back, and the
 * sent list (./sentLinks) is sealed with a key only the open account has. So each link that may still
 * hold money (a payment was made for it, and it isn't used yet) is also kept here, sealed as the other sent codes are (lib/noteVault), for the signed-in
 * account. The backup reads it with Stellar closed, and a restored browser has it before Stellar is
 * opened. Opening the account puts back what its own list lacks.
 *
 * With nobody signed in (an account opened in Freighter alone) there is no backup, and nothing here.
 * Best effort: the sent list is what a payment waits for, never this, so while the private balance
 * is locked behind its passkey this is left for the next opening.
 */
import { scopedKey } from "../accountSlot";
import { dataKeyLocked, openJsonStrict, sealJson } from "../noteVault";
import { sealedList, type RunStorage } from "../starknetPrivacy/payrollStore";
import { accountId, type ListAccount } from "./localList";
import { isSentLink, sentLinksStore, type SentLink, type SentLinksStore } from "./sentLinks";

const KEY = "gloam.stellar-links.v1";
/** Fired after this list changes, so a recovery backup takes it in. */
export const STELLAR_LINKS_SAVED_EVENT = "gloam:stellar-links-saved";

/** One open link as the backup carries it: whose it is, and the link. */
export type CarriedLink = { id: string; createdAt: number; vault: string; account: string; link: SentLink };

function isCarried(v: unknown): v is CarriedLink {
  const c = v as Partial<CarriedLink> | null;
  return (
    !!c &&
    typeof c === "object" &&
    typeof c.vault === "string" && /^C[A-Z2-7]{55}$/.test(c.vault) &&
    typeof c.account === "string" && /^0x[0-9a-z]{1,64}$/i.test(c.account) &&
    isSentLink(c.link) &&
    c.id === `${c.vault}:${c.account}:${c.link.id}` &&
    c.createdAt === c.link.createdAt
  );
}

function carried() {
  const key = typeof window === "undefined" ? null : scopedKey(KEY);
  return key && sealedList<CarriedLink>({ key, domain: `${KEY}\n`, cipher: { seal: sealJson, open: openJsonStrict<string> }, isItem: isCarried, keep: () => true });
}
const holds = (l: SentLink) => l.state !== "used" && l.tries.length > 0;
const changed = () => window.dispatchEvent(new Event(STELLAR_LINKS_SAVED_EVENT));

/** What the recovery backup carries. */
export async function stellarLinksForBackup(): Promise<CarriedLink[]> {
  return (await (carried() || null)?.load()) ?? [];
}

/** `l` with the payments `from`, another device's copy of it, knows of: a link is never paid twice because one device didn't know. */
function withTries(l: SentLink, from: SentLink): SentLink {
  const more = from.tries.filter((t) => !l.tries.some((x) => x.payment === t.payment));
  return more.length ? { ...l, tries: [...l.tries, ...more] } : l;
}

/** Take in the links a backup carried: the ones not here, and payments this browser doesn't know of. */
export async function restoreStellarLinks(entries: readonly unknown[] | undefined): Promise<void> {
  const list = carried();
  if (!list || !Array.isArray(entries) || !entries.length) return;
  const here = new Map((await list.load()).map((c) => [c.id, c]));
  for (const e of entries) {
    if (!isCarried(e)) continue;
    const mine = here.get(e.id);
    const link = mine ? withTries(mine.link, e.link) : e.link;
    if (link !== mine?.link) await list.save({ ...e, link });
  }
}

/**
 * The account's sent links, with each open one also kept for the backup. Opening it first brings
 * back the ones a backup restored: whether one was claimed since is the vault's to say, as ever.
 */
export async function linksStore(keys: ListAccount, storage?: RunStorage): Promise<SentLinksStore> {
  const store = await sentLinksStore(keys, storage);
  const list = carried();
  if (!list || dataKeyLocked()) return store;
  const vault = keys.vault.contract;
  const account = accountId(keys);
  const idOf = (id: string) => `${vault}:${account}:${id}`;
  const drop = (id: string) => list.remove(idOf(id)).then(changed).catch(() => {});
  const keep = (link: SentLink) => list.save({ id: idOf(link.id), createdAt: link.createdAt, vault, account, link }).then(changed).catch(() => {});
  const follow = async (id: string) => {
    const link = (await store.load()).find((l) => l.id === id);
    if (link) await (holds(link) ? keep(link) : drop(id));
  };

  const [mine, theirs] = await Promise.all([store.load(), list.load().catch(() => [])]);
  const ours = theirs.filter((c) => c.vault === vault && c.account === account);
  for (const c of ours) {
    const l = mine.find((x) => x.id === c.link.id);
    if (!l) await store.save(c.link).catch(() => {});
    else if (withTries(l, c.link) !== l) await store.edit(l.id, (x) => withTries(x, c.link)).catch(() => {});
  }
  for (const l of mine) if (holds(l) && !ours.some((c) => c.link.id === l.id)) await keep(l);

  return {
    load: store.load,
    save: (link) => store.save(link).then(() => follow(link.id).catch(() => {})),
    edit: (id, change) => store.edit(id, change).then(() => follow(id).catch(() => {})),
    // Out of the backup's list first, or the next opening would bring it back.
    remove: (id) => drop(id).then(() => store.remove(id)),
  };
}
