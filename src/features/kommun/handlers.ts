// Hanterare för området kommun – kommunens portal (prototypens views/kommun.js). Registreras via src/api/handlers.ts.
// Frågorna returnerar vy-modeller med bara det kommunen får se. Läsning via ctx.repo (policyn/RLS avgör vilka ärenden,
// personer, rapporter och meddelanden som syns). ctx.system används bara där det står en kommentar vid anropet.
import { fail, ok } from "@/api/contract";
import { loadDb } from "@/api/load";
import { CUSTOMER_ROLES, isCustomerRole, isUnitManager, type Role } from "@/api/roles";
import { handleCommand, handleQuery, type Ctx } from "@/api/server";
import { BONUS_STATUS_TEXT, progressStepLabel, SPEED_STEP } from "@/core/bonus";
import { hidesCommercial } from "@/api/tester-access";
import { duplicateActive } from "@/core/cases";
import { districtOptionGroups, isUnset } from "@/core/config";
import { avropDue } from "@/core/sla";
import { addDays, dayOf, diffDays, monday } from "@/core/time";
import { by } from "@/core/util";
import { pnrFormatValid } from "@/core/validation";
import type { Case, CaseStatus, Profile, Report } from "@/data/schema";
import { ATTACHMENT_ACCEPT, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_FILES, ATTACHMENT_TYPES_TEXT } from "../_shared/attachment-port";
import { upsert } from "../_shared/context";
import { pnrSearchHash, revealPnr } from "../_shared/pnr";
import {
  kommunCase, kommunCaseList, kommunCaseSeen, kommunCaseworkers, kommunDuplicate, kommunOrderForm, kommunProfile, kommunProfileSave, kommunReceipt, kommunReports,
  kommunRevealPnr, kommunStart, kommunTaskDone,
  type KomBonusRow, type KomCaseDetail, type KomCaseRow, type KomCaseworker, type KomReportRow, type KomTask, type KomThread,
} from "./api";
import { confirmedMeetings, deliveredOk, komCase, komContext, komMessage, komPhase, reportRow, senderLabel, viewerFor, visibleCases } from "./load";
// "Tala in" (röstinspelning): beställningens bakgrundsinformation och meddelanden.
import "./voice-handlers";

// Kommunens roller: handläggaren och – Karims beslut 2026-12-02 – enhetschefen, som läser alla beställningar i avtalet men
// skriver bara i sina egna (kommunens chef är borttagen sedan 2026-10-07).
const HANDL: readonly Role[] = CUSTOMER_ROLES;
/** Uppgifterna i profilen som handläggaren fyller i (Mina uppgifter): saknas någon visas kortet "Fyll i dina uppgifter". */
const profileIncomplete = (p: Profile | null): boolean => !p || !(p.customerUnit ?? "").trim() || p.phone.replace(/\D/g, "").length < 7;
/** Hur länge en oläst händelse (avböjd beställning, ny coach, orderbekräftelse) visas på startsidan. Gränssnittsval, inte ett avtalsvärde. */
const EVENT_DAYS = 14;
/** Avböjda beställningar syns i standardfiltret så här länge, så att handläggaren hittar orsaken. Gränssnittsval. */
const DECLINED_VISIBLE_DAYS = 30;
const OPEN_STATUSES: readonly CaseStatus[] = ["received", "acknowledged", "confirmed", "active", "paused"];
const STATUS_ORDER: Record<CaseStatus, number> = { declined: -1, received: 0, acknowledged: 1, confirmed: 2, active: 3, paused: 4, closed: 5 };

// ================================================================ Gemensamt
type CaseName = { caseNumber: string; name: string };

/**
 * Från vems håll portalen visas (Karims beslut 2026-12-02). Handläggaren: sitt eget – olästa och levererade räknas för hen, och
 * valet handlaggare används inte. Kommunens enhetschef: varje beställning från beställarens håll (oläst = inte läst av handläggaren
 * som beställde), och valet handlaggare begränsar till hens beställningar. Enhetschefen skriver bara i sina egna – det avgör
 * hanterarna (referrerId) och policyn/RLS, inte det här.
 */
