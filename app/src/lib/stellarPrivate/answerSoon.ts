/**
 * How long a caller waits on a shared list being refreshed (history-ids, history-times). An older
 * list is still right, only shorter, so once there is one the caller gets it after `ms` and the
 * refresh goes on behind. With none yet, they wait for the read itself.
 */
export async function answerSoon(refresh: Promise<unknown> | undefined, ready: () => boolean, ms = 1500): Promise<void> {
  if (!refresh) return;
  const done = refresh.then(() => {}, () => {}); // what was read before still helps
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([done, new Promise<void>(r => { timer = setTimeout(r, ms); })]);
  clearTimeout(timer);
  if (!ready()) await done;
}
