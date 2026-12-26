import type { SharedValue } from 'react-native-reanimated';

/** The browser preview has no GPU canvas here: a plain cover stands in for the glass. */
export const HAS_PANE = false;

export function Pane(_: { width: number; height: number; closed: SharedValue<number> }) {
  return null;
}
