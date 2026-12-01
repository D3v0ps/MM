// Puls & kvalitetsmätningens utskick (Karims beslut 2026-11-25): runPulseCampaigns (src/features/puls/campaign.ts) med serverns
// utskickskö (src/server/notify/queue.ts) och sändare (sender.ts, fejkad Resend) mot data i minnet, och jobbet pulse_campaign
// (pulse-campaign.ts: schemaläggning, fortsättning och MM_APP_URL). Bara påhittade uppgifter.
import { describe, expect, it } from "vitest";
import { SYSTEM_ACTOR } from "@/api/roles";
import { execute, type Ctx } from "@/api/server";
import "@/api/handlers";
import { BOTKYRKA_CONFIG, type ContractConfig } from "@/core/config";
import { holidaysOf } from "@/core/holidays";
import { TOKEN_MASK } from "@/core/link-tokens";
import { mkCase, mkPerson } from "@/core/test-data";
import type { LocalDateTime } from "@/core/time";
import { MemoryRepo, MemoryStore } from "@/data/memory";
import { POLICIES } from "@/data/policy";
import { emptyDb, type AppRepo, type Case, type Contract, type Person, type Tables } from "@/data/schema";
import { TEST_PNR_CRYPTO } from "@/data/seed/pnr";
import { EMAIL_NOT_ALLOWED_REASON } from "@/features/_shared/messaging-port";
import { campaignMailBody, campaignMessageId, reminderDueAt, runPulseCampaigns } from "@/features/puls/campaign";
import { pulseTokenHash } from "@/features/puls/token";
import { recipientGate } from "../notify/decision";
import { campaignMailer } from "../notify/queue";
import { sendMessageJob, type SenderDeps } from "../notify/sender";
import { fakeResend } from "../notify/test-helpers";
import type { NotifyRepo } from "../notify/types";
import { ensurePulseCampaignJob, PULSE_CAMPAIGN_JOB, PULSE_CAMPAIGN_NO_APP_URL, pulseCampaignHandler, pulseCampaignJobId } from "./pulse-campaign";
import { JobError } from "./errors";

const APP = "https://app.example";
const MON_0900: LocalDateTime = "2026-12-14T09:00";
const EMAIL = (n: string) => `deltagare.${n}@exempel.se`;

const contract = (id: string, prefix: string, cfg: ContractConfig = BOTKYRKA_CONFIG): Contract => ({
  id, supplierId: "org-mb", customerId: `org-${id}`, name: id, contractNumber: id, dnr: null, startsOn: "2026-09-10", endsOn: null, casePrefix: prefix, dataRole: "processor",
  config: { ...cfg, casePrefix: prefix }, status: "active", contractManagerId: null, intakeCoachId: null,
} as Contract);

/** Testdatat: ärenden i olika lägen i Botkyrkaavtalet och ett ärende i ett annat avtal med samma utskicksnyckel. */
function fixtures(extra: { cases?: Case[]; persons?: Person[] } = {}) {
  const cases: Case[] = [
    mkCase({ id: "c1", startDate: "2026-11-02" }),
    mkCase({ id: "c2", startDate: "2026-10-01", status: "paused" }),
    mkCase({ id: "c3", startDate: "2026-12-01" }), // ingen e-postadress
    mkCase({ id: "c4", startDate: "2026-10-01", status: "closed", endDate: "2026-12-10", closedAt: "2026-12-10T15:00" }), // avslutad före utskicket
    mkCase({ id: "c5", startDate: "2026-12-15" }), // startar efter utskicket
    mkCase({ id: "c6", startDate: "2026-10-05" }), // avslutas efter utskicket (före påminnelsen)
    mkCase({ id: "c7", startDate: "2026-10-05" }), // skyddade personuppgifter (vilande spärr)
    mkCase({ id: "c8", startDate: null, status: "confirmed" }), // har inte startat
    mkCase({ id: "x1", contractId: "c-two", startDate: "2026-11-01" }),
    ...(extra.cases ?? []),
  ];
  const persons: Person[] = [
    ...cases.map((c) => mkPerson({ id: c.personId, firstName: `Namn${c.id}`, email: c.id === "c3" ? "" : EMAIL(c.id), phone: "070-000 00 00" })),
    ...(extra.persons ?? []),
  ];
  for (const p of persons) if (p.id === "p-c7") p.protectedIdentity = true;
  const holidays = [2026, 2027].flatMap((y) => Object.entries(holidaysOf(y)).map(([date, name]) => ({ id: date, date, name })));
  return { ...emptyDb(), contracts: [contract("c-bot", "BOT"), contract("c-two", "TVA")], cases, persons, holidays } as unknown as Tables;
}