function viewOf(ctx: Ctx, handlaggare?: string) {
  const me = ctx.actor.userId;
  const chef = isUnitManager(ctx.actor.role);
  const only = chef && handlaggare ? handlaggare : null;
  return {
    me,
    chef,
    /** Handläggaren som enhetschefen valt (null = alla, och alltid null för handläggaren). */
    only,
    /** Beställningen hör till urvalet. */
    inScope: (c: Pick<Case, "referrerId">): boolean => !only || c.referrerId === only,
    /** Vems läsning som räknas i beställningen (null = ingen läser i portalen). */
    readerOf: (c: Pick<Case, "referrerId"> | undefined): string | null => (chef ? (c?.referrerId ?? null) : me),
  };
}
type View = ReturnType<typeof viewOf>;

/** Uppgifter från Miljonbemanning till den inloggade (öppna, senaste först). */
async function openTasks(ctx: Ctx, cases: Map<string, Case>): Promise<KomTask[]> {
  const tasks = await ctx.repo.table("tasks").list({ toId: ctx.actor.userId, status: "open" });
  return tasks.sort(by("createdAt", -1)).map((t) => {
    const c = cases.get(t.caseIds[0] ?? "") ?? null;
    return { id: t.id, kind: t.kind, caseId: c?.id ?? null, caseNumber: c?.caseNumber ?? null, text: t.text, createdAt: t.createdAt };
  });
}

/**
 * Rapporter som levererats till den inloggade (prototypens sel.komReports). Kommunens enhetschef: de levererade rapporterna i
 * urvalets beställningar (RLS och policy.ts lämnar ut alla levererade i avtalet) – rapporter utan ärende (veckorapporterna) till
 * handläggaren hon valt, eller alla.
 */
async function myReports(ctx: Ctx, v: View, byCase: ReadonlyMap<string, Case>): Promise<Report[]> {
  const all = await ctx.repo.table("reports").list();
  if (!v.chef) return all.filter((r) => deliveredOk(r) && r.deliveredTo.includes(v.me));
  return all.filter((r) => deliveredOk(r) && (r.caseId ? byCase.has(r.caseId) : !v.only || r.deliveredTo.includes(v.only)));
}

// ================================================================ kommun.start (handläggarens startsida)
handleQuery(kommunStart, { roles: HANDL }, async (ctx, p) => {
  const v = viewOf(ctx, p.handlaggare);
  const k = await komContext(ctx);
  const cases = (await visibleCases(ctx)).filter(v.inScope);
  const byCase = new Map(cases.map((c) => [c.id, c]));
  const viewer = await viewerFor(ctx, cases);
  const caseOf = (id: string | null): CaseName | null => {
    const c = id ? byCase.get(id) : undefined;
    return c ? { caseNumber: c.caseNumber, name: viewer.name(c) } : null;
  };
  const ids = cases.map((c) => c.id);
  const [tasks, messages, reports] = await Promise.all([
    // Uppgifterna är till den inloggade (bara om egna beställningar) – inte när enhetschefen ser en annan handläggares.
    v.only && v.only !== v.me ? [] : openTasks(ctx, byCase),
    ids.length ? ctx.repo.table("messages").list({ caseId: { in: ids } }) : [],
    myReports(ctx, v, byCase),
  ]);

  // Olästa meddelanden och rapporter (beslut 2026-10-09: inga händelser och inga siffror på startsidan – orderbekräftelsen
  // visas bland de olästa rapporterna).
  const unreadMessages = messages
    .filter((m) => {
      const reader = v.readerOf(byCase.get(m.caseId));
      return !!reader && m.senderId !== reader && !m.readBy.includes(reader);
    })
    .sort(by("createdAt", -1))
    .map((m) => ({ id: m.id, caseId: m.caseId, caseNumber: byCase.get(m.caseId)?.caseNumber ?? "", meeting: m.kind === "meeting_request", senderLabel: senderLabel(k, m.senderId), createdAt: m.createdAt }));
  const unreadAll = reports.filter((r) => !r.openedAt).sort(by((r: Report) => r.deliveredAt ?? "", -1));
  const unreadReports = await Promise.all(unreadAll.map((r) => reportRow(ctx, r, k, caseOf)));

  // Bonusanspråk att besluta om nu – RLS och policy.ts lämnar bara ut skickade och beslutade anspråk. Bara de som den inloggade
  // kan besluta om: hen beställde insatsen, och steg 4 och 5 först när bonussteg 3 är godkänt (canDecide). Att göra är bara det
  // som är ens eget att göra – också för enhetschefen (granskningen 2026-12-02): andra handläggares anspråk ser hon på
  // deltagarens sida, aldrig här, och med en annan handläggare vald är Att göra tom.
  const bonus = (await bonusRows(ctx, ids, byCase)).filter((b) => b.canDecide);

  return {
    firstName: (k.me?.fullName ?? "").split(" ")[0], unit: k.me?.customerUnit ?? null, profileIncomplete: profileIncomplete(k.me), customerName: k.customerName,
    tasks, unreadMessages, unreadReports, bonus,
  };
});

