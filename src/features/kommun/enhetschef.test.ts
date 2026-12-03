// Kommunens enhetschef (Karims beslut 2026-12-02, SPEC §4): läser allt som handläggaren läser – för alla beställningar i avtalet –
// och aldrig något internt. Prövas i minnet med samma hanterare som appen (MemoryRuntime):
//   * varje beställning: enhetschefens svar (deltagarens sida, rapporterna, bonusanspråken) är samma projektion som den
//     beställande handläggarens – bara det som skriver (meddelanden, beslut, kvittens) och det olästa skiljer;
//   * nivåer, grupper, taggar, delmål, gruppaktiviteter, gruppmål, coachanteckningar, belopp och personnummer syns aldrig i
//     något svar i portalen – med Alla handläggare och med varje handläggare vald;
//   * veckorapporten om närvaro bara som närvarograd i procent (Karims beslut 2026-12-02), som för handläggaren.
// Behörigheten i databasen prövas i src/data/supabase/rls-parity.test.ts och kommunens vy i src/api/view-as.test.ts.
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/api/roles";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { Tables } from "@/data/schema";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});
const actor = (userId: string): Actor => listPersonas(rt.raw()).find((p) => p.actor.userId === userId)!.actor;
const q = (key: string, input: unknown, a: Actor) => rt.run("query", key, input, a) as Promise<unknown>;
const rows = <N extends keyof Tables>(n: N) => rt.raw().all(n) as readonly Tables[N][];
const SANNA = "k-sanna";
/** Avtalets handläggare som har beställt något. */
const caseworkers = () => [...new Set(rows("cases").filter((c) => c.contractId === "c-bot" && c.referrerId?.startsWith("k-") && c.referrerId !== SANNA).map((c) => c.referrerId!))].sort();

/** Det som skiljer mellan läsare: det som skriver och det olästa (räknas för den som läser). Allt annat ska vara lika. */
const READER_KEYS = new Set(["senderLabel", "isRecipient", "canWrite", "canDecide", "canAck", "canMessage", "canReveal", "unread", "unseen", "isNew", "acked", "ackedAt", "openedAt", "awaiting", "needsSnapshot", "mine"]);
function normalize(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(normalize);
  if (!x || typeof x !== "object") return x;
  return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([k]) => !READER_KEYS.has(k)).map(([k, v]) => [k, normalize(v)]));
}

