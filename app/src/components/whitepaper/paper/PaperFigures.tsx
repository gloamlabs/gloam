import { glassRibs } from "@/lib/glassBand";

/**
 * The whitepaper's drawings. One idea runs through them: ribbed glass is what
 * only the owner can see through, a plain outline is what the chain shows.
 * Theme tokens only, so they follow light, dark and print.
 */

const INK = "var(--foreground)";
const SOFT = "var(--mute)";
const LINE = "var(--line-strong)";
const GREEN = "var(--sealed)";
const PANEL = "var(--panel)";

const r1 = (n: number) => Math.round(n * 10) / 10;

/** The cover band. The shape is lib/glassBand's, shared with the share card. */
export function GlassBand({ id = "band", height = 420, ribs = 60 }: { id?: string; height?: number; ribs?: number }) {
  const W = 1600;
  return (
    <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="xMidYMid slice" aria-hidden className="block h-full w-full">
      <defs>
        <linearGradient id={`${id}-front`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={GREEN} stopOpacity="0.95" />
          <stop offset="1" stopColor={GREEN} stopOpacity="0.35" />
        </linearGradient>
        <linearGradient id={`${id}-rib`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={INK} stopOpacity="0.16" />
          <stop offset="0.35" stopColor={PANEL} stopOpacity="0" />
          <stop offset="0.72" stopColor={PANEL} stopOpacity="0.34" />
          <stop offset="1" stopColor={PANEL} stopOpacity="0.05" />
        </linearGradient>
      </defs>
      <rect width={W} height={height} fill="var(--sealed-soft)" />
      {glassRibs(W, height, ribs).map((g) => (
        <g key={g.x}>
          <path d={g.back} fill={GREEN} fillOpacity={0.16} />
          <path d={g.front} fill={`url(#${id}-front)`} />
          <rect x={g.x} width={g.w} height={height} fill={`url(#${id}-rib)`} />
        </g>
      ))}
    </svg>
  );
}

/** A small pane of the same glass, for the figures. */
function Glass({ x, y, w, h, rib = 7, strong = true }: { x: number; y: number; w: number; h: number; rib?: number; strong?: boolean }) {
  const n = Math.max(1, Math.round(w / rib));
  const step = w / n;
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} fill={GREEN} fillOpacity={strong ? 0.2 : 0.1} />
      {Array.from({ length: n }, (_, i) => (
        <rect key={i} x={r1(x + i * step)} y={y} width={r1(step * 0.42)} height={h} fill={GREEN} fillOpacity={strong ? 0.5 : 0.22} />
      ))}
    </g>
  );
}

function Text({ x, y, children, size = 13, fill = SOFT, anchor = "start", weight = 400 }: { x: number; y: number; children: string; size?: number; fill?: string; anchor?: "start" | "middle" | "end"; weight?: number }) {
  return (
    <text x={x} y={y} fontSize={size} fill={fill} textAnchor={anchor} fontWeight={weight} style={{ fontFamily: "inherit" }}>
      {children}
    </text>
  );
}

/** Figure 1: one month of savings, as the chain shows it and as the owner sees it. Heights are to scale. */
export function TwoViews() {
  const base = 292;
  const px = 110 / 1000; // pixels a dollar
  const x0 = 24;
  const x1 = 470;
  const start = 999.9 * px;
  const end = 1003.57 * px;
  const bob = 250 * px;
  const kept = end - bob;
  return (
    <svg viewBox="0 0 720 318" role="img" aria-label="Top: the chain shows a deposit of $999.90 on day 0, nothing for 30 days, then one private payment with no name, amount or token, then $248.75 arriving at an address. Bottom: the owner sees $999.90 grow to $1,003.57, then $250 paid to Bob and $753.57 kept.">
      <Text x={x0} y={18} fill={INK} weight={500}>
        What the chain shows
      </Text>
      <path d={`M${x0} 78 H700`} stroke={LINE} />
      <path d={`M${x0 + 90} 78 H${x1 - 20}`} stroke={PANEL} strokeWidth={3} />
      <path d={`M${x0 + 90} 78 H${x1 - 20}`} stroke={LINE} strokeDasharray="1 7" strokeLinecap="round" />
      <circle cx={x0 + 5} cy={78} r={5} fill={INK} />
      <Text x={x0} y={54} fill={INK}>
        $999.90 added
      </Text>
      <Text x={x0} y={104}>Alice&#39;s wallet</Text>
      <Text x={(x0 + x1) / 2 + 30} y={104} anchor="middle">
        30 days, nothing
      </Text>
      <circle cx={x1 + 5} cy={78} r={4.5} fill={PANEL} stroke={INK} strokeWidth={1.5} />
      <Text x={x1} y={54} fill={INK}>
        A private payment
      </Text>
      <Text x={x1} y={104}>no name or amount</Text>
      <circle cx={645} cy={78} r={5} fill={INK} />
      <Text x={700} y={54} fill={INK} anchor="end">
        $248.75 out
      </Text>
      <Text x={700} y={104} anchor="end">
        some address
      </Text>

      <path d="M24 134 H700" stroke="var(--line)" />
      <Text x={x0} y={164} fill={INK} weight={500}>
        What the owners see
      </Text>
      <path d={`M${x0} ${base - start} L${x1} ${base - end} V${base} H${x0} Z`} fill={GREEN} fillOpacity={0.14} />
      <Glass x={x0} y={base - start} w={x1 - x0} h={start} />
      <path d={`M${x0} ${base - start} L${x1} ${base - end}`} stroke={GREEN} strokeWidth={1.5} />
      <Glass x={x1 + 14} y={base - kept} w={96} h={kept} />
      <Glass x={x1 + 134} y={base - bob} w={96} h={bob} />
      <Text x={x0} y={312}>$999.90 on day 0</Text>
      <Text x={x1} y={312} anchor="end">
        $1,003.57 on day 30
      </Text>
      <Text x={x1 + 14} y={312}>$753.57 kept</Text>
      <Text x={x1 + 134} y={312}>$250 to Bob</Text>
    </svg>
  );
}