function setup(opts: { allowlist?: string[]; extra?: { cases?: Case[]; persons?: Person[] } } = {}) {
  const store = new MemoryStore<Tables>(fixtures(opts.extra) as never);
  let seq = 0;
  let clock: LocalDateTime = MON_0900;
  const now = () => clock;
  const system = new MemoryRepo<Tables>(store, SYSTEM_ACTOR, POLICIES, { bypass: true }) as unknown as AppRepo;
  const ctx: Ctx = {
    actor: SYSTEM_ACTOR, now, repo: system, system, newId: (p) => `${p}-t${++seq}`, crypto: TEST_PNR_CRYPTO,
    audit: async (e) => {
      await system.table("audit_log").insert({ id: `log-t${++seq}`, occurredAt: now(), actorId: "system", action: e.action, entity: e.entity, entityId: e.entityId, contractId: e.contractId ?? null, details: e.details ?? {} });
    },
    notify: async () => {
      throw new Error("Utskicket går bara via utskickskön");
    },
  };
  const resend = fakeResend();
  let allowlist = opts.allowlist ?? [];
  const notify = system as unknown as NotifyRepo;
  const senderDeps = (): SenderDeps => ({
    repo: notify, gate: recipientGate("production", allowlist), render: { appUrl: APP, staffDomains: ["miljonbemanning.se"] },
    resend: { apiKey: "re_test", from: "Miljonmatch <notis@exempel.se>", replyTo: "avrop@exempel.se" }, fetch: resend.fetch, now: clock,
  });
  const campaign = (at: LocalDateTime, o: { floor?: LocalDateTime | null; limit?: number } = {}) => {
    clock = at;
    return runPulseCampaigns(ctx, { mailer: campaignMailer(notify, at, APP), floor: o.floor ?? null, limit: o.limit });
  };
  /** Kör alla köade send_message-jobb som har förfallit (som jobbkörningen). */
  const deliver = async (at: LocalDateTime = clock) => {
    clock = at;
    for (const j of store.rows("jobs").filter((x) => x.kind === "send_message" && x.status === "queued" && x.runAfter <= at)) {
      store.updateRow("jobs", j.id, { status: "running" });
      try {
        await sendMessageJob.run(store.rows("jobs").find((x) => x.id === j.id)!, senderDeps());
        store.updateRow("jobs", j.id, { status: "done" });
      } catch (e) {
        await sendMessageJob.onGiveUp(store.rows("jobs").find((x) => x.id === j.id)!, e instanceof Error ? e.message : "fel", senderDeps());
        store.updateRow("jobs", j.id, { status: "failed" });
      }
    }
  };
  const rows = <N extends keyof Tables>(n: N) => store.rows(n) as Tables[N][];
  const out = (id: string) => rows("outbound_messages").find((m) => m.id === id);
  return { store, system, ctx, resend, campaign, deliver, rows, out, setAllowlist: (l: string[]) => (allowlist = l), setClock: (t: LocalDateTime) => (clock = t) };
}

const inv = (caseId: string) => `pi-2026-12-${caseId}`;
const msg = (caseId: string, kind: "invite" | "reminder" = "invite") => campaignMessageId(inv(caseId), kind);

