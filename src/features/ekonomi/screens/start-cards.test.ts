// Att åtgärda på Fakturering (/ekonomi): preskriptionsrisken är sidans röda ämne och tiden står en gång per rad (Karims
// designregel 2026-11-27: inga dubbletter av tid eller status). Körs mot testdatat (demoklockan 1 februari 2027 kl. 09.12)
// genom samma execute() som appen och prototypen. attAtgardaRows tar bort tiden ur anmärkningarna med samma ordalydelse som
// invoiceTodos (../todo.ts) – testet fångar om ordalydelsen ändras där.
import { beforeEach, describe, expect, it } from "vitest";
import type { ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import "@/api/handlers";
import type { Actor } from "@/api/roles";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import type { Tables } from "@/data/schema";
import { createSeed, DEMO_START } from "@/data/seed";
import { ekoStart, type BillingStartView } from "../api";
import { attAtgardaRows } from "./start-cards";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});
const lars = (): Actor => listPersonas(rt.raw()).find((x) => x.actor.userId === "u-lars" && x.actor.role === "ekonom")!.actor;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const q = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
const text = (r: { when: string | null; status: { text: string } | null; notes: string[] }) => [r.when, r.status?.text, ...r.notes].join("\n");
const count = (s: string, x: string) => s.split(x).length - 1;

describe("Att åtgärda på Fakturering", () => {
  it("januarifakturan: Fortnox-dagen står en gång – i tiden, inte också i anmärkningen", async () => {
    const v = await q(ekoStart, {}, lars());
    const jan = attAtgardaRows(v, DEMO_START).find((r) => r.todo.title === "Faktura januari 2027")!;
    expect(jan.when).toBe("Senast ons 3 feb kl. 16.00");
    expect(count(text(jan), "3 feb")).toBe(1);
    expect(jan.notes.find((n) => n.startsWith("129 rader"))).toMatch(/^129 rader · 357 veckor · 4 bonussteg · 528[  ]932[  ]kr exkl\. moms · stoppad\.$/);
    // Fem dagar kvar – ingen status under tiden.
    expect(jan.status).toBeNull();
  });

  it("decemberfakturan: preskriptionsrisken är radens status (röd klocka) och dagen står en gång", async () => {
    const v = await q(ekoStart, {}, lars());
    const dec = attAtgardaRows(v, DEMO_START).find((r) => r.todo.title === "Tilläggsfaktura 2 · december 2026")!;
    expect(dec.when).toBe("Senast lör 6 feb");
    expect(dec.status).toEqual({ text: "Preskriptionsrisk", tone: "urgent" });
    expect(count(text(dec), "6 feb")).toBe(1);
    expect(dec.notes.filter((n) => n.startsWith("Preskriptionsrisk BOT-26-01"))).toHaveLength(2);
    for (const n of dec.notes) expect(n).not.toContain("preskriberas");
  });

  it("ett andra ärende som preskriberas senare behåller sin dag i anmärkningen", async () => {
    const v = await q(ekoStart, {}, lars());
    const [a, b] = v.unbilled.rows.filter((u) => u.invoiceId);
    const later: BillingStartView = {
      ...v,
      unbilled: { ...v.unbilled, rows: v.unbilled.rows.map((u) => (u === b ? { ...u, presc: "2027-02-20", left: 19 } : u)) },
    };
    const dec = attAtgardaRows(later, DEMO_START).find((r) => r.todo.invoiceId === a.invoiceId)!;
    expect(dec.when).toBe("Senast lör 6 feb");
    expect(dec.notes.find((n) => n.startsWith(`Preskriptionsrisk ${a.caseNumber}:`))).not.toContain("preskriberas");
    expect(dec.notes.find((n) => n.startsWith(`Preskriptionsrisk ${b.caseNumber}:`))).toContain("preskriberas 20 feb 2027 (om 19 dagar)");
  });

  it("passerad tid går före preskriptionsrisken: Försenad med röd varning", async () => {
    const v = await q(ekoStart, {}, lars());
    const dec = attAtgardaRows(v, "2027-02-08T09:00").find((r) => r.todo.title === "Tilläggsfaktura 2 · december 2026")!;
    expect(dec.status?.tone).toBe("late");
    expect(dec.status?.text).toMatch(/^Försenad /);
  });
});
