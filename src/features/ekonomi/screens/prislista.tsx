"use client";
// Prislistan som fakturan bygger på (price_items per avtalsområde). Beslut 5 (2026-10-07): belopp syns bara för rollen
// ekonom – prislistan har flyttat hit från avtalssidan (/admin/avtal), där systemadministratören inte längre ser priser.
// Priserna kommer från databasen – inget pris är hårdkodat här (CLAUDE.md punkt 4). Märket "Exempelpris" följer
// price_items.example_only: en faktura med ett exempelpris är stoppad tills avtalets riktiga pris finns i prislistan.
// Karims designregel (2026-11-11, 2026-11-27; fynd U36): ingen ingress och inga fotnoter – reglerna står som rader (Kv).
import { useQuery } from "@/shell/backend";
import { kr } from "@/core/format";
import { fmtDate } from "@/core/time";
import { Badge, Card, ErrorNotice, Kv, Loading, Notice, Page, Table } from "@/ui";
import { ekoPriceList } from "../api";
import { WRAP } from "./parts";

export function PrislistaScreen() {
  const q = useQuery(ekoPriceList, {});
  const crumbs = [{ label: "Fakturering", to: "/ekonomi" }, { label: "Prislista" }];
  if (q.error) return <Page className={WRAP} title="Prislista" crumbs={crumbs}><ErrorNotice error={q.error} onRetry={() => void q.refetch()} /></Page>;
  if (!q.data) return <Page className={WRAP} title="Prislista" crumbs={crumbs}><Loading /></Page>;
  const d = q.data;
  const prices = d.items.map((p) => p.priceOre);
  const examples = d.items.filter((p) => p.exampleOnly).length;
  return (
    <Page className={WRAP} title="Prislista" crumbs={crumbs}>
      {/* Läget (status): en faktura med exempelpris kan inte skapas eller markeras som fakturerad. */}
      {examples > 0 && <Notice tone="warn" title={`Fakturor med exempelpris är stoppade (${examples === d.items.length ? "alla priser" : `${examples} av ${d.items.length} priser`})`} />}
      <Card title={`${d.unitText} – ${d.customerName}`} icon="card" flush>
        {/* Avtalets uppgifter och prisreglerna som rader – förut fotnoter under tabellen. */}
        <div className="border-b border-ljusgra px-[18px] py-4">
          <Kv
            items={[
              ["Avtal", <span key="a" className="tabular-nums">{d.contractNumber}</span>],
              ["Priser", d.items.length > 0 ? `${kr(Math.min(...prices))}–${kr(Math.max(...prices))} per deltagare och vecka exkl. moms` : "Inga"],
              ["Fakturan", "Veckor gånger priset för ärendets avtalsområde"],
              ["Prisjustering", "Fasta i 12 månader, sedan enligt indexklausulen – högst en gång per tolvmånadersperiod, aldrig retroaktivt"],
              ["Vid justering", "En ny rad med nytt giltighetsdatum – den gamla sparas"],
            ]}
          />
        </div>
        <Table
          caption={`Prislista ${d.customerName}`}
          rows={d.items}
          rowKey="id"
          empty="Avtalet har inga priser."
          columns={[
            { key: "area", label: "Avtalsområde", render: (p) => p.areaName },
            { key: "art", label: "Artikelnummer", render: (p) => <span className="tabular-nums tracking-[0.01em]">{p.fortnoxArticleNo ?? "–"}</span> },
            {
              key: "price",
              label: "Pris exkl. moms",
              num: true,
              nowrap: true,
              render: (p) =>
                p.exampleOnly ? (
                  <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                    {kr(p.priceOre)}
                    <Badge tone="plan" icon="alert-circle">
                      Exempelpris
                    </Badge>
                  </span>
                ) : (
                  kr(p.priceOre)
                ),
            },
            { key: "vat", label: "Moms", num: true, render: (p) => `${p.vatRate} %` },
            { key: "valid", label: "Giltig", nowrap: true, render: (p) => `${fmtDate(p.validFrom)} – ${p.validTo ? fmtDate(p.validTo) : "tills vidare"}` },
          ]}
        />
      </Card>
      {d.bonus && (
        <Card title="Bonussteg – per deltagare" icon="award" flush>
          {/* Incitamentsmodellen (beslut 2026-11-04) som rader – förut en fotnot. */}
          <div className="border-b border-ljusgra px-[18px] py-4">
            <Kv
              items={[
                ["Tak per deltagare", kr(d.bonus.capOre)],
                ["Stegen", "Läggs ihop utan avräkning upp till taket"],
                ["Fakturan", "En egen faktura, skild från månadens faktura"],
              ]}
            />
          </div>
          <Table
            caption={`Bonussteg ${d.customerName}`}
            rows={d.bonus.items}
            rowKey="id"
            empty="Prislistan har inga priser för bonusstegen."
            columns={[
              { key: "step", label: "Bonussteg", render: (p) => p.label },
              { key: "art", label: "Artikelnummer", render: (p) => <span className="tabular-nums tracking-[0.01em]">{p.fortnoxArticleNo ?? "–"}</span> },
              { key: "price", label: "Pris exkl. moms", num: true, nowrap: true, render: (p) => (p.exampleOnly ? <>{kr(p.priceOre)} <Badge tone="plan" icon="alert-circle">Exempelpris</Badge></> : kr(p.priceOre)) },
              { key: "vat", label: "Moms", num: true, render: (p) => `${p.vatRate} %` },
              { key: "valid", label: "Giltig", nowrap: true, render: (p) => `${fmtDate(p.validFrom)} – ${p.validTo ? fmtDate(p.validTo) : "tills vidare"}` },
            ]}
          />
        </Card>
      )}
    </Page>
  );
}
