// Behörighet i minnesläget (policy.ts) – samma fall som RLS-testerna i Postgres ska täcka (CLAUDE.md "RLS-tester per roll"):
// kommunanvändare ser bara sina ärenden, ekonom ser inga coachanteckningar, coach och handledare ser alla ärenden i avtalet
// (beslut 2026-10-09 – tilldelningen styr notiser, påminnelser och Mina ärenden, inte åtkomsten), skyddade ärenden syns
// bara för namngivna – plus pulssvar, notiser, revisionslogg, utskick och skrivregler.
// Beslut 2026-10-07: kommunen har bara rollen handläggare (kommunens chef är borttagen), och skyddet för skyddade
// personuppgifter är vilande – testdatat har inga skyddade personer, så testerna av spärren slår på den själva (withProtected).
import { describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, type Actor, type Role } from "@/api/roles";
import { actorFor, listPersonas, personaFor } from "./actors";
import { MemoryRepo, MemoryStore, PolicyError, UniqueError } from "./memory";
import { canReadRow, POLICIES } from "./policy";
import { createSeed } from "./seed";
import { TABLE_NAMES, UNIQUE_KEYS, type AppRepo, type Tables } from "./schema";

const store = new MemoryStore<Tables>(createSeed());
const raw = store.raw();
const repoFor = (actor: Actor, s = store) => new MemoryRepo<Tables>(s, actor, POLICIES) as unknown as AppRepo;
const who = (userId: string, role?: Role) => {
  const a = actorFor(raw, userId, role);
  if (!a) throw new Error(`Ingen aktör ${userId}`);
  return a;
};
const tagged = (t: string) => raw.all("demo_tags").find((x) => x.tag === t)!.entityIds[0];
const all = <N extends keyof Tables>(name: N) => raw.all(name) as readonly Tables[N][];
const count = (actor: Actor, name: keyof Tables) => repoFor(actor).table(name).count();
/**
 * Testdatat med skyddade personuppgifter påslagna för personen i ärendet "skyddad" (Omars beställning, huvudcoach Erik).
 * Spärren är vilande sedan 2026-10-07 men ligger kvar i policyn som spegel av RLS – här bevisas att den fortfarande fungerar.
 */
const withProtected = (s = new MemoryStore<Tables>(createSeed())) => {
  s.updateRow("persons", s.getRow("cases", tagged("skyddad"))!.personId, { protectedIdentity: true });
  return s;
};
const PSTORE = withProtected();

const MARIA = who("k-maria");
const LARS = who("u-lars");
/**
 * Rollen handledare är vilande (Karims beslut 2026-10-09): ingen har den – Petra är coach i testdatat. Aktören byggs här så att
 * reglerna för rollen i policy.ts (= RLS) fortfarande prövas och kan slås på igen utan migration.
 */
const PETRA: Actor = { userId: "u-petra", role: "handledare", contractIds: ["c-bot"], customerUnit: null };
const AMIRA = who("u-amira");
const ERIK = who("u-erik");
const SARA = who("u-sara");
const JOHAN = who("u-johan");
const KARIN = who("u-karin");
const ROBIN = who("u-robin");
const OMAR = who("k-omar");
const DELTAGARE = who("deltagare");

/** Tabeller med coachens anteckningar och bedömningar. */
const NOTE_TABLES = ["check_ins", "intake_assessments", "monthly_assessments", "monthly_plans", "deviations", "consents"] as const;

describe("rollval (0027, beslut 2026-10-08): den valda rollen styr aktören – bara med medlemskap, bara den egna raden", () => {
  /** Johan får en andra roll (samordnare) i avtalet. */
  const withTwoRoles = () => {
    const s = new MemoryStore<Tables>(createSeed());
    s.insertRow("memberships", { id: "u-johan:c-bot:samordnare", userId: "u-johan", contractId: "c-bot", role: "samordnare", customerUnit: null });
    return s;
  };
  it("utan val: medlemskapet med lägst id; med val: den valda rollen; ett val utan medlemskap ignoreras", () => {
    const s = withTwoRoles();
    expect(actorFor(s.raw(), "u-johan")?.role).toBe("avtalsansvarig"); // "u-johan:c-bot" < "u-johan:c-bot:samordnare"
    s.insertRow("role_choices", { id: "u-johan", userId: "u-johan", role: "samordnare", chosenAt: "2027-02-01T09:12" });
    expect(actorFor(s.raw(), "u-johan")?.role).toBe("samordnare");
    expect(personaFor(s.raw(), "u-johan")?.actor.role).toBe("samordnare");
    expect(actorFor(s.raw(), "u-johan", "avtalsansvarig")?.role).toBe("avtalsansvarig"); // en angiven roll vinner (testpersonens val)
    s.updateRow("role_choices", "u-johan", { role: "coach" });
    expect(actorFor(s.raw(), "u-johan")?.role).toBe("avtalsansvarig");
  });
  it("bara den egna raden läses och skrivs, id = userId och rollen måste finnas bland medlemskapen", async () => {
    const s = withTwoRoles();
    s.insertRow("role_choices", { id: "u-johan", userId: "u-johan", role: "samordnare", chosenAt: "2027-02-01T09:12" });
    const johan = who("u-johan", "avtalsansvarig");
    const sara = who("u-sara");
    expect(await repoFor(johan, s).table("role_choices").count()).toBe(1);
    expect(await repoFor(sara, s).table("role_choices").count()).toBe(0);
    expect(await repoFor(ROBIN, s).table("role_choices").count()).toBe(0); // inte ens admin läser andras val
    await expect(repoFor(sara, s).table("role_choices").update("u-johan", { role: "coach" })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(sara, s).table("role_choices").insert({ id: "u-sara", userId: "u-sara", role: "coach", chosenAt: "2027-02-01T09:13" })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(sara, s).table("role_choices").insert({ id: "x", userId: "u-sara", role: "samordnare", chosenAt: "2027-02-01T09:13" })).rejects.toBeInstanceOf(PolicyError);
    await repoFor(sara, s).table("role_choices").insert({ id: "u-sara", userId: "u-sara", role: "samordnare", chosenAt: "2027-02-01T09:13" });
    expect(await repoFor(sara, s).table("role_choices").count()).toBe(1);
    await expect(repoFor(johan, s).table("role_choices").update("u-johan", { role: "coach" })).rejects.toBeInstanceOf(PolicyError);
    await repoFor(johan, s).table("role_choices").update("u-johan", { role: "avtalsansvarig" });
    expect(s.getRow("role_choices", "u-johan")?.role).toBe("avtalsansvarig");
  });
});

describe("testpersoner (actors.ts)", () => {
  it("standardpersonen för varje roll först, i prototypens ordning, sedan övriga användare", () => {
    const ps = listPersonas(raw);
    expect(ps.filter((p) => p.isDefaultForRole).map((p) => `${p.actor.userId}:${p.actor.role}`)).toEqual([
      "u-sara:samordnare", "u-johan:avtalsansvarig", "u-amira:coach", "u-karin:chef", "u-lars:ekonom", "u-robin:admin",
      "k-maria:kommun_handlaggare", "k-sanna:kommun_enhetschef", "deltagare:deltagare",
    ]);
    // Rollen handledare är borttagen (beslut 2026-10-09): Petra, David och Hanna är coacher; ingen testperson har rollen.
    expect(ps.slice(9).map((p) => `${p.actor.userId}:${p.actor.role}`)).toEqual([
      "u-erik:coach", "u-leila:coach", "u-mats:coach", "u-sofia:coach", "u-petra:coach", "u-david:coach", "u-hanna:coach",
      "k-ahmed:kommun_handlaggare", "k-linda:kommun_handlaggare", "k-omar:kommun_handlaggare",
    ]);
    expect(ps.every((p, i) => p.isDefaultForRole === i < 9)).toBe(true);
    expect(ps.some((p) => p.actor.role === "handledare")).toBe(false);
    expect(actorFor(raw, "u-petra", "handledare")).toBeNull();
  });
  it("aktören får avtal och kommunens enhet från medlemskapen (aldrig från profilen, som handläggaren skriver själv)", () => {
    expect(JOHAN).toEqual({ userId: "u-johan", role: "avtalsansvarig", contractIds: ["c-bot"], customerUnit: null });
    expect(MARIA).toEqual({ userId: "k-maria", role: "kommun_handlaggare", contractIds: ["c-bot"], customerUnit: "Arbetsmarknadsenheten Alby" });
    // Kommunens chef är borttagen (beslut 2026-10-07): k-eva finns inte i testdatat.
    expect(actorFor(raw, "k-eva")).toBeNull();
    expect(DELTAGARE).toEqual({ userId: "deltagare", role: "deltagare", contractIds: [], customerUnit: null });
    expect(actorFor(raw, "u-amira", "chef")).toBeNull();
  });
  it("sessionens användare: namn, titel, e-post, organisation och enhet – deltagaren har ingen e-post", () => {
    const ps = listPersonas(raw);
    expect(ps.find((p) => p.actor.userId === "k-maria")!.user).toEqual({ id: "k-maria", name: "Maria Ekdahl", title: "Handläggare", email: "maria.ekdahl@botkyrka.se", orgName: "Botkyrka kommun", unit: "Arbetsmarknadsenheten Alby" });
    expect(ps.find((p) => p.actor.userId === "u-amira")!).toMatchObject({ user: { name: "Amira Haddad", orgName: "Miljonbemanning AB" }, roleDescription: "Min vecka: närvaro, avstämningar, månadsbedömningar och rapporter." });
    expect(ps.find((p) => p.actor.role === "deltagare")!.user.email).toBe("");
    expect(personaFor(raw, "u-johan")!.actor.role).toBe("avtalsansvarig");
    expect(personaFor(raw, "okänd")).toBeNull();
  });
});

describe("alla tabeller har en regel (neka som standard)", () => {
  it("POLICIES täcker varje tabell med läs- och skrivregel", () => {
    for (const n of TABLE_NAMES) {
      expect([n, typeof POLICIES[n]?.read]).toEqual([n, "function"]);
      expect([n, typeof POLICIES[n]?.write]).toEqual([n, "function"]);
    }
  });
  it("deltagaren (pulslänk utan inloggning) läser ingenting med personuppgifter", async () => {
    for (const n of TABLE_NAMES) {
      if (n === "holidays" || n === "demo_tags") continue;
      expect([n, await count(DELTAGARE, n)]).toEqual([n, 0]);
    }
  });
});

describe("kommunens handläggare ser bara sina ärenden", () => {
  it("ärenden, personer och team bara där hon är beställare", async () => {
    const cases = await repoFor(MARIA).table("cases").list();
    expect(cases).toHaveLength(71);
    expect(cases.every((c) => c.referrerId === "k-maria")).toBe(true);
    const own = new Set(cases.map((c) => c.id));
    const persons = await repoFor(MARIA).table("persons").list();
    expect(persons.length).toBe(new Set(cases.map((c) => c.personId)).size);
    expect((await repoFor(MARIA).table("case_team").list()).every((t) => own.has(t.caseId))).toBe(true);
    // Någon annans ärende går inte att hämta med id
    const other = all("cases").find((c) => c.referrerId === "k-ahmed")!;
    expect(await repoFor(MARIA).table("cases").get(other.id)).toBeNull();
    expect(await repoFor(MARIA).table("persons").get(other.personId)).toBeNull();
  });
  it("aldrig coachanteckningar, bedömningar, pulssvar, flaggor, revisionslogg eller interna regler", async () => {
    for (const n of [...NOTE_TABLES, "pulse_invites", "pulse_responses", "alerts", "alert_acks", "kpi_snapshots", "deadlines", "audit_log", "outbound_messages",
      "org_settings", "inbound_emails", "billing_runs", "invoice_drafts", "ai_runs"] as const) {
      expect([n, await count(MARIA, n)]).toEqual([n, 0]);
    }
  });
  it("bara levererade rapporter till henne", async () => {
    const reps = await repoFor(MARIA).table("reports").list();
    const expected = all("reports").filter((r) => r.deliveredAt && (r.deliveredTo.includes("k-maria") || r.recipientUserId === "k-maria"));
    expect(reps.map((r) => r.id).sort()).toEqual(expected.map((r) => r.id).sort());
    expect(reps.length).toBeGreaterThan(100);
    // Veckorapporten som väntar på närvaro och beställarrapportens utkast syns inte
    expect(reps.some((r) => r.status === "waiting" || r.status === "draft")).toBe(false);
    expect(reps.some((r) => r.kind === "customer_summary")).toBe(false);
    // pick: samma rader som list (samma regel), men bara de angivna fälten och id
    const light = await repoFor(MARIA).table("reports").pick(["kind", "status"], undefined, { orderBy: "deliveredAt" });
    expect(light.map((r) => r.id).sort()).toEqual(reps.map((r) => r.id).sort());
    expect(Object.keys(light[0]).sort()).toEqual(["deliveredAt", "id", "kind", "status"]);
    expect(light.some((r) => "snapshot" in r || "caseId" in r)).toBe(false);
  });
  it("meddelanden bara i hennes ärenden", async () => {
    const msgs = await repoFor(MARIA).table("messages").list();
    expect(msgs.map((m) => m.id).sort()).toEqual(["msg-1", "msg-2", "msg-3", "msg-4", "msg-5"]);
    expect((await repoFor(who("k-ahmed")).table("messages").list()).map((m) => m.id)).toEqual(["msg-6", "msg-7"]);
  });
  it("inga tillfällen, ingen närvaro och inga mötesrapporter – inte heller i egna ärenden (Karims beslut 2026-11-25, 0044)", async () => {
    // Veckorapporterna når handläggaren som levererade rapporter (reports) – underlaget läses i ett systemsteg, aldrig av kommunen.
    for (const a of [MARIA, OMAR, who("k-ahmed"), who("k-linda")]) {
      const own = new Set(all("cases").filter((c) => c.referrerId === a.userId).map((c) => c.id));
      for (const n of ["activities", "attendance", "check_ins"] as const) {
        // Inte ett tomt test: handläggarens egna ärenden har rader i tabellen.
        expect([a.userId, n, all(n).some((x) => own.has(x.caseId))]).toEqual([a.userId, n, true]);
        expect([a.userId, n, await count(a, n)]).toEqual([a.userId, n, 0]);
        const mine = all(n).find((x) => own.has(x.caseId))!;
        expect([a.userId, n, await repoFor(a).table(n).get(mine.id)]).toEqual([a.userId, n, null]);
      }
    }
  });
  it("ekonomen läser fortfarande alla tillfällen och all närvaro i avtalet (fakturering) – Miljonbemanning som förut", async () => {
    expect(await count(LARS, "activities")).toBe(all("activities").length);
    expect(await count(LARS, "attendance")).toBe(all("attendance").length);
    for (const a of [AMIRA, SARA, JOHAN, KARIN]) {
      expect([a.userId, await count(a, "activities")]).toEqual([a.userId, all("activities").length]);
      expect([a.userId, await count(a, "attendance")]).toEqual([a.userId, all("attendance").length]);
    }
  });
  it("Omar ser sin beställning – också när skyddade personuppgifter är påslagna (han lämnade uppgifterna)", async () => {
    const skyddad = raw.get("cases", tagged("skyddad"))!;
    expect(skyddad.referrerId).toBe("k-omar");
    expect(await repoFor(OMAR).table("persons").get(skyddad.personId)).not.toBeNull();
    expect(await repoFor(OMAR, PSTORE).table("persons").get(skyddad.personId)).not.toBeNull();
  });
});

