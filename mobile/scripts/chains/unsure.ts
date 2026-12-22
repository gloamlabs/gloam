/**
 * How the engine words an error after which the money may already be on its
 * way. The app's sheets tell those by the words "may still go through" and then
 * offer no second slide, so every one of them has to say it. The SDK marks its
 * own (maybeSent), but words some of them "Check the balance before sending
 * again." only, which read as a plain failure: the slide came back, and the
 * same payment could go out twice.
 */
const SAYS_SO = /may still go through/i;
const CHECK = /\s*Check the balance before sending again\.\s*$/;

export function sureOrNot(e: { message?: unknown }): Error {
  const said = typeof e.message === 'string' ? e.message.trim() : '';
  if (SAYS_SO.test(said)) return e instanceof Error ? e : new Error(said);
  const what = said.replace(CHECK, '');
  return Object.assign(new Error(`${what ? `${what} ` : ''}It may still go through, so check the balance before sending again.`), { maybeSent: true });
}