describe("utskicket: fönstret och mottagarna", () => {
  it("ingenting före 09.00 – allt 09.00: en länk per mottagare, mejl till dem med e-postadress", async () => {
    const t = setup();
    expect(await t.campaign("2026-12-14T08:59")).toEqual({ invites: 0, mails: 0, reminders: 0, requeued: 0, more: false });
    expect(t.rows("pulse_invites")).toEqual([]);
    const r = await t.campaign(MON_0900);
    // c1, c2 (uppehåll), c3 (utan e-post) och c6 i Botkyrka, x1 i det andra avtalet. Inte c4 (avslutad före), c5 (startar efter),
    // c7 (skyddade personuppgifter) eller c8 (har inte startat).
    expect(t.rows("pulse_invites").map((i) => i.id).sort()).toEqual([inv("c1"), inv("c2"), inv("c3"), inv("c6"), inv("x1")]);
    expect(r).toEqual({ invites: 5, mails: 4, reminders: 0, requeued: 0, more: false });
    const c3 = t.rows("pulse_invites").find((i) => i.id === inv("c3"))!;
    expect(c3).toMatchObject({ channel: "none", tokenHash: null, occasion: "campaign:2026-12", expiresAt: "2027-01-03T23:59", usedAt: null });
    const c1 = t.rows("pulse_invites").find((i) => i.id === inv("c1"))!;
    expect(c1).toMatchObject({ channel: "email", occasion: "campaign:2026-12", sentAt: MON_0900, expiresAt: "2027-01-03T23:59" });
    expect(c1.tokenHash).toBe(await pulseTokenHash(TEST_PNR_CRYPTO.linkToken(inv("c1"))));
    expect(t.rows("outbound_messages").map((m) => m.id).sort()).toEqual([msg("c1"), msg("c2"), msg("c6"), msg("x1")]);
  });

  it("mejlets text exakt – inga personuppgifter, adressen sparas aldrig, token bara i jobbet tills mejlet är skickat", async () => {
    const t = setup();
    await t.campaign(MON_0900);
    const token = TEST_PNR_CRYPTO.linkToken(inv("c1"));
    const body = [
      "Hej! Vad tycker du om Miljonbemanning? Svara på sex korta frågor. Det är frivilligt att svara.",
      `Svara här: /puls/${token}`,
      "Länken gäller till och med söndag 3 januari 2027.",
      "Frågor? Ring 08-400 22 750.",
    ].join("\n\n");
    expect(campaignMailBody(token, { validThrough: "2027-01-03" })).toBe(body);
    expect(t.out(msg("c1"))).toMatchObject({
      channel: "email", to: "deltagare (e-post)", template: "puls_kampanj", subject: "Vad tycker du om Miljonbemanning?", caseId: "c1", status: "queued",
      body: body.replace(`/puls/${token}`, `${APP}/puls/${TOKEN_MASK}`),
    });
    const job = t.rows("jobs").find((j) => (j.payload as { messageId?: string }).messageId === msg("c1"))!;
    expect(job).toMatchObject({ kind: "send_message", payload: { messageId: msg("c1"), body: body.replace("/puls/", `${APP}/puls/`) } });
    await t.deliver();
    expect(t.out(msg("c1"))).toMatchObject({ status: "sent", sentAt: MON_0900 });
    // Token tas bort ur jobbet när mejlet är skickat.
    expect(t.rows("jobs").find((j) => j.id === job.id)!.payload).toEqual({ messageId: msg("c1") });
    const call = t.resend.calls.find((c) => c.headers["Idempotency-Key"] === msg("c1"))!;
    expect(call.body.to).toEqual([EMAIL("c1")]);
    expect(call.body.subject).toBe("Vad tycker du om Miljonbemanning?");
    expect(call.body.text).toContain(`Svara här: ${APP}/puls/${token}`);
    // Deltagarens mejl har ingen svarsadress till avrop@ och ingen rad om ärendenummer.
    expect(call.body).not.toHaveProperty("reply_to");
    expect(call.body.text).not.toMatch(/avrop@|ärendenumret|BOT-/);
    expect(call.body.html).toContain(">Svara på frågorna</a>");
    expect(call.body.html).not.toContain("Fungerar inte knappen");
    // Inga namn, adresser eller telefonnummer i det som sparas.
    const saved = JSON.stringify({ out: t.rows("outbound_messages"), jobs: t.rows("jobs"), invites: t.rows("pulse_invites"), log: t.rows("audit_log") });
    expect(saved).not.toMatch(/Namnc|@exempel\.se|070-000/);
    expect(saved).not.toContain(token);
    expect(t.rows("audit_log").map((l) => [l.action, l.entityId, l.details])).toEqual([
      ["pulse.campaign_sent", "c-bot", { key: "2026-12", invites: 4, mails: 3, reminders: 0, requeued: 0 }],
      ["pulse.campaign_sent", "c-two", { key: "2026-12", invites: 1, mails: 1, reminders: 0, requeued: 0 }],
    ]);
  });

  it("en ny körning lägger inget nytt – och tar igen ett mejl som försvann och ett jobb som försvann", async () => {
    const t = setup();
    await t.campaign(MON_0900);
    const jobs = t.rows("jobs").length;
    expect(await t.campaign("2026-12-14T09:10")).toMatchObject({ invites: 0, mails: 0 });
    expect(t.rows("jobs")).toHaveLength(jobs);
    // Omstart: mejlet till c1 försvann (körningen avbröts mellan länken och mejlet) och jobbet för c2 försvann.
    t.store.removeRow("outbound_messages", msg("c1"));
    for (const j of t.rows("jobs").filter((x) => (x.payload as { messageId?: string }).messageId === msg("c1") || (x.payload as { messageId?: string }).messageId === msg("c2"))) {
      t.store.removeRow("jobs", j.id);
    }
    expect(await t.campaign("2026-12-14T09:20")).toMatchObject({ invites: 0, mails: 2 });
    expect(t.rows("pulse_invites")).toHaveLength(5);
    await t.deliver();
    expect([t.out(msg("c1"))?.status, t.out(msg("c2"))?.status]).toEqual(["sent", "sent"]);
    // Resend fick varje mejl en gång.
    expect(new Set(t.resend.calls.map((c) => c.headers["Idempotency-Key"])).size).toBe(t.resend.calls.length);
  });

  it("ett bestämt id som redan finns (23505) räknas som redan i kön – inget andra mejl och inget andra jobb", async () => {
    const t = setup();
    t.store.insertRow("outbound_messages", {
      id: msg("c1"), createdAt: MON_0900, channel: "email", to: "deltagare (e-post)", template: "puls_kampanj", subject: "x", body: "x", caseId: "c1",
      status: "queued", sentAt: null, statusReason: null, providerMessageId: null,
    });
    const r = await t.campaign(MON_0900);
    expect(r.mails).toBe(3);
    expect(t.rows("outbound_messages").filter((m) => m.id === msg("c1"))).toHaveLength(1);
    expect(t.rows("jobs").filter((j) => (j.payload as { messageId?: string }).messageId === msg("c1"))).toEqual([]);
  });

  it("högst så många mejl per körning – resten vid nästa körning", async () => {
    const t = setup();
    expect(await t.campaign(MON_0900, { limit: 2 })).toMatchObject({ mails: 2, more: true });
    expect(t.rows("outbound_messages")).toHaveLength(2);
    // c3 har ingen e-postadress (ingen mejl); c6 och x1 i det andra avtalet ryms i nästa körning.
    expect(await t.campaign("2026-12-14T09:01", { limit: 2 })).toMatchObject({ mails: 2, more: false });
    expect(await t.campaign("2026-12-14T09:02", { limit: 2 })).toMatchObject({ mails: 0, more: false });
    expect(t.rows("outbound_messages")).toHaveLength(4);
  });

  it("tar igen en missad körning: inte på natten, inte på helgen och inte på en helgdag – nästa vardag från 08.00", async () => {
    // Inget gick 14 december (driftstopp). Kvällen, natten och lördagen skickar inget.
    for (const at of ["2026-12-14T20:00", "2026-12-15T03:00", "2026-12-15T07:59", "2026-12-19T10:00", "2026-12-20T10:00", "2026-12-24T10:00", "2026-12-25T10:00"] as const) {
      expect([at, (await setup().campaign(at)).mails]).toEqual([at, 0]);
    }
    expect((await setup().campaign("2026-12-15T08:00")).mails).toBe(4);
    expect((await setup().campaign("2026-12-14T19:59")).mails).toBe(4);
  });

  it("golvet: i prototypen och testmiljön skickas inget utskick som börjar före testklockans start", async () => {
    const t = setup();
    expect(await t.campaign(MON_0900, { floor: "2027-02-01T09:12" })).toMatchObject({ invites: 0, mails: 0 });
    expect(t.rows("pulse_invites")).toEqual([]);
  });

  it("efter sista dagen (3 januari 23.59) skickas ingenting och länken har gått ut", async () => {
    const t = setup();
    expect((await t.campaign("2027-01-04T09:00")).mails).toBe(0);
    await t.campaign(MON_0900);
    const n = t.rows("outbound_messages").length;
    expect(await t.campaign("2027-01-04T09:00")).toMatchObject({ mails: 0, reminders: 0 });
    expect(t.rows("outbound_messages")).toHaveLength(n);
    const token = TEST_PNR_CRYPTO.linkToken(inv("c1"));
    const asParticipant = (at: LocalDateTime) => ({ ...t.ctx, actor: { userId: "deltagare", role: "deltagare" as const, contractIds: [], customerUnit: null }, now: () => at });
    expect(await execute("query", "puls.link", { token }, asParticipant("2027-01-03T23:59"))).toMatchObject({ state: "open", validThrough: "2027-01-03" });
    expect(await execute("query", "puls.link", { token }, asParticipant("2027-01-04T00:00"))).toMatchObject({ state: "expired" });
  });

  it("två avtal med samma nyckel: varje avtal får länkar bara för sina ärenden", async () => {
    const t = setup();
    await t.campaign(MON_0900);
    const byContract = (contractId: string) => t.rows("pulse_invites").filter((i) => t.rows("cases").find((c) => c.id === i.caseId)?.contractId === contractId).map((i) => i.id);
    expect(byContract("c-two")).toEqual([inv("x1")]);
    expect(byContract("c-bot")).not.toContain(inv("x1"));
  });

  it("en e-postadress som kommer till efter utskicket: länken får token och mejlet går vid nästa körning", async () => {
    const t = setup();
    await t.campaign(MON_0900);
    t.store.updateRow("persons", "p-c3", { email: "ny.adress@exempel.se" });
    expect(await t.campaign("2026-12-14T09:10")).toMatchObject({ mails: 1 });
    expect(t.rows("pulse_invites").find((i) => i.id === inv("c3"))).toMatchObject({ channel: "email", tokenHash: await pulseTokenHash(TEST_PNR_CRYPTO.linkToken(inv("c3"))) });
  });
});