describe("kommunen har bara rollen handläggare (beslut 2026-10-07)", () => {
  const KOMMUN = () => [MARIA, OMAR, who("k-ahmed"), who("k-linda")];
  it("kommunens testpersoner är handläggare – och en påhittad enhetschef (Karims beslut 2026-12-02), aldrig kommunens chef", () => {
    const kom = listPersonas(raw).filter((p) => p.actor.role !== "deltagare" && p.user.orgName === "Botkyrka kommun");
    expect(kom.map((p) => `${p.actor.userId}:${p.actor.role}`)).toEqual([
      "k-maria:kommun_handlaggare", "k-sanna:kommun_enhetschef", "k-ahmed:kommun_handlaggare", "k-linda:kommun_handlaggare", "k-omar:kommun_handlaggare",
    ]);
  });
  it("Kommunens enhetschef läser alla beställningar i avtalet som kommunen – den vilande spärren gäller andras skyddade ärenden", async () => {
    const sanna = who("k-sanna");
    const cases = all("cases").filter((c) => c.contractId === "c-bot");
    expect(await count(sanna, "cases")).toBe(cases.length);
    for (const n of ["attendance", "activities", "check_ins", "groupings", "grouping_members", "group_activities", "progress_goals", "case_progress_goals", "price_items", ...NOTE_TABLES] as const) {
      expect([n, await count(sanna, n)]).toEqual([n, 0]);
    }
    // Den vilande spärren påslagen: en annan handläggares skyddade ärende syns inte – hennes eget alltid (hon lämnade uppgifterna).
    const skyddad = raw.get("cases", tagged("skyddad"))!;
    expect(await repoFor(sanna, PSTORE).table("cases").get(skyddad.id)).toBeNull();
    const s = new MemoryStore<Tables>(createSeed());
    s.updateRow("cases", skyddad.id, { referrerId: sanna.userId });
    s.updateRow("persons", skyddad.personId, { protectedIdentity: true });
    expect(await repoFor(sanna, s).table("cases").get(skyddad.id)).not.toBeNull();
  });
  it("en kvarglömd roll kommun_chef ger ingen åtkomst till ärenden, rapporter eller avvikelser", async () => {
    const eva: Actor = { userId: "k-eva", role: "kommun_chef" as Role, contractIds: ["c-bot"], customerUnit: "Arbetsmarknadsenheten Alby" };
    for (const n of ["cases", "persons", "attendance", "reports", "messages", "contract_deviations", "saved_reports", "case_attachments", "price_items", ...NOTE_TABLES] as const) {
      expect([n, await count(eva, n)]).toEqual([n, 0]);
    }
  });
  it("beställarrapporten och avtalsavvikelserna finns inte i portalen – de lämnas till kommunen utanför Miljonmatch", async () => {
    for (const a of KOMMUN()) {
      expect([a.userId, (await repoFor(a).table("reports").list()).some((r) => r.kind === "customer_summary")]).toEqual([a.userId, false]);
      expect([a.userId, await count(a, "contract_deviations")]).toEqual([a.userId, 0]);
    }
    // Beställarrapporterna har ingen mottagare i portalen.
    expect(all("reports").filter((r) => r.kind === "customer_summary").every((r) => r.recipientUserId == null && r.deliveredTo.length === 0)).toBe(true);
  });
  it("en beställarrapport som en gång levererades till en tidigare chef (id kvar i deliveredTo) läses inte", async () => {
    const s = new MemoryStore<Tables>(createSeed());
    const rep = s.raw().all("reports").find((r) => r.kind === "customer_summary" && r.deliveredAt)!;
    s.updateRow("reports", rep.id, { deliveredTo: [MARIA.userId], recipientUserId: MARIA.userId });
    expect(await repoFor(MARIA, s).table("reports").get(rep.id)).toBeNull();
    await expect(repoFor(MARIA, s).table("reports").update(rep.id, { openedAt: "2027-02-01T09:00", openedBy: MARIA.userId })).rejects.toBeInstanceOf(PolicyError);
  });
  it("inga bonusbelopp för kommunen: bara skickade och beslutade anspråk i egna ärenden, och ett anspråk har aldrig ett belopp (0039)", async () => {
    const s = new MemoryStore<Tables>(createSeed());
    const claims = s.raw().all("bonus_claims");
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.every((k) => k.amountOre == null)).toBe(true);
    const own = new Set(s.raw().all("cases").filter((c) => c.referrerId === MARIA.userId).map((c) => c.id));
    const visible = await repoFor(MARIA, s).table("bonus_claims").list();
    expect(visible.map((k) => k.id).sort()).toEqual(claims.filter((k) => own.has(k.caseId) && ["submitted", "approved", "rejected"].includes(k.status)).map((k) => k.id).sort());
    expect(visible.some((k) => k.status === "suggested" || k.status === "withdrawn")).toBe(false);
    // Ekonomen läser alla anspråk i avtalet (bonusfakturan) – utan belopp.
    expect(await repoFor(LARS, s).table("bonus_claims").count()).toBe(claims.length);
    // Ingen kan skriva ett belopp på ett anspråk (check i 0039) – inte heller den som arbetar i ärendet.
    const sug = claims.find((k) => k.status === "suggested" && k.caseId === "case-260043" && k.step === 3)!;
    await expect(repoFor(AMIRA, s).table("bonus_claims").update(sug.id, { amountOre: 600000 })).rejects.toBeInstanceOf(PolicyError);
  });
  it("inga priser för kommunen: prislistan läses bara av Miljonbemanning (synpunkt #11)", async () => {
    for (const a of KOMMUN()) expect([a.userId, await count(a, "price_items")]).toEqual([a.userId, 0]);
    // Tolv veckopriser (avtalsområde A–L) och fem bonussteg (beslut 2026-11-04).
    expect(await count(JOHAN, "price_items")).toBe(17);
  });
});

describe("ekonomen ser inga coachanteckningar", () => {
  it("ärenden, närvaro, priser och fakturor – men inga namn, anteckningar, rapporter eller meddelanden", async () => {
    expect(await count(LARS, "cases")).toBe(231);
    // Tillfällena i testdatat inklusive deltagarnas rader i nivåaktiviteterna och yrkesområdesträffarna (Karims beslut 2026-10-22) –
    // utan BOT-27-0043:s två tillfällen före start (Karims beslut 2026-11-09, seed/decisions-2026-11-09.ts).
    expect(await count(LARS, "activities")).toBe(4106);
    expect(await count(LARS, "attendance")).toBe(3590);
    // Tolv veckopriser och fem bonussteg (Karims beslut 2026-11-04).
    expect(await count(LARS, "price_items")).toBe(17);
    expect(await count(LARS, "billing_runs")).toBe(5);
    // En faktura per avtal och månad (beslut 2026-10-07): september–december, varav december med en tilläggsfaktura – plus
    // december månads bonusfaktura (Karims beslut 2026-11-04).
    expect(await count(LARS, "invoice_drafts")).toBe(6);
    expect(await count(LARS, "invoice_lines")).toBeGreaterThan(0);
    expect(await count(LARS, "buyer_references")).toBe(4);
    for (const n of [...NOTE_TABLES, "persons", "reports", "messages", "pulse_invites", "pulse_responses", "case_status_history", "outcome_events", "placements", "ai_runs", "inbound_emails", "audit_log"] as const) {
      expect([n, await count(LARS, n)]).toEqual([n, 0]);
    }
  });
  it("uppgiften från avtalsansvarig om rätt beställarreferens", async () => {
    expect((await repoFor(LARS).table("tasks").list()).map((t) => t.id)).toEqual(["task-1"]);
  });
});

describe("coach och handledare ser alla ärenden i avtalet (beslut 2026-10-09) – tilldelningen styr inte åtkomsten", () => {
  it("den vilande rollen handledare ser alla ärenden och anteckningar i avtalet (63 av 231 i teamet före beslutet 2026-10-09)", async () => {
    // Teamplatserna som yrkesspecifik handledare finns inte i testdatat sedan rollen togs bort (beslut 2026-10-09).
    expect(all("case_team").some((t) => t.userId === "u-petra")).toBe(false);
    const cases = await repoFor(PETRA).table("cases").list();
    expect(cases).toHaveLength(231);
    const cis = await repoFor(PETRA).table("check_ins").list();
    expect(cis.length).toBe(all("check_ins").length);
  });
  it("bara veckorapporter – månads- och slutrapporter innehåller coachens bedömningar", async () => {
    const reps = await repoFor(PETRA).table("reports").list();
    expect(reps.length).toBeGreaterThan(0);
    expect(reps.every((r) => r.kind === "weekly_attendance")).toBe(true);
  });
  it("coachen ser kollegornas ärenden och avstämningar (29 egna av 231 före beslutet)", async () => {
    expect(all("cases").filter((c) => c.leadCoachId === "u-amira")).toHaveLength(29);
    expect(await count(AMIRA, "cases")).toBe(231);
    const nadia = tagged("nadia");
    expect(await repoFor(ERIK).table("cases").get(nadia)).not.toBeNull();
    expect((await repoFor(ERIK).table("check_ins").list()).some((x) => x.caseId === nadia)).toBe(true);
    // Ekonomen ser fortfarande inga coachanteckningar.
    expect(await count(LARS, "check_ins")).toBe(0);
  });
});

describe("skyddade personuppgifter (vilande spärr): sätts de syns personen bara för namngivna", () => {
  const skyddad = () => raw.get("cases", tagged("skyddad"))!;
  it("testdatat har inga skyddade personer – ärendet syns som vanligt för samordnare, chef och admin", async () => {
    expect(all("persons").some((p) => p.protectedIdentity)).toBe(false);
    for (const a of [SARA, KARIN, ROBIN]) expect(await repoFor(a).table("persons").get(skyddad().personId)).not.toBeNull();
  });
  it("personen: bara namngiven huvudcoach, avtalsansvarig och beställande handläggare", async () => {
    const c = skyddad();
    const seeing: string[] = [];
    for (const p of listPersonas(raw)) if (await repoFor(p.actor, PSTORE).table("persons").get(c.personId)) seeing.push(`${p.actor.userId}:${p.actor.role}`);
    expect(seeing.sort()).toEqual([`${c.leadCoachId}:coach`, "k-omar:kommun_handlaggare", "u-johan:avtalsansvarig"].sort());
  });
  it("samordnare, chef och admin ser ärendet men inga detaljer", async () => {
    const c = skyddad();
    for (const a of [SARA, KARIN, ROBIN]) {
      expect(await repoFor(a, PSTORE).table("cases").get(c.id)).not.toBeNull();
      for (const n of [...NOTE_TABLES, "activities", "attendance", "case_status_history", "case_team", "messages", "outcome_events"] as const) {
        const rows = (await repoFor(a, PSTORE).table(n).list()) as { caseId: string }[];
        expect([a.role, n, rows.some((r) => r.caseId === c.id)]).toEqual([a.role, n, false]);
      }
      expect((await repoFor(a, PSTORE).table("reports").list()).some((r) => r.caseId === c.id)).toBe(false);
    }
    // Den namngivna coachen ser allt
    const lead = who(c.leadCoachId!, "coach");
    expect((await repoFor(lead, PSTORE).table("check_ins").list()).some((x) => x.caseId === c.id)).toBe(true);
  });
  it("teammedlemmar och andra coacher ser det skyddade ärendet bara som ärende (restricted) – inte personen eller detaljerna", async () => {
    const c = skyddad();
    const team = all("case_team").filter((x) => x.caseId === c.id && x.role !== "lead_coach");
    expect(team.length).toBeGreaterThan(0);
    for (const a of [...team.map((t) => who(t.userId)), AMIRA, PETRA]) {
      expect(await repoFor(a, PSTORE).table("cases").get(c.id)).not.toBeNull();
      expect(await repoFor(a, PSTORE).table("persons").get(c.personId)).toBeNull();
      expect((await repoFor(a, PSTORE).table("check_ins").list()).some((x) => x.caseId === c.id)).toBe(false);
      expect(await repoFor(a).table("persons").get(c.personId)).not.toBeNull();
    }
  });
});

