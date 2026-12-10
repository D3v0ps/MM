// Kontaktlistan (Karims beslut 2026-12-09): arenden.kontaktlistaFil och arenden.kontaktlistaKopiera mot testdatat i minnet
// (MemoryRuntime, samma hanterare som appen). Roller, urval, den vilande spärren, revisionsloggen, Excel-filen och SMS via Telavox.
// Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor, Role } from "@/api/roles";
import { ApiError } from "@/api/server";
import { BOTKYRKA_CONFIG, OperationalConfigSchema, telavoxSmsOn } from "@/core/config";
import { base64ToBytes } from "@/core/export/base64";
import { entryText, readZip } from "@/core/export/read-zip.test-helper";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, decodeTestPnr, DEMO_START } from "@/data/seed";
import type { Case, Tables } from "@/data/schema";
import { detailText } from "@/features/admin/audit-text";
import { caseContactsCopy, caseContactsFile, caseList, type ContactListFilterInput } from "./api";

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
const sara = () => as("u-sara", "samordnare");
const johan = () => as("u-johan", "avtalsansvarig");
const amira = () => as("u-amira", "coach");

type FileResult = Awaited<ReturnType<typeof runFile>>;
const runFile = (input: Partial<ContactListFilterInput>, actor: Actor) =>
  rt.run("command", caseContactsFile.key, { selection: "pagaende", scope: "alla", ...input }, actor) as Promise<
    { ok: true; filename: string; mime: string; content: string; counts: Record<string, number> } | { ok: false; error: string; message?: string }
  >;
const runCopy = (input: Partial<ContactListFilterInput> & { recipients: "email" | "telavox" }, actor: Actor) =>
  rt.run("command", caseContactsCopy.key, { selection: "pagaende", scope: "alla", ...input }, actor) as Promise<
    { ok: true; text: string; recipients: number; missing: number; duplicates: number } | { ok: false; error: string; message?: string }
  >;
const logs = () => rt.raw().all("audit_log").filter((l) => l.action.startsWith("export.participant_contacts"));

/** Bladets celler som text, rad för rad (inlineStr). */
async function sheetRows(r: FileResult): Promise<{ xml: string; rows: string[][]; entries: string[] }> {
  if (!r.ok) throw new Error(r.error);
  const entries = await readZip(base64ToBytes(r.content));
  const xml = entryText(entries, "xl/worksheets/sheet1.xml");
  const rows = [...xml.matchAll(/<row r="\d+">(.*?)<\/row>/g)].map((m) => {
    const cells: string[] = [];
    for (const c of m[1].matchAll(/<c r="([A-Z]+)\d+"[^>]*>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>/g)) {
      const col = c[1].charCodeAt(0) - 65;
      cells[col] = (c[2] ?? c[3] ?? "").replace(/&amp;/g, "&");
    }
    return Array.from(cells, (x) => x ?? "");
  });
  return { xml, rows, entries: entries.map((e) => e.name) };
}

const cases = () => rt.raw().all("cases").filter((c) => c.contractId === "c-bot");
const numbers = (list: Case[]) => list.map((c) => c.caseNumber).sort();
const withTelavox = (on = true) => {
  const c = rt.raw().get("contracts", "c-bot")!;
  rt.store.updateRow("contracts", "c-bot", { config: { ...(c.config as object), participantContacts: { telavoxSms: on } } as never });
};