describe("kommunens enhetschef läser samma projektion som den beställande handläggaren", () => {
  it("deltagarens sida i varje beställning i avtalet", async () => {
    const sanna = actor(SANNA);
    let n = 0;
    for (const c of rows("cases").filter((x) => x.contractId === "c-bot" && x.referrerId && x.referrerId !== SANNA)) {
      const own = await q("kommun.deltagare", { caseId: c.id }, actor(c.referrerId!));
      const seen = await q("kommun.deltagare", { caseId: c.id }, sanna);
      expect([c.id, normalize(seen)]).toEqual([c.id, normalize(own)]);
      if ((own as { kind?: string }).kind !== "denied") n++;
    }
    expect(n).toBeGreaterThan(10);
  });

  it("varje levererad rapport till en handläggare – också veckorapporten bara med närvarograden", async () => {
    const sanna = actor(SANNA);
    const list = (await q("kommun.rapporter", {}, sanna)) as { reports: { id: string }[] };
    expect(list.reports.length).toBeGreaterThan(0);
    let weekly = 0;
    for (const r of rows("reports").filter((x) => x.contractId === "c-bot" && x.deliveredAt && x.deliveredTo.length && !x.deliveredTo.includes(SANNA))) {
      const to = actor(r.deliveredTo[0]);
      const own = await q("rapporter.dokument", { reportId: r.id }, to);
      const seen = await q("rapporter.dokument", { reportId: r.id }, sanna);
      expect([r.id, normalize(seen)]).toEqual([r.id, normalize(own)]);
      // Inget som skriver i en annan handläggares rapport: ingen kvittens och ingen "Skriv till coachen".
      if ((seen as { ok?: boolean }).ok) expect((seen as { portal: { isRecipient: boolean; canMessage: boolean } }).portal, r.id).toMatchObject({ isRecipient: false, canMessage: false });
      if (r.kind === "weekly_attendance" && (seen as { ok?: boolean }).ok) {
        weekly++;
        // Bara närvarograden per deltagare: inga tillfällen, tider eller frånvaroorsaker.
        const doc = (seen as { doc: { customer?: boolean; sections: Record<string, unknown>[] } }).doc;
        expect(doc.customer, r.id).toBe(true);
        for (const x of doc.sections) expect(Object.keys(x).sort(), r.id).toEqual(["caseId", "caseNumber", "name", "rate", "restricted"]);
        expect(JSON.stringify(seen), r.id).not.toMatch(/absent_invalid|absent_valid|"reason"|"startsAt"/);
      }
    }
    expect(weekly).toBeGreaterThan(0);
  });

  it("varje bonusanspråk som kommunen ser – utan belopp, och beslutet bara i egna beställningar", async () => {
    const sanna = actor(SANNA);
    let n = 0;
    for (const b of rows("bonus_claims").filter((x) => x.contractId === "c-bot")) {
      const c = rows("cases").find((x) => x.id === b.caseId)!;
      if (!c.referrerId || c.referrerId === SANNA) continue;
      const own = await q("bonus.portal", { claimId: b.id }, actor(c.referrerId));
      const seen = await q("bonus.portal", { claimId: b.id }, sanna);
      expect([b.id, normalize(seen)]).toEqual([b.id, normalize(own)]);
      if (seen) {
        n++;
        expect((seen as { canDecide?: boolean }).canDecide ?? false, b.id).toBe(false);
      }
    }
    expect(n).toBeGreaterThan(0);
  });
});

describe("kommunens enhetschef ser aldrig något internt", () => {
  const MONEY = /\d[  ]kr(?![a-zåäö])|"(price|priceOre|amountOre|totalOre|capOre|unitPriceOre)"|BOT-BONUS-/i;
  const mark = () => {
    for (const g of rows("groupings")) rt.store.updateRow("groupings", g.id, { name: `HEMLIG-${g.id}`, description: `HEMLIG-BESKRIVNING-${g.id}`, category: g.category ? "HEMLIG-KATEGORI" : null });
    for (const g of rows("group_activities")) rt.store.updateRow("group_activities", g.id, { name: `HEMLIG-AKTIVITET-${g.id}`, goal: g.goal ? `HEMLIGT-GRUPPMÅL-${g.id}` : null });
    for (const g of rows("progress_goals")) rt.store.updateRow("progress_goals", g.id, { label: `HEMLIGT-DELMÅL-${g.id}` });
    for (const n of rows("case_notes")) rt.store.updateRow("case_notes", n.id, { body: `HEMLIG-ANTECKNING-${n.id}` });
  };
  const leak = (label: string, x: unknown) => {
    const s = JSON.stringify(x);
    expect(s, label).not.toMatch(/HEMLIG|grp-c-bot|groupingId|grouping_member|Nivå \d –|pg-c-bot|progressGoal|stepItem|Tränar/);
    expect(s, label).not.toMatch(MONEY);
    // Personnummer (ÅÅMMDD-XXXX eller ÅÅÅÅMMDD-XXXX) – aldrig, inte heller maskerat med siffror kvar.
    expect(s, label).not.toMatch(/(?<![\w-])(19|20)?\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[-+]\d{4}(?![\w-])/);
  };

  it("portalens alla svar – Alla handläggare och varje handläggare vald, varje deltagare, rapport och bonusanspråk", async () => {
    mark();
    const sanna = actor(SANNA);
    const choices = [{}, ...caseworkers().map((handlaggare) => ({ handlaggare }))];
    expect(choices.length).toBeGreaterThan(2);
    for (const f of choices) {
      for (const key of ["kommun.start", "kommun.deltagareLista", "kommun.rapporter"]) leak(`${key} ${JSON.stringify(f)}`, await q(key, f, sanna));
    }
    leak("kommun.handlaggare", await q("kommun.handlaggare", {}, sanna));
    leak("kommun.profil", await q("kommun.profil", {}, sanna));
    leak("kommun.bestallning", await q("kommun.bestallning", {}, sanna));
    for (const c of rows("cases").filter((x) => x.contractId === "c-bot")) {
      leak(`kommun.deltagare ${c.id}`, await q("kommun.deltagare", { caseId: c.id }, sanna));
      leak(`kommun.kvitto ${c.id}`, await q("kommun.kvitto", { caseId: c.id }, sanna));
    }
    for (const r of rows("reports").filter((x) => x.contractId === "c-bot")) leak(`rapporter.dokument ${r.id}`, await q("rapporter.dokument", { reportId: r.id }, sanna));
    for (const b of rows("bonus_claims").filter((x) => x.contractId === "c-bot")) leak(`bonus.portal ${b.id}`, await q("bonus.portal", { claimId: b.id }, sanna));
  });
});

