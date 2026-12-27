/**
 * A second person's yes to a payday (src/money/payrollApproval.ts), held to
 * gloam.trade's own code (app/src/lib/payrollApproval.ts): what the phone asks,
 * a browser can read and sign; what a browser asks, the phone can; and each side
 * takes and refuses the same answers. No network, throwaway keys.
 *
 * Run: npx tsx scripts/selftest-payroll-approval.mts
 */
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import type { Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const req = createRequire(import.meta.url);
type Resolve = (id: string, parent: unknown, main?: boolean, options?: unknown) => string;
const mod = Module as unknown as { _resolveFilename: Resolve; _extensions: Record<string, (m: { exports: unknown }) => void> };
mod._extensions['.png'] = (m) => {
  m.exports = 1;
};
// The web's file is read where it stands; its viem is this project's.
const plain = mod._resolveFilename;
mod._resolveFilename = (id, parent, main, options) => {
  try {
    return plain.call(Module, id, parent, main, options);
  } catch (e) {
    if (/^viem($|\/)/.test(id)) return req.resolve(id);
    throw e;
  }
};
globalThis.fetch = async () => {
  throw new Error('A selftest tried to use the network');
};

const P = await import('../src/money/payrollApproval');
const { approvalOf, askApproval, runShape } = await import('../src/money/payroll');
const W = (await import('../../app/src/lib/payrollApproval')) as typeof import('../../app/src/lib/payrollApproval');
type Payroll = import('../src/money/payrollBook').Payroll;

let count = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  count++;
  console.log(`ok ${name}`);
}
const wallet = () => privateKeyToAccount(generatePrivateKey());
const payer = wallet();
const ada = wallet();
const other = wallet();
const NOW = Date.UTC(2026, 11, 27, 9);
const DAY = 86_400_000;
/** The phone's signer: r and s only. */
const phoneSign = (by: ReturnType<typeof wallet>) => async (message: string) => {
  const s = await by.signMessage({ message });
  return { r: s.slice(2, 66), s: s.slice(66, 130) };
};
const row = (i: number, more: object) => ({ id: `${i}`, person: `${i}`, name: `Person ${i}`, to: '', amountWei: `${i}000000`, state: 'waiting' as const, runId: `${i}`.repeat(32).slice(0, 32), ...more });
const payday = (): Payroll => ({
  v: 1, id: 'ab'.repeat(16), createdAt: NOW, chainId: 8453, pool: '0xecba273cbece6b3b26d8f5c95c52a9685fab45c6', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6, status: 'paused', order: ['1', '2', '3'],
  rows: [row(1, { to: '@Ada_1', tag: 'gloamr3.abc', note: 'Décembre 🎄' }), row(2, { to: 'gloamr2.long', tag: 'gloamr2.long', name: 'Zoë' }), row(3, {})],
});
const asked = () => askApproval(payday(), NOW);
const policy = (...list: import('../src/money/payrollApproval').Approver[]) => ({ v: 1 as const, approvers: list });
const byWallet = { kind: 'wallet' as const, address: ada.address };
/** The payday as the web's own functions take one. */
const webRun = (p: Payroll) => ({ ...runShape(p, payer.address), rows: [...runShape(p, payer.address).rows] }) as never;

await test('the message, its types and its limits are the web’s, word for word', () => {
  assert.deepEqual(P.APPROVAL_DOMAIN, W.APPROVAL_DOMAIN);
  assert.deepEqual(P.APPROVAL_TYPES, W.APPROVAL_TYPES);
  assert.equal(P.APPROVAL_PURPOSE, W.APPROVAL_PURPOSE);
  for (const k of ['APPROVAL_TTL_MS', 'APPROVAL_MAX_TTL_MS', 'APPROVAL_MAX_AHEAD_MS', 'POLICY_DELAY_MS', 'MAX_APPROVERS', 'REASON_MAX', 'REQUEST_PATH', 'REPLY_PATH'] as const) assert.equal(P[k], W[k], k);
  for (const text of ['  a\n\tb  ', 'x\u202ey\u200b z', 'q'.repeat(400), '']) assert.equal(P.cleanReason(text), W.cleanReason(text));
});

await test('a payday is the same thing to both: summary, lines, text and typed data', () => {
  const p = asked();
  const salt = p.approval!.salt;
  const mine = P.runSummary(runShape(p, payer.address), salt);
  assert.deepEqual(mine, W.runSummary(webRun(p), salt));
  assert.equal(mine.title, 'Payday, 27 December 2026');
  assert.equal(mine.people, 3);
  assert.equal(mine.total, '6000000');
  assert.notEqual(P.linesHash(runShape(p, payer.address).rows, P.newSalt()), mine.lines, 'the salt changes the hash');
  for (const decision of ['approve', 'reject'] as const) {
    const args = { run: mine, decision, reason: ' too  high ', approver: ada.address, now: NOW };
    assert.deepEqual(P.approvalMessage(args), W.approvalMessage(args));
    assert.equal(P.approvalText(P.approvalMessage(args)), W.approvalText(W.approvalMessage(args)));
    assert.deepEqual(P.approvalTypedData(P.approvalMessage(args)), W.approvalTypedData(W.approvalMessage(args)));
  }
});

