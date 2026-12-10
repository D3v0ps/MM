// Påhittade testdata (deterministiska) – exakt port av den gamla prototypens prototyp/src/01-seed.js.
// Samma slump (rng(20270201)) och samma ordning på slumpanropen, så att namn, personnummer, datum, id:n,
// ärendenummer och alla siffror blir identiska med prototypen. Inga riktiga personer eller personnummer.
//
// Stegen körs i prototypens ordning:
//   gen-cases.ts     användare, avrop, ärenden, scriptade ärenden, livscykel, team, personer, statushistorik
//   gen-coaching.ts  aktiviteter, närvaro, avstämningar, AI-utkast, kartläggning, samtycken, praktik, händelser
//   gen-reports.ts   månadsbedömningar, månadsplaner och rapporter
//   gen-other.ts     avtalsavvikelser, puls, inkorgen, meddelanden, fakturering, logg, utskick, notiser, uppgifter
//   map.ts           prototypens struktur -> tabellerna i schema.ts (+ demo_tags)
//   gen-voice.ts     röstinspelningen (finns inte i prototypen): länkar, röstmeddelanden och ljudfilernas spår
//   gen-notes.ts     fria anteckningar i deltagarkortet (finns inte i prototypen, rapporter steg 2)
//   gen-saved-reports.ts  sparade rapporter i rapportbyggaren (finns inte i prototypen, rapporter steg 4)
//   gen-groupings.ts nivåer och taggar (finns inte i prototypen, coachmötet 2026-10-09; fria grupper bara som historik, 2026-10-22)
//   decisions-2026-10-07.ts  besluten 2026-10-07: kommunens chef bort, skyddade personuppgifter bort ur testdatat, omfattning i månader,
//                    en faktura per avtal och månad
//   decisions-2026-10-09-handledare.ts  rollen handledare bort: de tre handledarna får rollen coach (Karims beslut 2026-10-09)
//   decisions-2026-10-22.ts  Karims beslut 2026-10-22: ett byte av yrkesområde (med motivering) och januaris månadsbedömningar
//                    ifyllda automatiskt
//   gen-group-activities.ts  återkommande nivåaktiviteter och månadens yrkesområdesträffar (Karims beslut 2026-10-22)
//   decisions-2026-10-29.ts  Karims beslut 2026-10-29: filer på deltagarkortet (CV, personligt brev, intyg – bara Miljonbemanning)
//                    och en ändring av startdatum (med motivering)
//   decisions-2026-11-04.ts  incitamentsmodellen (beslut 2026-11-04): bonusstegens priser och bonusanspråk i olika lägen
//   decisions-2026-11-09.ts  Karims beslut 2026-11-09: ett bekräftat ärende vars första möte har varit (deltagaren kom inte –
//                    flödet att prova) och avtalets intagsansvarige (tar emot nya beställningar)
//   decisions-2026-11-11.ts  granskningen 2026-11-11: inget mejl om veckorapporten (avtalet lämnar den inte med e-post)
//   decisions-2026-11-11-delmal.ts  Karims beslut 2026-11-11: delmålen – startlistan, delmål på återkommande aktiviteter och lägen i två ärenden
//   decisions-2026-11-25.ts  Karims beslut 2026-11-25: avvikelse vid ogiltig frånvaro över 20 % (BOT-26-0030, november 2026)
//   decisions-2026-11-25-puls.ts  Karims beslut 2026-11-25: Puls & kvalitetsmätningens decemberutskick som om det hade skickats
//   decisions-2026-11-25-statistik.ts  Karims beslut 2026-11-25: kommundel i ärendena (statistiken i rapporterna)
//   decisions-2026-12-01.ts  Karims beslut 2026-12-01: delmålet för teknisk kompetensutveckling räknas mot den nya punkten i steg 2
//   decisions-2026-12-02.ts  Karims beslut 2026-12-02: testpersonen Kommunens enhetschef (Sanna Holm, påhittad)
//   decisions-2026-12-03-godkannande.ts  Karims beslut 2026-12-03: en månadsbedömning (BOT-26-0145, december 2026) godkänd automatiskt den 3:e
//                    arbetsdagen
//   decisions-2026-12-09-delmal.ts  Karims beslut 2026-12-09: delmålen delas upp – 44 nya delmål (pg-c-bot-29 … 72), också AI-användning
import type { MemoryData } from "../memory";
import type { Tables } from "../schema";
import { NOW } from "./constants";
import { createGen } from "./context";
import { genCases, genUsers } from "./gen-cases";
import { genActivities, genIntakeConsentsPlacements } from "./gen-coaching";
import { genContractDeviations, genInbox, genPulse, genRest } from "./gen-other";
import { genMonthly, genOtherReports } from "./gen-reports";
import { applyDecisions20261007 } from "./decisions-2026-10-07";
import { addGroupActivities } from "./gen-group-activities";
import { addGroupings } from "./gen-groupings";
import { applyNoSupervisorRole } from "./decisions-2026-10-09-handledare";
import { applyDecisions20261022 } from "./decisions-2026-10-22";
import { applyDecisions20261029 } from "./decisions-2026-10-29";
import { applyDecisions20261104 } from "./decisions-2026-11-04";
import { applyDecisions20261109, applyIntakeCoach } from "./decisions-2026-11-09";
import { applyDecisions20261111 } from "./decisions-2026-11-11";
import { applyDecisions20261111Delmal } from "./decisions-2026-11-11-delmal";
import { applyDecisions20261125 } from "./decisions-2026-11-25";
import { applyDecisions20261125Puls } from "./decisions-2026-11-25-puls";
import { applyDecisions20261125Statistik } from "./decisions-2026-11-25-statistik";
import { applyDecisions20261201 } from "./decisions-2026-12-01";
import { applyDecisions20261202 } from "./decisions-2026-12-02";
import { applyDecisions20261203 } from "./decisions-2026-12-03";
import { applyDecisions20261203Godkannande } from "./decisions-2026-12-03-godkannande";
import { applyDecisions20261209Delmal } from "./decisions-2026-12-09-delmal";
import { addCaseNotes } from "./gen-notes";
import { addSavedReports } from "./gen-saved-reports";
import { addVoiceData } from "./gen-voice";
import { toTables } from "./map";

