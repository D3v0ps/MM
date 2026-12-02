"use client";
// Statistiktabellerna (Karims beslut 2026-11-25): kön, ålder, kommundel och anvisande enhet – i beställarrapporten (pappret, utan
// kommundel sedan Karims beslut 2026-12-02 – tabellerna som modellen har) och den interna månadsrapporten. Samma text som PDF:en
// (statisticsTables i report-helpers.ts). Tabellens beskrivning läses bara av skärmläsare; den första kolumnens rubrik är tabellens
// namn. Områdena och Totalt i fetstil, kommundelarna under ett område indragna.
import { cn } from "@/ui";
import type { StatTableView } from "../report-helpers";

export function StatTables({ tables }: { tables: readonly StatTableView[] }) {
  return (
    <div className="grid grid-cols-2 items-start gap-5 max-[700px]:grid-cols-1">
      {tables.map((t) => (
        <table key={t.key} className="w-full border-collapse" data-stat-table={t.key}>
          <caption className="sr-only">{t.caption}</caption>
          <thead>
            <tr className="border-b border-antracit">
              <th scope="col" className="py-1.5 pr-3 text-left">
                {t.title}
              </th>
              <th scope="col" className="py-1.5 text-right">
                Antal
              </th>
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r) => {
              const strong = r.kind === "region" || r.kind === "total";
              return (
                <tr key={r.key} className={cn("border-b border-ljusgra", r.kind === "total" && "border-b-0 border-t border-antracit")}>
                  <th scope="row" className={cn("py-1.5 pr-3 text-left", strong ? "font-bold" : "font-normal", r.kind === "item" && "pl-5")}>
                    {r.label}
                  </th>
                  <td className={cn("py-1.5 text-right tabular-nums", strong && "font-bold")}>{r.count}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
    </div>
  );
}