/** Figure 2: which deposits a cash out can have come from. Bar heights are to scale. */
export function Candidates() {
  const base = 146;
  const px = 98 / 1000;
  const ins = [250, 400, 1000];
  const pane = (left: number, out: number, words: string) => (
    <g>
      <Text x={left} y={18} fill={INK} weight={500}>{`Cash out of $${out.toLocaleString("en-US")}`}</Text>
      {ins.map((v, i) => {
        const x = left + i * 92;
        const h = v * px;
        const can = v >= out;
        return (
          <g key={v}>
            {can ? (
              <Glass x={x} y={base - h} w={70} h={h} />
            ) : (
              <rect x={x + 0.5} y={base - h + 0.5} width={69} height={h - 1} fill="none" stroke={LINE} />
            )}
            <Text x={x + 35} y={base + 20} anchor="middle">{`$${v.toLocaleString("en-US")} in`}</Text>
          </g>
        );
      })}
      <path d={`M${left - 6} ${base - out * px} H${left + 262}`} stroke={INK} strokeDasharray="4 4" />
      <Text x={left} y={190} fill={INK}>
        {words}
      </Text>
    </g>
  );
  return (
    <svg viewBox="0 0 720 200" role="img" aria-label="Three deposits of $250, $400 and $1,000. A cash out of $250 can have come from any of the three. A cash out of $1,000 can only have come from the $1,000 deposit.">
      {pane(24, 250, "Any of the three could be behind it")}
      {pane(420, 1000, "One deposit could: everyone can tell")}
    </svg>
  );
}

/** Figure 3: a share can sit inside a note; an account has to stay on the chain. */
export function ShareAccount() {
  return (
    <svg viewBox="0 0 720 292" role="img" aria-label="Left, a share: the market shows its total and its price, and the notes that hold the shares are private. Right, an account: the market shows the account with its collateral and debt, and only the name of the owner is private.">
      <Text x={24} y={18} fill={INK} weight={500}>
        A share
      </Text>
      <rect x={24.5} y={38.5} width={287} height={78} rx={10} fill="none" stroke={INK} />
      <Text x={42} y={70} fill={INK} size={15}>
        Savings market
      </Text>
      <Text x={42} y={94}>Total and price, open to all</Text>
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <path d={`M${72 + i * 96} 117 V178`} stroke={LINE} />
          <Glass x={36 + i * 96} y={178} w={72} h={56} />
        </g>
      ))}
      <Text x={24} y={264} fill={GREEN}>
        Who holds it, and how much: private
      </Text>

      <Text x={408} y={18} fill={INK} weight={500}>
        An account
      </Text>
      <rect x={408.5} y={38.5} width={287} height={138} rx={10} fill="none" stroke={INK} />
      <Text x={426} y={70} fill={INK} size={15}>
        Loan market
      </Text>
      <Text x={426} y={94}>Total and price, open to all</Text>
      <rect x={426.5} y={110.5} width={251} height={50} rx={6} fill="none" stroke={LINE} />
      <Text x={440} y={140}>Account: collateral, debt, health</Text>
      <path d="M552 177 V200" stroke={LINE} />
      <Glass x={504} y={200} w={96} h={34} />
      <Text x={408} y={264} fill={GREEN}>
        Whose account it is: private
      </Text>
    </svg>
  );
}

/** Figure 4: out of savings in one step. */
export function OneStep() {
  const boxes: { title: string; sub: string; glass?: boolean }[] = [
    { title: "Gloam vault", sub: "a proof releases it" },
    { title: "One-use address", sub: "named in the proof" },
    { title: "Lending vault", sub: "shares in, cash out" },
    { title: "Recipient", sub: "gets dollars" },
  ];
  return (
    <svg viewBox="0 12 720 146" role="img" aria-label="Shares leave the Gloam vault for a one-use address named in the proof, are exchanged at the lending vault, and the dollars go to the recipient, all in one transaction.">
      {boxes.map((b, i) => {
        const x = 24 + i * 172;
        return (
          <g key={b.title}>
            <rect x={x + 0.5} y={24.5} width={147} height={72} rx={10} fill="none" stroke={i === 1 ? GREEN : INK} />
            <Text x={x + 14} y={54} fill={INK} size={14}>
              {b.title}
            </Text>
            <Text x={x + 14} y={77} size={12.5}>
              {b.sub}
            </Text>
            {i < 3 && <path d={`M${x + 152} 60 H${x + 167} m-5 -4 l5 4 l-5 4`} stroke={INK} fill="none" />}
          </g>
        );
      })}
      <path d="M24.5 112 V122 H687.5 V112" stroke={LINE} fill="none" />
      <Text x={356} y={148} anchor="middle" fill={INK}>
        One transaction. If any step fails, none of it happened.
      </Text>
    </svg>
  );
}