describe("pulssvar, notiser, revisionslogg och utskick", () => {
  it("coachen läser inga enskilda pulssvar – chef och samordnare gör det", async () => {
    expect(await count(AMIRA, "pulse_responses")).toBe(0);
    expect(await count(PETRA, "pulse_responses")).toBe(0);
    // 217 i prototypen plus 49 svar i Puls & kvalitetsmätningens decemberutskick (Karims beslut 2026-11-25) = 266.
    expect(await count(KARIN, "pulse_responses")).toBe(266);
    expect(await count(SARA, "pulse_responses")).toBe(266);
    expect(await count(MARIA, "pulse_responses")).toBe(0);
  });
  it("notiser bara till mottagaren", async () => {
    const mine = await repoFor(AMIRA).table("user_notifications").list();
    expect(mine.length).toBe(all("user_notifications").filter((n) => n.recipientId === "u-amira").length);
    expect(mine.every((n) => n.recipientId === "u-amira")).toBe(true);
    expect(await count(KARIN, "user_notifications")).toBe(0);
    expect((await repoFor(AMIRA).table("notification_reads").list()).every((r) => r.userId === "u-amira")).toBe(true);
  });
  it("revisionsloggen: admin och chef", async () => {
    // 19: utskicket av den generiska mottagningsbekräftelsen för em-104 finns inte längre (skyddet borttaget 2026-10-07); plus
    // testdatats ändring av startdatum (Karims beslut 2026-10-29, seed/decisions-2026-10-29.ts) = 20; plus testdatats
    // bonusanspråk och december månads bonusfaktura (Karims beslut 2026-11-04, seed/decisions-2026-11-04.ts) = 41; plus startlistan
    // med delmål och testdatats lägen (Karims beslut 2026-11-11, seed/decisions-2026-11-11-delmal.ts) = 51; plus Puls &
    // kvalitetsmätningens två körningar i december (Karims beslut 2026-11-25, seed/decisions-2026-11-25-puls.ts) = 53; plus delmålet
    // för teknisk kompetensutveckling (Karims beslut 2026-12-01, seed/decisions-2026-12-01.ts) = 54; plus decembers automatiskt
    // godkända månadsbedömning för BOT-26-0145 (Karims beslut 2026-12-03, seed/decisions-2026-12-03-godkannande.ts) = 55; plus
    // uppdelningen av delmålen (Karims beslut 2026-12-09, seed/decisions-2026-12-09-delmal.ts – en rad med antalet) = 56.
    expect(await count(ROBIN, "audit_log")).toBe(56);
    expect(await count(KARIN, "audit_log")).toBe(56);
    for (const a of [SARA, JOHAN, AMIRA, LARS, MARIA]) expect([a.role, await count(a, "audit_log")]).toEqual([a.role, 0]);
  });
  it("utskick: admin och samordnare", async () => {
    // 6: den generiska mottagningsbekräftelsen till em-104 skickas inte längre (skyddet borttaget 2026-10-07), och inget mejl om
    // veckorapporten (granskningen 2026-11-11 – avtalet lämnar den utan e-post). Plus Puls & kvalitetsmätningens 81 mejl och 48
    // påminnelser i december (Karims beslut 2026-11-25, seed/decisions-2026-11-25-puls.ts) = 135.
    expect(await count(ROBIN, "outbound_messages")).toBe(135);
    expect(await count(SARA, "outbound_messages")).toBe(135);
    for (const a of [JOHAN, AMIRA, KARIN, LARS, MARIA]) expect([a.role, await count(a, "outbound_messages")]).toEqual([a.role, 0]);
  });
  it("interna regler: MB läser, kommunen inte", async () => {
    expect(await count(AMIRA, "org_settings")).toBe(1);
    expect(await count(MARIA, "org_settings")).toBe(0);
  });
  it("avtal: bara avtal man är medlem i", async () => {
    expect((await repoFor(SARA).table("contracts").list()).map((c) => c.id)).toEqual(["c-bot"]);
    expect((await repoFor(JOHAN).table("contracts").list()).map((c) => c.id)).toEqual(["c-bot"]);
    expect((await repoFor(MARIA).table("contracts").list()).map((c) => c.id)).toEqual(["c-bot"]);
    // Ett andra kommunavtal (påhittat) där bara Johan är medlem: flera avtal i datamodellen är en generell förmåga.
    const s = new MemoryStore<Tables>(createSeed());
    s.insertRow("contracts", { ...s.getRow("contracts", "c-bot")!, id: "c-ny", contractNumber: "000000000", casePrefix: "NYK", status: "draft" });
    s.insertRow("memberships", { id: "u-johan:c-ny", userId: "u-johan", contractId: "c-ny", role: "avtalsansvarig", customerUnit: null });
    const johan = actorFor(s.raw(), "u-johan")!;
    expect(johan.contractIds).toEqual(["c-bot", "c-ny"]);
    expect((await repoFor(johan, s).table("contracts").list()).map((c) => c.id)).toEqual(["c-bot", "c-ny"]);
    expect((await repoFor(SARA, s).table("contracts").list()).map((c) => c.id)).toEqual(["c-bot"]);
    expect((await repoFor(MARIA, s).table("contracts").list()).map((c) => c.id)).toEqual(["c-bot"]);
  });
  it("avropsinkorgen: samordnare och avtalsansvarig – inte coach eller kommun", async () => {
    expect(await count(SARA, "inbound_emails")).toBe(27);
    expect(await count(AMIRA, "inbound_emails")).toBe(0);
    expect(await count(MARIA, "inbound_emails")).toBe(0);
  });
});

describe("skrivregler", () => {
  const fresh = () => new MemoryStore<Tables>(createSeed());
  const msg = (id: string, caseId: string, senderId: string) => ({ id, caseId, senderId, body: "Hej", createdAt: "2027-02-01T09:13", readBy: [], readAt: null, kind: null });

  it("kommunen skickar meddelanden bara i sina egna ärenden och i eget namn", async () => {
    const s = fresh();
    const nadia = tagged("nadia");
    const other = all("cases").find((c) => c.referrerId === "k-ahmed")!.id;
    await expect(repoFor(MARIA, s).table("messages").insert(msg("m-a", nadia, "k-maria"))).resolves.toBeTruthy();
    await expect(repoFor(MARIA, s).table("messages").insert(msg("m-b", other, "k-maria"))).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(MARIA, s).table("messages").insert(msg("m-c", nadia, "u-amira"))).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(OMAR, s).table("messages").insert(msg("m-d", nadia, "k-omar"))).rejects.toBeInstanceOf(PolicyError);
    // Läskvitto på ett befintligt meddelande
    await expect(repoFor(MARIA, s).table("messages").update("msg-2", { readBy: ["k-maria"] })).resolves.toBeTruthy();
  });
  it("kommunen beställer bara i eget namn", async () => {
    const s = fresh();
    const base = { ...all("cases").find((c) => c.id === tagged("inkorg-mall"))! };
    // En ny beställning gäller en ny person (arenden.caseCreate skapar personen först) – aldrig en person som redan har ett ärende
    // (mm.case_write_check, 0054).
    await expect(repoFor(MARIA, s).table("cases").insert({ ...base, id: "case-new-1", personId: "p-new-1", referrerId: "k-maria" })).resolves.toBeTruthy();
    await expect(repoFor(MARIA, s).table("cases").insert({ ...base, id: "case-new-2", personId: "p-new-2", referrerId: "k-ahmed" })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(MARIA, s).table("cases").insert({ ...base, id: "case-new-3", referrerId: "k-maria" })).rejects.toBeInstanceOf(PolicyError);
  });
  it("coachen ändrar alla ärenden i avtalet (beslut 2026-10-09); chef och admin är i läsläge", async () => {
    const s = fresh();
    const nadia = tagged("nadia");
    await expect(repoFor(AMIRA, s).table("cases").update(nadia, { phase: 5 })).resolves.toBeTruthy();
    await expect(repoFor(ERIK, s).table("cases").update(nadia, { phase: 5 })).resolves.toBeTruthy();
    // Men inte ett skyddat ärende där hen inte är huvudcoach (vilande spärr).
    await expect(repoFor(AMIRA, withProtected()).table("cases").update(tagged("skyddad"), { phase: 5 })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(KARIN, s).table("cases").update(nadia, { phase: 5 })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(ROBIN, s).table("cases").update(nadia, { phase: 5 })).rejects.toBeInstanceOf(PolicyError);
    const ci = all("check_ins").find((x) => x.caseId === nadia)!;
    await expect(repoFor(KARIN, s).table("check_ins").update(ci.id, { note: "x" })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(AMIRA, s).table("check_ins").update(ci.id, { note: "x" })).resolves.toBeTruthy();
  });
  it("den vilande rollen handledare registrerar närvaro i alla ärenden i avtalet (beslut 2026-10-09) – men inte i ett skyddat ärende", async () => {
    const s = fresh();
    const act = all("activities").find((a) => a.caseId === tagged("nadia"))!;
    const notAssigned = all("activities").find((a) => a.caseId !== tagged("skyddad") && a.caseId !== tagged("nadia"))!;
    const att = (id: string, a: typeof act) => ({ id, activityId: a.id, caseId: a.caseId, status: "present" as const, reason: "", registeredBy: "u-petra", registeredAt: "2027-02-01T09:13", customerNotifiedAt: null, source: "manual" as const });
    await expect(repoFor(PETRA, s).table("attendance").insert(att("at-x1", act))).resolves.toBeTruthy();
    await expect(repoFor(PETRA, s).table("attendance").insert(att("at-x2", notAssigned))).resolves.toBeTruthy();
    const protectedAct = all("activities").find((a) => a.caseId === tagged("skyddad"))!;
    await expect(repoFor(PETRA, withProtected()).table("attendance").insert(att("at-x3", protectedAct))).rejects.toBeInstanceOf(PolicyError);
  });
  it("ekonomen rättar beställarreferensen men kan inte skriva anteckningar", async () => {
    const s = fresh();
    const reffel = tagged("reffel1");
    await expect(repoFor(LARS, s).table("cases").update(reffel, { buyerReference: "55102938" })).resolves.toBeTruthy();
    await expect(repoFor(LARS, s).table("deviations").insert({ ...all("deviations")[0], id: "dev-x" })).rejects.toBeInstanceOf(PolicyError);
  });
  it("kvittens av rapport: kommunen får markera sina levererade rapporter som öppnade", async () => {
    const s = fresh();
    const mine = all("reports").find((r) => r.deliveredAt && r.deliveredTo.includes("k-maria") && !r.openedAt)!;
    await expect(repoFor(MARIA, s).table("reports").update(mine.id, { openedAt: "2027-02-01T09:13", openedBy: "k-maria" })).resolves.toBeTruthy();
    const others = all("reports").find((r) => r.deliveredAt && r.deliveredTo.includes("k-ahmed"))!;
    await expect(repoFor(MARIA, s).table("reports").update(others.id, { openedAt: "2027-02-01T09:13" })).rejects.toBeInstanceOf(PolicyError);
  });
  it("revisionslogg, utskick och notiser skrivs bara av systemet", async () => {
    const s = fresh();
    await expect(repoFor(ROBIN, s).table("audit_log").insert({ id: "log-x", occurredAt: "2027-02-01T09:13", actorId: "u-robin", action: "x", entity: "x", entityId: null, contractId: "c-bot", details: {} })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(ROBIN, s).table("audit_log").remove(all("audit_log")[0].id)).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(SARA, s).table("outbound_messages").insert({ id: "out-x", createdAt: "2027-02-01T09:13", channel: "email", to: "x", template: "x", subject: null, body: "x", caseId: null, status: "sent", sentAt: null })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(AMIRA, s).table("user_notifications").insert({ ...all("user_notifications")[0], id: "un-x" })).rejects.toBeInstanceOf(PolicyError);
  });
  it("deltagaren svarar på en oanvänd pulslänk men kan inte läsa svaren", async () => {
    const s = fresh();
    const inv = all("pulse_invites").find((i) => i.id === "pi-demo")!;
    const answer = { id: "pr-x", inviteId: inv.id, caseId: inv.caseId, coachId: null, occasion: inv.occasion, language: "sv", answers: { q1: 5 as const, q2: 4 as const, q3: 5 as const, q4: "jobb" as const, q5: "nej" as const }, text: "", contactRequested: false, submittedAt: "2027-02-01T09:13" };
    await expect(repoFor(DELTAGARE, s).table("pulse_responses").insert(answer)).resolves.toBeTruthy();
    expect(await repoFor(DELTAGARE, s).table("pulse_responses").get("pr-x")).toBeNull();
    const used = all("pulse_invites").find((i) => i.usedAt)!;
    await expect(repoFor(DELTAGARE, s).table("pulse_responses").insert({ ...answer, id: "pr-y", inviteId: used.id, caseId: used.caseId })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(AMIRA, s).table("pulse_responses").insert({ ...answer, id: "pr-z" })).rejects.toBeInstanceOf(PolicyError);
  });
  it("kommunens godkännande av en åtgärdsplan registreras av avtalsansvarig – kommunen skriver inga avtalsavvikelser", async () => {
    const s = fresh();
    await expect(repoFor(JOHAN, s).table("contract_deviations").update("cd-2", { customerApprovedAt: "2027-02-01T12:00", customerApprovedBy: "u-johan" })).resolves.toBeTruthy();
    await expect(repoFor(MARIA, s).table("contract_deviations").update("cd-3", { customerApprovedAt: "2027-02-01T09:13" })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(MARIA, s).table("contract_deviations").insert({ ...all("contract_deviations")[0], id: "cd-x" })).rejects.toBeInstanceOf(PolicyError);
    for (const a of [AMIRA, LARS]) await expect(repoFor(a, s).table("contract_deviations").update("cd-3", { customerApprovedAt: "2027-02-01T12:00" }), a.userId).rejects.toBeInstanceOf(PolicyError);
  });
  it("konfiguration: bara admin", async () => {
    const s = fresh();
    await expect(repoFor(ROBIN, s).table("contracts").update("c-bot", { name: "x" })).resolves.toBeTruthy();
    await expect(repoFor(JOHAN, s).table("contracts").update("c-bot", { name: "y" })).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(SARA, s).table("org_settings").update("org-mb", { updatedBy: "u-sara" })).rejects.toBeInstanceOf(PolicyError);
  });
});

