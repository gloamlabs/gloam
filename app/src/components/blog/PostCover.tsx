import { COVERS, COVER_COLS, COVER_ROWS, coverGround } from "@/lib/postCovers";
import type { CoverId } from "@/lib/posts";

const CELL = 10;
const ROW = 20;

/**
 * A post's cover (lib/postCovers), 16:9 at any size. Each line of characters is
 * stretched to the width of the picture, so the figure keeps its shape in
 * whichever monospace font the reader has. Decoration: the title says what the
 * post is. `minutes`: the reading time on the corner, where the grid shows it.
 */
export function PostCover({ id, minutes, className = "" }: { id: CoverId; minutes?: number; className?: string }) {
  return (
    <div className={`post-cover post-cover-${coverGround(id)} ${className}`}>
      <svg aria-hidden viewBox={`0 0 ${COVER_COLS * CELL} ${COVER_ROWS * ROW}`} className="post-cover-art">
        {COVERS[id].map((line, r) =>
          line.some((seg) => seg.t.trim()) ? (
            <text key={r} x={0} y={r * ROW + 15} textLength={COVER_COLS * CELL} lengthAdjust="spacing" xmlSpace="preserve">
              {line.map((seg, i) => (seg.s ? <tspan key={i} className="post-cover-sealed">{seg.t}</tspan> : seg.t))}
            </text>
          ) : null,
        )}
      </svg>
      {minutes ? (
        <span className="post-cover-time tnum">
          {minutes} min<span className="sr-only"> read</span>
        </span>
      ) : null}
    </div>
  );
}
