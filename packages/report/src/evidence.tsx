/** @jsxRuntime automatic */
/** @jsxImportSource react */
// The cited rows and passages, copied from the sources (report-schema §5a); the inline script lights up what a citation names.
import type { Evidence } from "@agentic-analytics/schema";
import type { ReactNode } from "react";
import { formatCell } from "./format.ts";
import type { Ctx } from "./parts.tsx";

export function EvidenceView({ e, ctx }: { e: Evidence; ctx: Ctx }) {
  const s = ctx.sources.get(e.source_id);
  const title = s ? `${s.id} · ${s.file}` : e.source_id;
  if (e.kind === "table") {
    return (
      <div className="ev panel" data-source={e.source_id} hidden>
        <h3>{title}</h3>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                {e.columns.map((c, i) => (
                  <th key={c.letter ?? i} scope="col">
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {e.rows.map((r) => (
                <tr key={r.row} data-row={r.row}>
                  {r.cells.map((v, i) => {
                    const col = e.columns[i];
                    return (
                      <td key={col?.letter ?? i} data-cell={`${col?.letter ?? ""}${r.row}`}>
                        {i === 0 ? <span className="rowid">r{r.row}</span> : null}
                        {formatCell(v, col?.name ?? "")}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
  // Wrap every cited quote of this source in a <mark> the script can light up.
  const marks = [...ctx.quoteIds.entries()]
    .filter(([k]) => k.startsWith(`${e.source_id}\u0000`))
    .map(([k, id]) => {
      const quote = k.slice(e.source_id.length + 1);
      return { id, start: e.text.indexOf(quote), length: quote.length };
    })
    .filter((m) => m.start >= 0)
    .sort((a, b) => a.start - b.start);
  const parts: ReactNode[] = [];
  let at = 0;
  for (const m of marks) {
    if (m.start < at) continue; // overlapping quotes: keep the first
    parts.push(e.text.slice(at, m.start));
    parts.push(
      <mark key={m.id} data-q={m.id}>
        {e.text.slice(m.start, m.start + m.length)}
      </mark>,
    );
    at = m.start + m.length;
  }
  parts.push(e.text.slice(at));
  return (
    <div className="ev panel" data-source={e.source_id} hidden>
      <h3>
        {title}
        {s?.external ? <span className="ext">External</span> : null}
      </h3>
      <p className="hint">
        {e.page ? `Page ${e.page}` : (e.section ?? "")}
        {s && "url" in s.locator ? ` ${s.locator.title} · ${s.locator.url} · fetched ${s.locator.fetched_at}` : ""}
      </p>
      <pre className="doc">{parts}</pre>
    </div>
  );
}