describe("röstinspelning: länkar, deltagarens röstmeddelanden och ljudfiler", () => {
  const fresh = () => new MemoryStore<Tables>(createSeed());
  const ids = async (actor: Actor, name: "voice_links" | "participant_voice_notes" | "audio_uploads", s = store) =>
    (await repoFor(actor, s).table(name).list()).map((r) => r.id).sort();
  const protectedCase = raw.get("cases", tagged("skyddad"))!;
  const link = (id: string, caseId: string, createdBy: string): Tables["voice_links"] => ({
    id, caseId, tokenHash: `hash-${id}`, channel: "sms", language: "sv", sentAt: "2027-02-01T09:13", expiresAt: "2027-02-08T09:13", usedAt: null, createdBy,
  });

  it("coachen och teamet läser röstmeddelandena i sina ärenden – aldrig ekonomen, andra coacher eller kommunen", async () => {
    expect(await ids(AMIRA, "participant_voice_notes")).toEqual(["pvn-nadia", "pvn-yusuf"]);
    expect(await ids(AMIRA, "voice_links")).toEqual(["vl-demo", "vl-nadia", "vl-yusuf"]);
    // Den vilande rollen handledare (Petra, byggd i testet) och Erik arbetar i alla ärenden i avtalet (beslut 2026-10-09).
    expect(await ids(PETRA, "participant_voice_notes")).toEqual(["pvn-nadia", "pvn-yusuf"]);
    expect(await ids(ERIK, "participant_voice_notes")).toEqual(["pvn-nadia", "pvn-yusuf"]);
    expect(await ids(ERIK, "voice_links")).toEqual(["vl-demo", "vl-nadia", "vl-yusuf"]);
    for (const a of [LARS, MARIA, OMAR, DELTAGARE]) {
      expect([a.userId, await ids(a, "participant_voice_notes")]).toEqual([a.userId, []]);
      expect([a.userId, await ids(a, "voice_links")]).toEqual([a.userId, []]);
    }
    // Samordnare och avtalsansvarig ser allt i avtalet (full åtkomst), chefen i läsläge
    expect(await ids(SARA, "participant_voice_notes")).toEqual(["pvn-nadia", "pvn-yusuf"]);
    expect(await ids(KARIN, "voice_links")).toEqual(["vl-demo", "vl-nadia", "vl-yusuf"]);
  });

  it("kommunen läser granskade röstmeddelanden bara om avtalet säger det", async () => {
    const s = fresh();
    const bot = s.getRow("contracts", "c-bot")!;
    s.updateRow("contracts", "c-bot", { config: { ...bot.config, customerVisibility: { ...bot.config.customerVisibility!, seesParticipantVoiceNotes: true } } });
    // Yusufs röstmeddelande är granskat, Nadias väntar – båda i Marias ärenden
    expect(await ids(MARIA, "participant_voice_notes", s)).toEqual(["pvn-yusuf"]);
    expect(await ids(who("k-ahmed"), "participant_voice_notes", s)).toEqual([]);
    expect(await ids(LARS, "participant_voice_notes", s)).toEqual([]);
    // Länkar och ljudfiler ser kommunen fortfarande inte
    expect(await ids(MARIA, "voice_links", s)).toEqual([]);
    expect(await ids(MARIA, "audio_uploads", s)).toEqual([]);
  });

  it("röstlänkar skapas av den som arbetar i ärendet – aldrig i skyddade ärenden, inte ens av namngiven coach", async () => {
    const s = withProtected();
    const nadia = tagged("nadia");
    await expect(repoFor(AMIRA, s).table("voice_links").insert(link("vl-a", nadia, "u-amira"))).resolves.toBeTruthy();
    await expect(repoFor(SARA, s).table("voice_links").insert(link("vl-b", nadia, "u-sara"))).resolves.toBeTruthy();
    expect(protectedCase.leadCoachId).toBe("u-erik");
    await expect(repoFor(ERIK, s).table("voice_links").insert(link("vl-c", protectedCase.id, "u-erik"))).rejects.toBeInstanceOf(PolicyError);
    await expect(repoFor(JOHAN, s).table("voice_links").insert(link("vl-d", protectedCase.id, "u-johan"))).rejects.toBeInstanceOf(PolicyError);
    for (const a of [LARS, MARIA, KARIN, ROBIN, DELTAGARE]) {
      await expect(repoFor(a, s).table("voice_links").insert(link(`vl-${a.userId}`, nadia, a.userId))).rejects.toBeInstanceOf(PolicyError);
    }
  });

  it("granskningen ändrar bara status och görs i eget namn; nya röstmeddelanden sparas bara av systemet", async () => {
    const s = fresh();
    const t = () => repoFor(AMIRA, s).table("participant_voice_notes");
    await expect(t().update("pvn-nadia", { textSv: "Ändrad" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t().update("pvn-nadia", { status: "reviewed", reviewedBy: "u-sara", reviewedAt: "2027-02-01T09:13" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t().update("pvn-nadia", { status: "reviewed", reviewedBy: "u-amira", reviewedAt: "2027-02-01T09:13" })).resolves.toMatchObject({ status: "reviewed" });
    await expect(t().update("pvn-yusuf", { status: "archived" })).resolves.toMatchObject({ status: "archived" });
    await expect(repoFor(LARS, s).table("participant_voice_notes").update("pvn-nadia", { status: "archived" })).rejects.toBeInstanceOf(PolicyError);
    const note = { ...all("participant_voice_notes")[0], id: "pvn-ny" };
    for (const a of [AMIRA, SARA, DELTAGARE]) await expect(repoFor(a, s).table("participant_voice_notes").insert(note)).rejects.toBeInstanceOf(PolicyError);
  });

  it("ljudfilernas rader: bara systemet skriver; den som spelat in och den som arbetar i ärendet läser läget", async () => {
    const s = fresh();
    expect(await ids(AMIRA, "audio_uploads")).toEqual(["aud-mehmet", "aud-pvn-nadia", "aud-pvn-yusuf"]);
    expect(await ids(PETRA, "audio_uploads")).toEqual(["aud-mehmet", "aud-pvn-nadia", "aud-pvn-yusuf"]);
    expect(await ids(ERIK, "audio_uploads")).toEqual(["aud-mehmet", "aud-pvn-nadia", "aud-pvn-yusuf"]);
    for (const a of [LARS, MARIA, DELTAGARE]) expect([a.userId, await ids(a, "audio_uploads")]).toEqual([a.userId, []]);
    const u = all("audio_uploads").find((x) => x.id === "aud-mehmet")!;
    for (const a of [AMIRA, ROBIN, MARIA]) {
      await expect(repoFor(a, s).table("audio_uploads").update(u.id, { status: "uploaded", deletedAt: null })).rejects.toBeInstanceOf(PolicyError);
      await expect(repoFor(a, s).table("audio_uploads").insert({ ...u, id: `aud-${a.userId}`, ownerId: a.userId })).rejects.toBeInstanceOf(PolicyError);
    }
    // Kommunens "Tala in": bara den som talade in läser raden
    s.insertRow("audio_uploads", { ...u, id: "aud-diktat", caseId: tagged("nadia"), ownerId: "k-maria", purpose: "dictation", storagePath: "dictation/aud-diktat.webm" });
    expect(await ids(MARIA, "audio_uploads", s)).toEqual(["aud-diktat"]);
    expect(await ids(AMIRA, "audio_uploads", s)).not.toContain("aud-diktat");
  });
});

describe("fria anteckningar (case_notes, rapporter steg 2)", () => {
  const NADIA = tagged("nadia");
  const SKYDDAD = tagged("skyddad");
  const ids = async (a: Actor) => (await repoFor(a).table("case_notes").list()).map((n) => n.id).sort();
  const fresh = () => new MemoryStore<Tables>(createSeed());
  const base = (patch: Partial<Tables["case_notes"]> = {}): Tables["case_notes"] => ({
    id: "note-x", contractId: "c-bot", caseId: NADIA, authorId: "u-amira", occurredOn: "2027-01-30", kind: "other", audience: "full", body: "Text",
    createdAt: "2027-02-01T09:30", updatedAt: null, removedAt: null, removedBy: null, ...patch,
  });

  it("läsning: alla på Miljonbemanning som arbetar i ärenden (beslut 2026-10-09), aldrig ekonom eller kommunen; skyddat ärende bara namngivna", async () => {
    const ALL = all("case_notes").map((n) => n.id).sort();
    // note-byte-linnea: motiveringen till bytet av yrkesområde (Karims beslut 2026-10-22); note-startdatum-0031: motiveringen
    // till ändringen av startdatum (Karims beslut 2026-10-29).
    expect(ALL).toEqual([
      "note-byte-linnea", "note-mehmet-handledare", "note-nadia-borttagen", "note-nadia-kommun", "note-nadia-praktiskt", "note-nadia-samtal", "note-skyddad", "note-startdatum-0031",
    ]);
    // Coach, handledare och en coach utanför teamet läser alla anteckningar i avtalet – också dem som är skrivna för "full".
    for (const a of [AMIRA, PETRA, ERIK, who("u-leila")]) expect(await ids(a), a.userId).toEqual(ALL);
    for (const a of [LARS, MARIA, OMAR]) expect(await ids(a), a.userId).toEqual([]);
    expect(await ids(JOHAN)).toContain("note-skyddad");
    expect(raw.get("case_notes", "note-skyddad")?.caseId).toBe(SKYDDAD);
    // Ärendet har inga skyddade personuppgifter i testdatat: samordnare, chef och admin läser anteckningen. Med den vilande
    // spärren påslagen ser bara namngiven coach och avtalsansvarig den.
    const pids = async (a: Actor) => (await repoFor(a, PSTORE).table("case_notes").list()).map((n) => n.id);
    expect(await pids(ERIK)).toContain("note-skyddad");
    expect(await pids(JOHAN)).toContain("note-skyddad");
    for (const a of [AMIRA, PETRA, who("u-leila")]) expect(await pids(a), a.userId).not.toContain("note-skyddad");
    for (const a of [SARA, KARIN, ROBIN]) {
      expect(await ids(a), a.userId).toContain("note-skyddad");
      expect(await pids(a), a.userId).not.toContain("note-skyddad");
    }
  });

  it("skriva: den som arbetar i ärendet i eget namn – handledaren också 'full' (full åtkomst sedan 2026-10-09); chef, admin och ekonom aldrig", async () => {
    const s = fresh();
    await expect(repoFor(AMIRA, s).table("case_notes").insert(base())).resolves.toBeTruthy();
    await expect(repoFor(PETRA, s).table("case_notes").insert(base({ id: "note-y", authorId: "u-petra", audience: "team" }))).resolves.toBeTruthy();
    await expect(repoFor(PETRA, s).table("case_notes").insert(base({ id: "note-z", authorId: "u-petra", audience: "full" }))).resolves.toBeTruthy();
    await expect(repoFor(ERIK, s).table("case_notes").insert(base({ id: "note-v", authorId: "u-erik" }))).resolves.toBeTruthy();
    await expect(repoFor(AMIRA, s).table("case_notes").insert(base({ id: "note-w", authorId: "u-sara" }))).rejects.toBeInstanceOf(PolicyError);
    for (const a of [KARIN, ROBIN, LARS, MARIA]) {
      await expect(repoFor(a, s).table("case_notes").insert(base({ id: `note-${a.userId}`, authorId: a.userId, audience: "team" })), a.userId).rejects.toBeInstanceOf(PolicyError);
    }
  });

  it("ändra bara författaren, dölja även samordnare och avtalsansvarig – en borttagen anteckning är låst och ingen raderar", async () => {
    const s = fresh();
    const t = (a: Actor) => repoFor(a, s).table("case_notes");
    await expect(t(SARA).update("note-nadia-samtal", { body: "Ändrad" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(AMIRA).update("note-nadia-samtal", { body: "Ändrad", updatedAt: "2027-02-01T09:40" })).resolves.toBeTruthy();
    await expect(t(PETRA).update("note-nadia-praktiskt", { removedAt: "2027-02-01T09:40", removedBy: "u-petra" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(SARA).update("note-nadia-praktiskt", { removedAt: "2027-02-01T09:40", removedBy: "u-sara", body: "x" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(SARA).update("note-nadia-praktiskt", { removedAt: "2027-02-01T09:40", removedBy: "u-sara" })).resolves.toBeTruthy();
    await expect(t(AMIRA).update("note-nadia-praktiskt", { removedAt: null, removedBy: null })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(AMIRA).update("note-nadia-borttagen", { body: "Ny" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(AMIRA).remove("note-nadia-samtal")).rejects.toBeInstanceOf(PolicyError);
    await expect(t(JOHAN).update("note-skyddad", { removedAt: "2027-02-01T09:40", removedBy: "u-johan" })).resolves.toBeTruthy();
  });
});

describe("byt yrkesområde (case_area_changes, 0036, Karims beslut 2026-10-22)", () => {
  const NADIA = tagged("nadia");
  const fresh = () => new MemoryStore<Tables>(createSeed());
  const note = (id: string, authorId = "u-amira", caseId = NADIA, createdAt = "2027-02-01T09:30"): Tables["case_notes"] => ({
    id, contractId: "c-bot", caseId, authorId, occurredOn: "2027-02-01", kind: "other", audience: "team", body: "Byte av yrkesområde: motivering.",
    createdAt, updatedAt: null, removedAt: null, removedBy: null,
  });
  // Nadia har G och yrkesspåret Truckförare A+B, inget alternativ. Bytet den 1 februari gäller fakturan från februari (bytesmånaden –
  // avtalets billing.areaChangeFrom, Karims beslut 2026-12-02).
  const change = (patch: Partial<Tables["case_area_changes"]> = {}): Tables["case_area_changes"] => ({
    id: "cac-x", contractId: "c-bot", caseId: NADIA, fromArea: "G", toArea: "C", effectiveMonth: "2027-02", changedBy: "u-amira", changedAt: "2027-02-01T09:31",
    noteId: "note-cac", seq: 1, fromTrack: "Truckförare A+B", toTrack: "", fromSecondaryArea: null, ...patch,
  });

  it("läsning: Miljonbemanning i avtalet, också ekonomen – aldrig kommunen", async () => {
    for (const a of [AMIRA, ERIK, SARA, JOHAN, KARIN, ROBIN, LARS, PETRA]) expect(await count(a, "case_area_changes"), a.userId).toBe(1);
    for (const a of [MARIA, OMAR, DELTAGARE]) expect(await count(a, "case_area_changes"), a.userId).toBe(0);
  });

  it("skriva: coach, samordnare och avtalsansvarig i eget namn med full åtkomst – raden stämmer med ärendet, avtalets yrkesområden, anteckningen och månaden", async () => {
    const s = fresh();
    s.insertRow("case_notes", note("note-cac"));
    s.insertRow("case_notes", note("note-sara", "u-sara"));
    const t = (a: Actor) => repoFor(a, s).table("case_area_changes");
    await expect(t(AMIRA).insert(change({ toTrack: "Bygg – grund och arbetsmiljö" }))).resolves.toBeTruthy();
    // Bytet ändrar ärendet i samma steg (triggern case_area_changes_apply): det nya yrkesområdet och yrkesspåret.
    expect(s.getRow("cases", NADIA)).toMatchObject({ primaryAreaCode: "C", vocationalTrack: "Bygg – grund och arbetsmiljö" });
    // Nästa byte utgår från ärendets nya yrkesområde och spår och får nästa nummer.
    await expect(t(SARA).insert(change({ id: "cac-sara", changedBy: "u-sara", noteId: "note-sara", fromArea: "C", toArea: "G", seq: 2, changedAt: "2027-02-01T09:35", fromTrack: "Bygg – grund och arbetsmiljö" }))).resolves.toBeTruthy();
    expect(s.getRow("cases", NADIA)).toMatchObject({ primaryAreaCode: "G", vocationalTrack: "" });
    // I någon annans namn, fel avtal, inaktivt eller okänt område, samma område, fel månad, anteckning i ett annat ärende,
    // yrkesspåret eller alternativet stämmer inte med ärendet – på ett ärende utan byten, där raden annars är giltig.
    const s2 = fresh();
    s2.insertRow("case_notes", note("note-cac"));
    const t2 = (a: Actor) => repoFor(a, s2).table("case_area_changes");
    const bad: Partial<Tables["case_area_changes"]>[] = [
      { id: "cac-1", changedBy: "u-sara" }, { id: "cac-2", contractId: "c-ny" }, { id: "cac-3", toArea: "Z" }, { id: "cac-4", toArea: "G" },
      { id: "cac-5", effectiveMonth: "2027-03" }, { id: "cac-5b", effectiveMonth: "2027-01" }, { id: "cac-6", noteId: "note-mehmet-handledare" }, { id: "cac-7", fromTrack: "Lagerarbetare – plock och pack" },
      { id: "cac-8", fromSecondaryArea: "D" }, { id: "cac-9", toTrack: "x".repeat(201) },
    ];
    for (const patch of bad) await expect(t2(AMIRA).insert(change(patch)), patch.id).rejects.toBeInstanceOf(PolicyError);
    // Läsläge, ekonomen, den vilande rollen handledare och kommunen skapar aldrig ett byte.
    for (const a of [KARIN, ROBIN, LARS, PETRA, MARIA]) {
      await expect(t2(a).insert(change({ id: `cac-${a.userId}`, changedBy: a.userId })), a.userId).rejects.toBeInstanceOf(PolicyError);
    }
    expect(s2.getRow("cases", NADIA)).toMatchObject({ primaryAreaCode: "G", vocationalTrack: "Truckförare A+B" });
    await expect(t2(AMIRA).insert(change({ id: "cac-ok" }))).resolves.toBeTruthy();
  });

  it("bytet och ärendet tillsammans: alternativet som blir det nya tas bort; ett pausat ärende kan byta, ett avslutat aldrig – och servern ändrar inte ärendet", async () => {
    const s = fresh();
    s.updateRow("cases", NADIA, { secondaryAreaCode: "C", status: "paused" });
    s.insertRow("case_notes", note("note-cac"));
    await expect(repoFor(AMIRA, s).table("case_area_changes").insert(change({ fromSecondaryArea: "C" }))).resolves.toBeTruthy();
    expect(s.getRow("cases", NADIA)).toMatchObject({ primaryAreaCode: "C", secondaryAreaCode: null, vocationalTrack: "" });
    const closed = fresh();
    closed.updateRow("cases", NADIA, { status: "closed" });
    closed.insertRow("case_notes", note("note-cac"));
    await expect(repoFor(AMIRA, closed).table("case_area_changes").insert(change())).rejects.toBeInstanceOf(PolicyError);
    expect(closed.getRow("cases", NADIA)?.primaryAreaCode).toBe("G");
    expect(closed.rows("case_area_changes").filter((x) => x.caseId === NADIA)).toEqual([]);
    // Servern (bypass, t.ex. testdatat) skriver bara raden – ärendet ändras inte.
    const sys = fresh();
    sys.insertRow("case_notes", note("note-cac"));
    await new MemoryRepo(sys, AMIRA, POLICIES, { bypass: true }).table("case_area_changes").insert(change());
    expect(sys.getRow("cases", NADIA)?.primaryAreaCode).toBe("G");
  });

  it("motiveringen: en ny anteckning av den som byter, typ other, inte borttagen, skriven nyss – en per byte", async () => {
    const s = fresh();
    s.insertRow("case_notes", note("note-sara", "u-sara"));
    s.insertRow("case_notes", { ...note("note-kontakt"), kind: "customer_contact", audience: "full" });
    s.insertRow("case_notes", { ...note("note-borta"), removedAt: "2027-02-01T09:30", removedBy: "u-amira" });
    s.insertRow("case_notes", note("note-gammal", "u-amira", NADIA, "2027-01-20T10:00"));
    const t = repoFor(AMIRA, s).table("case_area_changes");
    for (const noteId of ["note-sara", "note-kontakt", "note-borta", "note-gammal"]) {
      await expect(t.insert(change({ id: `cac-${noteId}`, noteId })), noteId).rejects.toBeInstanceOf(PolicyError);
    }
    // Den kapade anteckningen är inte låst: Sara ändrar och döljer sin egen anteckning som förut.
    await expect(repoFor(SARA, s).table("case_notes").update("note-sara", { body: "Ny text." })).resolves.toBeTruthy();
    // En motivering används bara en gång (unik), också i ett nytt byte i samma ärende.
    s.insertRow("case_notes", note("note-cac"));
    await expect(t.insert(change())).resolves.toBeTruthy();
    await expect(t.insert(change({ id: "cac-igen", fromArea: "C", toArea: "D", seq: 2, fromTrack: "" }))).rejects.toThrow();
  });

  it("ärendets yrkesområde ändras aldrig direkt efter bekräftelsen – och kommunen ändrar aldrig yrkesområdena efter mottagandet", async () => {
    const s = fresh();
    const cases = (a: Actor) => repoFor(a, s).table("cases");
    await expect(cases(AMIRA).update(NADIA, { primaryAreaCode: "C" })).rejects.toBeInstanceOf(PolicyError);
    await expect(cases(SARA).update(NADIA, { primaryAreaCode: "C" })).rejects.toBeInstanceOf(PolicyError);
    await expect(cases(MARIA).update(NADIA, { primaryAreaCode: "C" })).rejects.toBeInstanceOf(PolicyError);
    await expect(cases(MARIA).update(NADIA, { secondaryAreaCode: "C" })).rejects.toBeInstanceOf(PolicyError);
    // Det alternativa yrkesområdet (Miljonbemanning) och övriga fält ändras som förut.
    await expect(cases(SARA).update(NADIA, { secondaryAreaCode: "C" })).resolves.toBeTruthy();
    await expect(cases(MARIA).update(NADIA, { referrerPhone: "08-000 00 00" })).resolves.toBeTruthy();
    // Före bekräftelsen väljs yrkesområdet som förut (avropsinkorgen, accepten).
    const waiting = s.rows("cases").find((c) => c.status === "acknowledged" && c.contractId === "c-bot")!;
    await expect(cases(SARA).update(waiting.id, { primaryAreaCode: "C" })).resolves.toBeTruthy();
  });

  it("kedjan: nästa nummer, från ärendets nuvarande yrkesområde och det förra bytets nya, inte äldre än det förra – och med aktuell tid", async () => {
    const s = fresh();
    for (const id of ["note-cac", "note-cac2", "note-cac3", "note-cac4"]) s.insertRow("case_notes", note(id));
    const t = (a: Actor) => repoFor(a, s).table("case_area_changes");
    // En påhittad historik: ett första byte som inte utgår från ärendets yrkesområde (G), eller med fel nummer.
    for (const patch of [{ id: "cac-a", fromArea: "A", toArea: "G" }, { id: "cac-b", seq: 2 }, { id: "cac-c", seq: 0 }] as Partial<Tables["case_area_changes"]>[]) {
      await expect(t(AMIRA).insert(change(patch)), patch.id).rejects.toBeInstanceOf(PolicyError);
    }
    await expect(t(AMIRA).insert(change({ id: "cac-1" }))).resolves.toBeTruthy();
    // Samma nummer igen (två samtidiga byten): den unika nyckeln.
    await expect(t(AMIRA).insert(change({ id: "cac-2", fromArea: "C", toArea: "D", seq: 1, noteId: "note-cac2", fromTrack: "" }))).rejects.toThrow();
    // Från det gamla yrkesområdet i stället för det förra bytets nya, eller äldre än det förra bytet.
    await expect(t(AMIRA).insert(change({ id: "cac-3", fromArea: "G", toArea: "D", seq: 2, noteId: "note-cac2", fromTrack: "" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(t(AMIRA).insert(change({ id: "cac-4", fromArea: "C", toArea: "D", seq: 2, noteId: "note-cac3", fromTrack: "", changedAt: "2027-02-01T09:29", effectiveMonth: "2027-02" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(t(AMIRA).insert(change({ id: "cac-5", fromArea: "C", toArea: "D", seq: 2, noteId: "note-cac4", fromTrack: "", changedAt: "2027-02-01T09:32" }))).resolves.toBeTruthy();
    // Med klocka (minnesläget): bytet registreras med aktuell tid – högst 10 minuter ifrån.
    const c = fresh();
    c.insertRow("case_notes", note("note-cac", "u-amira", NADIA, "2027-02-01T09:12"));
    c.clock = () => "2027-02-01T09:12";
    const tc = repoFor(AMIRA, c).table("case_area_changes");
    await expect(tc.insert(change({ id: "cac-gammal", changedAt: "2026-11-03T10:00", effectiveMonth: "2026-11" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(tc.insert(change({ id: "cac-sen", changedAt: "2027-02-01T09:31" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(tc.insert(change({ id: "cac-nu", changedAt: "2027-02-01T09:12" }))).resolves.toBeTruthy();
  });

  it("månaden följer avtalets regel (billing.areaChangeFrom, Karims beslut 2026-12-02): next_month kräver månaden efter, utan nyckeln bytesmånaden", async () => {
    const withRule = (rule: "next_month" | null) => {
      const s = fresh();
      s.insertRow("case_notes", note("note-cac"));
      const k = s.rows("contracts").find((x) => x.id === "c-bot")!;
      const { areaChangeFrom: _drop, ...billing } = k.config.billing!;
      void _drop;
      k.config = { ...k.config, billing: rule ? { ...billing, areaChangeFrom: rule } : billing };
      return repoFor(AMIRA, s).table("case_area_changes");
    };
    await expect(withRule("next_month").insert(change({ effectiveMonth: "2027-02" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(withRule("next_month").insert(change({ effectiveMonth: "2027-03" }))).resolves.toBeTruthy();
    await expect(withRule(null).insert(change({ effectiveMonth: "2027-03" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(withRule(null).insert(change({ effectiveMonth: "2027-02" }))).resolves.toBeTruthy();
  });

  it("ett byte ändras och raderas aldrig – inte heller av den som gjorde det", async () => {
    const s = fresh();
    const t = (a: Actor) => repoFor(a, s).table("case_area_changes");
    await expect(t(AMIRA).update("cac-seed-linnea", { toArea: "C" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(JOHAN).remove("cac-seed-linnea")).rejects.toBeInstanceOf(PolicyError);
  });
});

describe("ändra startdatum (case_start_changes, 0038, Karims beslut 2026-10-29)", () => {
  // BOT-27-0041: startade 1 februari (första mötet samma dag), planerat slut 9 april, inga registrerade tillfällen.
  const NEW = "case-270041";
  const fresh = () => new MemoryStore<Tables>(createSeed());
  const note = (id: string, authorId = "u-amira", caseId = NEW, createdAt = "2027-02-01T09:30"): Tables["case_notes"] => ({
    id, contractId: "c-bot", caseId, authorId, occurredOn: "2027-02-01", kind: "other", audience: "team", body: "Ändrat startdatum: motivering.",
    createdAt, updatedAt: null, removedAt: null, removedBy: null,
  });
  const change = (patch: Partial<Tables["case_start_changes"]> = {}): Tables["case_start_changes"] => ({
    id: "csc-x", contractId: "c-bot", caseId: NEW, fromDate: "2027-02-01", toDate: "2027-02-03", changedBy: "u-amira", changedAt: "2027-02-01T09:31", noteId: "note-csc", seq: 1,
    ...patch,
  });
  const draft = (month: string, status: Tables["invoice_drafts"]["status"]): Tables["invoice_drafts"] => ({
    id: `inv-c-bot-${month}-avtal`, billingRunId: null, contractId: "c-bot", month, kind: "periodic", caseId: null, groupingKey: "avtal", buyerReference: null,
    purchaseOrderNumber: null, invoicedObject: "332026110", accruedOre: null, remainingOre: null, status, approvedBy: null, approvedAt: null, manualInvoiceNo: null,
    fortnoxDocumentNumber: null, fortnoxIdempotencyKey: null, fortnoxCreatedAt: null, syncedAt: null, registeredExternally: false,
  });

  it("läsning: Miljonbemanning i avtalet utom ekonomen – aldrig kommunen", async () => {
    for (const a of [AMIRA, ERIK, SARA, JOHAN, KARIN, ROBIN, PETRA]) expect(await count(a, "case_start_changes"), a.userId).toBe(1);
    for (const a of [LARS, MARIA, OMAR, DELTAGARE]) expect(await count(a, "case_start_changes"), a.userId).toBe(0);
  });

  it("skriva: coach, samordnare och avtalsansvarig i eget namn – ärendets startdatum ändras i samma steg; läsläge, ekonom, handledare och kommunen nekas", async () => {
    const s = fresh();
    s.insertRow("case_notes", note("note-csc"));
    s.insertRow("case_notes", note("note-sara", "u-sara"));
    s.insertRow("case_notes", note("note-johan", "u-johan"));
    const t = (a: Actor) => repoFor(a, s).table("case_start_changes");
    await expect(t(AMIRA).insert(change())).resolves.toBeTruthy();
    expect(s.getRow("cases", NEW)?.startDate).toBe("2027-02-03");
    // Nästa ändring utgår från det nya startdatumet och får nästa nummer – också bakåt.
    await expect(t(SARA).insert(change({ id: "csc-sara", changedBy: "u-sara", noteId: "note-sara", fromDate: "2027-02-03", toDate: "2027-02-02", seq: 2 }))).resolves.toBeTruthy();
    await expect(t(JOHAN).insert(change({ id: "csc-johan", changedBy: "u-johan", noteId: "note-johan", fromDate: "2027-02-02", toDate: "2027-02-04", seq: 3 }))).resolves.toBeTruthy();
    expect(s.getRow("cases", NEW)?.startDate).toBe("2027-02-04");
    const s2 = fresh();
    s2.insertRow("case_notes", note("note-csc"));
    for (const a of [KARIN, ROBIN, LARS, PETRA, MARIA]) {
      await expect(repoFor(a, s2).table("case_start_changes").insert(change({ id: `csc-${a.userId}`, changedBy: a.userId })), a.userId).rejects.toBeInstanceOf(PolicyError);
    }
    expect(s2.getRow("cases", NEW)?.startDate).toBe("2027-02-01");
  });

  it("nekas: i någon annans namn, fel avtal, anteckning i ett annat ärende, fel nummer, fel gammalt datum, samma datum, före första mötet och efter planerat slut", async () => {
    const s = fresh();
    s.insertRow("case_notes", note("note-csc"));
    const t = repoFor(AMIRA, s).table("case_start_changes");
    const bad: Partial<Tables["case_start_changes"]>[] = [
      { id: "csc-1", changedBy: "u-sara" }, { id: "csc-2", contractId: "c-ny" }, { id: "csc-3", noteId: "note-mehmet-handledare" }, { id: "csc-4", seq: 2 },
      { id: "csc-5", fromDate: "2027-01-28" }, { id: "csc-6", toDate: "2027-02-01" }, { id: "csc-7", toDate: "2027-01-31" }, { id: "csc-8", toDate: "2027-04-10" },
    ];
    for (const patch of bad) await expect(t.insert(change(patch)), patch.id).rejects.toBeInstanceOf(PolicyError);
    expect(s.getRow("cases", NEW)?.startDate).toBe("2027-02-01");
    // Planerat slut går.
    await expect(t.insert(change({ id: "csc-ok", toDate: "2027-04-09" }))).resolves.toBeTruthy();
  });

  it("nekas när månaden är fakturerad eller godkänd, när ett tillfälle före det nya datumet har manuell närvaro och när insatsen är avslutad", async () => {
    const refused = async (prepare: (s: MemoryStore<Tables>) => void, label: string) => {
      const s = fresh();
      s.insertRow("case_notes", note("note-csc"));
      prepare(s);
      await expect(repoFor(AMIRA, s).table("case_start_changes").insert(change()), label).rejects.toBeInstanceOf(PolicyError);
      expect(s.getRow("cases", NEW)?.startDate, label).toBe("2027-02-01");
    };
    for (const status of ["approved", "manual", "sent", "returned"] as const) await refused((s) => s.insertRow("invoice_drafts", draft("2027-02", status)), status);
    await refused((s) => s.insertRow("billing_runs", { id: "br-x", contractId: "c-bot", month: "2027-02", status: "closed", createdBy: "u-lars", createdAt: "2027-03-01T08:00", closedAt: null, closedBy: null }), "stängd körning");
    const first = all("activities").find((a) => a.caseId === NEW && a.startsAt === "2027-02-01T13:00")!;
    const registered = (source: "manual" | "auto"): Tables["attendance"] => ({
      id: "att-x", activityId: first.id, caseId: NEW, status: "present", reason: "", registeredBy: "u-amira", registeredAt: "2027-02-01T15:00", customerNotifiedAt: null, source,
    });
    await refused((s) => s.insertRow("attendance", registered("manual")), "manuell närvaro");
    await refused((s) => s.updateRow("cases", NEW, { status: "closed" }), "avslutad");
    // En godkänd mötesrapport före det nya datumet stoppar som manuell närvaro (checkInsBeforeStart); ett utkast gör det inte.
    const checkIn = (status: "approved" | "draft"): Tables["check_ins"] => ({
      ...all("check_ins")[0], id: "ci-csc", caseId: NEW, heldAt: "2027-02-01T13:00", status, approvedBy: status === "approved" ? "u-amira" : null, approvedAt: null,
    });
    await refused((s) => s.insertRow("check_ins", checkIn("approved")), "godkänd mötesrapport");
    // Ett underlag, en krediterad faktura och automatisk närvaro stoppar inte (hanteraren tar bort tillfället och raden efteråt).
    const allowed: ((s: MemoryStore<Tables>) => void)[] = [
      (s) => s.insertRow("invoice_drafts", draft("2027-02", "draft")),
      (s) => s.insertRow("invoice_drafts", draft("2027-02", "credited")),
      (s) => s.insertRow("attendance", registered("auto")),
      (s) => s.insertRow("check_ins", checkIn("draft")),
    ];
    for (const prepare of allowed) {
      const s = fresh();
      s.insertRow("case_notes", note("note-csc"));
      prepare(s);
      await expect(repoFor(AMIRA, s).table("case_start_changes").insert(change())).resolves.toBeTruthy();
    }
  });

  it("en månad som blir utan månadsrapport: en lämnad, granskad eller godkänd rapport eller en godkänd bedömning stoppar – utkast gör det inte", async () => {
    // 1 → 25 februari: februari får 4 inskrivna dagar (Botkyrka: minst 11).
    const later = change({ toDate: "2027-02-25" });
    const report = (status: Tables["reports"]["status"], patch: Partial<Tables["reports"]> = {}): Tables["reports"] => ({
      ...all("reports").find((r) => r.kind === "monthly")!, id: "rep-csc", caseId: NEW, month: "2027-02", periodStart: "2027-02-01", periodEnd: "2027-02-28", status, superseded: false, ...patch,
    });
    const assessment = (status: "approved" | "draft"): Tables["monthly_assessments"] => ({ ...all("monthly_assessments")[0], id: "ma-csc", caseId: NEW, month: "2027-02", status });
    const attempt = async (prepare: (s: MemoryStore<Tables>) => void, x = later) => {
      const s = fresh();
      s.insertRow("case_notes", note("note-csc"));
      prepare(s);
      return repoFor(AMIRA, s).table("case_start_changes").insert(x).then(() => true, (e) => (e instanceof PolicyError ? false : Promise.reject(e)));
    };
    for (const status of ["delivered", "opened", "approved", "reviewed"] as const) expect(await attempt((s) => s.insertRow("reports", report(status))), status).toBe(false);
    expect(await attempt((s) => s.insertRow("monthly_assessments", assessment("approved"))), "godkänd bedömning").toBe(false);
    expect(await attempt((s) => s.insertRow("reports", report("draft"))), "utkast").toBe(true);
    expect(await attempt((s) => s.insertRow("reports", report("delivered", { superseded: true }))), "ersatt").toBe(true);
    expect(await attempt((s) => s.insertRow("monthly_assessments", assessment("draft"))), "bedömning som utkast").toBe(true);
    // 1 → 18 februari behåller februari (11 dagar): en lämnad rapport stoppar inte.
    expect(await attempt((s) => s.insertRow("reports", report("delivered")), change({ toDate: "2027-02-18" })), "februari behålls").toBe(true);
  });

  it("fasen följer med när den var startdatumet; en pausad insats kan ändras; servern ändrar inte ärendet", async () => {
    const s = fresh();
    s.updateRow("cases", NEW, { phaseSince: "2027-02-01", status: "paused" });
    s.insertRow("case_notes", note("note-csc"));
    await expect(repoFor(AMIRA, s).table("case_start_changes").insert(change())).resolves.toBeTruthy();
    expect(s.getRow("cases", NEW)).toMatchObject({ startDate: "2027-02-03", phaseSince: "2027-02-03", status: "paused" });
    const sys = fresh();
    sys.insertRow("case_notes", note("note-csc"));
    await new MemoryRepo(sys, AMIRA, POLICIES, { bypass: true }).table("case_start_changes").insert(change());
    expect(sys.getRow("cases", NEW)?.startDate).toBe("2027-02-01");
  });

  it("motiveringen: en ny anteckning av den som ändrar, typ other, inte borttagen, skriven nyss – och låst efteråt", async () => {
    const s = fresh();
    s.insertRow("case_notes", note("note-sara", "u-sara"));
    s.insertRow("case_notes", { ...note("note-kontakt"), kind: "customer_contact", audience: "full" });
    s.insertRow("case_notes", { ...note("note-borta"), removedAt: "2027-02-01T09:30", removedBy: "u-amira" });
    s.insertRow("case_notes", note("note-gammal", "u-amira", NEW, "2027-01-20T10:00"));
    const t = repoFor(AMIRA, s).table("case_start_changes");
    for (const noteId of ["note-sara", "note-kontakt", "note-borta", "note-gammal"]) await expect(t.insert(change({ id: `csc-${noteId}`, noteId })), noteId).rejects.toBeInstanceOf(PolicyError);
    s.insertRow("case_notes", note("note-csc"));
    await expect(t.insert(change())).resolves.toBeTruthy();
    // Låst: varken författaren, samordnaren eller avtalsansvarig ändrar eller döljer den – servern kan.
    await expect(repoFor(AMIRA, s).table("case_notes").update("note-csc", { body: "Ny text." })).rejects.toBeInstanceOf(PolicyError);
    for (const a of [AMIRA, SARA, JOHAN]) {
      await expect(repoFor(a, s).table("case_notes").update("note-csc", { removedAt: "2027-02-01T09:40", removedBy: a.userId }), a.userId).rejects.toBeInstanceOf(PolicyError);
    }
    await expect(new MemoryRepo(s, AMIRA, POLICIES, { bypass: true }).table("case_notes").update("note-csc", { removedAt: "2027-02-01T09:40", removedBy: "u-amira" })).resolves.toBeTruthy();
  });

  it("ett satt startdatum ändras aldrig direkt – startdatumet sätts när insatsen startar och bara av coach, samordnare och avtalsansvarig", async () => {
    const s = fresh();
    const cases = (a: Actor) => repoFor(a, s).table("cases");
    for (const a of [AMIRA, SARA, JOHAN, LARS, MARIA]) await expect(cases(a).update(NEW, { startDate: "2027-02-03" }), a.userId).rejects.toBeInstanceOf(PolicyError);
    // Andra fält i ärendet ändras som förut.
    await expect(cases(SARA).update(NEW, { location: "Tumba" })).resolves.toBeTruthy();
    const confirmed = s.rows("cases").find((c) => c.status === "confirmed" && c.contractId === "c-bot" && !c.startDate)!;
    await expect(cases(LARS).update(confirmed.id, { startDate: "2027-02-03" })).rejects.toBeInstanceOf(PolicyError);
    const own = s.rows("cases").find((c) => c.referrerId === MARIA.userId && !c.startDate && c.contractId === "c-bot");
    if (own) await expect(cases(MARIA).update(own.id, { startDate: "2027-02-03" })).rejects.toBeInstanceOf(PolicyError);
    await expect(cases(AMIRA).update(confirmed.id, { startDate: "2027-02-03", status: "active" })).resolves.toBeTruthy();
    // Ett bekräftat ärende som redan har ett startdatum (BOT-27-0042, 2 februari) startas med ett annat datum – av Miljonbemanning.
    expect(s.getRow("cases", "case-270042")).toMatchObject({ status: "confirmed", startDate: "2027-02-02" });
    await expect(cases(LARS).update("case-270042", { startDate: "2027-02-03", status: "active" })).rejects.toBeInstanceOf(PolicyError);
    await expect(cases(SARA).update("case-270042", { startDate: "2027-02-03", status: "active" })).resolves.toBeTruthy();
    // Spärren går inte runt via statusen: en startad insats blir aldrig ostartad igen.
    await expect(cases(SARA).update(NEW, { status: "confirmed" })).rejects.toBeInstanceOf(PolicyError);
    await expect(cases(SARA).update(NEW, { status: "paused" })).resolves.toBeTruthy();
    // Ett nytt ärende har inget startdatum – inte heller kommunens beställning.
    const order = s.rows("cases").find((c) => c.referrerId === MARIA.userId && c.status === "received")!;
    const fresh2 = { ...order, id: "case-ny", caseNumber: "BOT-27-9999" };
    await expect(cases(MARIA).insert({ ...fresh2, startDate: "2027-01-05" })).rejects.toBeInstanceOf(PolicyError);
    await expect(cases(SARA).insert({ ...fresh2, id: "case-ny2", startDate: "2027-01-05" })).rejects.toBeInstanceOf(PolicyError);
  });

  it("kedjan: med klocka registreras ändringen med aktuell tid; en ändring ändras och raderas aldrig", async () => {
    const c = fresh();
    c.insertRow("case_notes", note("note-csc", "u-amira", NEW, "2027-02-01T09:12"));
    c.clock = () => "2027-02-01T09:12";
    const tc = repoFor(AMIRA, c).table("case_start_changes");
    await expect(tc.insert(change({ id: "csc-gammal", changedAt: "2027-01-20T10:00" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(tc.insert(change({ id: "csc-sen", changedAt: "2027-02-01T09:31" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(tc.insert(change({ id: "csc-nu", changedAt: "2027-02-01T09:14" }))).resolves.toBeTruthy();
    const s = fresh();
    const t = (a: Actor) => repoFor(a, s).table("case_start_changes");
    await expect(t(AMIRA).update("csc-seed-0031", { toDate: "2027-01-27" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(JOHAN).remove("csc-seed-0031")).rejects.toBeInstanceOf(PolicyError);
  });
});

describe("sparade rapporter (saved_reports, rapporter steg 4)", () => {
  const fresh = () => new MemoryStore<Tables>(createSeed());
  const at = "2027-02-01T09:30";
  const t = (a: Actor, s: MemoryStore<Tables>) => repoFor(a, s).table("saved_reports");
  const ids = async (a: Actor, s = store) => (await t(a, s).list()).map((r) => r.id).sort();
  const def = { v: 1, dataset: "deltagarmanader" };
  const base = (patch: Partial<Tables["saved_reports"]> = {}): Tables["saved_reports"] => ({
    id: "sr-x", contractId: "c-bot", ownerId: "u-sara", title: "Ny rapport", templateKey: null, definition: def, visibility: "private", createdAt: at,
    updatedAt: null, updatedBy: null, sharedAt: null, sharedBy: null, archivedAt: null, archivedBy: null, ...patch,
  });

  it("läsning: MB-byggrollerna egna och delade inom Miljonbemanning; kommunen och övriga inget", async () => {
    expect(await ids(SARA)).toEqual(["sr-seed-kommun", "sr-seed-mb", "sr-seed-privat"]);
    expect(await ids(KARIN)).toEqual(["sr-seed-kommun", "sr-seed-mb"]);
    expect(await ids(JOHAN)).toEqual(["sr-seed-kommun", "sr-seed-mb"]);
    for (const a of [ROBIN, AMIRA, PETRA, LARS, MARIA, OMAR, DELTAGARE]) expect(await ids(a), a.userId).toEqual([]);
    // Rapporterna delas aldrig med kommunen (beslut 2026-10-07): ingen rad i testdatat har den gamla delningen.
    expect(all("saved_reports").map((r) => r.visibility).sort()).toEqual(["mb", "mb", "private"]);
  });

  it("ny rad: byggroll i eget namn; ingen delar med kommunen; delning i eget namn", async () => {
    const s = fresh();
    await expect(t(SARA, s).insert(base())).resolves.toBeTruthy();
    await expect(t(KARIN, s).insert(base({ id: "sr-k", ownerId: "u-karin", visibility: "mb", sharedAt: at, sharedBy: "u-karin" }))).resolves.toBeTruthy();
    await expect(t(SARA, s).insert(base({ id: "sr-c", visibility: "customer" as never, sharedAt: at, sharedBy: "u-sara" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(t(KARIN, s).insert(base({ id: "sr-c2", ownerId: "u-karin", visibility: "customer" as never, sharedAt: at, sharedBy: "u-karin" }))).rejects.toBeInstanceOf(PolicyError);
    // Inte heller avtalsansvarig (delningen med kommunen är borttagen, 0026).
    await expect(t(JOHAN, s).insert(base({ id: "sr-c3", ownerId: "u-johan", visibility: "customer" as never, sharedAt: at, sharedBy: "u-johan" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(t(SARA, s).insert(base({ id: "sr-o", ownerId: "u-karin" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(t(SARA, s).insert(base({ id: "sr-s", visibility: "mb", sharedAt: at, sharedBy: "u-karin" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(t(SARA, s).insert(base({ id: "sr-a", archivedAt: at, archivedBy: "u-sara" }))).rejects.toBeInstanceOf(PolicyError);
    await expect(t(SARA, s).insert(base({ id: "sr-t", templateKey: "Anna Andersson" }))).rejects.toBeInstanceOf(PolicyError);
    // Ett avtal man inte är medlem i.
    await expect(t(JOHAN, s).insert(base({ id: "sr-ny", contractId: "c-ny", ownerId: "u-johan" }))).rejects.toBeInstanceOf(PolicyError);
    for (const a of [ROBIN, AMIRA, LARS, MARIA]) await expect(t(a, s).insert(base({ id: `sr-${a.userId}`, ownerId: a.userId })), a.userId).rejects.toBeInstanceOf(PolicyError);
  });

  it("bara ägaren ändrar innehållet; avtalsansvarig ändrar delningen och arkiverar – aldrig till privat eller till kommunen", async () => {
    const s = fresh();
    // Ägaren (chef) ändrar sin delade rapport; avtalsansvarig får inte ändra titeln på den.
    await expect(t(JOHAN, s).update("sr-seed-mb", { title: "Ändrad", updatedAt: at, updatedBy: "u-johan" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(KARIN, s).update("sr-seed-mb", { title: "Ändrad", updatedAt: at, updatedBy: "u-karin" })).resolves.toBeTruthy();
    // Avtalsansvarig gör inte någon annans rapport privat och delar den inte med kommunen (borttaget 2026-10-07).
    await expect(t(JOHAN, s).update("sr-seed-mb", { visibility: "private", sharedAt: at, sharedBy: "u-johan" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(JOHAN, s).update("sr-seed-mb", { visibility: "customer" as never, sharedAt: at, sharedBy: "u-johan" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(KARIN, s).update("sr-seed-mb", { visibility: "customer" as never, sharedAt: at, sharedBy: "u-karin" })).rejects.toBeInstanceOf(PolicyError);
    // Avtalsansvarig arkiverar någon annans delade rapport.
    await expect(t(JOHAN, s).update("sr-seed-mb", { archivedAt: at, archivedBy: "u-johan" })).resolves.toBeTruthy();
    // En arkiverad rad ändras aldrig – men går att läsa tillbaka.
    await expect(t(KARIN, s).update("sr-seed-mb", { title: "Ny", updatedAt: at, updatedBy: "u-karin" })).rejects.toBeInstanceOf(PolicyError);
    expect(await ids(KARIN, s)).toContain("sr-seed-mb");
    expect(await ids(MARIA, s)).toEqual([]);
  });

  it("samma person ändrar delningen två gånger inom samma minut (samma shared_at och shared_by) – båda godkänns", async () => {
    const s = fresh();
    await expect(t(KARIN, s).update("sr-seed-mb", { visibility: "private", sharedAt: at, sharedBy: "u-karin" })).resolves.toBeTruthy();
    await expect(t(KARIN, s).update("sr-seed-mb", { visibility: "mb", sharedAt: at, sharedBy: "u-karin" })).resolves.toBeTruthy();
    // shared_* ändras bara tillsammans med delningen; en tom ändring och ändrade fasta fält nekas; ingen raderar.
    await expect(t(KARIN, s).update("sr-seed-mb", { sharedAt: "2027-02-01T10:00" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(KARIN, s).update("sr-seed-mb", { title: "Progression per avtalsområde" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(KARIN, s).update("sr-seed-mb", { ownerId: "u-sara" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(KARIN, s).update("sr-seed-mb", { contractId: "c-ny" })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(KARIN, s).update("sr-seed-mb", { createdAt: at })).rejects.toBeInstanceOf(PolicyError);
    await expect(t(KARIN, s).remove("sr-seed-mb")).rejects.toBeInstanceOf(PolicyError);
    await expect(t(SARA, s).update("sr-seed-privat", { archivedAt: at, archivedBy: "u-sara" })).resolves.toBeTruthy();
    expect(await ids(SARA, s)).toContain("sr-seed-privat");
  });
});

describe("bilagor till beställningen (case_attachments, 0024)", () => {
  const NADIA = tagged("nadia");
  const at = "2027-02-01T09:13";
  const att = (id: string, patch: Partial<Tables["case_attachments"]> = {}): Tables["case_attachments"] => ({
    id, contractId: "c-bot", kind: "order", category: null, caseId: NADIA, uploadedBy: "k-maria", fileName: "Bakgrund.pdf", mimeType: "application/pdf", bytes: 1200,
    storagePath: `c-bot/${id}.pdf`, status: "uploaded", createdAt: at, linkedAt: at, removedAt: null, removedBy: null, deletedAt: null, deleteReason: null, ...patch,
  });
  const withFiles = (s = new MemoryStore<Tables>(createSeed())) => {
    s.insertRow("case_attachments", att("att-nadia"));
    s.insertRow("case_attachments", att("att-utkast", { caseId: null, linkedAt: null }));
    s.insertRow("case_attachments", att("att-borttagen", { status: "deleted", removedAt: at, removedBy: "k-maria", deletedAt: at, deleteReason: "removed" }));
    return s;
  };
  const files = withFiles();
  // Testdatats egna deltagarfiler (att-seed-…) prövas i blocket nedan.
  const ids = async (a: Actor, s = files) => (await repoFor(a, s).table("case_attachments").list()).map((r) => r.id).filter((id) => !id.startsWith("att-seed-")).sort();

  it("läsning: samordnare, avtalsansvarig, coach med full åtkomst och beställande handläggare – aldrig handledare, ekonom, chef eller admin", async () => {
    // Nadias ärende: Maria beställde, Amira är huvudcoach. Erik (coach) ser den sedan 2026-10-09. Den vilande rollen handledare aldrig.
    expect(await ids(MARIA)).toEqual(["att-nadia", "att-utkast"]);
    for (const a of [SARA, JOHAN, AMIRA, ERIK]) expect(await ids(a), a.userId).toEqual(["att-nadia"]);
    for (const a of [PETRA, LARS, KARIN, ROBIN, OMAR, who("k-ahmed"), DELTAGARE]) expect(await ids(a), a.userId).toEqual([]);
  });
  it("en fil som inte hör till en skickad beställning läses bara av den som laddade upp – en raderad fil av ingen", async () => {
    for (const a of [SARA, JOHAN, AMIRA, OMAR]) expect(await ids(a), a.userId).not.toContain("att-utkast");
    for (const a of [MARIA, SARA, JOHAN, AMIRA]) expect(await ids(a), a.userId).not.toContain("att-borttagen");
  });
  it("skyddade personuppgifter (vilande spärr): bara namngiven huvudcoach, avtalsansvarig och beställande handläggare", async () => {
    const s = withFiles(withProtected());
    const sk = s.getRow("cases", tagged("skyddad"))!;
    s.insertRow("case_attachments", att("att-skyddad", { caseId: sk.id, uploadedBy: "k-omar" }));
    for (const a of [OMAR, ERIK, JOHAN]) expect(await ids(a, s), a.userId).toContain("att-skyddad");
    for (const a of [SARA, KARIN, ROBIN, MARIA]) expect(await ids(a, s), a.userId).not.toContain("att-skyddad");
  });
  it("raderna skrivs bara av systemet (ctx.attachments)", async () => {
    const s = withFiles();
    for (const a of [MARIA, SARA, JOHAN, AMIRA, ROBIN]) {
      await expect(repoFor(a, s).table("case_attachments").insert(att(`att-${a.userId}`, { uploadedBy: a.userId })), a.userId).rejects.toBeInstanceOf(PolicyError);
      await expect(repoFor(a, s).table("case_attachments").update("att-nadia", { status: "deleted" }), a.userId).rejects.toBeInstanceOf(PolicyError);
      await expect(repoFor(a, s).table("case_attachments").remove("att-nadia"), a.userId).rejects.toBeInstanceOf(PolicyError);
    }
  });
});

describe("filer på deltagarkortet (case_attachments kind participant, 0037 – Karims beslut 2026-10-29)", () => {
  const NADIA = tagged("nadia");
  const at = "2027-02-01T09:13";
  const file = (id: string, patch: Partial<Tables["case_attachments"]> = {}): Tables["case_attachments"] => ({
    id, contractId: "c-bot", kind: "participant", category: "cv", caseId: NADIA, uploadedBy: "u-amira", fileName: "CV.pdf", mimeType: "application/pdf", bytes: 1200,
    storagePath: `c-bot/${id}.pdf`, status: "uploaded", createdAt: at, linkedAt: at, removedAt: null, removedBy: null, deletedAt: null, deleteReason: null, ...patch,
  });
  const withFiles = (s = new MemoryStore<Tables>(createSeed())) => {
    s.insertRow("case_attachments", file("att-cv"));
    s.insertRow("case_attachments", file("att-brev", { category: "personligt_brev", uploadedBy: "u-sara" }));
    // Uppladdad av kommunens handläggare (kan inte hända – prövar att uppladdaren inte avgör läsrätten för en deltagarfil).
    s.insertRow("case_attachments", file("att-fran-kommunen", { category: "ovrigt", uploadedBy: "k-maria" }));
    s.insertRow("case_attachments", file("att-cv-borttagen", { status: "deleted", removedAt: at, removedBy: "u-amira", deletedAt: at, deleteReason: "removed" }));
    return s;
  };
  const files = withFiles();
  const mine = ["att-brev", "att-cv", "att-fran-kommunen"];
  const ids = async (a: Actor, s = files) => (await repoFor(a, s).table("case_attachments").list({ kind: "participant", caseId: NADIA })).map((r) => r.id).filter((id) => !id.startsWith("att-seed-")).sort();

  it("läsning: samordnare, avtalsansvarig och coach med full åtkomst – aldrig kommunen (inte heller handläggaren som beställde), ekonom, chef, admin eller handledare", async () => {
    for (const a of [SARA, JOHAN, AMIRA, ERIK]) expect(await ids(a), a.userId).toEqual(mine);
    for (const a of [MARIA, OMAR, who("k-ahmed"), PETRA, LARS, KARIN, ROBIN, DELTAGARE]) expect(await ids(a), a.userId).toEqual([]);
    // Också get(id) – kommunens handläggare får inte ens filen hon själv skulle ha laddat upp.
    expect(await repoFor(MARIA, files).table("case_attachments").get("att-fran-kommunen")).toBeFalsy();
    expect(canReadRow("case_attachments", file("x"), MARIA, files.raw())).toBe(false);
    // Testdatats deltagarfiler: samma regel.
    const seeded = files.raw().all("case_attachments").filter((x) => x.kind === "participant" && x.id.startsWith("att-seed-"));
    expect(seeded.length).toBeGreaterThan(0);
    for (const x of seeded) {
      expect(canReadRow("case_attachments", x, SARA, files.raw()), x.id).toBe(true);
      for (const a of [MARIA, OMAR, LARS, KARIN, ROBIN]) expect(canReadRow("case_attachments", x, a, files.raw()), `${x.id} ${a.userId}`).toBe(false);
    }
  });
  it("en raderad fil läses av ingen; en deltagarfil utan ärende (finns inte – kontrollen i 0037) läses inte heller av den som laddade upp", async () => {
    for (const a of [SARA, JOHAN, AMIRA]) expect(await ids(a), a.userId).not.toContain("att-cv-borttagen");
    const orphan = file("att-utan-arende", { caseId: null, linkedAt: null, uploadedBy: "u-sara" });
    expect(canReadRow("case_attachments", orphan, SARA, files.raw())).toBe(false);
  });
  it("skyddade personuppgifter (vilande spärr): bara namngiven huvudcoach och avtalsansvarig – kommunen aldrig", async () => {
    const s = withFiles(withProtected());
    const sk = s.getRow("cases", tagged("skyddad"))!;
    s.insertRow("case_attachments", file("att-skyddad-cv", { caseId: sk.id }));
    const read = async (a: Actor) => (await repoFor(a, s).table("case_attachments").list({ caseId: sk.id, kind: "participant" })).map((r) => r.id);
    for (const a of [ERIK, JOHAN]) expect(await read(a), a.userId).toEqual(["att-skyddad-cv"]);
    for (const a of [SARA, AMIRA, OMAR, KARIN, ROBIN, MARIA]) expect(await read(a), a.userId).toEqual([]);
  });
  it("raderna skrivs bara av systemet (ctx.attachments)", async () => {
    const s = withFiles();
    for (const a of [SARA, JOHAN, AMIRA, MARIA, ROBIN]) {
      await expect(repoFor(a, s).table("case_attachments").insert(file(`att-${a.userId}`, { uploadedBy: a.userId })), a.userId).rejects.toBeInstanceOf(PolicyError);
      await expect(repoFor(a, s).table("case_attachments").update("att-cv", { category: "ovrigt" }), a.userId).rejects.toBeInstanceOf(PolicyError);
      await expect(repoFor(a, s).table("case_attachments").remove("att-cv"), a.userId).rejects.toBeInstanceOf(PolicyError);
    }
  });
});

describe("prestanda", () => {
  it("en coach listar alla aktiviteter och närvaro snabbt", async () => {
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) {
      await repoFor(AMIRA).table("activities").list();
      await repoFor(AMIRA).table("attendance").list();
    }
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe("deltagaren kom inte till första mötet (first_meeting_no_shows, 0040, Karims beslut 2026-11-09)", () => {
  // BOT-27-0043 (huvudcoach Erik, handläggare Omar): bekräftat, inget startdatum, första mötet fredag 29 januari kl. 14.00.
  const CASE = "case-270043";
  const AT = "2027-01-29T14:00";
  const fresh = (clock?: string) => {
    const s = new MemoryStore<Tables>(createSeed(), UNIQUE_KEYS);
    if (clock) s.clock = () => clock;
    return s;
  };
  const row = (patch: Partial<Tables["first_meeting_no_shows"]> = {}): Tables["first_meeting_no_shows"] => ({
    id: "fmns-x", caseId: CASE, contractId: "c-bot", meetingAt: AT, kind: "uteblev", reason: null, registeredBy: "u-erik", registeredAt: "2027-02-01T09:12", ...patch,
  });
  const t = (a: Actor, s: MemoryStore<Tables>) => repoFor(a, s).table("first_meeting_no_shows");

  it("testdatat: BOT-27-0043 är bekräftat utan startdatum och tillfällen, och första mötet har varit", () => {
    const c = raw.get("cases", CASE)!;
    expect(c).toMatchObject({ status: "confirmed", startDate: null, firstMeetingAt: AT, leadCoachId: "u-erik", referrerId: "k-omar" });
    expect(all("activities").filter((a) => a.caseId === CASE)).toEqual([]);
    expect(all("first_meeting_no_shows")).toEqual([]);
  });

  it("läsning: Miljonbemanning med full- eller teamåtkomst – aldrig kommunen (inte heller handläggaren som beställde), ekonomen eller deltagaren", async () => {
    const s = fresh();
    s.insertRow("first_meeting_no_shows", row());
    for (const a of [ERIK, AMIRA, SARA, JOHAN, KARIN, ROBIN, PETRA]) expect(await t(a, s).count(), a.userId).toBe(1);
    for (const a of [LARS, OMAR, MARIA, DELTAGARE]) expect(await t(a, s).count(), a.userId).toBe(0);
    expect(canReadRow("first_meeting_no_shows", row(), OMAR, s.raw())).toBe(false);
  });

  it("skriva: den som arbetar i ärendet i eget namn (också coach som inte är huvudcoach) – chef, admin, ekonom och kommunen nekas", async () => {
    for (const a of [ERIK, AMIRA, SARA, JOHAN, PETRA]) {
      await expect(t(a, fresh("2027-02-01T09:12")).insert(row({ registeredBy: a.userId })), a.userId).resolves.toBeTruthy();
    }
    for (const a of [KARIN, ROBIN, LARS, OMAR, MARIA, DELTAGARE]) {
      await expect(t(a, fresh("2027-02-01T09:12")).insert(row({ registeredBy: a.userId })), a.userId).rejects.toBeInstanceOf(PolicyError);
    }
  });

  it("nekas: i någon annans namn, fel avtal, ett annat möte, giltig frånvaro utan orsak eller med bara blanksteg, för lång orsak, okänt slag och gammal tid", async () => {
    const bad: [string, Partial<Tables["first_meeting_no_shows"]>][] = [
      ["i någon annans namn", { registeredBy: "u-amira" }], ["fel avtal", { contractId: "c-ny" }], ["ett annat möte", { meetingAt: "2027-01-28T14:00" }],
      ["giltig utan orsak", { kind: "giltig", reason: null }], ["giltig med blanksteg", { kind: "giltig", reason: "   " }], ["för lång orsak", { reason: "x".repeat(301) }],
      ["okänt slag", { kind: "sjuk" as never }], ["gammal tid", { registeredAt: "2027-01-31T09:12" }],
    ];
    for (const [label, patch] of bad) await expect(t(ERIK, fresh("2027-02-01T09:12")).insert(row(patch)), label).rejects.toBeInstanceOf(PolicyError);
    await expect(t(ERIK, fresh("2027-02-01T09:12")).insert(row({ kind: "giltig", reason: "Sjuk enligt handläggaren." }))).resolves.toBeTruthy();
    await expect(t(ERIK, fresh("2027-02-01T09:12")).insert(row({ reason: "x".repeat(300) }))).resolves.toBeTruthy();
  });

  it("bara ett bekräftat ärende utan startdatum vars första möte har varit – för alla, också systemet", async () => {
    const sys = (s: MemoryStore<Tables>) => new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true }).table("first_meeting_no_shows");
    const cases: [string, (s: MemoryStore<Tables>) => void, string | undefined][] = [
      ["mötet har inte varit", () => undefined, "2027-01-29T13:59"],
      ["insatsen har startat", (s) => s.updateRow("cases", CASE, { status: "active", startDate: "2027-01-29" }), undefined],
      ["bekräftat med startdatum", (s) => s.updateRow("cases", CASE, { startDate: "2027-02-01" }), undefined],
      ["avslutat", (s) => s.updateRow("cases", CASE, { status: "closed", endDate: "2027-02-01" }), undefined],
      ["inget möte bokat", (s) => s.updateRow("cases", CASE, { firstMeetingAt: null }), undefined],
      ["mötet har bokats om", (s) => s.updateRow("cases", CASE, { firstMeetingAt: "2027-02-03T10:00" }), undefined],
    ];
    for (const [label, prep, clock] of cases) {
      const s = fresh(clock);
      prep(s);
      await expect(t(ERIK, s).insert(row({ registeredAt: clock ?? "2027-02-01T09:12" })), `${label} (Erik)`).rejects.toBeInstanceOf(PolicyError);
      await expect(sys(s).insert(row({ registeredAt: clock ?? "2027-02-01T09:12" })), `${label} (systemet)`).rejects.toBeInstanceOf(PolicyError);
    }
    // Precis när mötet börjar går det.
    await expect(t(ERIK, fresh(AT)).insert(row({ registeredAt: AT }))).resolves.toBeTruthy();
  });

  it("ett möte en gång – och raden ändras aldrig; bara systemet tar bort (gallring)", async () => {
    const s = fresh("2027-02-01T09:12");
    await t(ERIK, s).insert(row());
    await expect(t(SARA, s).insert(row({ id: "fmns-y", registeredBy: "u-sara" }))).rejects.toBeInstanceOf(UniqueError);
    await expect(t(ERIK, s).update("fmns-x", { kind: "giltig", reason: "Ändrad." })).rejects.toBeInstanceOf(PolicyError);
    for (const a of [ERIK, SARA, JOHAN, KARIN, ROBIN, LARS, OMAR]) await expect(t(a, s).remove("fmns-x"), a.userId).rejects.toBeInstanceOf(PolicyError);
    const sys = new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true }).table("first_meeting_no_shows");
    await expect(sys.update("fmns-x", { reason: "x" })).rejects.toBeInstanceOf(PolicyError);
    expect(s.getRow("first_meeting_no_shows", "fmns-x")).toMatchObject({ kind: "uteblev", reason: null });
    // Ett nytt första möte (bokat om) kan registreras en gång till.
    s.updateRow("cases", CASE, { firstMeetingAt: "2027-02-01T09:00" });
    await expect(t(ERIK, s).insert(row({ id: "fmns-z", meetingAt: "2027-02-01T09:00" }))).resolves.toBeTruthy();
    // Gallring: systemet (service role) tar bort raderna.
    await sys.remove("fmns-x");
    await sys.remove("fmns-z");
    expect(s.rows("first_meeting_no_shows")).toEqual([]);
  });

  it("startdatumet sätts inte så länge det nuvarande första mötet är registrerat – för alla, också systemet och Ändra startdatum", async () => {
    const s = fresh("2027-02-01T09:12");
    s.insertRow("first_meeting_no_shows", row());
    const sys = new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true }).table("cases");
    // Ärendets första möte är mötet som deltagaren inte kom till: inget startdatum, vilken dag det än är.
    for (const day of ["2027-01-29", "2027-02-01"]) {
      await expect(repoFor(ERIK, s).table("cases").update(CASE, { status: "active", startDate: day }), `${day} (Erik)`).rejects.toBeInstanceOf(PolicyError);
      await expect(sys.update(CASE, { startDate: day }), `${day} (systemet)`).rejects.toBeInstanceOf(PolicyError);
    }
    expect(s.getRow("cases", CASE)).toMatchObject({ status: "confirmed", startDate: null });
    // Andra ändringar i ärendet påverkas inte.
    await expect(sys.update(CASE, { phase: 2 })).resolves.toMatchObject({ phase: 2 });
    // Nytt första möte samma dag kl. 16.00 (deltagaren kom): insatsen kan starta samma dag.
    s.updateRow("cases", CASE, { firstMeetingAt: "2027-01-29T16:00" });
    await expect(repoFor(ERIK, s).table("cases").update(CASE, { status: "active", startDate: "2027-01-29" })).resolves.toMatchObject({ startDate: "2027-01-29" });
    // Ändra startdatum: nekas bara om ärendets nuvarande första möte är registrerat (caseStartChangeApplies – triggern körs också där).
    const note = { id: "note-fmns", contractId: "c-bot", caseId: CASE, authorId: "u-erik", occurredOn: "2027-02-01", kind: "other" as const, audience: "team" as const,
      body: "Startdatumet ändrat.", createdAt: "2027-02-01T09:12", updatedAt: null, removedAt: null, removedBy: null };
    s.insertRow("case_notes", note);
    const change = { id: "csc-fmns", caseId: CASE, contractId: "c-bot", seq: 1, fromDate: "2027-01-29", toDate: "2027-02-02", noteId: note.id, changedBy: "u-erik", changedAt: "2027-02-01T09:12" };
    s.updateRow("cases", CASE, { firstMeetingAt: AT });
    await expect(repoFor(ERIK, s).table("case_start_changes").insert(change)).rejects.toBeInstanceOf(PolicyError);
    expect(s.getRow("cases", CASE)).toMatchObject({ startDate: "2027-01-29" });
    s.updateRow("cases", CASE, { firstMeetingAt: "2027-01-29T16:00" });
    await expect(repoFor(ERIK, s).table("case_start_changes").insert(change)).resolves.toBeTruthy();
    expect(s.getRow("cases", CASE)).toMatchObject({ startDate: "2027-02-02" });
  });
});
