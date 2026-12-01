// Mejlet i Puls & kvalitetsmätningen (Karims beslut 2026-11-25): texten, knappen "Svara på frågorna" utan raden "Fungerar inte
// knappen?", inget ärendenummer, och deltagarens mejl utan svarsadressen avrop@ (MM_EMAIL_PARTICIPANT_REPLY_TO, valfri).
// Mejlen till kommunen och personalen är oförändrade. Bara påhittade uppgifter.
import { describe, expect, it } from "vitest";
import { mkCase, mkPerson } from "@/core/test-data";
import { notifyEnv } from "./config";
import { recipientGate } from "./decision";
import { FOOTER_NO_PII, FOOTER_NO_REPLY, renderEmail } from "./render";
import { deliverMessage } from "./sender";
import { fakeResend, memoryNotifyRepo } from "./test-helpers";
import { subjectFor } from "./templates";

const APP = "https://app.example";
const LINK = `${APP}/puls/test-0123456789abcdef0123456789abcdef`;
const BODY = [
  "Hej! Vad tycker du om Miljonbemanning? Svara på sex korta frågor. Det är frivilligt att svara.",
  `Svara här: ${LINK}`,
  "Länken gäller till och med söndag 3 januari 2027.",
  "Frågor? Ring 08-400 22 750.",
].join("\n\n");
const row = (template: string) => ({ template, to: "deltagare (e-post)", subject: subjectFor(template, BODY, null), body: BODY });

describe("mejlet i Puls & kvalitetsmätningen", () => {
  it("ämnesraderna", () => {
    expect(subjectFor("puls_kampanj", BODY, "BOT-26-0143")).toBe("Vad tycker du om Miljonbemanning?");
    expect(subjectFor("puls_paminnelse", BODY, "BOT-26-0143")).toBe("Påminnelse: Vad tycker du om Miljonbemanning?");
  });

  it("text och knapp – ingen rad 'Fungerar inte knappen?', ingen svarsadress, inget ärendenummer", () => {
    const m = renderEmail(row("puls_kampanj"), { appUrl: APP, staffDomains: ["miljonbemanning.se"], testEnvironment: false, replyTo: null });
    expect(m.subject).toBe("Vad tycker du om Miljonbemanning?");
    expect(m.text).toBe(`${BODY}\n\n--\nMiljonbemanning AB.\nDet här mejlet skickades automatiskt från Miljonmatch. ${FOOTER_NO_REPLY}`);
    expect(m.html).toContain(`<a href="${LINK}" style="display:inline-block;`);
    expect(m.html).toContain(">Svara på frågorna</a>");
    expect(m.html).not.toMatch(/Fungerar inte knappen|Logga in|avrop@|ärendenumret|Svar går till/);
    expect(m.html).not.toContain(FOOTER_NO_PII);
    // Adressen i texten är en länk (samma adress som knappen).
    expect(m.html.split(`href="${LINK}"`)).toHaveLength(3);
  });

  it("med MM_EMAIL_PARTICIPANT_REPLY_TO säger foten vart svar går – och påminnelsen har samma knapp", () => {
    const m = renderEmail(row("puls_paminnelse"), { appUrl: APP, staffDomains: [], testEnvironment: true, replyTo: "deltagarsvar@exempel.se" });
    expect(m.subject).toBe("[Testmiljö] Påminnelse: Vad tycker du om Miljonbemanning?");
    expect(m.text).toContain("Svar går till deltagarsvar@exempel.se.");
    expect(m.html).toContain(">Svara på frågorna</a>");
  });

  it("miljövariabeln är valfri", () => {
    const base = { RESEND_API_KEY: "re_x", MM_EMAIL_FROM: "Miljonmatch <notis@exempel.se>", MM_EMAIL_REPLY_TO: "avrop@exempel.se" };
    expect(notifyEnv(base).resend).toEqual({ apiKey: "re_x", from: "Miljonmatch <notis@exempel.se>", replyTo: "avrop@exempel.se" });
    expect(notifyEnv({ ...base, MM_EMAIL_PARTICIPANT_REPLY_TO: " svar@exempel.se " }).resend).toMatchObject({ replyTo: "avrop@exempel.se", participantReplyTo: "svar@exempel.se" });
  });
});

describe("svarsadressen när mejlet skickas", () => {
  const send = async (template: string, to: string, participantReplyTo?: string) => {
    const c = mkCase({ id: "c1" });
    const { repo, store } = memoryNotifyRepo([c], { persons: [mkPerson({ id: c.personId, email: "deltagare@exempel.se" })] });
    store.insertRow("outbound_messages", {
      id: "out-1", createdAt: "2026-12-14T09:00", channel: "email", to, template, subject: subjectFor(template, BODY, c.caseNumber), body: BODY, caseId: "c1",
      status: "queued", sentAt: null, statusReason: null, providerMessageId: null,
    });
    const resend = fakeResend();
    await deliverMessage({
      repo, gate: recipientGate("production", []), render: { appUrl: APP, staffDomains: ["miljonbemanning.se"] }, fetch: resend.fetch, now: "2026-12-14T09:00",
      resend: { apiKey: "re_x", from: "Miljonmatch <notis@exempel.se>", replyTo: "avrop@exempel.se", ...(participantReplyTo ? { participantReplyTo } : {}) },
    }, "out-1");
    return resend.calls[0].body as Record<string, unknown> & { text: string };
  };

  it("deltagarens mejl (Puls & kvalitetsmätningen och kallelsen) får aldrig avrop@ som svarsadress", async () => {
    for (const template of ["puls_kampanj", "kallelse"]) {
      const b = await send(template, "deltagare (e-post)");
      expect([template, b.reply_to]).toEqual([template, undefined]);
      expect(b.text).not.toContain("avrop@");
    }
    expect((await send("puls_kampanj", "deltagare (e-post)", "svar@exempel.se")).reply_to).toBe("svar@exempel.se");
  });

  it("kommunens mejl har kvar svarsadressen avrop@", async () => {
    const b = await send("orderbekraftelse", "handlaggare@exempel.se");
    expect(b.reply_to).toBe("avrop@exempel.se");
    expect(b.text).toContain("Svar går till avrop@exempel.se.");
  });
});