/**
 * Bonusanspråken i ärendena (beslut 2026-11-04): bara skickade och beslutade (RLS och policy.ts). Namnet på steget ur det frysta
 * underlaget. Inga belopp – anspråket har inga. Bonus är ett ekonomiskt villkor: begränsade testare ser det inte.
 */
async function bonusRows(ctx: Ctx, caseIds: readonly string[], byCase: ReadonlyMap<string, Case>): Promise<KomBonusRow[]> {
  if (!caseIds.length || hidesCommercial(ctx.actor)) return [];
  const claims = await ctx.repo.table("bonus_claims").list({ caseId: { in: [...caseIds] }, status: { in: ["submitted", "approved", "rejected"] } });
  const statusOf = new Map(claims.map((x) => [x.id, x.status]));
  return claims
    .filter((x) => x.step != null)
    .map((x): KomBonusRow => {
      const st = x.status as KomBonusRow["status"];
      // Steg 5 heter Snabbt resultat för kommunen (Karims beslut 2026-11-11) – också i underlag som skickades före beslutet.
      const label = x.step === SPEED_STEP ? progressStepLabel(null, x.step) : typeof x.snapshot?.stepLabel === "string" ? x.snapshot.stepLabel : `Steg ${x.step}`;
      // Steg 4 och 5 beslutas först när bonussteg 3 är godkänt (bonusDecisionApplies) – tills dess står de som "Beslutas efter bonussteg 3".
      const waitingForStep3 = st === "submitted" && x.followsClaimId != null && statusOf.get(x.followsClaimId) !== "approved";
      const mine = byCase.get(x.caseId)?.referrerId === ctx.actor.userId;
      const awaiting = st === "submitted" && !waitingForStep3;
      return {
        claimId: x.id, caseId: x.caseId, caseNumber: byCase.get(x.caseId)?.caseNumber ?? "", step: x.step as number, label, sentAt: x.submittedAt, status: st,
        statusText: waitingForStep3 ? "Beslutas efter steg 3" : BONUS_STATUS_TEXT[st].text, icon: (waitingForStep3 ? "clock" : BONUS_STATUS_TEXT[st].icon) as KomBonusRow["icon"],
        decidedAt: x.decidedAt, waitingForStep3, awaiting, canDecide: awaiting && mine,
      };
    })
    .sort((a, b) => (a.caseNumber < b.caseNumber ? -1 : a.caseNumber > b.caseNumber ? 1 : a.step - b.step));
}

// ================================================================ kommun.bestallning (formulärets förval och avtalets regler)
// Inga priser och ingen beställarreferens (synpunkt #4, #10 och #11, beslut 2026-10-07). Yrkesområdena är avtalets aktiva
// avtalsområden (beslut 2026-10-09) – läses via behörigheten (kommunen får läsa avtalets contract_areas).
handleQuery(kommunOrderForm, { roles: HANDL }, async (ctx) => {
  const now = ctx.now();
  const today = dayOf(now);
  const k = await komContext(ctx);
  const contract = k.active;
  if (!contract) throw new Error("Det finns inget aktivt avtal att beställa i");
  const cfg = k.cfg(contract.id);
  const areas = (await ctx.repo.table("contract_areas").list({ contractId: contract.id, active: true })).sort(by("code"));
  const other = areas.find((a) => a.name.trim().toLowerCase() === "övrigt") ?? null;
  return {
    customerName: k.customerName, today, defaultStart: addDays(monday(today), 14),
    me: { name: k.me?.fullName ?? "", unit: k.me?.customerUnit ?? "", phone: k.me?.phone ?? "", email: k.me?.email ?? "" },
    periods: { months: [...cfg.orderPeriods.months], allowOther: cfg.orderPeriods.allowOther },
    attachments: { maxBytes: ATTACHMENT_MAX_BYTES, maxFiles: ATTACHMENT_MAX_FILES, accept: ATTACHMENT_ACCEPT, typesText: ATTACHMENT_TYPES_TEXT },
    answerDue: avropDue({ referredAt: now }, cfg),
    areas: areas.map((a) => ({ value: a.code, label: a.name })),
    otherAreaName: other?.name ?? null,
    // Kommundelarna (Karims beslut 2026-11-25) ur avtalet – tom lista när avtalet inte har dem.
    districts: districtOptionGroups(cfg),
  };
});

