/** What the open account hands to a payday: its stores, its notes and its turn to pay. Nothing here moves money by itself. */
import type { MoneyNetwork, MoneyToken } from './config';
import type { PaymentRunStore } from './paymentRuns';
import type { PayrollDeps } from './payroll';
import type { PayrollBook } from './payrollBook';
import type { PhoneNote } from './vault/seal';

export type PayrollPort = {
  /** Lower case. */
  account: string;
  book: PayrollBook;
  runs: PaymentRunStore;
  find: (chainId: number, symbol: string) => { net: MoneyNetwork; token: MoneyToken };
  notes: () => Promise<PhoneNote[]>;
  deps: Pick<PayrollDeps, 'owner' | 'engine' | 'currentAccount' | 'spend' | 'lock'>;
  /** Reads the balance again. */
  refresh: () => void;
};
