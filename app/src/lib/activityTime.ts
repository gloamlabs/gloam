/** When a move happened, as an activity row says it (Starknet's and Solana's lists). */

const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();

/** "Today, 2:04 PM", "Yesterday, 9:30 AM", "Dec 3, 2:04 PM", or "Dec 3, 2025" in another year. */
export function activityTime(at: number, now = Date.now()): string {
  const d = new Date(at);
  const n = new Date(now);
  if (d.getFullYear() !== n.getFullYear() && Math.round((midnight(n) - midnight(d)) / 86_400_000) > 1) return activityDay(at, now);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${activityDay(at, now)}, ${time}`;
}

/** The day alone, for a time known only roughly: "Today", "Yesterday", "Dec 3", "Dec 3, 2025". */
export function activityDay(at: number, now = Date.now()): string {
  const d = new Date(at);
  const n = new Date(now);
  const days = Math.round((midnight(n) - midnight(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}) });
}