// ================================================================ kommun.dubblett
handleQuery(kommunDuplicate, { roles: HANDL }, async (ctx, p) => {
  if (!pnrFormatValid(p.pnr)) return [];
  const hash = pnrSearchHash(ctx.crypto, p.pnr);
  if (!hash) return [];
  // ctx.system: dubblettkontrollen ska se alla pågående insatser i avtalen, även sådana handläggaren inte får se (samma
  // kontroll som arenden.caseCreate). Bara sökhashen jämförs. För andras insatser lämnas bara ut att en insats finns.
  const persons = await ctx.system.table("persons").list({ personnummerHash: hash });
  if (!persons.length) return [];
  const cases = (await ctx.system.table("cases").list({ personId: { in: persons.map((x) => x.id) }, status: { in: OPEN_STATUSES } })).filter((c) =>
    ctx.actor.contractIds.includes(c.contractId),
  );
  const dups = duplicateActive({ persons, cases }, hash);
  if (!dups.length) return [];
  const viewer = await viewerFor(ctx, dups);
  return dups.map((c) => (viewer.access(c) !== "none" ? { caseId: c.id, caseNumber: c.caseNumber, status: c.status } : { caseId: null, caseNumber: null, status: null }));
});

// ================================================================ kommun.kvitto (efter skickad beställning)
handleQuery(kommunReceipt, { roles: HANDL }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c || c.referrerId !== ctx.actor.userId) return null;
  const k = await komContext(ctx);
  return { caseId: c.id, caseNumber: c.caseNumber, avropDue: avropDue(c, k.cfg(c.contractId)) };
});

// ================================================================ kommun.deltagareLista
handleQuery(kommunCaseList, { roles: HANDL }, async (ctx, p) => {
  const v = viewOf(ctx, p.handlaggare);
  const today = dayOf(ctx.now());
  const k = await komContext(ctx);
  const all = (await visibleCases(ctx)).filter(v.inScope);
  const viewer = await viewerFor(ctx, all);
  // Bara ärenden med kommunens åtkomst (vilande spärr för skyddade personuppgifter: annat visas inte – fail-closed).
  const cases = all.filter((c) => viewer.access(c) === "customer");
  const byCase = new Map(cases.map((c) => [c.id, c]));
  const messages = cases.length ? await ctx.repo.table("messages").list({ caseId: { in: cases.map((c) => c.id) } }) : [];
  const unread = new Map<string, number>();
  for (const m of messages) {
    const reader = v.readerOf(byCase.get(m.caseId));
    if (reader && m.senderId !== reader && !m.readBy.includes(reader)) unread.set(m.caseId, (unread.get(m.caseId) ?? 0) + 1);
  }
  // Första mötet ur orderbekräftelsen före starten (Karims beslut 2026-11-27).
  const meetings = await confirmedMeetings(ctx, cases);
  const rows: KomCaseRow[] = cases.map((c) => ({
    ...komCase(c, viewer, k, meetings),
    ...komPhase(c, k),
    unread: unread.get(c.id) ?? 0,
    recentlyDeclined: c.status === "declined" && !!c.declinedAt && diffDays(c.declinedAt.slice(0, 10), today) <= DECLINED_VISIBLE_DAYS,
    // Enhetschefen ser vem som beställde (Karims beslut 2026-12-02) – handläggaren ser bara sina egna.
    referrerName: v.chef ? (c.referrerId ? k.name(c.referrerId) : c.referrerName || null) : null,
  }));
  rows.sort((a, b) => (b.unread > 0 ? 1 : 0) - (a.unread > 0 ? 1 : 0) || STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.referredAt < b.referredAt ? 1 : -1));
  const cfg = k.active ? k.cfg(k.active.id) : null;
  return {
    customerName: k.customerName, phaseCount: cfg?.phases.length ?? 0,
    scopeUnset: !!cfg && isUnset(cfg.customerVisibility.scope), rows,
  };
});