describe("spärrlistan och misslyckade mejl", () => {
  it("mejl som spärrlistan stoppade läggs i kön igen – en spärrlista som tas bort 09.05 når ändå alla", async () => {
    const t = setup({ allowlist: [EMAIL("c1")] });
    await t.campaign(MON_0900);
    await t.deliver(MON_0900);
    expect(t.out(msg("c1"))?.status).toBe("sent");
    expect([t.out(msg("c2")), t.out(msg("c6"))].map((m) => [m?.status, m?.statusReason])).toEqual([["suppressed", EMAIL_NOT_ALLOWED_REASON], ["suppressed", EMAIL_NOT_ALLOWED_REASON]]);
    // Spärrlistan tas bort 09.05; nästa körning (09.10) lägger de stoppade mejlen i kön igen med hela texten.
    t.setAllowlist([]);
    expect(await t.campaign("2026-12-14T09:10")).toMatchObject({ mails: 3, requeued: 3 });
    expect(t.out(msg("c2"))).toMatchObject({ status: "queued", statusReason: null });
    await t.deliver("2026-12-14T09:11");
    expect(["c1", "c2", "c6", "x1"].map((c) => t.out(msg(c))?.status)).toEqual(["sent", "sent", "sent", "sent"]);
    // Mejlet till c1 gick bara en gång.
    expect(t.resend.calls.filter((c) => c.headers["Idempotency-Key"] === msg("c1"))).toHaveLength(1);
  });

  it("ett mejl utan hela texten (token maskerad) skickas aldrig – det misslyckas och läggs i kön igen med texten", async () => {
    const t = setup();
    await t.campaign(MON_0900);
    for (const j of t.rows("jobs")) t.store.updateRow("jobs", j.id, { payload: { messageId: (j.payload as { messageId: string }).messageId } });
    await t.deliver(MON_0900);
    expect(t.resend.calls).toEqual([]);
    expect(t.out(msg("c1"))?.status).toBe("failed");
    expect(await t.campaign("2026-12-14T09:10")).toMatchObject({ requeued: 4 });
    await t.deliver("2026-12-14T09:11");
    expect(t.out(msg("c1"))?.status).toBe("sent");
    // Ett mejl som misslyckas igen samma dag läggs inte i kön igen förrän nästa dag.
    t.store.updateRow("outbound_messages", msg("c1"), { status: "failed" });
    expect(await t.campaign("2026-12-14T09:20")).toMatchObject({ requeued: 0 });
    expect(await t.campaign("2026-12-15T09:00")).toMatchObject({ requeued: 1 });
  });
});

