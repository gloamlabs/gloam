/** Development fixture only: no keys, relay, RPC or funds. */
import { Redirect } from 'expo-router';
import { useRef } from 'react';
import { LiveSendFlow } from '@/flows/LiveSendFlow';
import { MoneyPreview } from '@/money/MoneyProvider';
import type { PaymentRunView } from '@/money/multiSend';

const fixtures: PaymentRunView[] = [
  { id: 'a'.repeat(32), recipient: '@test-partial — no funds', symbol: 'USDC', decimals: 6, network: 'Base', totalWei: '6000000', paidWei: '4000000', count: 2, landed: 1, memosPending: 0, uncertain: true, conflict: false, cancellable: false, stoppable: false, stopped: false },
  { id: 'b'.repeat(32), recipient: '@test-memo — no funds', symbol: 'USDC', decimals: 6, network: 'Base', totalWei: '6000000', paidWei: '6000000', count: 2, landed: 2, memosPending: 1, uncertain: false, conflict: false, cancellable: false, stoppable: false, stopped: false },
  { id: 'c'.repeat(32), recipient: '@test-unsent — no funds', symbol: 'USDC', decimals: 6, network: 'Base', totalWei: '6000000', paidWei: '0', count: 2, landed: 0, memosPending: 0, uncertain: false, conflict: false, cancellable: true, stoppable: false, stopped: false },
  { id: 'e'.repeat(32), recipient: '@test-stopped — no funds', symbol: 'USDC', decimals: 6, network: 'Base', totalWei: '25000000', paidWei: '10000000', count: 3, landed: 1, memosPending: 0, uncertain: false, conflict: false, cancellable: false, stoppable: true, stopped: false },
];
export default function PaymentRecoveryFixture() {
  const runs = useRef(fixtures);
  if (!__DEV__) return <Redirect href="/" />;
  return <MoneyPreview value={{
    depositAddress: '0x0000000000000000000000000000000000000001',
    pots: async () => [],
    listPayments: async () => runs.current,
    resumePayment: async () => { throw new Error('Test fixture: confirmation is still pending. Nothing was sent.'); },
    stopPayment: async id => { runs.current = runs.current.filter(r => r.id !== id); },
    cancelPayment: async id => { runs.current = runs.current.filter(r => r.id !== id); },
  }}><LiveSendFlow mode="send" onClose={() => {}} /></MoneyPreview>;
}