describe("vem får kontaktlistan", () => {
  it("samordnare, avtalsansvarig och coach får filen och mottagarna", async () => {
    for (const actor of [sara(), johan(), amira()]) {
      expect((await runFile({}, actor)).ok, actor.role).toBe(true);
      expect((await runCopy({ recipients: "email" }, actor)).ok, actor.role).toBe(true);
    }
  });

  it("chefen, systemadministratören, ekonomen, kommunens handläggare och enhetschef nekas – också coachen med vald roll ekonom och den vilande rollen handledare", async () => {
    const denied: Actor[] = [
      as("u-karin", "chef"), as("u-robin", "admin"), as("u-lars", "ekonom"), as("k-maria", "kommun_handlaggare"), as("k-sanna", "kommun_enhetschef"),
      // Rollvalet i sidopanelen avgör (summan av rollerna är inte byggd): vald roll ekonom ger 403 också för den som är coach.
      { ...amira(), role: "ekonom" }, { ...amira(), role: "handledare" },
    ];
    for (const actor of denied) {
      await expect(runFile({}, actor), actor.role).rejects.toBeInstanceOf(ApiError);
      await expect(runCopy({ recipients: "email" }, actor), actor.role).rejects.toBeInstanceOf(ApiError);
    }
    expect(logs()).toEqual([]);
  });

  it("kommunens vy nekar kommandona – avtalsansvarig som ser portalen som en handläggare får ingenting", async () => {
    for (const key of [caseContactsFile.key, caseContactsCopy.key]) {
      const err = await rt.run("command", key, { selection: "pagaende", scope: "alla", recipients: "email" }, johan(), "k-maria").then(() => null, (e: unknown) => e);
      expect(err, key).toBeInstanceOf(ApiError);
      expect((err as ApiError).status, key).toBe(403);
    }
    expect(logs()).toEqual([]);
  });

  it("ärendelistan säger vem som har knappen: samordnare, avtalsansvarig och coach – inte chefen eller systemadministratören", async () => {
    for (const actor of [sara(), johan(), amira()]) expect((await rt.run("query", caseList.key, {}, actor) as { contactList: unknown }).contactList, actor.role).toEqual({ contractId: "c-bot", telavox: false });
    for (const actor of [as("u-karin", "chef"), as("u-robin", "admin")]) expect((await rt.run("query", caseList.key, {}, actor) as { contactList: unknown }).contactList, actor.role).toBeNull();
    withTelavox();
    expect((await rt.run("query", caseList.key, {}, amira()) as { contactList: unknown }).contactList).toEqual({ contractId: "c-bot", telavox: true });
  });

  it("ett avtal där läsaren inte är medlem ger forbidden – ingenting loggas", async () => {
    expect(await runFile({ contractId: "c-annat" }, sara())).toMatchObject({ ok: false, error: "forbidden" });
    expect(await runCopy({ contractId: "c-annat", recipients: "email" }, sara())).toMatchObject({ ok: false, error: "forbidden" });
    expect(logs()).toEqual([]);
  });
});

