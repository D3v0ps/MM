// Kör API:t mot data i minnet. Används av prototypen (i webbläsaren) och av utvecklingsläget i Next.js (MM_BACKEND=memory).
// Samma hanterare som i produktion – bara datalagret skiljer. Portarna i minnesläget:
//   ctx.crypto  testdatats ersättning för personnummer (TEST_PNR_CRYPTO)
//   ctx.ai      simulerad AI (createSimulatedAi, src/features/_shared/ai-sim.ts) – deterministisk, inga anrop utanför
//   ctx.audio   ljud i minnet (createMemoryAudio, src/features/_shared/audio-port.ts) – raderna i audio_uploads via system
//   ctx.attachments  bilagor i minnet (createMemoryAttachments, src/features/_shared/attachment-port.ts) – raderna via system
//   ctx.fortnox  simulerad Fortnox-port (createSimulatedFortnox, src/features/_shared/fortnox-port.ts) – statusen sätts i appen
// Rapportutkasten (src/features/rapporter/ensure.ts) skapas här i stället för i jobbkörningen: när testdatat läses in (första
// anropet) och när demoklockan passerar en vecko- eller månadsgräns – samma funktion som jobbet i testmiljön. Golvet är
// klockan när datat lästes in (testdatat är komplett dit) och högvattenmärkena sparas i minnet.
// Automatisk närvaro (src/features/_shared/auto-attendance.ts, beslut 2026-10-09) körs på samma sätt när klockan passerar dagens
// slut (organisationens klockslag) – före rapportutkasten, med samma golv: nyinläst testdata får ingen automatisk närvaro.
// Månadens fakturakörning (src/features/ekonomi/ensure-runs.ts) skapas i samma steg som rapportutkasten, med samma golv – som
// jobbet i testmiljön och produktionen. Likaså de förifyllda månadsbedömningarna och AI-utkasten till dem
// (src/features/coach/ensure-assessments.ts, Karims beslut 2026-10-22) – AI-jobbet körs direkt med den simulerade AI:n. Det
// automatiska godkännandet av månadsbedömningarna (src/features/coach/auto-approve.ts, Karims beslut 2026-12-03) körs efter dem och
// dessutom en gång per dag när dagen byts (avtalets arbetsdag är ingen vecko- eller månadsgräns) och när en bedömning som klarade
// kontrollen har stått oförändrad länge nog (recheckAt – AUTO_APPROVE_STABLE_MINUTES efter den första körningen som såg den) – med samma
// golv.
import { execute, isSilentCommand } from "@/api/handlers";
import { executeViewAs } from "@/api/view-as";
import type { Ctx } from "@/api/server";
import { SYSTEM_ACTOR, type Actor } from "@/api/roles";
import { nextScheduleBoundary } from "@/core/report-schedule";
import { maskLinkTokens } from "@/core/link-tokens";
import { addMinutes, toStockholmLocal, type LocalDateTime } from "@/core/time";
import type { AiPort } from "@/features/_shared/ai-port";
import { createSimulatedAi } from "@/features/_shared/ai-sim";
import { createMemoryAttachments } from "@/features/_shared/attachment-port";
import { createMemoryAudio } from "@/features/_shared/audio-port";
import { createSimulatedFortnox } from "@/features/_shared/fortnox-port";
import { isParticipantRecipient, MESSAGING_OFF, memoryDeliveryStatus, type MessagingStatus } from "@/features/_shared/messaging-port";
import { ensureAutoApprovals } from "@/features/coach/auto-approve";
import { ensureMonthlyAssessments } from "@/features/coach/ensure-assessments";
import { ensureBillingRuns } from "@/features/ekonomi/ensure-runs";
import { ensureReports, type ReportScheduleState } from "@/features/rapporter/ensure";
import { autoAttendanceTime, runAutoAttendance } from "@/features/_shared/auto-attendance";
import { ensureGroupActivities } from "@/features/aktiviteter/audience-sync";
import { closeExpiredContactTasks } from "@/features/_shared/participant-notify";
import { ensureStartGoals } from "@/features/_shared/progress-goals";
import { finishStartChanges } from "@/features/arenden/start-finish";
import { ensureBonusClaims } from "@/features/bonus/ensure";
import { nextDayEnd } from "@/core/auto-attendance";
import { isSystemSendTime } from "@/core/group-series";
import { selfRegister, selfRegisteredAudit, type SelfRegisterResult } from "@/features/session/self-register";
import { MemoryRepo, MemoryStore, type MemoryData } from "./memory";
import { POLICIES } from "./policy";
import { TEST_PNR_CRYPTO } from "./seed/pnr";
import { UNIQUE_KEYS, USER_FILTER_COLUMNS, type AppRepo, type Tables } from "./schema";

