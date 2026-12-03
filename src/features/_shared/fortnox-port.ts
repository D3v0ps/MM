// Porten till Fortnox (SPEC §7.15). Hanterarna når Fortnox bara via ctx.fortnox – aldrig en klient direkt. Isomorf.
//   Minnesläget (prototypen, utvecklingsläget, e2e): simulerad port (createSimulatedFortnox). "Skapa i Fortnox" sätter
//   statusen i Miljonmatch och fakturanumret räknas fram (fortnoxNumber i src/core/billing.ts). Inga anrop utanför.
//   Supabase-läget (testmiljön, produktion): ingen port förrän en riktig klient finns (beslut 2026-10-08, pengasäkerhet) –
//   ctx.fortnox saknas, knapparna döljs och ekonomen skapar fakturan i Fortnox för hand och markerar den som manuellt
//   fakturerad (ekonomi.billingMarkManual). Ingen status, inget nummer och ingen logg "skapad i Fortnox" utan port.
//
// Karims beslut 2026-12-03 (H): fakturan i Fortnox har en rad per artikel – deltagarveckorna per avtalsområde och progressionen per
// steg (src/features/ekonomi/specification.ts articleRows) – och specifikationen per ärendenummer som bilaga (PDF, attachFile). Raderna
// per ärende stannar i appen. Den riktiga klienten ska prövas mot Fortnox innan skarp drift: att raderna, fakturatexten, Er referens
// och bilagan (Fortnox arkiv och kopplingen till fakturan) hamnar rätt (docs/DRIFT.md).
import type { Ctx } from "@/api/server";
import { fortnoxNumber } from "@/core/billing";
import type { MonthKey } from "@/core/time";

/** En rad på fakturan i Fortnox (en artikel). Belopp i öre, exkl. moms. */
export type FortnoxInvoiceRow = { articleNo: string; description: string; quantity: number; unit: string; unitPriceOre: number; vatRate: number };
export type FortnoxInvoice = {
  /** Idempotensnyckeln (avtal, månad och grupp) – en omkörning skapar aldrig en dubblett. */
  idempotencyKey: string;
  month: MonthKey;
  groupingKey: string;
  /** Er referens (beställarreferensen, Peppol BuyerReference). */
  buyerReference: string | null;
  /** Ert ordernummer (bara kommunens inköpsordernummer, annars tomt). */
  purchaseOrderNumber: string;
  /** Fakturatexten (Peppol BT-22). */
  text: string;
  rows: readonly FortnoxInvoiceRow[];
};
/** Bilagan: filnamnet och PDF:en, som byggs först när porten behöver den. */
export type FortnoxAttachment = { filename: string; mime: "application/pdf"; render: () => Promise<Uint8Array> };

export type FortnoxPort = {
  /** "simulated" = minnesläget. En riktig klient får ett eget värde när den byggs (och skärmarnas texter följer med). */
  provider: "simulated";
  /** Skapa fakturan som ej bokfört utkast med raderna per artikel. Svarar med fakturanumret i Fortnox. */
  createInvoice(invoice: FortnoxInvoice): Promise<{ documentNumber: string }>;
  /** Bifoga en fil (specifikationen) till fakturan. */
  attachFile(documentNumber: string, file: FortnoxAttachment): Promise<{ fileId: string }>;
};

/** Det den simulerade porten har tagit emot – bara för testerna (raderna och bilagans filnamn, aldrig innehållet). */
export type SimulatedFortnoxCall =
  | { kind: "invoice"; documentNumber: string; invoice: FortnoxInvoice }
  | { kind: "attachment"; documentNumber: string; filename: string };

/**
 * Den simulerade porten (minnesläget). Gör inga anrop utanför: fakturanumret räknas fram (samma nummer varje gång för samma faktura)
 * och bilagan byggs inte (bara filnamnet sparas). calls = det porten har tagit emot.
 */
export function createSimulatedFortnox(): FortnoxPort & { calls: SimulatedFortnoxCall[] } {
  const calls: SimulatedFortnoxCall[] = [];
  return {
    provider: "simulated",
    calls,
    async createInvoice(invoice) {
      const documentNumber = fortnoxNumber(null, invoice.month, invoice.groupingKey);
      calls.push({ kind: "invoice", documentNumber, invoice });
      return { documentNumber };
    },
    async attachFile(documentNumber, file) {
      calls.push({ kind: "attachment", documentNumber, filename: file.filename });
      return { fileId: `sim-${documentNumber}-${file.filename}` };
    },
  };
}

/** true = Fortnox är inte kopplat i körläget (ctx.fortnox saknas). */
export const fortnoxOff = (ctx: Pick<Ctx, "fortnox">): boolean => !ctx.fortnox;

/** Hanterarnas svar (felkoden fortnox_off) när Fortnox inte är kopplat. */
export const FORTNOX_OFF_ERROR = "Fortnox är inte kopplat ännu. Fakturan skapas i Fortnox för hand och markeras här som manuellt fakturerad.";
/** Skärmarnas text (fakturakörningen och kortet Fortnox-synk) när Fortnox inte är kopplat. */
export const FORTNOX_OFF_TEXT = "Fortnox är inte kopplat ännu. Skapa fakturan i Fortnox och välj Markera som manuellt fakturerad här.";
