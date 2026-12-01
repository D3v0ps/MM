// Kommundel i beställningen (Karims beslut 2026-11-25, migration 0046) mot testdatat i minnet med demoklockan. Kommunen väljer
// kommundel i portalen (obligatoriskt när avtalet har kommundelar), Miljonbemanning registrerar den (valfritt, förifylld ur mejlet)
// och ändrar den på deltagarkortet. Enheten får aldrig se ut som ett personnummer. Kompletteringar för bara in en kommundel när
// ärendet saknar en, och "Saknas: kommundel" i inkorgen försvinner när Miljonbemanning har satt den. Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor, Role } from "@/api/roles";
import { ApiError } from "@/api/server";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { Tables } from "@/data/schema";
import type { InboxItemDetail, InboxList, RegisterForm } from "@/features/inkorg/api";
import type { KomCaseResult, KomOrderForm } from "@/features/kommun/api";
import { DISTRICT_REQUIRED, DISTRICT_UNKNOWN, UNIT_PNR, type CaseCardResult } from "./api";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});
const as = (userId: string, role?: Role): Actor => {
  const p = listPersonas(rt.raw()).find((x) => x.actor.userId === userId && (!role || x.actor.role === role));
  if (!p) throw new Error(`Ingen testperson ${userId}`);
  return p.actor;
};
type Res = { ok: boolean; error?: string; message?: string } & Record<string, unknown>;
const cmd = (key: string, input: unknown, actor: Actor) => rt.run("command", key, input, actor) as Promise<Res>;
const query = <T,>(key: string, input: unknown, actor: Actor) => rt.run("query", key, input, actor) as Promise<T>;
const maria = () => as("k-maria", "kommun_handlaggare");
const sara = () => as("u-sara", "samordnare");
const johan = () => as("u-johan", "avtalsansvarig");
const amira = () => as("u-amira", "coach");
const lars = () => as("u-lars", "ekonom");
const karin = () => as("u-karin", "chef");
const caseRow = (id: string) => rt.raw().get("cases", id)!;
const audits = (action: string, entityId?: string) => (rt.raw().all("audit_log") as readonly Tables["audit_log"][]).filter((l) => l.action === action && (!entityId || l.entityId === entityId));

/** Kommunens beställning (portalen) – påhittade uppgifter. */
const ORDER = {
  source: "portal" as const, firstName: "Kim", lastName: "Testsson", pnr: "19900303-1234", phone: "070-000 00 00", referrerUnit: "Arbetsmarknadsenheten Alby",
  priorAssessment: "no" as const, desiredStart: "2027-02-15", orderPeriodMonths: 6, primaryArea: "G", homeDistrict: "fittja",
};
const NADIA = "case-260143";