describe("urvalet", () => {
  it("pågående och pausade, bekräftade eller alla tre – aldrig mottagna, ordererkända, avslutade eller avböjda", async () => {
    const paused = cases().find((c) => c.status === "active")!;
    rt.store.updateRow("cases", paused.id, { status: "paused" });
    const declined = cases().find((c) => c.status === "acknowledged")!;
    rt.store.updateRow("cases", declined.id, { status: "declined" });
    const expected = (statuses: string[]) => numbers(cases().filter((c) => statuses.includes(c.status)));
    for (const [selection, statuses] of [["pagaende", ["active", "paused"]], ["bekraftade", ["confirmed"]], ["alla", ["confirmed", "active", "paused"]]] as const) {
      const { rows } = await sheetRows(await runFile({ selection }, sara()));
      expect(rows.slice(1).map((r) => r[0]).sort(), selection).toEqual(expected([...statuses]));
    }
    const { rows } = await sheetRows(await runFile({ selection: "alla" }, sara()));
    const never = cases().filter((c) => !["confirmed", "active", "paused"].includes(c.status));
    expect(never.length).toBeGreaterThan(100);
    expect(rows.map((r) => r[0])).not.toEqual(expect.arrayContaining([never[0].caseNumber]));
    for (const c of never) expect(rows.some((r) => r[0] === c.caseNumber), c.status).toBe(false);
  });

  it("coachen: alla ärenden i avtalet med Alla, bara de egna (huvudcoach eller i teamet) med Mina", async () => {
    const open = cases().filter((c) => c.status === "active" || c.status === "paused");
    const all = await sheetRows(await runFile({ scope: "alla" }, amira()));
    expect(all.rows.slice(1).map((r) => r[0]).sort()).toEqual(numbers(open));
    const team = new Set(rt.raw().all("case_team").filter((t) => t.userId === "u-amira").map((t) => t.caseId));
    const mine = open.filter((c) => c.leadCoachId === "u-amira" || team.has(c.id));
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.length).toBeLessThan(open.length);
    const own = await sheetRows(await runFile({ scope: "mina" }, amira()));
    expect(own.rows.slice(1).map((r) => r[0]).sort()).toEqual(numbers(mine));
  });

  it("yrkesområde och huvudcoach väljs på servern – ett område eller en coach utan deltagare ger empty och ingen logg", async () => {
    const open = cases().filter((c) => c.status === "active");
    const area = open[0].primaryAreaCode!;
    const byArea = await sheetRows(await runFile({ areaCode: area }, sara()));
    expect(byArea.rows.slice(1).map((r) => r[0]).sort()).toEqual(numbers(open.filter((c) => c.primaryAreaCode === area)));
    const coach = open[0].leadCoachId!;
    const byCoach = await sheetRows(await runFile({ leadCoachId: coach }, sara()));
    expect(byCoach.rows.slice(1).map((r) => r[0]).sort()).toEqual(numbers(open.filter((c) => c.leadCoachId === coach)));
    const before = logs().length;
    expect(await runFile({ areaCode: "ZZ" }, sara())).toMatchObject({ ok: false, error: "empty" });
    expect(await runCopy({ leadCoachId: "u-finns-inte", recipients: "email" }, sara())).toMatchObject({ ok: false, error: "empty" });
    expect(logs()).toHaveLength(before);
  });

  it("vilande spärr: en person med skyddade personuppgifter kommer aldrig med – inte heller för huvudcoachen eller avtalsansvarig", async () => {
    const c = cases().find((x) => x.status === "active" && x.leadCoachId === "u-amira")!;
    const person = rt.raw().get("persons", c.personId)!;
    rt.store.updateRow("persons", person.id, { protectedIdentity: true });
    for (const actor of [amira(), johan(), sara()]) {
      const r = await runFile({ scope: actor.role === "coach" ? "mina" : "alla" }, actor);
      const { rows } = await sheetRows(r);
      expect(rows.some((x) => x[0] === c.caseNumber), actor.role).toBe(false);
      const copy = await runCopy({ recipients: "email" }, actor);
      expect(copy.ok && copy.text.includes(person.email), actor.role).toBe(false);
    }
    for (const l of logs()) expect(l.details.caseIds as string[]).not.toContain(c.id);
  });
});