// ================================================================ kommun.deltagare (deltagarens sida)
handleQuery(kommunCase, { roles: HANDL }, async (ctx, p) => {
  const me = ctx.actor.userId;
  const v = viewOf(ctx);
  const now = ctx.now();
  const today = dayOf(now);
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) {
    // ctx.system: bara om ärendet finns i användarens avtal – så att skärmen kan säga "Du har inte tillgång" i stället för
    // "hittades inte" (som prototypen). Inga uppgifter om ärendet lämnas ut.
    const exists = await ctx.system.table("cases").get(p.caseId);
    return exists && ctx.actor.contractIds.includes(exists.contractId) ? { kind: "denied" as const } : { kind: "not_found" as const };
  }
  const k = await komContext(ctx);
  const cfg = k.cfg(c.contractId);
  const viewer = await viewerFor(ctx, [c]);
  const access = viewer.access(c);
  // Vilande spärr för skyddade personuppgifter (beslut 2026-10-07): bara åtkomsten "customer" visar sidan (fail-closed).
  if (access !== "customer") return { kind: "denied" as const };
  const person = await ctx.repo.table("persons").get(c.personId);
  // Första mötet ur orderbekräftelsen före starten (Karims beslut 2026-11-27).
  const kc = komCase(c, viewer, k, await confirmedMeetings(ctx, [c]));
  // Ingen närvaro, inga tillfällen och inga mötesrapporter (Karims beslut 2026-11-25): sidan läser varken activities, attendance
  // eller check_ins – kommunen får inte läsa dem (RLS 0044, policy.ts). Närvarograden per deltagare och vecka finns i de levererade veckorapporterna
  // (Karims beslut 2026-12-02).
  const db = await loadDb(ctx.repo, ["messages", "case_status_history", "reports", "case_seen"], {
    messages: { caseId: c.id }, case_status_history: { caseId: c.id }, reports: { caseId: c.id }, case_seen: { userId: me, caseId: c.id },
  });
  const byCase = new Map([[c.id, c]]);

  // Olästa från beställarens håll (enhetschefen i en annan handläggares beställning, Karims beslut 2026-12-02).
  const msgs = db.messages.slice().sort(by("createdAt")).map((m) => komMessage(k, m, v.readerOf(c)));
  // Rapporter: levererade till läsaren (policyn) – enhetschefen: alla levererade i beställningen.
  const reps = db.reports.filter((r) => deliveredOk(r) && (v.chef || r.deliveredTo.includes(me)));
  const caseOf = (id: string | null): CaseName | null => (id === c.id ? { caseNumber: c.caseNumber, name: viewer.name(c) } : null);
  const reportRows: KomReportRow[] = await Promise.all(reps.map((r) => reportRow(ctx, r, k, caseOf)));
  reportRows.sort((a, b) => (!a.openedAt ? 0 : 1) - (!b.openedAt ? 0 : 1) || ((a.deliveredAt ?? "") < (b.deliveredAt ?? "") ? 1 : -1));

  // Byte av huvudcoach och händelser som handläggaren inte har sett.
  const coachChanges = db.case_status_history
    .filter((h) => h.fromCoach && h.toCoach && h.fromCoach !== h.toCoach)
    .sort(by("changedAt"))
    .map((h) => ({ at: h.changedAt, fromName: k.name(h.fromCoach), toName: k.name(h.toCoach) }));
  let unseenEvents = 0;
  if (c.referrerId === me) {
    const since = `${addDays(today, -EVENT_DAYS)}T00:00`;
    const seen = db.case_seen[0]?.seenAt ?? "";
    const ats = [...(c.status === "declined" && c.declinedAt ? [c.declinedAt] : []), ...coachChanges.map((x) => x.at)];
    unseenEvents = ats.filter((at) => at >= since && seen < at).length;
  }
  const oc = reps.find((r) => r.kind === "order_confirmation");

  // Deltagaren: maskerat personnummer (hela numret bara via kommun.visaPersonnummer, som loggas).
  const pnr = person ? revealPnr(ctx.crypto, person) : null;
  const masked = person ? (pnr ? `${pnr.slice(0, pnr.length - 4).replace(/\d/g, "•")}${person.personnummerLast4}` : person.personnummerLast4 ? `••••••••-${person.personnummerLast4}` : null) : null;

  return {
    kind: "ok",
    today, customerName: k.customerName, case: kc,
    unreadReports: reportRows.filter((r) => !r.openedAt).length,
    unseenEvents,
    tasks: (await openTasks(ctx, byCase)).filter((t) => t.caseId === c.id),
    messages: msgs,
    canWrite: c.referrerId === me,
    coachChanges,
    bonus: await bonusRows(ctx, [c.id], byCase),
    // Orderbekräftelsen – inget ordervärde, inget pris och ingen beställarreferens (synpunkt #10 och #11).
    order: { coachName: c.leadCoachId ? k.name(c.leadCoachId) : null, ocReportId: oc?.id ?? null },
    // Beslut 2026-10-09: ingen kontaktväg, bostadsort, bakgrundsinformation eller bilagor på deltagarens sida i portalen.
    participant: { pnrMasked: masked, canReveal: !!masked },
    seesCoachNotes: cfg.customerVisibility.seesCoachNotes,
    reports: reportRows,
  } satisfies KomCaseDetail;
});

