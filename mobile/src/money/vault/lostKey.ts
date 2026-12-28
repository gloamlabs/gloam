/**
 * The phone's own notes, on a phone that lost the key they are sealed with (one
 * set up from another phone's copy, or whose secure storage was cleared).
 *
 * Every note that holds money is in the account's backup before anything is
 * sent, so with the backup open nothing is missing but what only this phone kept:
 * some of its history. What can't be opened is put aside, still sealed, and the
 * phone goes on with an empty list. Left as it was, it could show a balance and
 * never again send, receive or add money.
 *
 * A payday that isn't over ends there: how far its last payment got was in the
 * journal that is gone, and carrying on could pay someone twice.
 *
 * Checked by scripts/selftest-lost-key.mts.
 */
import { PaymentRunsGone } from '../paymentRuns';
import { NotesGone, type DeviceNoteStore } from './notes';
import type { PhoneNote } from './seal';

export async function phoneNotesNow(p: {
  notes: DeviceNoteStore;
  runs: { list: () => Promise<unknown>; startOver: () => Promise<boolean> };
  /** Ends a payday started here that isn't over, if there is one (../payrollBook `endedUnsure`). */
  endPayday: () => Promise<void>;
}): Promise<PhoneNote[]> {
  try {
    return await p.notes.list();
  } catch (e) {
    if (!(e instanceof NotesGone)) throw e;
  }
  const journalGone = await p.runs.list().then(
    () => false,
    (e) => {
      if (e instanceof PaymentRunsGone) return true;
      throw e;
    },
  );
  if (journalGone) {
    // In this order: closed in between, what is left still says there is something to do.
    await p.endPayday();
    await p.runs.startOver();
  }
  await p.notes.startOver();
  return p.notes.list();
}
