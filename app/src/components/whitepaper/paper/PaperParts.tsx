import type { ReactNode } from "react";

/**
 * The building blocks of the whitepaper (app/whitepaper): numbered sections, the
 * formal blocks (definition, proposition, proof), set maths, tables and
 * references. The same markup is the web page and, through print styles, the
 * PDF, so the two always say the same thing. Styles: app/whitepaper/paper.css.
 */

export type PaperSection = { id: string; n: string; title: string; short: string };

/** A numbered section with its lede, the one paragraph that says what the section is for. */
export function Sec({ s, lede, children }: { s: PaperSection; lede: ReactNode; children: ReactNode }) {
  return (
    <section id={s.id} aria-labelledby={`${s.id}-title`} className="pp-sec">
      <p className="pp-n tnum" aria-hidden>
        {s.n}
      </p>
      <h2 id={`${s.id}-title`}>
        <a href={`#${s.id}`}>{s.title}</a>
      </h2>
      <p className="pp-lede">{lede}</p>
      {children}
    </section>
  );
}

/** Definition, Proposition: a small label, a name, and the statement. */
export function Formal({ kind, n, name, id, children }: { kind: "Definition" | "Proposition"; n: number; name: string; id?: string; children: ReactNode }) {
  return (
    <div className="pp-formal" id={id}>
      <p className="pp-formal-head">
        <span>
          {kind} {n}
        </span>
        {name}
      </p>
      <div className="pp-formal-body">{children}</div>
    </div>
  );
}

export function Proof({ children }: { children: ReactNode }) {
  return (
    <div className="pp-proof">
      <p>
        <em>Why.</em> {children} <span aria-label="End of proof">∎</span>
      </p>
    </div>
  );
}

/** A line of set maths. */
export function Eq({ children }: { children: ReactNode }) {
  return <p className="pp-eq">{children}</p>;
}

/** A variable in running text. */
export function V({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <span className="pp-v">
      <i>{children}</i>
      {sub !== undefined && <sub>{sub}</sub>}
    </span>
  );
}

/** A citation: [n], linked to the reference. */
export function Cite({ n }: { n: number | number[] }) {
  const all = Array.isArray(n) ? n : [n];
  return (
    <span className="pp-cite">
      [
      {all.map((x, i) => (
        <span key={x}>
          {i > 0 && ", "}
          <a href={`#ref-${x}`}>{x}</a>
        </span>
      ))}
      ]
    </span>
  );
}

/** A table that scrolls inside itself on a phone. The first column names the row. */
export function PaperTable({ head, rows, widths, label }: { head: string[]; rows: ReactNode[][]; widths: string[]; label: string }) {
  return (
    <div className="pp-table overflow-x-auto" role="region" aria-label={label} tabIndex={0}>
      <table>
        <colgroup>
          {widths.map((w, i) => (
            <col key={i} style={{ width: w }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A figure with its caption under it. */
export function Fig({ n, caption, children }: { n: number; caption: ReactNode; children: ReactNode }) {
  return (
    <figure className="pp-fig">
      <div className="pp-fig-art">{children}</div>
      <figcaption>
        <b>Figure {n}.</b> {caption}
      </figcaption>
    </figure>
  );
}

/** Where something stands, in one word that is never only a colour. */
export function Stand({ children, on = false }: { children: ReactNode; on?: boolean }) {
  return <span className={on ? "pp-stand is-on" : "pp-stand"}>{children}</span>;
}