describe("kommunens enhetschef: Att göra är bara det som är hennes att göra (granskningen 2026-12-02)", () => {
  type Start = { tasks: { id: string; caseId: string | null }[]; bonus: { claimId: string; canDecide: boolean }[] };
  const start = async (input: unknown) => (await q("kommun.start", input, actor(SANNA))) as Start;
  const CLAIM = "bonus-case-260027-3-1";
  const CASE = "case-260027";
  const task = (id: string, caseId: string): Tables["tasks"] => ({
    id, toRole: "kommun_enhetschef", toId: SANNA, fromId: "u-amira", createdAt: "2027-02-01T09:00", status: "open", kind: "customer_decision", caseIds: [caseId],
    text: "Behöver ert beslut", deviationId: null, emailId: null, responseId: null, month: null, doneAt: null, doneBy: null, doneNote: null,
  });

  it("andra handläggares anspråk som väntar på beslut står aldrig under Att göra – inte med Alla handläggare och inte med en handläggare vald", async () => {
    // Testdatats bonussteg 3 i BOT-26-0027 är Marias och väntar på beslut.
    expect(rows("cases").find((c) => c.id === CASE)?.referrerId).toBe("k-maria");
    expect(rows("bonus_claims").find((k) => k.id === CLAIM)?.status).toBe("submitted");
    const maria = (await q("kommun.start", {}, actor("k-maria"))) as Start;
    expect(maria.bonus.map((b) => b.claimId)).toContain(CLAIM);
    for (const input of [{}, { handlaggare: "k-maria" }]) {
      const d = await start(input);
      expect([input, d.bonus, d.tasks]).toEqual([input, [], []]);
    }
    // Anspråket syns för henne på deltagarens sida – men utan beslut.
    const detail = (await q("kommun.deltagare", { caseId: CASE }, actor(SANNA))) as { bonus: { claimId: string; canDecide: boolean }[] };
    expect(detail.bonus.find((b) => b.claimId === CLAIM)).toMatchObject({ canDecide: false });
  });

  it("hennes egna anspråk och uppgifter står under Att göra med Alla handläggare och med sig själv vald – aldrig med en annan handläggare vald", async () => {
    // Beställningen blir Sannas egen, och Miljonbemanning ger henne en uppgift om den.
    rt.store.updateRow("cases", CASE, { referrerId: SANNA });
    rt.store.insertRow("tasks", task("task-t-sanna", CASE));
    for (const input of [{}, { handlaggare: SANNA }]) {
      const d = await start(input);
      expect([input, d.bonus.map((b) => [b.claimId, b.canDecide])]).toEqual([input, [[CLAIM, true]]]);
      expect([input, d.tasks.map((t) => t.id)]).toEqual([input, ["task-t-sanna"]]);
    }
    const other = await start({ handlaggare: "k-maria" });
    expect([other.bonus, other.tasks]).toEqual([[], []]);
  });
});