describe("beställningen: kommundel och enhet", () => {
  it("kommunens formulär: listan per område ur avtalet; kommundelen krävs och ska finnas i listan; den sparas på ärendet med födelseåret", async () => {
    const form = await query<KomOrderForm>("kommun.bestallning", {}, maria());
    expect(form.districts.map((g) => [g.label, g.options.map((o) => o.label)])).toEqual([
      ["Norra Botkyrka", ["Alby", "Fittja", "Hallunda", "Norsborg"]],
      ["Södra Botkyrka", ["Grödinge", "Storvreten", "Tullinge", "Tumba", "Vårsta"]],
      ["Utanför Botkyrka", ["Utanför Botkyrka"]],
    ]);
    expect(await cmd("arenden.caseCreate", { ...ORDER, homeDistrict: undefined }, maria())).toMatchObject({ ok: false, error: "district", message: DISTRICT_REQUIRED });
    expect(await cmd("arenden.caseCreate", { ...ORDER, homeDistrict: "" }, maria())).toMatchObject({ ok: false, error: "district", message: DISTRICT_REQUIRED });
    expect(await cmd("arenden.caseCreate", { ...ORDER, homeDistrict: "rinkeby" }, maria())).toMatchObject({ ok: false, error: "district", message: DISTRICT_UNKNOWN });
    const res = await cmd("arenden.caseCreate", ORDER, maria());
    expect(res).toMatchObject({ ok: true });
    const c = caseRow(res.caseId as string);
    expect(c.homeDistrict).toBe("fittja");
    expect(rt.raw().get("persons", c.personId)!.birthYear).toBe(1990);
    // Revisionsloggen och ordererkännandet har aldrig kommundelen eller födelseåret.
    expect(JSON.stringify(audits("case.created", c.id))).not.toMatch(/fittja|1990/i);
  });

  it("en enhet som ser ut att innehålla ett personnummer: nej i portalen (unit), vid ändring (unit) och i registreringen (referrer)", async () => {
    expect(await cmd("arenden.caseCreate", { ...ORDER, referrerUnit: "Enheten 900303-1234" }, maria())).toMatchObject({ ok: false, error: "unit", message: UNIT_PNR });
    const mine = rt.raw().all("cases").find((c) => c.referrerId === "k-maria" && c.status === "acknowledged")!;
    expect(await cmd("arenden.caseUpdate", { caseId: mine.id, patch: { referrerUnit: "Ring 19900303-1234" } }, maria())).toMatchObject({ ok: false, error: "unit", message: UNIT_PNR });
    expect(await cmd("arenden.caseUpdate", { caseId: mine.id, patch: { referrerUnit: "Jobbcenter Alby" } }, maria())).toMatchObject({ ok: true });
    const phone = {
      channel: "phone" as const, receivedAt: "2027-02-01T08:30", referrerId: null, referrerName: "Anna Ny", referrerEmail: "anna.ny@botkyrka.se", referrerUnit: "Tumba 19900303-1234",
      referrerPhone: "08-530 000 00", firstName: "Test", lastName: "Telefonsson", pnr: "19930303-1111", phone: "070-000 00 00", email: "", city: "", address: null,
      preferredContact: "sms" as const, desiredStart: "2027-02-15", orderPeriodMonths: 6, plannedEnd: null, orderPeriodReason: null, priorAssessment: "no" as const, background: "",
      buyerReference: "", attachmentIds: [],
    };
    expect(await cmd("inkorg.register", phone, sara())).toMatchObject({ ok: false, error: "referrer", message: UNIT_PNR });
    // Registreringen: kommundelen är valfri för Miljonbemanning, men ska finnas i listan.
    expect(await cmd("inkorg.register", { ...phone, referrerUnit: "Arbetsmarknadsenheten Tumba", homeDistrict: "rinkeby" }, sara())).toMatchObject({ ok: false, error: "district" });
    const ok = await cmd("inkorg.register", { ...phone, referrerUnit: "Arbetsmarknadsenheten Tumba", homeDistrict: "" }, sara());
    expect(ok).toMatchObject({ ok: true });
    expect(caseRow(ok.caseId as string).homeDistrict).toBeNull();
    const withDistrict = await cmd("inkorg.register", { ...phone, pnr: "19930303-2222", referrerUnit: "Arbetsmarknadsenheten Tumba", homeDistrict: "tullinge" }, sara());
    expect(caseRow(withDistrict.caseId as string).homeDistrict).toBe("tullinge");
    const form = await query<RegisterForm>("inkorg.registerForm", {}, sara());
    expect(form.districts.flatMap((g) => g.options.map((o) => o.value))).toContain("tullinge");
  });
});

describe("deltagarkortet: Kommundel under Deltagaren", () => {
  it("samordnaren, avtalsansvarig och coachen ser och ändrar – loggat som case.updated med fältet, aldrig värdet", async () => {
    const card = await query<CaseCardResult>("arenden.kort", { caseId: NADIA }, amira());
    if (card.kind !== "ok") throw new Error(card.kind);
    expect(card.homeDistrict).toMatchObject({ key: caseRow(NADIA).homeDistrict });
    expect(card.homeDistrict!.options!.map((g) => g.label)).toEqual(["Norra Botkyrka", "Södra Botkyrka", "Utanför Botkyrka"]);
    for (const [actor, key] of [[amira(), "alby"], [sara(), "hallunda"], [johan(), "varsta"]] as const) {
      expect(await cmd("arenden.kommundel", { caseId: NADIA, homeDistrict: key }, actor)).toEqual({ ok: true, changed: true });
      expect(caseRow(NADIA).homeDistrict).toBe(key);
    }
    expect(await cmd("arenden.kommundel", { caseId: NADIA, homeDistrict: "varsta" }, johan())).toEqual({ ok: true, changed: false });
    expect(await cmd("arenden.kommundel", { caseId: NADIA, homeDistrict: "rinkeby" }, amira())).toMatchObject({ ok: false, error: "district" });
    const logs = audits("case.updated", NADIA).filter((l) => JSON.stringify(l.details).includes("homeDistrict"));
    expect(logs.map((l) => l.details)).toEqual([{ fields: ["homeDistrict"] }, { fields: ["homeDistrict"] }, { fields: ["homeDistrict"] }]);
    expect(JSON.stringify(logs)).not.toMatch(/alby|hallunda|varsta/);
    const after = await query<CaseCardResult>("arenden.kort", { caseId: NADIA }, sara());
    if (after.kind !== "ok") throw new Error(after.kind);
    expect(after.homeDistrict).toMatchObject({ key: "varsta", label: "Vårsta" });
  });

  it("ekonomen, chefen och kommunen ändrar inte; chefen ser kommundelen utan Ändra; kommunens kort visar den", async () => {
    for (const actor of [lars(), karin(), maria()]) {
      await expect(cmd("arenden.kommundel", { caseId: NADIA, homeDistrict: "alby" }, actor)).rejects.toBeInstanceOf(ApiError);
    }
    const chef = await query<CaseCardResult>("arenden.kort", { caseId: NADIA }, karin());
    if (chef.kind !== "ok") throw new Error(chef.kind);
    expect(chef.homeDistrict?.options).toBeNull();
    await cmd("arenden.kommundel", { caseId: NADIA, homeDistrict: "grodinge" }, amira());
    const kom = await query<KomCaseResult>("kommun.deltagare", { caseId: NADIA }, maria());
    if (kom.kind !== "ok") throw new Error(kom.kind);
    expect(kom.case.homeDistrictName).toBe("Grödinge");
    await cmd("arenden.kommundel", { caseId: NADIA, homeDistrict: null }, amira());
    const none = await query<KomCaseResult>("kommun.deltagare", { caseId: NADIA }, maria());
    if (none.kind !== "ok") throw new Error(none.kind);
    expect(none.case.homeDistrictName).toBe("Inte angiven");
  });

  it("ett avtal utan kommundelar: ingen rad på korten och ingen fråga i formuläret", async () => {
    const c = rt.raw().get("contracts", caseRow(NADIA).contractId)!;
    const { districts: _d, ...config } = c.config;
    void _d;
    rt.store.updateRow("contracts", c.id, { config } as never);
    const card = await query<CaseCardResult>("arenden.kort", { caseId: NADIA }, amira());
    if (card.kind !== "ok") throw new Error(card.kind);
    expect(card.homeDistrict).toBeNull();
    expect((await query<KomOrderForm>("kommun.bestallning", {}, maria())).districts).toEqual([]);
    const kom = await query<KomCaseResult>("kommun.deltagare", { caseId: NADIA }, maria());
    if (kom.kind !== "ok") throw new Error(kom.kind);
    expect(kom.case.homeDistrictName).toBeNull();
    // Kommunen skickar ingen kommundel – och kan inte skicka en.
    expect(await cmd("arenden.caseCreate", { ...ORDER, homeDistrict: undefined }, maria())).toMatchObject({ ok: true });
    expect(await cmd("arenden.caseCreate", { ...ORDER, pnr: "19900303-2345", homeDistrict: "fittja" }, maria())).toMatchObject({ ok: false, error: "district" });
  });
});

