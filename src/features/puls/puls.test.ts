// Tester för Puls & kvalitetsmätningen via engångslänk (prototypens puls.svar och pulse.submit, prototyp/tools/test-admin.mjs):
// svaret sparas som v2 med skalan och coachen, länken förbrukas, "Ja" på fråga 5 blir en uppgift till samordnaren och lågt betyg
// på kontakten med coachen (fråga 2, 1–3 av 6) går till chefen – aldrig till coachen (Karims beslut 2026-11-25).
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api/server";
import { alerts } from "@/core/alerts";
import { domainEnv } from "@/core/env";
import { looksLikePnr } from "@/core/validation";
import { TABLE_NAMES, type Db } from "@/data/schema";
import { testRuntime } from "../admin/test-runtime";
import { pulseFreeText, pulseTokenHash } from "./handlers";
import { pulseLink, pulseSubmit } from "./api";

let rt: ReturnType<typeof testRuntime>;
beforeEach(() => {
  rt = testRuntime();
});
const deltagare = () => rt.as("deltagare", "deltagare");
const answers = { q1: 4, q2: 2, q3: 5, q4: 3, q5: "ja" as const };
const dbNow = () => Object.fromEntries(TABLE_NAMES.map((n) => [n, rt.rows(n)])) as unknown as Db;

describe("pulslänkens token utan Web Crypto", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("samma hash med och utan Web Crypto – länken fungerar även på en sida utan https (som röstlänken)", async () => {
    const token = "pulstoken-abc12345";
    const hash = createHash("sha256").update(token, "utf8").digest("hex");
    expect(await pulseTokenHash(token)).toBe(hash);
    const inv = rt.rows("pulse_invites").find((x) => x.id === "pi-demo")!;
    rt.store.insertRow("pulse_invites", { ...inv, id: "pi-token", tokenHash: hash, usedAt: null });
    vi.stubGlobal("crypto", {});
    expect(globalThis.crypto?.subtle).toBeUndefined();
    expect(await pulseTokenHash(token)).toBe(hash);
    expect(await rt.query(pulseLink, { token }, deltagare())).toEqual({ state: "open", max: 6, validThrough: "2027-02-08", location: "Alby" });
    expect((await rt.query(pulseLink, { token: "pulstoken-fel12345" }, deltagare())).state).toBe("missing");
  });
});