await test('phone to browser: the browser reads the request, signs, and the phone takes the answer', async () => {
  const p = asked();
  const shape = runShape(p, payer.address);
  const run = P.runSummary(shape, p.approval!.salt);
  for (const each of [false, true]) {
    const link = P.requestLink({ v: 1, run, ...(each ? { lines: [...shape.rows], salt: p.approval!.salt } : {}) });
    assert.equal(P.approvalLinkKind(link), 'approve');
    const read = W.readRequest(link.slice(link.indexOf('#')));
    assert.ok(read.ok, 'the web reads it');
    assert.deepEqual(read.lines, each ? shape.rows : null);
    const m = W.approvalMessage({ run: read.request.run, decision: 'approve', approver: ada.address, now: NOW });
    for (const signature of [
      await ada.signTypedData(W.approvalTypedData(m)),
      await ada.signMessage({ message: W.approvalText(m) }),
      await ada.signTypedData({ ...W.approvalTypedData(m), domain: { ...W.APPROVAL_DOMAIN, chainId: 8453 } }),
    ]) {
      const back = W.replyLink('https://www.gloam.trade', { v: 1, ...m, signature });
      assert.equal(P.approvalLinkKind(back), 'approval');
      const reply = P.readReply(`Here you go: ${back}\nthanks`);
      assert.ok(reply, 'the phone reads the answer, with words around it');
      const got = await approvalOf({ ...p, approval: { ...p.approval!, reply: reply! } }, payer.address, policy(byWallet), { now: NOW + 1000 });
      assert.ok(got?.ok, JSON.stringify(got));
    }
  }
});

await test('browser to phone: the phone reads the request, signs with its wallet, and the browser takes the answer', async () => {
  const p = asked();
  const salt = W.newSalt();
  const run = W.runSummary(webRun(p), salt);
  const link = W.requestLink('https://www.gloam.trade', { v: 1, run, lines: W.approvalLines(runShape(p, payer.address).rows), salt });
  const read = P.readRequest(link);
  assert.ok(read.ok && read.lines?.length === 3 && read.lines[0].note === 'Décembre 🎄');
  for (const decision of ['approve', 'reject'] as const) {
    const answer = await P.signDecision(P.approvalMessage({ run: read.request.run, decision, reason: 'Zoë’s pay looks high', approver: ada.address, now: NOW }), phoneSign(ada));
    const reply = W.readReply(P.replyLink(answer));
    assert.deepEqual(reply, answer);
    const got = await W.checkRunApproval({ run: webRun(p), approval: { salt, reply: reply! }, approvers: [byWallet], now: NOW + 1000 });
    if (decision === 'approve') assert.ok(got.ok);
    else assert.ok(!got.ok && got.code === 'rejected' && /Zoë’s pay looks high/.test(got.message));
  }
});

await test('both refuse the same answers, for the same reason', async () => {
  const p = asked();
  const salt = p.approval!.salt;
  const run = P.runSummary(runShape(p, payer.address), salt);
  const answer = (by: ReturnType<typeof wallet>, more: object = {}, decision: 'approve' | 'reject' = 'approve') => {
    const m = { ...P.approvalMessage({ run, decision, reason: 'no', approver: by.address, now: NOW }), ...more };
    return P.signDecision(m as never, phoneSign(by));
  };
  const good = await answer(ada);
  const more = (f: (x: Payroll) => Payroll) => f(structuredClone(p));
  const cases: [string, Payroll, typeof good | undefined, number, string | null][] = [
    ['fine', p, good, NOW + 1000, null],
    ['nothing came back', p, undefined, NOW, 'missing'],
    ['sent back', p, await answer(ada, {}, 'reject'), NOW + 1000, 'rejected'],
    ['ran out', p, good, NOW + 3 * DAY + 1000, 'expired'],
    ['says it lasts too long', p, await answer(ada, { expiresAt: NOW / 1000 + 30 * 86_400 }), NOW + 1000, 'bad'],
    ['signed in the future', p, await answer(ada, { signedAt: NOW / 1000 + 3600, expiresAt: NOW / 1000 + 7200 }), NOW, 'bad'],
    ['someone else', p, await answer(other), NOW + 1000, 'not_listed'],
    ['the payer', p, await answer(payer), NOW + 1000, 'self'],
    ['another’s signature', p, { ...good, signature: (await answer(other)).signature }, NOW + 1000, 'bad'],
    ['a changed answer', p, { ...good, expiresAt: good.expiresAt + 60 }, NOW + 1000, 'bad'],
    ['a no made a yes', p, { ...(await answer(ada, {}, 'reject')), decision: 'approve' as const, reason: '' }, NOW + 1000, 'bad'],
    ['more for one person', more((x) => ({ ...x, rows: x.rows.map((r, i) => (i ? r : { ...r, amountWei: '9000000' })) })), good, NOW + 1000, 'changed'],
    ['one person fewer', more((x) => ({ ...x, rows: x.rows.slice(1) })), good, NOW + 1000, 'changed'],
    ['paid somewhere else', more((x) => ({ ...x, rows: x.rows.map((r, i) => (i ? r : { ...r, tag: 'gloamr3.zzz' })) })), good, NOW + 1000, 'changed'],
    ['another coin', more((x) => ({ ...x, asset: other.address })), good, NOW + 1000, 'changed'],
    ['asked again since', askApproval(p, NOW + 5000), good, NOW + 6000, 'changed'],
  ];
  for (const [why, q, reply, now, code] of cases) {
    const at = { ...q, approval: { ...q.approval!, reply } };
    const phone = (await approvalOf(at, payer.address, policy(byWallet), { now }))!;
    const web = await W.checkRunApproval({ run: webRun(at), approval: reply ? { salt: at.approval.salt, reply } : undefined, approvers: [byWallet], now });
    assert.equal(phone.ok ? null : phone.code, code, `${why}: the phone`);
    assert.equal(web.ok ? null : web.code, code, `${why}: the web`);
  }
  // Someone left out since is no change to what was approved: less goes out, never more.
  const less = { ...p, approval: { ...p.approval!, reply: good }, rows: p.rows.map((r, i) => (i ? r : { ...r, state: 'left' as const })) };
  assert.ok((await approvalOf(less, payer.address, policy(byWallet), { now: NOW + 1000 }))?.ok);
  assert.equal(await approvalOf(p, payer.address, null, { now: NOW }), null, 'nobody has to approve: nothing is asked');
});