describe("filen", () => {
  it("Excel med bladet Deltagare: kolumnerna i ordning, nollan först i numret står kvar, inga formler, inga personnummer – filnamnet bara prefix och dag", async () => {
    const r = await runFile({}, sara());
    expect(r).toMatchObject({ ok: true, filename: "deltagare_bot_2027-02-01.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const { xml, rows, entries } = await sheetRows(r);
    expect(entries).toContain("xl/workbook.xml");
    expect(entryText(await readZip(base64ToBytes((r as { content: string }).content)), "xl/workbook.xml")).toContain('name="Deltagare"');
    expect(rows[0]).toEqual(["Ärendenummer", "Förnamn", "Efternamn", "E-post", "Telefonnummer", "Yrkesområde", "Kontaktväg"]);
    expect(xml).not.toContain("<f>");
    const open = cases().filter((c) => c.status === "active");
    expect(rows).toHaveLength(open.length + 1);
    // Telefonnumret som text med nollan först ("070-123 45 67").
    expect(rows.slice(1).filter((x) => x[4]).every((x) => /^0\d{1,3}-[\d ]+$/.test(x[4]) || x[4].startsWith("+"))).toBe(true);
    // Inga personnummer, inga fyra sista siffror, ingen adress eller ort.
    for (const c of open) {
      const p = rt.raw().get("persons", c.personId)!;
      const pnr = decodeTestPnr(p.personnummerEnc).replace(/\D/g, "");
      if (pnr) expect(xml.replace(/\D/g, " "), c.caseNumber).not.toContain(pnr.slice(-10));
      const row = rows.find((x) => x[0] === c.caseNumber)!;
      expect(row, c.caseNumber).not.toContain(p.personnummerLast4);
      if (p.address) expect(xml).not.toContain(p.address);
      if (p.birthYear) expect(row).not.toContain(String(p.birthYear));
      expect(row.slice(1, 3)).toEqual([p.firstName, p.lastName]);
    }
  });

  it("utan Telavox i avtalet ingen kolumn för SMS via Telavox, och SMS via Telavox går inte att kopiera", async () => {
    expect(telavoxSmsOn(BOTKYRKA_CONFIG)).toBe(false);
    expect("participantContacts" in BOTKYRKA_CONFIG).toBe(false);
    const { xml } = await sheetRows(await runFile({}, sara()));
    expect(xml).not.toContain("Telavox");
    expect(xml).not.toContain("sms.telavox.se");
    expect(await runCopy({ recipients: "telavox" }, sara())).toMatchObject({ ok: false, error: "telavox_off" });
  });

  it("med Telavox i avtalet: kolumnen sist med <mobilnummer>@sms.telavox.se, och mottagarna för SMS via Telavox", async () => {
    withTelavox();
    const { rows } = await sheetRows(await runFile({}, sara()));
    expect(rows[0].at(-1)).toBe("SMS via Telavox");
    const sms = rows.slice(1).map((x) => x[7]).filter(Boolean);
    expect(sms.length).toBeGreaterThan(0);
    for (const a of sms) expect(a).toMatch(/^07[02369]\d{7}@sms\.telavox\.se$/);
    const copy = await runCopy({ recipients: "telavox" }, amira());
    expect(copy.ok).toBe(true);
    if (copy.ok) expect(copy.text.split("; ").sort()).toEqual([...new Set(sms)].sort());
    // Avstängt igen (false): ingen kolumn.
    withTelavox(false);
    expect((await sheetRows(await runFile({}, sara()))).rows[0]).not.toContain("SMS via Telavox");
  });

  it("avtalets zod-schema tar emot nyckeln och nekar fel värden", () => {
    const parse = (participantContacts: unknown) => OperationalConfigSchema.safeParse({ ...BOTKYRKA_CONFIG, participantContacts }).success;
    expect(parse({ telavoxSms: true })).toBe(true);
    expect(parse({ telavoxSms: false })).toBe(true);
    expect(parse({ telavoxSms: "ja" })).toBe(false);
    expect(parse({ telavoxSms: true, domain: "sms.example.invalid" })).toBe(false);
    expect(parse({})).toBe(false);
  });
});

describe("mottagarna att kopiera", () => {
  it("e-postadresserna med semikolon, varje adress en gång", async () => {
    const r = await runCopy({ recipients: "email" }, sara());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const list = r.text.split("; ");
    expect(list.length).toBe(r.recipients);
    expect(new Set(list.map((x) => x.toLowerCase())).size).toBe(list.length);
    for (const a of list) expect(a).toMatch(/^[^\s@;]+@[^\s@;]+\.[^\s@;]+$/);
  });
});

describe("revisionsloggen", () => {
  it("varje uttag ger exakt en rad innan svaret – bara koder, antal och id:n, aldrig namn, nummer, adresser eller ärendenummer", async () => {
    withTelavox();
    const c = cases().find((x) => x.status === "active")!;
    await runFile({ areaCode: c.primaryAreaCode!, leadCoachId: c.leadCoachId! }, sara());
    await runCopy({ recipients: "email" }, amira());
    await runCopy({ recipients: "telavox", scope: "mina" }, amira());
    const rows = logs();
    expect(rows.map((l) => [l.action, l.actorId, l.entity, l.entityId, l.contractId])).toEqual([
      ["export.participant_contacts", "u-sara", "contract", "c-bot", "c-bot"],
      ["export.participant_contacts_copied", "u-amira", "contract", "c-bot", "c-bot"],
      ["export.participant_contacts_copied", "u-amira", "contract", "c-bot", "c-bot"],
    ]);
    expect(Object.keys(rows[0].details).sort()).toEqual(
      ["areaCode", "caseIds", "duplicatePhone", "format", "leadCoachId", "missingEmail", "missingMobile", "missingPhone", "rows", "scope", "selection", "telavox"].sort(),
    );
    expect(rows[0].details).toMatchObject({ format: "xlsx", selection: "pagaende", scope: "alla", areaCode: c.primaryAreaCode, leadCoachId: c.leadCoachId, telavox: true });
    expect(Object.keys(rows[1].details).sort()).toEqual(["caseIds", "channel", "duplicateAddress", "missingAddress", "rows", "scope", "selection"].sort());
    expect(rows[2].details).toMatchObject({ channel: "telavox", scope: "mina" });
    // Inga värden ur listan i detaljerna.
    const text = JSON.stringify(rows.map((l) => l.details));
    expect(text).not.toMatch(/@|telavox\.se|BOT-\d/);
    for (const id of rows.flatMap((l) => l.details.caseIds as string[])) {
      const k = rt.raw().get("cases", id)!;
      const p = rt.raw().get("persons", k.personId)!;
      for (const v of [p.firstName, p.lastName, p.phone, p.email, k.caseNumber].filter((x) => x && x.length > 2)) expect(text).not.toContain(v);
    }
    // Loggen i klarspråk – inga råa koder.
    const lookups = { userName: (id: string) => (id === c.leadCoachId ? "Coachen" : null), caseNumber: () => null, kpiLabel: () => null, templateLabel: (k: string) => k };
    const shown = rows.map((l) => detailText(l, lookups)).join(" | ");
    expect(shown).toContain("Vilka deltagare: pågående och pausade");
    expect(shown).toContain("Visa: alla ärenden i avtalet");
    expect(shown).toContain("Kanal: SMS via Telavox");
    expect(shown).toContain("Format: Excel");
    expect(shown).not.toMatch(/pagaende|missingEmail|duplicatePhone|telavoxSms/);
  });

  it("utan Telavox i avtalet nämner loggen aldrig Telavox – ingen flagga och inga antal för mobilnummer (också med nyckeln false)", async () => {
    const lookups = { userName: () => null, caseNumber: () => null, kpiLabel: () => null, templateLabel: (k: string) => k };
    for (const setup of [() => undefined, () => withTelavox(false)]) {
      rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
      setup();
      expect((await runFile({}, sara())).ok).toBe(true);
      expect((await runCopy({ recipients: "email" }, amira())).ok).toBe(true);
      const rows = logs();
      expect(rows.map((l) => l.action)).toEqual(["export.participant_contacts", "export.participant_contacts_copied"]);
      for (const l of rows) {
        for (const k of ["telavox", "missingMobile", "duplicatePhone"]) expect(l.details, `${l.action}: ${k}`).not.toHaveProperty(k);
        expect(JSON.stringify(l.details)).not.toMatch(/telavox/i);
        expect(detailText(l, lookups), l.action).not.toMatch(/telavox/i);
      }
      expect(Object.keys(rows[0].details).sort()).toEqual(["caseIds", "format", "missingEmail", "missingPhone", "rows", "scope", "selection"].sort());
    }
  });

  it("empty lämnar ingenting ut och loggar ingenting – inte heller när ingen har en adress att kopiera", async () => {
    for (const c of cases()) rt.store.updateRow("persons", c.personId, { email: "" });
    expect(await runCopy({ recipients: "email" }, sara())).toMatchObject({ ok: false, error: "empty" });
    expect(logs()).toEqual([]);
  });
});