describe("påminnelsen", () => {
  it("bara till länkar vars första mejl är skickat, som inte är besvarade och vars ärende inte har avslutats", async () => {
    const t = setup({ allowlist: [EMAIL("c1"), EMAIL("c2"), EMAIL("c6"), EMAIL("x1")] });
    await t.campaign(MON_0900);
    await t.deliver(MON_0900);
    // c2 svarar, c6 avslutas, x1:s första mejl misslyckades.
    t.store.updateRow("pulse_invites", inv("c2"), { usedAt: "2026-12-15T12:00" });
    t.store.updateRow("cases", "c6", { status: "closed", endDate: "2026-12-18", closedAt: "2026-12-18T10:00" });
    t.store.updateRow("outbound_messages", msg("x1"), { status: "failed", statusReason: "Resend svarade 422 (validation_error)" });
    expect(await t.campaign("2026-12-21T08:59")).toMatchObject({ reminders: 0 });
    const r = await t.campaign("2026-12-21T09:00");
    expect(r.reminders).toBe(1);
    expect(t.rows("outbound_messages").filter((m) => m.template === "puls_paminnelse").map((m) => m.id)).toEqual([msg("c1", "reminder")]);
    expect(t.out(msg("c1", "reminder"))).toMatchObject({ subject: "Påminnelse: Vad tycker du om Miljonbemanning?", to: "deltagare (e-post)" });
    await t.deliver("2026-12-21T09:00");
    // Samma länk som det första mejlet.
    const first = t.resend.calls.find((c) => c.headers["Idempotency-Key"] === msg("c1"))!;
    const reminder = t.resend.calls.find((c) => c.headers["Idempotency-Key"] === msg("c1", "reminder"))!;
    const link = (s: string) => s.match(/https:\/\/app\.example\/puls\/[A-Za-z0-9_-]+/)?.[0];
    expect(link(reminder.body.text)).toBe(link(first.body.text));
    // En ny körning påminner inte igen. x1:s första mejl gick först nu (misslyckat, i kön igen samma dag): ingen påminnelse direkt
    // efter, utan en vecka senare.
    expect(t.out(msg("x1"))).toMatchObject({ status: "sent", sentAt: "2026-12-21T09:00" });
    expect(await t.campaign("2026-12-21T09:10")).toMatchObject({ reminders: 0 });
    expect(await t.campaign("2026-12-28T08:59")).toMatchObject({ reminders: 0 });
    expect(await t.campaign("2026-12-28T09:00")).toMatchObject({ reminders: 1 });
    expect(t.rows("outbound_messages").filter((m) => m.template === "puls_paminnelse").map((m) => m.id).sort()).toEqual([msg("c1", "reminder"), msg("x1", "reminder")].sort());
    expect(await t.campaign("2026-12-28T09:10")).toMatchObject({ reminders: 0 });
  });

  it("påminnelsens tid: lika många dagar efter det första mejlet som mellan sendOn och remindOn, tidigast remindOn", () => {
    const c = { key: "2026-12", sendOn: "2026-12-14", sendAt: "09:00", remindOn: "2026-12-21", validThrough: "2027-01-03" };
    expect(reminderDueAt(c, "2026-12-14T09:01")).toBe("2026-12-21T09:00");
    expect(reminderDueAt(c, "2026-12-15T08:00")).toBe("2026-12-22T09:00");
    expect(reminderDueAt(c, "2026-12-21T10:01")).toBe("2026-12-28T09:00");
    expect(reminderDueAt({ ...c, sendAt: "10:30" }, "2026-12-14T10:31")).toBe("2026-12-21T10:30");
    expect(reminderDueAt({ ...c, remindOn: undefined }, "2026-12-14T09:01")).toBeNull();
  });

  it("spärrlistan tas bort först efter påminnelsens tid (21 december 10.00): påminnelsen går en vecka efter det första mejlet", async () => {
    const t = setup({ allowlist: [EMAIL("c1")] });
    await t.campaign(MON_0900);
    await t.deliver(MON_0900);
    // 21 december 09.00: bara c1 hade fått sitt första mejl – de andra stoppas fortfarande av spärrlistan (och läggs i kön igen).
    expect(await t.campaign("2026-12-21T09:00")).toMatchObject({ reminders: 1, requeued: 3 });
    await t.deliver("2026-12-21T09:01");
    expect(["c2", "c6", "x1"].map((c) => t.out(msg(c))?.status)).toEqual(["suppressed", "suppressed", "suppressed"]);
    t.setAllowlist([]);
    expect(await t.campaign("2026-12-21T10:00")).toMatchObject({ requeued: 3, reminders: 0 });
    await t.deliver("2026-12-21T10:01");
    expect(["c2", "c6", "x1"].map((c) => t.out(msg(c)))).toMatchObject([{ status: "sent", sentAt: "2026-12-21T10:01" }, { status: "sent" }, { status: "sent" }]);
    // Ingen påminnelse direkt efter det första mejlet – den går 28 december 09.00.
    expect(await t.campaign("2026-12-21T10:10")).toMatchObject({ reminders: 0 });
    expect(await t.campaign("2026-12-23T19:59")).toMatchObject({ reminders: 0 });
    expect(await t.campaign("2026-12-28T09:00")).toMatchObject({ reminders: 3 });
    expect(await t.campaign("2026-12-28T09:10")).toMatchObject({ reminders: 0 });
  });

  it("ett första mejl 23 december får en påminnelse 30 december – ett första mejl 28 december får ingen (länken gäller till 3 januari)", async () => {
    const t = setup({ extra: { cases: [mkCase({ id: "c9", startDate: "2026-10-05" })], persons: [mkPerson({ id: "p-c9", firstName: "Namnc9", email: "", phone: "070-000 00 00" })] } });
    await t.campaign(MON_0900);
    await t.deliver(MON_0900);
    expect(await t.campaign("2026-12-21T09:00")).toMatchObject({ reminders: 4 });
    await t.deliver("2026-12-21T09:00");
    // c3 och c9 har ingen e-postadress vid utskicket; c3 får en 23 december, c9 28 december.
    t.store.updateRow("persons", "p-c3", { email: "ny.c3@exempel.se" });
    expect(await t.campaign("2026-12-23T10:00")).toMatchObject({ mails: 1 });
    await t.deliver("2026-12-23T10:00");
    t.store.updateRow("persons", "p-c9", { email: "ny.c9@exempel.se" });
    expect(await t.campaign("2026-12-28T10:00")).toMatchObject({ mails: 1 });
    await t.deliver("2026-12-28T10:00");
    expect([t.out(msg("c3"))?.status, t.out(msg("c9"))?.status]).toEqual(["sent", "sent"]);
    expect(await t.campaign("2026-12-30T08:59")).toMatchObject({ reminders: 0 });
    expect(await t.campaign("2026-12-30T09:00")).toMatchObject({ reminders: 1 });
    expect(t.out(msg("c3", "reminder"))).toBeDefined();
    // 31 december och 1 januari är helgdagar, 2–3 januari helg, 4 januari är länken ute: c9 får ingen påminnelse.
    for (const at of ["2026-12-30T19:59", "2026-12-31T10:00", "2027-01-01T10:00", "2027-01-02T10:00", "2027-01-04T09:00"] as const) {
      expect([at, (await t.campaign(at)).reminders]).toEqual([at, 0]);
    }
    expect(t.out(msg("c9", "reminder"))).toBeUndefined();
  });
});

