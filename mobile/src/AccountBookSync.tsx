import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { faceFrom, faceKey } from '@/data/avatars';
import { finished } from '@/money/payrollBook';
import { useMoney } from '@/money/MoneyProvider';
import { usePayroll } from '@/payroll';
import { usePeople } from '@/people';
import { useSession, WALLET_NAME } from '@/session';

/** After a change, once the person has paused. */
const PAUSE_MS = 1500;
/** Coming back to the app reads what another phone changed, no more often than this. */
const AGAIN_MS = 5 * 60_000;

/**
 * Keeps an account's name, face, people and payroll the same on every phone it
 * is signed in on (money/accountBook): once the balance is open, after each
 * change here, and on coming back. Quiet when it fails: what is here stays, and
 * the next round takes it from there.
 */
export function AccountBookSync() {
  const { signedIn, address } = useAuth();
  const owner = signedIn === true && address ? address.toLowerCase() : null;
  const session = useSession();
  const { backupPayees, syncAccountBook } = useMoney();
  const { saved, book: people } = usePeople();
  const { book: payroll, running, team, heads, approvers, books, calendar } = usePayroll();
  const name = session.nameOf(owner);
  const face = faceKey(session.faceOf(owner));

  // A name given before names were kept per account is this account's; one kept from before a sign-out comes back.
  const shown = session.prefs.walletName;
  const { nameWallet } = session;
  useEffect(() => {
    if (!owner || !session.onboarded) return;
    if (name === null) {
      if (shown !== WALLET_NAME) nameWallet(shown, owner);
    } else if (shown !== name) nameWallet(name, owner);
  }, [owner, session.onboarded, name, shown]); // eslint-disable-line react-hooks/exhaustive-deps

  const mark = backupPayees && backupPayees.owner === owner ? backupPayees.mark : null;
  const ready = Boolean(owner && mark && syncAccountBook && people && payroll && !running);
  const now = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    now.current =
      ready && owner && mark && syncAccountBook && people && payroll
        ? () =>
            syncAccountBook(
              { owner, mark },
              {
                name,
                face,
                setName: (v) => nameWallet(v.slice(0, 24), owner),
                setFace: (v) => {
                  const f = faceFrom(v);
                  if (f !== null) session.setAvatar(f, owner);
                },
                people,
                payroll,
              },
            )
        : null;
  });

  const last = useRef(0);
  const turn = useRef<Promise<void>>(Promise.resolve());
  const round = useCallback(() => {
    turn.current = turn.current.then(async () => {
      const go = now.current;
      if (!go) return;
      last.current = Date.now();
      await go().catch(() => undefined);
    });
  }, []);

  // What a copy would carry, as one line: anything new in it is worth a round.
  const said = JSON.stringify([owner, mark, name, face, saved, team, heads.filter((h) => finished(h.status)).map((h) => h.id), approvers, books, calendar]);
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(round, PAUSE_MS);
    return () => clearTimeout(t);
  }, [ready, said, round]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && Date.now() - last.current > AGAIN_MS) round();
    });
    return () => sub.remove();
  }, [round]);
  return null;
}
