/**
 * A finished payday for whoever keeps the books: a file QuickBooks or Xero
 * imports, or a plain list, handed to the share sheet. What is in the file is
 * said on the page before it goes anywhere.
 */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Fact } from '@/components/Facts';
import { FreeInput } from '@/components/FreeInput';
import { Lead } from '@/components/Lead';
import { dollars } from '@/components/PayList';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WordTabs } from '@/components/WordTabs';
import { fullDate } from '@/data/time';
import { wentOut, type Payroll } from '@/money/payrollBook';
import { ACCOUNT_MAX, booksFileName, journalOf, listCsv, paidAt, quickBooksCsv, readBooksSettings, writeBooksSettings, xeroCsv, type BooksSettings, type DateStyle } from '@/money/payrollBooks';
import { clearShared, shareFile } from '@/money/shareFile';
import { payNetwork, usePayroll } from '@/payroll';
import { font, usePalette } from '@/theme';

type Kind = 'quickbooks' | 'xero' | 'list';
type Edit = 'expense' | 'asset' | 'tax';
const KINDS = [
  { value: 'quickbooks', label: 'QuickBooks' },
  { value: 'xero', label: 'Xero' },
  { value: 'list', label: 'Plain list' },
] as const;
const NEXT: Record<DateStyle, DateStyle> = { mdy: 'dmy', dmy: 'ymd', ymd: 'mdy' };
const DATES: Record<DateStyle, string> = { mdy: 'Month first', dmy: 'Day first', ymd: 'Year first' };

const ASK: Record<'quickbooks' | 'xero', Record<Edit, { title: string; sub: string }>> = {
  quickbooks: {
    expense: { title: 'Which account\nare wages in?', sub: 'Its name in QuickBooks. One inside another is written Parent:Sub.' },
    asset: { title: 'Which account\ndid it leave?', sub: 'The account in QuickBooks that holds these dollars. Add it there first.' },
    tax: { title: '', sub: '' },
  },
  xero: {
    expense: { title: 'Which account\nare wages in?', sub: 'Its code in Xero. 477 is Wages and Salaries in most charts of accounts.' },
    asset: { title: 'Which account\ndid it leave?', sub: 'Its code in Xero. It has to be a current asset: Xero takes no journal to a bank account.' },
    tax: { title: 'Which\ntax rate?', sub: 'As Xero writes it in your tax settings.' },
  },
};

