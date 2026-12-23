import type { PageHost } from './HiddenPage.native';

/** The web preview runs these pages in the page itself. */
export function HiddenPage(_: { host: PageHost; html: () => string; stopped: string }) {
  return null;
}