export type DemoClock = { now(): LocalDateTime; tick(): void; set(t: LocalDateTime): void };

/** Demoklocka: står still och flyttas fram en minut per kommando, så att förloppet blir deterministiskt. */
export function demoClock(start: LocalDateTime): DemoClock {
  let t = start;
  return { now: () => t, tick: () => { t = addMinutes(t, 1); }, set: (v) => { t = v; } };
}

/**
 * Riktig klocka (minnesläget med MM_SEED=empty, beslut 2026-10-08): Stockholms lokala tid just nu. tick och set gör ingenting –
 * tiden går av sig själv, som i produktion.
 */
export function realClock(nowIso: () => string = () => new Date().toISOString()): DemoClock {
  return { now: () => toStockholmLocal(nowIso()), tick: () => undefined, set: () => undefined };
}

export type MemoryRuntime = ReturnType<typeof createMemoryRuntime>;

/** Kommandot är en automatisk utkastsparning (coach.checkinSave m.fl. med autosave: true). */
const isAutosave = (input: unknown): boolean => !!input && typeof input === "object" && (input as { autosave?: unknown }).autosave === true;

export function createMemoryRuntime(opts: {
  data: MemoryData<Tables>;
  clock: DemoClock;
  /** AI-porten. Standard: simulerad AI. Tester kan skicka in en egen (t.ex. en som misslyckas). */
  ai?: AiPort;
  /**
   * Rapportutkasten: datat är komplett hit – perioder som slutar senast då skapas aldrig automatiskt. Standard: klockan när
   * runtime skapas (testdatat vid DEMO_START har redan sina rapporter). null = från avtalets start.
   */
  reportFloor?: LocalDateTime | null;
  /**
   * SMS och utringning (46elks). Standard: inget kopplat – som en drift utan variablerna (SMS och samtal stoppas med orsak).
   * Tester kan skicka in ett kopplat läge. Inget skickas på riktigt i minnesläget.
   */
  messaging?: MessagingStatus;
}) {
  // Samma unika nycklar som databasen (UNIQUE_KEYS): en dubblett stoppas med UniqueError, som i Postgres.
  const store = new MemoryStore<Tables>(opts.data, UNIQUE_KEYS);
  // Policyerna ser samma klocka som hanterarna (byt yrkesområde registreras med aktuell tid – som mm.app_now() i databasen).
  store.clock = opts.clock.now;
  let seq = 0;
  const newId = (prefix: string) => `${prefix}-n${String(++seq).padStart(5, "0")}`;
  const system = new MemoryRepo<Tables>(store, SYSTEM_ACTOR, POLICIES, { bypass: true }) as unknown as AppRepo;
  const ai = opts.ai ?? createSimulatedAi();
  // Ljudfilernas rader skrivs av porten (systemsteg) med samma id-följd och klocka som hanterarna – deterministiskt vid uppspelning.
  const audio = createMemoryAudio({ system, now: opts.clock.now, newId });
  // Bilagornas rader skrivs av porten (systemsteg) på samma sätt.
  const attachments = createMemoryAttachments({ system, now: opts.clock.now, newId });
  // Fortnox är simulerat i minnesläget: "Skapa i Fortnox" sätter statusen i Miljonmatch. Supabase-läget har ingen port.
  const fortnox = createSimulatedFortnox();
  const messaging = opts.messaging ?? MESSAGING_OFF;

  /** Deltagarens e-postadress och telefonnummer via ärendet (systemsteg – lämnas aldrig ut, bara prövade). */
  async function participantContact(caseId: string): Promise<{ email: string | null; phone: string | null }> {
    const c = await system.table("cases").get(caseId);
    const p = c ? await system.table("persons").get(c.personId) : null;
    return { email: p?.email ?? null, phone: p?.phone ?? null };
  }

  function ctxFor(actor: Actor): Ctx {
    return {
      actor,
      now: opts.clock.now,
      // filterColumns: samma spärr som databasens kolumnrättigheter ger en villkorad ändring (USER_FILTER_COLUMNS).
      repo: new MemoryRepo<Tables>(store, actor, POLICIES, { filterColumns: USER_FILTER_COLUMNS }) as unknown as AppRepo,
      system,
      newId,
      audit: async (e) => {
        const t = (system as unknown as { table(n: string): { insert(r: unknown): Promise<unknown> } }).table("audit_log");
        await t.insert({ id: newId("log"), occurredAt: opts.clock.now(), actorId: actor.userId, action: e.action, entity: e.entity, entityId: e.entityId, contractId: e.contractId ?? null, details: e.details ?? {} });
      },
      notify: async (m) => {
        const t = (system as unknown as { table(n: string): { insert(r: unknown): Promise<unknown> } }).table("outbound_messages");
        // Som servern: engångslänkarnas token sparas aldrig i utskicksloggen (src/core/link-tokens.ts). SMS och samtal som inte
        // är kopplade stoppas med samma orsak som servern ger; allt annat räknas som skickat (simulerat – inget går iväg).
        // Till en deltagare ("deltagare (…)"): adressen och numret prövas via ärendet, som servern gör precis innan utskicket skickas.
        const participant = isParticipantRecipient(m.to) && m.caseId ? await participantContact(m.caseId) : null;
        const d = memoryDeliveryStatus(m.channel, messaging, participant);
        await t.insert({
          id: newId("out"), createdAt: opts.clock.now(), channel: m.channel, to: m.to, template: m.template, subject: m.subject ?? null, body: maskLinkTokens(m.body), caseId: m.caseId ?? null,
          status: d.status, sentAt: d.status === "sent" ? opts.clock.now() : null, ...(d.statusReason ? { statusReason: d.statusReason } : {}),
        });
      },
      // Påhittade personnummer: testdatats ersättning för kryptering och sökhash (src/data/seed/pnr.ts).
      crypto: TEST_PNR_CRYPTO,
      ai,
      audio,
      attachments,
      fortnox,
      messaging,
      // Prototypen visar länken som deltagaren fick (rost.linkSend). Servern i supabase-läget lämnar aldrig ut den.
      exposeLinkPaths: true,
    };
  }

  // ---- Rapportutkasten: körs vid inläsningen och sedan när klockan passerat nästa vecko- eller månadsgräns.
  // Ett lås gör att två anrop samtidigt (utvecklingsservern) inte skapar samma rad två gånger.
  const marks = new Map<string, LocalDateTime>();
  const reportState: ReportScheduleState = {
    floor: opts.reportFloor === undefined ? opts.clock.now() : opts.reportFloor,
    checkedThrough: async (contractId) => marks.get(contractId) ?? null,
    markChecked: async (contractId, at) => {
      marks.set(contractId, at);
    },
  };
  let checkedAt: LocalDateTime | null = null;
  // Nästa gång dagen tar slut (automatisk närvaro). null = inte räknat än (första anropet räknar bara ut tiden – golvet gör ändå
  // att nyinläst testdata inte får något).
  let attendanceNext: LocalDateTime | null = null;
  // Nivåaktiviteternas tillfällen och målgruppernas inbjudningar (Karims beslut 2026-10-22): en gång per dag, första gången när
  // dagen byts efter inläsningen – testdatat har redan tillfällena 14 dagar framåt och sina inbjudningar (samma golv som rapporterna).
  let groupsCheckedDay: string = opts.clock.now().slice(0, 10);
  // Det automatiska godkännandet av månadsbedömningarna (Karims beslut 2026-12-03): när dagen byts, oavsett klockslag (dagen börjar
  // kl. 00.00) – och vid vecko- och månadsgränserna efter förifyllnaden. Golvet gör att nyinläst testdata inte ändras.
  let approveCheckedDay: string = opts.clock.now().slice(0, 10);
  // En bedömning klarade kontrollen men har inte stått oförändrad länge nog: steget körs igen från den tiden (som jobbet var tionde minut).
  let approveRecheckAt: string | null = null;
  let ensuring: Promise<void> | null = null;
  /** Det automatiska godkännandet (Karims beslut 2026-12-03) – och när steget ska köras igen för det som väntar. */
  async function runAutoApprovals(now: string): Promise<void> {
    try {
      approveRecheckAt = (await ensureAutoApprovals(ctxFor(SYSTEM_ACTOR), { floor: reportState.floor })).recheckAt;
    } catch (e) {
      console.error("automatiskt godkännande: kunde inte göras", e instanceof Error ? e.name : typeof e);
    }
    approveCheckedDay = now.slice(0, 10);
  }
  const orgRows = () => (system as unknown as { table(n: "org_settings"): { list(): Promise<Tables["org_settings"][]> } }).table("org_settings").list();
  async function ensureScheduledReports(): Promise<void> {
    while (ensuring) await ensuring;
    const now = opts.clock.now();
    const reportsDue = !checkedAt || nextScheduleBoundary(checkedAt) <= now;
    const attendanceDue = attendanceNext === null || attendanceNext <= now;
    // Tillfällena och inbjudningarna bara dagtid (isSystemSendTime – som jobbet): på natten väntar steget till efter 08.00.
    const groupsDue = now.slice(0, 10) !== groupsCheckedDay && isSystemSendTime(now);
    const approveDue = now.slice(0, 10) !== approveCheckedDay || (approveRecheckAt != null && approveRecheckAt <= now);
    if (!reportsDue && !attendanceDue && !groupsDue && !approveDue) return;
    ensuring = (async () => {
      if (attendanceDue) {
        try {
          // Klockslaget ur organisationens inställningar (null = automatisk närvaro avstängd – då räknas bara nästa dagsslut).
          const at = autoAttendanceTime(await orgRows());
          if (attendanceNext !== null && at) await runAutoAttendance(ctxFor(SYSTEM_ACTOR), { floor: reportState.floor });
          attendanceNext = nextDayEnd(now, at ?? "18:00");
        } catch (e) {
          // Som rapportutkasten: ett fel stoppar inte appen – nästa försök när nästa dag tar slut. Bara feltypen loggas.
          console.error("automatisk närvaro: kunde inte registreras", e instanceof Error ? e.name : typeof e);
          attendanceNext = nextDayEnd(now, "18:00");
        }
      }
      // Samma ordning som jobbet report_schedule (src/server/jobs/reports.ts): rapportutkasten, nivåaktiviteternas tillfällen och
      // målgruppernas inbjudningar, de förifyllda månadsbedömningarna, månadens fakturakörning och sist ändringarna av
      // startdatum som inte blev klara. Varje steg för sig – ett fel i ett steg stoppar inte de andra och inte appen. Bara
      // feltypen loggas.
      if (reportsDue) {
        // Golvet gör att inget skapas på nyinläst testdata (testdatat har raderna redan).
        try {
          await ensureReports(ctxFor(SYSTEM_ACTOR), reportState);
        } catch (e) {
          // Nästa försök vid nästa vecko- eller månadsgräns.
          console.error("rapportutkast: kunde inte skapas", e instanceof Error ? e.name : typeof e);
        }
      }
      if (groupsDue) {
        try {
          await ensureGroupActivities(ctxFor(SYSTEM_ACTOR));
        } catch (e) {
          console.error("nivåaktiviteter: kunde inte skapas", e instanceof Error ? e.name : typeof e);
        }
        try {
          // Uppgifterna att ringa om en aktivitet vars tid har passerat (granskningen 2026-11-11) – som jobbet.
          await closeExpiredContactTasks(ctxFor(SYSTEM_ACTOR));
        } catch (e) {
          console.error("uppgifter som har passerat: kunde inte stängas", e instanceof Error ? e.name : typeof e);
        }
        try {
          // Delmålen vid start vars startdatum har kommit (Karims beslut 2026-12-02) – samma steg som jobbet, en gång per dag här
          // (dagen styr: en uppskjuten start eller en flytt till ett nytt startdatum). Testdatat har inga sådana ärenden.
          await ensureStartGoals(ctxFor(SYSTEM_ACTOR));
        } catch (e) {
          console.error("delmålen vid start: kunde inte göras klart", e instanceof Error ? e.name : typeof e);
        }
        groupsCheckedDay = now.slice(0, 10);
      }
      if (reportsDue) {
        // Förifyllda månadsbedömningar för månaden att bedöma nu (samma golv: testdatat har sina utkast).
        try {
          await ensureMonthlyAssessments(ctxFor(SYSTEM_ACTOR), { floor: reportState.floor });
        } catch (e) {
          console.error("månadsbedömningar: kunde inte skapas", e instanceof Error ? e.name : typeof e);
        }
        // Det automatiska godkännandet efter förifyllnaden (samma golv).
        await runAutoApprovals(now);
        // Månadens fakturakörning när månaden är slut (samma golv: testdatat har sina körningar).
        try {
          await ensureBillingRuns(ctxFor(SYSTEM_ACTOR), { floor: reportState.floor });
        } catch (e) {
          console.error("fakturakörning: kunde inte skapas", e instanceof Error ? e.name : typeof e);
        }
        // Ändringar av startdatum som inte blev klara (Karims beslut 2026-10-29) – samma steg som jobbet.
        try {
          await finishStartChanges(ctxFor(SYSTEM_ACTOR), { floor: reportState.floor });
        } catch (e) {
          console.error("ändra startdatum: kunde inte göras klart", e instanceof Error ? e.name : typeof e);
        }
        // Förslagen till bonusanspråk (beslut 2026-11-04) – samma steg som jobbet, med samma golv (testdatat har sina anspråk).
        try {
          await ensureBonusClaims(ctxFor(SYSTEM_ACTOR), { floor: reportState.floor });
        } catch (e) {
          console.error("bonusförslag: kunde inte skapas", e instanceof Error ? e.name : typeof e);
        }
        checkedAt = now;
      }
      // En ny dag utan vecko- eller månadsgräns: det automatiska godkännandet för sig (samma steg som jobbet var tionde minut).
      if (approveDue && !reportsDue) await runAutoApprovals(now);
    })();
    try {
      await ensuring;
    } finally {
      ensuring = null;
    }
  }

  /**
   * Kör en fråga eller ett kommando. Resultatet serialiseras så att det beter sig exakt som över HTTP. viewAs = kommunens vy
   * (Karims beslut 2026-12-02, src/api/view-as.ts): kommunanvändarens id – bara läsning, flyttar aldrig klockan.
   */
  async function run(kind: "query" | "command", key: string, input: unknown, actor: Actor, viewAs?: string | null): Promise<unknown> {
    // Klockan flyttas en minut före varje kommando som inte är tyst – samma ordning som den gamla prototypen,
    // så att tidsstämplarna blir identiska. Kastar kommandot ett fel eller avvisas det återställs klockan.
    // Automatisk utkastsparning (autosave: true) flyttar inte klockan: annars blir dagens kommande möten "passerade"
    // medan coachen skriver (varje paus på 2 s skulle annars vara en minut).
    const ticks = !viewAs && kind === "command" && !isSilentCommand(key) && !isAutosave(input);
    const before = opts.clock.now();
    if (ticks) opts.clock.tick();
    await ensureScheduledReports();
    let res: unknown;
    try {
      res = viewAs ? await executeViewAs(kind, key, input, ctxFor(actor), viewAs, execute) : await execute(kind, key, input, ctxFor(actor));
    } catch (e) {
      if (ticks) opts.clock.set(before);
      throw e;
    }
    // Ett avvisat kommando (fail) motsvarar att prototypens formulär stoppade åtgärden – klockan står kvar.
    if (ticks && res && typeof res === "object" && (res as { ok?: unknown }).ok === false) opts.clock.set(before);
    return res === undefined ? null : JSON.parse(JSON.stringify(res));
  }

  /**
   * Självregistrering (beslut 2026-10-07): en adress på avtalets kommundomän utan profil får ett konto som kommunens handläggare
   * – samma funktion som servern (src/features/session/self-register.ts). Klockan flyttas en minut som för ett kommando.
   * Revisionsloggen får profile.self_registered (bara id:n och domänen).
   */
  async function selfRegisterMemory(email: string): Promise<SelfRegisterResult> {
    await ensureScheduledReports();
    const before = opts.clock.now();
    opts.clock.tick();
    const res = await selfRegister(system, { email, now: opts.clock.now(), newId });
    if (!res.ok) {
      opts.clock.set(before);
      return res;
    }
    await ctxFor({ userId: res.profileId, role: "kommun_handlaggare", contractIds: res.contractIds, customerUnit: null }).audit(selfRegisteredAudit(res));
    return res;
  }

  // ctxFor: en hanterares Ctx för en aktör – för tester av delade hjälpare som inte är kommandon (t.ex. notifyParticipant).
  // fortnox: den simulerade porten – testerna läser vad den tagit emot (raderna per artikel och bilagan, Karims beslut 2026-12-03).
  return { store, run, clock: opts.clock, raw: () => store.raw(), ai, audio, attachments, fortnox, ensureScheduledReports, selfRegister: selfRegisterMemory, ctxFor };
}