export function BooksPage({ payday, sealed, onBack, onClose }: { payday: Payroll; sealed?: boolean; onBack: () => void; onClose: () => void }) {
  const p = usePalette();
  const { books, saveBooks } = usePayroll();
  const [kind, setKind] = useState<Kind>('quickbooks');
  const [settings, setSettings] = useState<BooksSettings>(() => readBooksSettings(books, payday.symbol));
  const [edit, setEdit] = useState<Edit | null>(null);
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  // The file goes when the page does.
  useEffect(() => () => void clearShared().catch(() => undefined), []);

  const app = kind === 'xero' ? 'xero' : 'quickbooks';
  const accounts = settings[app];
  const valueOf = (e: Edit) => (e === 'tax' ? settings.xero.taxRate : accounts[e]);
  const change = (next: BooksSettings) => {
    setSettings(next);
    setProblem(null);
    // Kept for next time. The file is right either way.
    void saveBooks((raw) => writeBooksSettings(raw, payday.symbol, next)).catch(() => undefined);
  };
  const open = (e: Edit) => {
    setTyped(valueOf(e));
    setEdit(e);
  };

  if (edit) {
    const { title, sub } = ASK[app][edit];
    const save = () => {
      const v = typed.trim();
      if (!v) return;
      change(edit === 'tax' ? { ...settings, xero: { ...settings.xero, taxRate: v } } : { ...settings, [app]: { ...settings[app], [edit]: v } });
      setEdit(null);
    };
    return (
      <Tray page title={app === 'xero' ? 'Xero' : 'QuickBooks'} stepKey={`books-${edit}`} onClose={onClose} onBack={() => setEdit(null)} footer={<Button label="Save" large kind={typed.trim() ? 'primary' : 'secondary'} off={!typed.trim()} onPress={save} />}>
        <Lead title={title} sub={sub} />
        <View style={{ minHeight: 52, borderRadius: 18, backgroundColor: p.surface, paddingHorizontal: 16, justifyContent: 'center' }}>
          <FreeInput
            key={`${app}-${edit}`}
            text={valueOf(edit)}
            onChangeText={setTyped}
            onSubmitEditing={save}
            autoFocus
            selectTextOnFocus
            maxLength={ACCOUNT_MAX}
            autoCorrect={false}
            autoCapitalize={app === 'xero' && edit !== 'tax' ? 'characters' : 'words'}
            returnKeyType="done"
            accessibilityLabel={title.replace('\n', ' ')}
            style={{ paddingVertical: 14, fontFamily: font.regular, fontSize: 16, color: p.text }}
          />
        </View>
      </Tray>
    );
  }

  const paid = payday.rows.filter((r) => wentOut(r) > 0n);
  const total = Number(paid.reduce((s, r) => s + wentOut(r), 0n)) / 10 ** payday.decimals;
  const people = paid.length === 1 ? '1 person' : `${paid.length} people`;
  const journal = journalOf(payday, { detail: settings.detail, expense: accounts.expense, asset: accounts.asset });
  const wrong = kind !== 'list' && 'error' in journal ? journal.error : problem;
  const share = async () => {
    setProblem(null);
    try {
      if (kind === 'list') await shareFile(booksFileName(payday, 'list'), listCsv(payday, payNetwork(payday.chainId) ?? ''));
      else if (!('error' in journal)) await shareFile(booksFileName(payday, kind), kind === 'xero' ? xeroCsv(journal, settings.dateStyle, settings.xero.taxRate) : quickBooksCsv(journal, settings.dateStyle));
    } catch {
      setProblem('The file couldn’t be made. Try again.');
    }
  };
  return (
    <Tray
      page
      title="For your books"
      stepKey="books"
      onClose={onClose}
      onBack={onBack}
      footer={
        <View style={{ gap: 12 }}>
          {wrong ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {wrong}
            </T>
          ) : null}
          <Button label="Share the file" icon="share" large off={kind !== 'list' && 'error' in journal} onPress={() => void share()} />
        </View>
      }>
      <Lead title={sealed ? `${people} paid` : dollars(total)} sub={`${sealed ? 'On' : `To ${people},`} ${fullDate(paidAt(payday))}`} />
      <WordTabs options={KINDS} value={kind} onChange={(k) => { setKind(k); setProblem(null); }} />
      {kind === 'list' ? null : (
        <View style={{ marginTop: 6 }}>
          <Fact first label="Wages account" value={accounts.expense} onPress={() => open('expense')} />
          <Fact label="Paid from" value={accounts.asset} onPress={() => open('asset')} />
          {kind === 'xero' ? <Fact label="Tax rate" value={settings.xero.taxRate} onPress={() => open('tax')} /> : null}
          <Fact label="Lines" value={settings.detail === 'total' ? 'One total' : 'One per person'} hint="Changes it" onPress={() => change({ ...settings, detail: settings.detail === 'total' ? 'person' : 'total' })} />
          <Fact label="Dates" value={DATES[settings.dateStyle]} hint="Changes how the file writes them" onPress={() => change({ ...settings, dateStyle: NEXT[settings.dateStyle] })} />
        </View>
      )}
      <T size={13} tone="soft" style={{ marginTop: 14 }}>
        {kind === 'list'
          ? 'Everyone’s name, where they were paid, and what they got.'
          : `${settings.detail === 'total' ? 'The total only. No names and no addresses.' : 'Everyone’s name and net pay. No addresses.'} Import it into ${kind === 'xero' ? 'Xero as a manual journal' : 'QuickBooks Online as a journal entry'}.`}
        {payday.gas?.status === 'paid' ? ` The network cost, ${dollars(Number(BigInt(payday.gas.amount)) / 10 ** payday.decimals)}, is not in it.` : ''}
        {payday.fees ? ` Gloam’s fee, ${dollars(Number(BigInt(payday.fees)) / 10 ** payday.decimals)}, is not in it.` : ''}
      </T>
    </Tray>
  );
}