// ================================================================ kommun.rapporter
handleQuery(kommunReports, { roles: HANDL }, async (ctx, p) => {
  const v = viewOf(ctx, p.handlaggare);
  const k = await komContext(ctx);
  const all = (await visibleCases(ctx)).filter(v.inScope);
  const viewer = await viewerFor(ctx, all);
  const cases = all.filter((c) => viewer.access(c) === "customer");
  const byCase = new Map(cases.map((c) => [c.id, c]));
  const caseOf = (id: string | null): CaseName | null => {
    const c = id ? byCase.get(id) : undefined;
    return c ? { caseNumber: c.caseNumber, name: viewer.name(c) } : null;
  };
  const reps = await myReports(ctx, v, byCase);
  const rows = await Promise.all(reps.map((r) => reportRow(ctx, r, k, caseOf)));
  rows.sort((a, b) => (a.openedAt ? 1 : 0) - (b.openedAt ? 1 : 0) || ((a.deliveredAt ?? "") < (b.deliveredAt ?? "") ? 1 : -1));

  let unreadMessages = 0;
  const threads: KomThread[] = [];
  if (cases.length) {
    const messages = await ctx.repo.table("messages").list({ caseId: { in: cases.map((c) => c.id) } });
    const byThread = new Map<string, typeof messages>();
    for (const m of messages.sort(by("createdAt"))) byThread.set(m.caseId, [...(byThread.get(m.caseId) ?? []), m]);
    for (const [caseId, ms] of byThread) {
      const c = byCase.get(caseId);
      if (!c) continue;
      const last = ms[ms.length - 1];
      const reader = v.readerOf(c);
      const unread = reader ? ms.filter((m) => m.senderId !== reader && !m.readBy.includes(reader)).length : 0;
      unreadMessages += unread;
      threads.push({ caseId, caseNumber: c.caseNumber, name: viewer.name(c), lastSender: senderLabel(k, last.senderId), lastAt: last.createdAt, lastBody: last.body, meeting: last.kind === "meeting_request", unread, count: ms.length });
    }
    threads.sort((a, b) => Number(b.unread > 0) - Number(a.unread > 0) || (a.lastAt < b.lastAt ? 1 : -1));
  }
  return { customerName: k.customerName, unit: k.me?.customerUnit ?? null, reports: rows, unreadMessages, threads };
});

// ================================================================ kommun.handlaggare (valet "Visa" för kommunens enhetschef)
/**
 * Kommunens användare i avtalet (handläggare och enhetschefer) – bara namn och id, via behörigheten (kommunen läser avtalets
 * medlemskap och profiler). Tom lista för handläggaren: valet finns bara för enhetschefen (Karims beslut 2026-12-02).
 */
handleQuery(kommunCaseworkers, { roles: HANDL }, async (ctx): Promise<KomCaseworker[]> => {
  if (!isUnitManager(ctx.actor.role) || !ctx.actor.contractIds.length) return [];
  const ms = await ctx.repo.table("memberships").list({ contractId: { in: ctx.actor.contractIds } });
  const ids = [...new Set(ms.filter((m) => isCustomerRole(m.role)).map((m) => m.userId))];
  if (!ids.length) return [];
  const profiles = await ctx.repo.table("profiles").list({ id: { in: ids } });
  return profiles.map((x) => ({ id: x.id, name: x.fullName })).sort((a, b) => a.name.localeCompare(b.name, "sv"));
});

