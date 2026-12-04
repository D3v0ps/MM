// Specifikationen per ärendenummer som PDF – bilagan till fakturan (Karims beslut 2026-12-03, H och H2, SPEC §7.15). MB:s profil som
// rapporterna: logotyp överst, avtalet och fakturan i högerställt block, rubriker i versaler (src/features/rapporter/pdf/primitives.tsx).
// Samma innehåll som bladet Specifikation i Excel-underlaget (invoiceSpecification i ./specification.ts): deltagarveckorna per ärende,
// progressionen per ärende och steg och fakturans rader per artikel med summorna. Ingen förklarande text, inget upparbetat eller
// återstående och aldrig ordet bonus. Byggs i webbläsaren efter att kommandot ekonomi.specification har loggat exporten – laddas med
// dynamisk import: const { renderSpecificationPdf } = await import("../pdf"). Inga namn eller personnummer.
import { pdf } from "@react-pdf/renderer";
import { krExact } from "@/core/format";
import { PdfDocument, Sec, Table } from "../rapporter/pdf/primitives";
import { registerPdfFonts } from "../rapporter/pdf/theme";
import type { SpecificationView } from "./api";

const kr = (ore: number) => krExact(ore);
const num = (n: number) => String(n).replace("-", "−");

export function SpecificationPdf({ v }: { v: SpecificationView }) {
  const { spec } = v;
  const info: [string, string][] = [
    ["Avtal", `${v.contractNumber}${v.dnr ? ` (${v.dnr})` : ""}`],
    ["Kund", v.customerName],
    ["Faktura", v.title],
    ...(v.invoiceNo ? ([["Fakturanummer", v.invoiceNo]] as [string, string][]) : []),
    ...(v.buyerReference ? ([["Er referens", v.buyerReference]] as [string, string][]) : []),
  ];
  return (
    <PdfDocument metaTitle={`Specifikation – ${v.title}`} title="Specifikation" info={info}>
      {spec.weeks.length > 0 && (
        <Sec title="Deltagarveckor">
          <Table
            cols={[
              { label: "Ärendenummer", width: 20 }, { label: "Avtalsområde", width: 14 }, { label: "Veckor", width: 22 }, { label: "Antal veckor", width: 12, num: true },
              { label: "À-pris", width: 15, num: true }, { label: "Belopp", width: 17, num: true },
            ]}
            rows={spec.weeks.map((w, i) => ({ key: String(i), cells: [w.caseNumber, w.areaCode ?? "", w.weeks, num(w.quantity), kr(w.unitPriceOre), kr(w.amountOre)] }))}
            foot={["Summa", "", "", num(spec.weeksTotal.quantity), "", kr(spec.weeksTotal.amountOre)]}
          />
        </Sec>
      )}
      {spec.progression.length > 0 && (
        <Sec title="Progression">
          <Table
            cols={[{ label: "Ärendenummer", width: 30 }, { label: "Steg", width: 25 }, { label: "Antal", width: 20, num: true }, { label: "Belopp", width: 25, num: true }]}
            rows={spec.progression.map((x, i) => ({ key: String(i), cells: [x.caseNumber, x.step, num(x.quantity), kr(x.amountOre)] }))}
            foot={["Summa", "", num(spec.progressionTotal.quantity), kr(spec.progressionTotal.amountOre)]}
          />
        </Sec>
      )}
      <Sec title="Fakturans rader">
        <Table
          cols={[
            { label: "Benämning", width: 40 }, { label: "Antal", width: 12, num: true }, { label: "Enhet", width: 10 }, { label: "À-pris", width: 18, num: true },
            { label: "Belopp", width: 20, num: true },
          ]}
          rows={[
            ...spec.rows.map((r, i) => ({ key: `r${i}`, cells: [r.text, num(r.quantity), r.unit, kr(r.unitPriceOre), kr(r.amountOre)] })),
            { key: "ex", cells: ["Summa exkl. moms", "", "", "", kr(spec.totalExVatOre)] },
            ...spec.vat.map((x) => ({ key: `m${x.rate}`, cells: [`Moms ${x.rate} %`, "", "", "", kr(x.vatOre)] })),
          ]}
          foot={["Summa inkl. moms", "", "", "", kr(spec.totalIncVatOre)]}
        />
      </Sec>
    </PdfDocument>
  );
}

/** Specifikationen som PDF (application/pdf). */
export async function renderSpecificationPdf(v: SpecificationView): Promise<Blob> {
  registerPdfFonts();
  return pdf(<SpecificationPdf v={v} />).toBlob();
}