describe("pulsmätningen", () => {
  it("exempellänken är öppen, har skalan 1–6 och sista dagen – inga personuppgifter", async () => {
    expect(await rt.query(pulseLink, {}, deltagare())).toEqual({ state: "open", max: 6, validThrough: "2027-02-08", location: "Alby" });
    // En länk med okänd token fungerar inte – utan att avslöja något
    expect(await rt.query(pulseLink, { token: "abcdefgh12345678" }, deltagare())).toEqual({ state: "missing", max: 6, validThrough: null, location: "Alby" });
    expect((await rt.query(pulseLink, { token: "x" }, deltagare())).state).toBe("missing");
  });

  it("alla frågor på skalan och frågan om kontakt måste besvaras – inom skalan 1–6", async () => {
    for (const bad of [{ ...answers, q4: null }, { ...answers, q1: 7 }, { ...answers, q2: 0 }, { ...answers, q5: null }]) {
      expect(await rt.command(pulseSubmit, { answers: bad, text: "" }, deltagare()), JSON.stringify(bad)).toMatchObject({ ok: false, error: "incomplete" });
    }
    // Inget halvt betyg, och den äldre enkätens svar (fråga 4 som prioritet) går inte att skicka längre.
    expect(await rt.command(pulseSubmit, { answers: { ...answers, q3: 2.5 }, text: "" }, deltagare()).catch((e: unknown) => e)).toBeInstanceOf(ApiError);
    expect(await rt.command(pulseSubmit, { answers: { ...answers, q4: "jobb" }, text: "" } as never, deltagare()).catch((e: unknown) => e)).toBeInstanceOf(ApiError);
    expect(rt.rows("pulse_invites").find((x) => x.id === "pi-demo")!.usedAt).toBeNull();
  });

  it("svaret sparas, länken förbrukas och rätt roller får flaggorna", async () => {
    const n = rt.rows("pulse_responses").length;
    const r = await rt.command(pulseSubmit, { answers, text: "Jag vill prata om min praktik." }, deltagare());
    expect(r).toEqual({ ok: true });
    const resp = rt.rows("pulse_responses").at(-1)!;
    expect(rt.rows("pulse_responses")).toHaveLength(n + 1);
    expect(resp).toMatchObject({
      inviteId: "pi-demo", caseId: "case-260143", coachId: "u-amira", language: "sv", occasion: "periodic", contactRequested: true, submittedAt: "2027-02-01T09:13",
      answers: { v: 2, max: 6, satisfiedFrom: 4, q1: 4, q2: 2, q3: 5, q4: 3, q5: "ja" }, text: "Jag vill prata om min praktik.",
    });
    expect(rt.rows("pulse_invites").find((x) => x.id === "pi-demo")).toMatchObject({ usedAt: "2027-02-01T09:13", language: "sv" });
    const task = rt.rows("tasks").find((t) => t.kind === "pulse_contact")!;
    expect(task).toMatchObject({ toRole: "samordnare", fromId: "system", caseIds: ["case-260143"], responseId: resp.id, status: "open" });
    expect(task.text).toBe("En deltagare vill bli kontaktad (Puls & kvalitetsmätning 1 feb 2027, ärende BOT-26-0143). Avgör vem som tar kontakten.");
    // Revisionsloggen: bara id:n och nycklar – inga svar och ingen fri text.
    const log = rt.rows("audit_log").at(-1)!;
    expect(log).toMatchObject({ action: "pulse.submitted", actorId: "deltagare", entity: "pulse_response", entityId: resp.id, details: { caseId: "case-260143", language: "sv", contactRequested: true, version: 2 } });
    expect(JSON.stringify(log)).not.toMatch(/praktik|q1|Nadia/);
    // Flaggorna: samordnaren (kontakt) och chefen (2 av 6 på kontakten med coachen) – inte coachen
    const env = domainEnv(rt.rows("contracts")[0], rt.rows("org_settings")[0].settings, rt.now());
    const mine = (role: "samordnare" | "coach" | "chef", personaId: string) => alerts(dbNow(), { role, personaId }, env).filter((a) => a.key.includes(resp.id));
    expect(mine("samordnare", "u-sara").map((a) => a.kind)).toEqual(["pulse_contact"]);
    expect(mine("coach", "u-amira")).toEqual([]);
    expect(mine("chef", "u-karin").map((a) => [a.kind, a.text])).toContainEqual(["pulse_low", "Ett svar 1 feb 2027 gav 2 av 6 på frågan om kontakten med coachen. Går till chef, inte till coachen."]);
    // Länken kan bara användas en gång
    expect((await rt.query(pulseLink, {}, deltagare())).state).toBe("used");
    expect(await rt.command(pulseSubmit, { answers: { q1: 5, q2: 5, q3: 5, q4: 5, q5: "nej" }, text: "" }, deltagare())).toMatchObject({ ok: false, error: "used" });
  });

  // Karims beslut 2026-12-04 ("skriv inget med personnummer"): frågan nämner inte personnummer – det som ser ut som ett
  // personnummer tas bort ur den fria texten innan den sparas, utan att deltagaren får något besked och utan att svaret stoppas.
  it("fri text med personnummer: svaret godtas, texten sparas med [borttaget] och loggen har bara att något togs bort", async () => {
    const raw = "  Ring mig om praktiken. Mitt nummer är 19121212-1212, min sons 0503231234 och fel 900101-1234.  ";
    const r = await rt.command(pulseSubmit, { answers, text: raw }, deltagare());
    expect(r).toEqual({ ok: true });
    const resp = rt.rows("pulse_responses").at(-1)!;
    expect(resp.text).toBe("Ring mig om praktiken. Mitt nummer är [borttaget], min sons [borttaget] och fel [borttaget].");
    expect(looksLikePnr(resp.text)).toBe(false);
    expect(resp).toMatchObject({ inviteId: "pi-demo", contactRequested: true, answers: { v: 2, q1: 4, q5: "ja" } });
    expect(rt.rows("pulse_invites").find((x) => x.id === "pi-demo")!.usedAt).not.toBeNull();
    // Revisionsloggen: bara att något togs bort (en boolean) – aldrig texten eller siffrorna.
    const log = rt.rows("audit_log").at(-1)!;
    expect(log).toMatchObject({ action: "pulse.submitted", entityId: resp.id, details: { caseId: "case-260143", language: "sv", contactRequested: true, version: 2, pnrMasked: true } });
    expect(JSON.stringify(log.details)).not.toMatch(/praktik|borttaget|1212|0503|900101/);
    // Uppgiften till samordnaren har som förut bara ärendenumret.
    expect(rt.rows("tasks").find((t) => t.kind === "pulse_contact")!.text).not.toMatch(/1212|borttaget|praktik/);
  });

  it("fri text utan personnummer sparas som den är, och loggen har ingen markering", async () => {
    expect(await rt.command(pulseSubmit, { answers, text: "Bra coach! Jag har varit här i 12 veckor, ring 070-123 45 67." }, deltagare())).toEqual({ ok: true });
    expect(rt.rows("pulse_responses").at(-1)!.text).toBe("Bra coach! Jag har varit här i 12 veckor, ring 070-123 45 67.");
    expect(rt.rows("audit_log").at(-1)!.details).not.toHaveProperty("pnrMasked");
  });

  it("pulseFreeText: kortas till 500 tecken och tvättas sist – inget avkortat nummer blir kvar", () => {
    expect(pulseFreeText(undefined)).toEqual({ text: "", pnrMasked: false });
    expect(pulseFreeText("  hej  ")).toEqual({ text: "hej", pnrMasked: false });
    // Ett långt nummer som kortas av vid gränsen på 500 tecken (13 siffror blir 12): det som blir kvar tvättas också.
    const edge = `${"a ".repeat(244)}1985010112345`;
    const out = pulseFreeText(edge);
    expect(out.text.length).toBeLessThanOrEqual(500);
    expect(looksLikePnr(out.text)).toBe(false);
    const full = pulseFreeText(`${"x".repeat(480)} 19121212-1212`);
    expect(full).toEqual({ text: `${"x".repeat(480)} [borttaget]`, pnrMasked: true });
  });

  it("länken har gått ut efter sista dagen", async () => {
    const late = testRuntime("2027-02-09T09:00");
    const who = late.as("deltagare", "deltagare");
    expect((await late.query(pulseLink, {}, who)).state).toBe("expired");
    expect(await late.command(pulseSubmit, { answers, text: "" }, who)).toMatchObject({ ok: false, error: "expired" });
  });

  it("bara deltagaren (via länken) – personalen kan inte svara", async () => {
    await expect(rt.command(pulseSubmit, { answers, text: "" }, rt.as("u-amira", "coach"))).rejects.toBeInstanceOf(ApiError);
  });
});