// ================================================================ Kommandon
/**
 * kom.caseSeen (tyst): händelser i ärendet före den här tiden räknas som lästa. Startsidan visar inga händelser sedan
 * 2026-10-09 – tidpunkten sparas ändå, så att de kan visas igen utan ny modell.
 */
handleCommand(kommunCaseSeen, { roles: HANDL, silent: true }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", "Ärendet finns inte.");
  const me = ctx.actor.userId;
  // Kommunens enhetschef markerar bara sina egna beställningar som sedda (Karims beslut 2026-12-02, RLS case_seen 0054).
  if (isUnitManager(ctx.actor.role) && c.referrerId !== me) return ok();
  await upsert(ctx.repo.table("case_seen"), { id: `${me}:${c.id}`, userId: me, caseId: c.id, seenAt: ctx.now() });
  return ok();
});

/** kom.taskDone: handläggaren markerar en uppgift från Miljonbemanning som klar. */
handleCommand(kommunTaskDone, { roles: HANDL }, async (ctx, p) => {
  const t = await ctx.repo.table("tasks").get(p.taskId);
  if (!t) return fail("not_found", "Uppgiften finns inte.");
  if (t.toId !== ctx.actor.userId) return fail("forbidden", "Uppgiften är till någon annan.");
  await ctx.repo.table("tasks").update(t.id, { status: "done", doneAt: ctx.now(), doneBy: ctx.actor.userId });
  await ctx.audit({ action: "task.done", entity: "task", entityId: t.id, details: { by: "customer" } });
  return ok();
});

/** Visa hela personnumret (tyst). Kommunens åtkomst till ärendet krävs. Visningen loggas – numret skrivs aldrig i loggen. */
handleCommand(kommunRevealPnr, { roles: HANDL, silent: true }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", "Ärendet finns inte.");
  const viewer = await viewerFor(ctx, [c]);
  if (viewer.access(c) !== "customer") return fail("forbidden", "Personnumret visas inte för din roll.");
  const person = await ctx.repo.table("persons").get(c.personId);
  const pnr = revealPnr(ctx.crypto, person);
  if (!person || !pnr) return fail("missing", "Personnummer saknas.");
  await ctx.audit({ action: "pnr.revealed", entity: "person", entityId: person.id, contractId: c.contractId, details: { caseId: c.id } });
  return ok({ pnr });
});

// ================================================================ Mina uppgifter
handleQuery(kommunProfile, { roles: HANDL }, async (ctx) => {
  const k = await komContext(ctx);
  const me = k.me;
  return { name: me?.fullName ?? "", email: me?.email ?? "", phone: me?.phone ?? "", unit: me?.customerUnit ?? "", customerName: k.customerName, incomplete: profileIncomplete(me) };
});

/** kom.profilSpara: handläggarens egna uppgifter (egen profil via behörigheten). Loggen får bara fältnamnen. */
handleCommand(kommunProfileSave, { roles: HANDL }, async (ctx, p) => {
  const me = await ctx.repo.table("profiles").get(ctx.actor.userId);
  if (!me) throw new Error("Profilen saknas");
  const fullName = p.fullName.trim().replace(/\s+/g, " ");
  const phone = p.phone.trim();
  const unit = p.unit.trim().replace(/\s+/g, " ");
  if (fullName.length < 2) return fail("name", "Skriv ditt namn.");
  if (phone.replace(/\D/g, "").length < 7) return fail("phone", "Skriv ett telefonnummer där vi når dig.");
  if (!unit) return fail("unit", "Skriv vilken enhet du arbetar på.");
  const patch: Partial<Profile> = {};
  if (fullName !== me.fullName) patch.fullName = fullName;
  if (phone !== me.phone) patch.phone = phone;
  if (unit !== (me.customerUnit ?? "")) patch.customerUnit = unit;
  const changed = Object.keys(patch);
  if (!changed.length) return ok({ changed });
  await ctx.repo.table("profiles").update(me.id, patch);
  await ctx.audit({ action: "profile.updated", entity: "profile", entityId: me.id, contractId: ctx.actor.contractIds[0] ?? null, details: { fields: changed } });
  return ok({ changed });
});