describe("avropsinkorgen: kompletteringen och Saknas: kommundel", () => {
  const mail = (id: string) => rt.raw().get("inbound_emails", id)!;

  it("en komplettering för in kommundelen bara när ärendet saknar en", async () => {
    const caseId = mail("em-103").caseId!;
    rt.store.updateRow("inbound_emails", "em-103", { extracted: { ...mail("em-103").extracted, homeDistrict: "tumba" } });
    rt.store.updateRow("cases", caseId, { homeDistrict: null });
    const res = await cmd("inkorg.emailApplySupplement", { emailId: "em-103" }, sara());
    expect(res).toMatchObject({ ok: true });
    expect(res.fields).toContain("homeDistrict");
    expect(caseRow(caseId).homeDistrict).toBe("tumba");
  });

  it("en kommundel som redan finns skrivs aldrig över av ett mejl", async () => {
    const caseId = mail("em-103").caseId!;
    rt.store.updateRow("inbound_emails", "em-103", { extracted: { ...mail("em-103").extracted, homeDistrict: "tumba" } });
    rt.store.updateRow("cases", caseId, { homeDistrict: "alby" });
    const res = await cmd("inkorg.emailApplySupplement", { emailId: "em-103" }, sara());
    expect(res).toMatchObject({ ok: true });
    expect(res.fields).not.toContain("homeDistrict");
    expect(caseRow(caseId).homeDistrict).toBe("alby");
  });

  it("Saknas: kommundel försvinner ur rubriken, listans rad och tolkningen när Miljonbemanning har satt den", async () => {
    const em = mail("em-102");
    rt.store.updateRow("inbound_emails", "em-102", { missingFields: [...em.missingFields, "homeDistrict"], extracted: { ...em.extracted, homeDistrict: "" } });
    rt.store.updateRow("cases", em.caseId!, { homeDistrict: null });
    const row = async () => (await query<InboxList>("inkorg.list", {}, sara())).rows.find((r) => r.emailId === "em-102")!;
    const item = async () => (await query<InboxItemDetail>("inkorg.item", { id: "em-102" }, sara())) as unknown as { body: { missing: { title: string } | null; parsed: { groups: { fields: { key: string; state: string }[] }[] } | null } };
    const fieldState = async () => (await item()).body.parsed!.groups.flatMap((g) => g.fields).find((f) => f.key === "homeDistrict")?.state ?? null;
    expect((await row()).missing).toContain("kommundel");
    expect((await item()).body.missing!.title).toContain("kommundel");
    expect(await fieldState()).toBe("missing");
    expect(await cmd("arenden.kommundel", { caseId: em.caseId!, homeDistrict: "norsborg" }, sara())).toMatchObject({ ok: true });
    expect((await row()).missing).not.toContain("kommundel");
    expect((await item()).body.missing?.title ?? "").not.toContain("kommundel");
    expect(await fieldState()).not.toBe("missing");
  });
});
