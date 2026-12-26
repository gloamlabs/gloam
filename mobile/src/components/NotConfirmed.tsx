import { FlatPage } from '@/components/EndPage';

/**
 * Where a payment ends when something was sent, or may have been, and nothing says
 * yet how it went. It is not a failure, and there is nothing to slide again: a
 * second try could pay twice.
 */
export function NotConfirmed({ text, onClose }: { text: string | null; onClose: () => void }) {
  return <FlatPage stepKey="unsure" title="Not confirmed yet" sub={text ?? 'It may still go through. Check your balance in a few minutes before you try again.'} onClose={onClose} />;
}

/** A build with sending off: everything was made and checked, and nothing moved. */
export function CheckedNotSent({ title = 'Checked, not sent', text, onClose }: { title?: string; text: string; onClose: () => void }) {
  return <FlatPage stepKey="checked" title={title} sub={text} onClose={onClose} />;
}