await test('an @name counts only while the same wallet holds it', async () => {
  const p = asked();
  const reply = await P.signDecision(P.approvalMessage({ run: P.runSummary(runShape(p, payer.address), p.approval!.salt), decision: 'approve', approver: ada.address, now: NOW }), phoneSign(ada));
  const at = { ...p, approval: { ...p.approval!, reply } };
  const rule = policy({ kind: 'name', name: 'ada', holder: ada.address });
  const holds = (holder: string | null | 'failed') => async () => (holder === 'failed' ? 'failed' : holder ? { name: 'ada', tag: 'x', holder, expires: 0 } : null) as never;
  const code = async (h: string | null | 'failed') => {
    const got = (await approvalOf(at, payer.address, rule, { now: NOW + 1000, read: holds(h) }))!;
    return got.ok ? 'ok' : got.code;
  };
  assert.equal(await code(ada.address), 'ok');
  assert.equal(await code(other.address), 'not_listed');
  assert.equal(await code(null), 'not_listed');
  assert.equal(await code('failed'), 'name_failed');
});

await test('the list: at once from nobody, a day after that, and the same rule as the web', () => {
  const a = byWallet;
  const b = { kind: 'wallet' as const, address: other.address };
  type Policy = ReturnType<typeof P.changePolicy>;
  let mine: Policy | null = null;
  let web: Policy | null = null;
  const steps: [typeof a[], number][] = [[[a], 0], [[a, b], 1000], [[], 2000], [[a], 3000], [[], 4000], [[], 4000 + DAY + 1], [[b], 4000 + DAY + 2]];
  for (const [list, at] of steps) {
    mine = P.changePolicy(mine, list, NOW + at);
    web = W.changePolicy(web, list, NOW + at) as Policy;
    assert.deepEqual(mine, web);
    for (const t of [at, at + DAY - 1, at + DAY]) {
      assert.deepEqual(P.approversNow(mine, NOW + t), W.approversNow(web, NOW + t));
      assert.deepEqual(P.approversNext(mine, NOW + t), W.approversNext(web, NOW + t));
    }
  }
  const on = P.changePolicy(null, [a], NOW);
  assert.equal(P.approversNow(on, NOW).length, 1, 'the first counts at once');
  const off = P.changePolicy(on, [], NOW);
  assert.equal(P.approversNow(off, NOW + DAY - 1).length, 1, 'turning it off waits');
  assert.equal(P.approversNow(off, NOW + DAY).length, 0);
});

await test('a link that was touched, or isn’t one, is refused', async () => {
  const p = asked();
  const shape = runShape(p, payer.address);
  const run = P.runSummary(shape, p.approval!.salt);
  const lines = shape.rows.map((r, i) => (i ? r : { ...r, amount: '9999999' }));
  for (const bad of [
    P.requestLink({ v: 1, run, lines, salt: p.approval!.salt }),
    P.requestLink({ v: 1, run, lines: [...shape.rows], salt: `0x${'0'.repeat(64)}` as Hex }),
    P.requestLink({ v: 1, run: { ...run, people: 0 } }),
    'https://www.gloam.trade/app/payroll/approve#r=abc',
    'hello',
    '',
  ]) {
    assert.equal(P.readRequest(bad).ok, false);
    assert.equal(W.readRequest(bad).ok, false);
    assert.equal(P.readReply(bad), null);
  }
  assert.equal(P.approvalLinkKind('https://www.gloam.trade/c#gloam1.x'), null);
  assert.equal(P.approvalLinkKind('https://evil.example/?https://gloam.trade/app/payroll'), null);
});

console.log(`payroll approval: ${count} checks passed`);