/** Demoklockans starttid: måndag 1 februari 2027 kl. 09.12, fem månader in i piloten. */
export const DEMO_START = NOW;

/** Prototypens tillstånd (före mappningen till tabeller) – för jämförelse med den gamla prototypen i tester. */
export function createProtoState() {
  const g = createGen();
  genUsers(g);
  genCases(g);
  genActivities(g);
  genIntakeConsentsPlacements(g);
  genMonthly(g);
  genOtherReports(g);
  genContractDeviations(g);
  genPulse(g);
  const inbox = genInbox(g);
  genRest(g, inbox);
  // Städa bort hjälpfält (prototypen tar bort forcedEnd och interrupted)
  for (const c of g.cases) { delete c.forcedEnd; delete c.interrupted; }
  return g.S;
}

/** Hela testdatat, en rad per objekt i varje tabell. Körs vid varje start av prototypen och utvecklingsläget. */
export function createSeed(): MemoryData<Tables> {
  const S = createProtoState();
  const checkInTags: Record<string, string[]> = {};
  for (const ci of S.checkIns) for (const t of ci.tags ?? []) (checkInTags[t] ??= []).push(ci.id);
  const pulseDemoIds = S.pulseInvites.filter((i) => i.demo).map((i) => i.id);
  const db = toTables(S, { checkInTags, pulseDemoIds });
  addVoiceData(db);
  addCaseNotes(db);
  addSavedReports(db);
  addGroupings(db);
  applyDecisions20261007(db, { invoiceStatus: S.invoiceStatus });
  applyNoSupervisorRole(db);
  // Bytet av yrkesområde före gruppaktiviteterna: yrkesområdesträffarna bjuder in efter ärendets nuvarande yrkesområde.
  applyDecisions20261022(db);
  addGroupActivities(db);
  // Efter januaris automatiska månadsbedömningar: motiveringen till ändringen av startdatum är en anteckning i januari, men aldrig
  // underlag.
  applyDecisions20261029(db);
  // Incitamentsmodellen (beslut 2026-11-04): bonusstegens prisrader och ett urval bonusanspråk i olika lägen.
  applyDecisions20261104(db);
  // Deltagaren kom inte till första mötet (Karims beslut 2026-11-09): BOT-27-0043:s första möte har varit och insatsen har inte startat.
  applyDecisions20261109(db);
  // Intagsansvarig (Karims beslut 2026-11-09): prototypens coach tar emot avtalets nya beställningar.
  applyIntakeCoach(db);
  // Granskningen 2026-11-11: veckorapportens mejl bort – avtalet lämnar veckorapporten utan e-post.
  applyDecisions20261111(db);
  // Delmålen (Karims beslut 2026-11-11): efter gruppaktiviteterna (seriens tillfällen får delmålen) och bonusanspråken.
  applyDecisions20261111Delmal(db);
  // Avvikelse vid ogiltig frånvaro över 20 % (Karims beslut 2026-11-25): BOT-26-0030 i november 2026, åtgärdad.
  applyDecisions20261125(db);
  // Puls & kvalitetsmätningen (Karims beslut 2026-11-25): decemberutskicket som om det hade skickats.
  applyDecisions20261125Puls(db);
  // Statistiken (Karims beslut 2026-11-25): kommundelen i ärendena.
  applyDecisions20261125Statistik(db);
  // Teknisk kompetens i steg 2 (Karims beslut 2026-12-01): efter startlistan – delmålet pg-c-bot-27 räknas mot den nya punkten.
  applyDecisions20261201(db);
  // Kommunens enhetschef (Karims beslut 2026-12-02): en påhittad testperson med rollen, utan egna beställningar.
  applyDecisions20261202(db);
  // Incitamentsmodellen i faktureringen (Karims beslut 2026-12-03) och Branschkännedom (2026-12-02): förslaget till steg 1 i
  // BOT-26-0002 har aktiviteten för branschintroduktionen.
  applyDecisions20261203(db);
  // Månadsbedömningen godkänns automatiskt (Karims beslut 2026-12-03): decembers bedömning för BOT-26-0145 som jobbet godkänner den.
  applyDecisions20261203Godkannande(db);
  // Delmålen delas upp (Karims beslut 2026-12-09): efter startlistan och delmålet för teknisk kompetensutveckling – 44 nya delmål sist
  // i sina områden, utan lägen och utan tillfällen som tränar dem.
  applyDecisions20261209Delmal(db);
  return db;
}

export { NOW as SEED_NOW, TODAY as SEED_TODAY } from "./constants";
export { decodeTestPnr, encodeTestPnr, normalizePnr, testPnrHash, TEST_PNR_CRYPTO } from "./pnr";
export { ORG_BOTKYRKA, ORG_MB } from "./map";
export { TEST_VOICE_CONSENT_VERSION } from "./gen-voice";