describe("jobbet pulse_campaign", () => {
  it("läggs bara när ett utskick får skicka och inget jobb står i kön – id per tiominutersperiod", async () => {
    const t = setup();
    expect(await ensurePulseCampaignJob(t.system, "2026-12-14T08:59", null)).toBe(false);
    expect(await ensurePulseCampaignJob(t.system, MON_0900, null)).toBe(true);
    expect(t.rows("jobs").map((j) => [j.id, j.kind, j.status])).toEqual([[pulseCampaignJobId(MON_0900), PULSE_CAMPAIGN_JOB, "queued"]]);
    expect(pulseCampaignJobId(MON_0900)).toBe("job-pulse_campaign-2026-12-14T09:0");
    // Ett jobb i kön eller som körs: inget nytt.
    expect(await ensurePulseCampaignJob(t.system, "2026-12-14T09:10", null)).toBe(false);
    t.store.updateRow("jobs", pulseCampaignJobId(MON_0900), { status: "running" });
    expect(await ensurePulseCampaignJob(t.system, "2026-12-14T09:10", null)).toBe(false);
    t.store.updateRow("jobs", pulseCampaignJobId(MON_0900), { status: "done" });
    expect(await ensurePulseCampaignJob(t.system, "2026-12-14T09:05", null)).toBe(false);
    expect(await ensurePulseCampaignJob(t.system, "2026-12-14T09:10", null)).toBe(true);
    // Helg, natt, helgdag, efter sista dagen och före golvet: inget jobb.
    for (const at of ["2026-12-19T10:00", "2026-12-15T21:00", "2026-12-25T10:00", "2027-01-04T10:00"] as const) expect(await ensurePulseCampaignJob(setup().system, at, null)).toBe(false);
    expect(await ensurePulseCampaignJob(setup().system, MON_0900, "2027-02-01T09:12")).toBe(false);
  });

  it("kör utskicket och lägger ett fortsättningsjobb när fler mejl väntar", async () => {
    const many = Array.from({ length: 151 }, (_, i) => mkCase({ id: `m${String(i).padStart(3, "0")}`, startDate: "2026-11-01" }));
    const t = setup({ extra: { cases: many, persons: many.map((c) => mkPerson({ id: c.personId, email: EMAIL(c.id) })) } });
    const handler = pulseCampaignHandler();
    const deps = { pulseCampaign: async () => ({ ctx: t.ctx, floor: null, appUrl: APP, mailer: campaignMailer(t.system as unknown as NotifyRepo, MON_0900, APP), jobs: t.system }) };
    t.setClock(MON_0900);
    const job = { id: pulseCampaignJobId(MON_0900), kind: PULSE_CAMPAIGN_JOB, payload: {}, status: "running", attempts: 1, runAfter: MON_0900, lastError: null, createdAt: MON_0900, createdBy: null, finishedAt: null } as const;
    expect(await handler.run(job as never, deps as never)).toBe("mails:150:more");
    const next = t.rows("jobs").find((j) => j.kind === PULSE_CAMPAIGN_JOB)!;
    expect(next).toMatchObject({ id: `${pulseCampaignJobId(MON_0900)}-1`, payload: { part: 1 }, status: "queued", runAfter: MON_0900 });
    expect(await handler.run(next, deps as never)).toBe("mails:5");
    expect(t.rows("jobs").filter((j) => j.kind === PULSE_CAMPAIGN_JOB)).toHaveLength(1);
    expect(t.rows("outbound_messages")).toHaveLength(155);
  });

  it("utan MM_APP_URL skickas ingenting – jobbet misslyckas med en tydlig orsak", async () => {
    const t = setup();
    const handler = pulseCampaignHandler();
    const deps = { pulseCampaign: async () => ({ ctx: t.ctx, floor: null, appUrl: null, mailer: campaignMailer(t.system as unknown as NotifyRepo, MON_0900, null), jobs: t.system }) };
    const err = await handler.run({ id: "j", kind: PULSE_CAMPAIGN_JOB, payload: {} } as never, deps as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobError);
    expect((err as JobError).message).toBe(PULSE_CAMPAIGN_NO_APP_URL);
    expect((err as JobError).retryable).toBe(false);
    expect([t.rows("pulse_invites"), t.rows("outbound_messages")]).toEqual([[], []]);
  });
});
