// Deltagarkortets tidslinje (rapporter steg 2, SPEC §7.18): allt som hänt i ärendet per månad, med det senaste först.
// Ren funktion utan I/O och utan Date.now() – hanteraren (arenden.kortTidslinje) läser datat via ctx.repo och skickar in
// klockan. Bara för hanterare och tester – importeras aldrig av skärmar.
//
// Grundregel: tidslinjen upprepar ingen fritext i grundvyn. Varje post har datum, typ, rubrik och status och leder till
// rätt flik. Undantaget är fria anteckningar (case_notes), där texten är innehållet. Meddelandets text och avstämningens
// anteckning och hinder kan fällas ut på begäran av den som får läsa dem på fliken (posten märks text: "message" |
// "check_in"; texten hämtas av arenden.kortTidslinjeText först vid utfällning – beslut 2026-10-02, Karim). Visas aldrig:
// råtranskript, AI-utkast, pulsmätningar, revisionsloggen, röstmeddelanden, aktiviteternas anteckningar, händelsernas
// anteckningar, avvikelsetexter och orsaker i statushistoriken.
//
// Behörighet: hanteraren läser bara de tabeller rollen ska se (teamet: inga avstämningar, bedömningar, avvikelser,
// rapporter, samtycken eller meddelanden). Funktionen kontrollerar dessutom själv åtkomsten per kategori.
import type { Role } from "@/api/roles";
import { isAutoApproved } from "@/core/auto-approve";
import { progressionFlags, phaseLabel, type OperationalConfig } from "@/core/config";
import { NO_SHOW_KIND_LABEL, noShowTitle, registeredBeforeMeeting } from "@/core/first-meeting";
import { attendanceStats } from "@/core/attendance";
import {
  CASE_NOTE_AUDIENCE_LABEL, CASE_NOTE_PROTECTED_AUDIENCE, CASE_STATUS_LABEL, caseNoteKindLabel, endReasonLabel, eventLabel, personName,
} from "@/core/labels";
import { addDays, addMonths, dayOf, diffDays, fmtDate, fmtDateFull, fmtDateShort, fmtDateTime, isoWeek, monday, monthEnd, monthKey, MONTHS, type LocalDate, type LocalDateTime, type MonthKey } from "@/core/time";
import type { ActivityKind, Case, CaseNote, Db, OutcomeEventKind, Report, TrafficLight } from "@/data/schema";
import type { CaseNoteRow, CaseNotes, CaseTimeline, CaseTimelineMonth, TimelineCat, TimelineEntry, TimelineNote } from "./api";

/** Tabellerna tidslinjen byggs av (bara ärendets rader). Tabeller rollen inte får läsa skickas tomma. */
export type TimelineDb = Pick<
  Db,
  | "cases" | "persons" | "activities" | "attendance" | "check_ins" | "intake_assessments" | "monthly_assessments" | "outcome_events" | "placements" | "employers"
  | "case_status_history" | "deviations" | "consents" | "reports" | "messages" | "case_notes" | "profiles" | "organizations" | "case_area_changes"
> &
  // Ändringarna av startdatum (0038): bara för att visa motiveringen som låst – saknas tabellen är ingen anteckning låst av den.
  // Deltagaren kom inte till första mötet (0040): saknas tabellen visas inga sådana poster.
  Partial<Pick<Db, "case_start_changes" | "first_meeting_no_shows">>;
export type TimelineViewer = { access: "full" | "team"; role: Role; userId: string };
/**
 * Aktiviteten som en anteckning skrevs i (aktivitetsvyns anteckningsrader, Karims beslut 2026-11-11): namn och tid, per
 * anteckningens id. case_notes har ingen kolumn för det – hanteraren läser länken ur revisionsloggen (case_note.created med
 * groupActivityId) och aktiviteten med användarens behörighet. Saknas = ingen kontext.
 */
export type NoteContexts = ReadonlyMap<string, { name: string; startsAt: LocalDateTime }>;
export type TimelineOpts = {
  caseId: string;
  viewer: TimelineViewer;
  cfg: OperationalConfig;
  now: LocalDateTime;
  noteContexts?: NoteContexts;
  visa?: TimelineCat;
  /** Visa de tre månaderna före den här (sidindelning). */
  fore?: MonthKey;
};

/** Månader per svar. */
export const TIMELINE_PAGE_MONTHS = 3;
/** Händelser som räknas som arbetsgivarkontakter – teamet ser bara dem (samma som fliken Progression och resultat för teamet). */
export const TEAM_EVENT_KINDS: readonly OutcomeEventKind[] = ["intervju_arbetsgivarkontakt", "arbetserbjudande", "praktik_startad", "arbete_paborjat"];
/** Arbetar i ärendet och får skriva anteckningar (policyns CASE_WORKERS). Chef och systemadministratör läser bara. */
const WRITERS: readonly Role[] = ["samordnare", "avtalsansvarig", "coach", "handledare"];
/** Döljer andras anteckningar (beslut 2026-10-01). */
const NOTE_REMOVERS: readonly Role[] = ["samordnare", "avtalsansvarig"];

const LIGHT_TEXT: Record<TrafficLight, string> = { green: "Grön", yellow: "Gul", red: "Röd" };
const KIND_ORDER: readonly ActivityKind[] = ["möte", "yrkesmoment", "praktikdag", "arbetsgivarbesök", "annat"];
const KIND_TEXT: Record<ActivityKind, [string, string]> = {
  möte: ["möte", "möten"], yrkesmoment: ["yrkesmoment", "yrkesmoment"], praktikdag: ["praktikdag", "praktikdagar"],
  arbetsgivarbesök: ["arbetsgivarbesök", "arbetsgivarbesök"], annat: ["annan aktivitet", "andra aktiviteter"],
};
const joinSv = (xs: readonly string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} och ${xs[xs.length - 1]}`);
const count = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;
/** "28 jan" i år, annars "28 jan 2026". */
const shortDate = (s: string, today: LocalDate) => (s.slice(0, 4) === today.slice(0, 4) ? fmtDateShort(s) : fmtDate(s));
const monthWord = (mk: MonthKey) => MONTHS[Number(mk.slice(5, 7)) - 1];

/**
 * Månadsrubrikens rapportstatus (bara vid full åtkomst). Rapporten = månadens senaste version som inte är ersatt.
 * Inte REPORT_STATUS_LABEL rakt av: "Kvitterad" visas som levererad, och väntande räknas som utkast.
 */
export function monthReportStatusLabel(r: Pick<Report, "status" | "deliveredAt"> | null): string {
  if (!r) return "Månadsrapport: Inte skapad än";
  switch (r.status) {
    case "draft":
    case "waiting":
      return "Månadsrapport: Utkast";
    case "reviewed":
      return "Månadsrapport: Granskad av coach";
    case "approved":
      return "Månadsrapport: Godkänd";
    case "delivered":
    case "opened":
      return `Månadsrapport: Levererad ${fmtDateFull(r.deliveredAt)}`;
  }
}

/** Månadens rapport: senaste version som inte är ersatt. */
export function monthReportOf(reports: readonly Report[], caseId: string, month: MonthKey): Report | null {
  return monthReportState(reports, caseId, month).latest;
}

/**
 * Månadsrapportens läge – ett ställe för tidslinjens månadsrubrik och fliken Månadsunderlag. latest = senaste versionen som
 * inte är ersatt; delivered = den levererade versionen som gäller; correction = en rättelse av den som inte är levererad än.
 * Under en rättelse är version 1 fortfarande levererad (inte ersatt) och version 2 ett utkast – månaden räknas som levererad.
 */
export type MonthReportState = { latest: Report | null; delivered: Report | null; correction: Report | null };
export function monthReportState(reports: readonly Report[], caseId: string, month: MonthKey): MonthReportState {
  const xs = reports
    .filter((r) => r.kind === "monthly" && r.caseId === caseId && r.month === month && !r.superseded)
    .sort((a, b) => (b.version || 1) - (a.version || 1));
  const delivered = xs.find((r) => !!r.deliveredAt) ?? null;
  const correction = delivered?.correctionPending ? (xs.find((r) => r.id === delivered.correctionPending && !r.deliveredAt) ?? null) : null;
  return { latest: xs[0] ?? null, delivered, correction };
}

/** Månadsrubrikens text: den levererade versionen när en rättelse pågår, annars senaste versionen (monthReportStatusLabel). */
export function monthReportStateLabel(s: MonthReportState): string {
  if (!s.delivered) return monthReportStatusLabel(s.latest);
  const base = monthReportStatusLabel(s.delivered);
  return s.correction ? `${base} · rättelse (version ${s.correction.version || 2}) är ett utkast` : base;
}

/** Var ärendet inskrivet någon dag i månaden? */
export const enrolledIn = (c: Pick<Case, "startDate" | "endDate">, month: MonthKey): boolean =>
  !!c.startDate && c.startDate <= monthEnd(month) && (!c.endDate || c.endDate >= `${month}-01`);

type Draft = TimelineEntry & { sort: string };

/** Tabellerna för anteckningarna (tidslinjen och fliken Anteckningar). */
type NoteDb = Pick<TimelineDb, "cases" | "persons" | "case_notes" | "profiles" | "case_area_changes" | "case_start_changes">;
type NoteView = { row: CaseNote; title: string; sub: string; context: string | null; note: TimelineNote };

/** "Från aktiviteten Lagerkunskap 3 feb kl. 13.30" */
export const noteContextText = (x: { name: string; startsAt: LocalDateTime }): string => `Från aktiviteten ${x.name} ${fmtDateTime(x.startsAt)}`;

/**
 * Ärendets anteckningar som läsaren ser, i tabellens ordning. Teamet bara audience team (RLS). Borttagna visas bara för
 * författaren, när någon annan tog bort dem ("Borttagen av …"). Motiveringen till ett byte av yrkesområde (0036) och till ett
 * ändrat startdatum (0038) är låst: den ändras och tas aldrig bort, och rubriken säger vilken motivering det är.
 */
function noteViews(db: NoteDb, c: Case, viewer: TimelineViewer, today: LocalDate, contexts?: NoteContexts): NoteView[] {
  const full = viewer.access === "full";
  const name = (id: string | null | undefined) => personName(db.profiles, id);
  const protectedCase = !!db.persons.find((p) => p.id === c.personId)?.protectedIdentity;
  const canWrite = WRITERS.includes(viewer.role);
  const areaNotes = new Set(db.case_area_changes.filter((x) => x.caseId === c.id).map((x) => x.noteId));
  const startNotes = new Set((db.case_start_changes ?? []).filter((x) => x.caseId === c.id).map((x) => x.noteId));
  const out: NoteView[] = [];
  for (const n of db.case_notes.filter((x) => x.caseId === c.id && (x.audience === "team" || full))) {
    const mine = n.authorId === viewer.userId;
    const locked = areaNotes.has(n.id) || startNotes.has(n.id);
    if (n.removedAt && !(mine && n.removedBy && n.removedBy !== n.authorId)) continue;
    const who = protectedCase ? CASE_NOTE_PROTECTED_AUDIENCE : CASE_NOTE_AUDIENCE_LABEL[n.audience];
    const removed = n.removedAt ? { byName: name(n.removedBy), at: n.removedAt } : null;
    const canEdit = !removed && !locked && mine && canWrite && (n.audience === "team" || full);
    const canRemove = !removed && !locked && (canEdit || (NOTE_REMOVERS.includes(viewer.role) && full));
    const base = removed
      ? `Borttagen av ${removed.byName} ${shortDate(removed.at, today)}`
      : `Skriven av ${name(n.authorId)} · ${who}${n.updatedAt ? ` · Ändrad ${shortDate(n.updatedAt, today)}` : ""}`;
    const cx = contexts?.get(n.id);
    const context = cx ? noteContextText(cx) : null;
    out.push({
      row: n,
      title: areaNotes.has(n.id) ? "Byte av yrkesområde" : startNotes.has(n.id) ? "Ändrat startdatum" : caseNoteKindLabel(n.kind),
      sub: locked && !removed ? `${base} · Motiveringen kan inte ändras` : base,
      context,
      note: { id: n.id, kind: n.kind, audience: n.audience, occurredOn: n.occurredOn, body: n.body, canEdit, canRemove, authorName: name(n.authorId), removed, context },
    });
  }
  return out;
}

/** "Från mötesrapport 3 feb" (i år), annars med året. */
const fromCheckIn = (heldAt: LocalDateTime, today: LocalDate) => `Från mötesrapport ${shortDate(heldAt, today)}`;

/**
 * Fliken Anteckningar och kortet Senaste anteckningar (Karims beslut 2026-11-11): ärendets fria anteckningar och den korta
 * anteckningen i godkända mötesrapporter (bara läsning – aldrig utkast eller AI-utkast), det senaste först. Mötesrapporterna
 * bara vid full åtkomst (hanteraren skickar inga avstämningar för teamet). limit = de senaste n.
 */
export function buildNotes(db: NoteDb & Pick<TimelineDb, "check_ins">, o: { caseId: string; viewer: TimelineViewer; now: LocalDateTime; noteContexts?: NoteContexts; limit?: number }): CaseNotes {
  const c = db.cases.find((x) => x.id === o.caseId);
  if (!c) return { canWrite: false, rows: [], total: 0 };
  const today = dayOf(o.now);
  const name = (id: string | null | undefined) => personName(db.profiles, id);
  const rows: (CaseNoteRow & { sort: string })[] = noteViews(db, c, o.viewer, today, o.noteContexts).map((v) => ({
    id: `note:${v.row.id}`, at: v.row.occurredOn, sort: `${v.row.occurredOn}T${v.row.createdAt.slice(11, 16)}`, title: v.title, sub: v.sub, body: v.row.body,
    context: v.context, note: v.note,
  }));
  if (o.viewer.access === "full") {
    for (const ci of db.check_ins.filter((x) => x.caseId === c.id && x.status === "approved" && x.heldAt <= o.now && x.note.trim())) {
      rows.push({
        id: `ci:${ci.id}`, at: ci.heldAt, sort: ci.heldAt, title: fromCheckIn(ci.heldAt, today), sub: `Skriven av ${name(ci.approvedBy)}`,
        body: ci.note.trim(), context: null, note: null,
      });
    }
  }
  rows.sort((a, b) => (a.sort === b.sort ? (a.id < b.id ? 1 : -1) : a.sort < b.sort ? 1 : -1));
  const shown = o.limit ? rows.slice(0, o.limit) : rows;
  return { canWrite: WRITERS.includes(o.viewer.role), rows: shown.map(({ sort, ...r }) => (void sort, r)), total: rows.length };
}

export function buildTimeline(db: TimelineDb, o: TimelineOpts): CaseTimeline {
  const c = db.cases.find((x) => x.id === o.caseId);
  const empty: CaseTimeline = { months: [], more: false, canWrite: false, empty: true };
  if (!c) return empty;
  const { viewer, cfg, now } = o;
  const full = viewer.access === "full";
  const today = dayOf(now);
  const name = (id: string | null | undefined) => personName(db.profiles, id);
  const canWrite = WRITERS.includes(viewer.role);
  const out: Draft[] = [];
  const push = (e: Omit<Draft, "sort"> & { sort?: string }) => out.push({ ...e, sort: e.sort ?? e.at });
  const endLimit = c.endDate && c.endDate < today ? c.endDate : today;

  // ---- Insatser och aktiviteter: en post per ISO-vecka (teamet också)
  const started = db.activities.filter((a) => a.caseId === c.id && a.startsAt < now);
  const byWeek = new Map<string, typeof started>();
  for (const a of started) {
    const k = isoWeek(a.startsAt).key;
    byWeek.set(k, [...(byWeek.get(k) ?? []), a]);
  }
  /** Veckopostens datum: söndagen, insatsens slutdatum om det är tidigare, eller i dag om veckan pågår. */
  const weekDate = (mon: LocalDate): LocalDate => {
    const sun = addDays(mon, 6);
    return [sun, c.endDate ?? sun, today].sort()[0];
  };
  for (const [key, acts] of byWeek) {
    const mon = monday(acts[0].startsAt);
    const w = isoWeek(mon).week;
    const parts = KIND_ORDER.map((k) => [k, acts.filter((a) => a.kind === k).length] as const).filter(([, n]) => n > 0).map(([k, n]) => count(n, KIND_TEXT[k]));
    const at = weekDate(mon);
    push({ id: `act:${key}`, at, sort: `${at}T23:58`, weekLabel: `Vecka ${w}`, cat: "insatser", icon: "calendar", title: `Vecka ${w}: ${joinSv(parts)}`, tab: "narvaro" });
  }

  // ---- Närvaro: en post per ISO-vecka under insatsen (teamet också). Siffrorna = attendanceStats för veckan.
  if (c.startDate) {
    const rule = cfg.attendance.repeatedAbsenceRule;
    // Upprepad ogiltig frånvaro enligt avtalets regel (t.ex. 2 tillfällen inom 14 dagar): veckan där regeln slår till.
    const inv = started
      .filter((a) => db.attendance.some((x) => x.activityId === a.id && x.status === "absent_invalid"))
      .map((a) => dayOf(a.startsAt))
      .sort();
    const repeatedWeeks = new Set<string>();
    for (let j = rule.absentInvalid - 1; j < inv.length; j++) {
      if (diffDays(inv[j - rule.absentInvalid + 1], inv[j]) <= rule.withinDays) repeatedWeeks.add(isoWeek(inv[j]).key);
    }
    for (let mon = monday(c.startDate); mon <= endLimit; mon = addDays(mon, 7)) {
      const wk = isoWeek(mon);
      const at = weekDate(mon);
      const base = { id: `att:${wk.key}`, at, sort: `${at}T23:59`, weekLabel: `Vecka ${wk.week}`, cat: "narvaro" as const, tab: "narvaro" as const };
      if (c.pausedWeeks.includes(wk.key)) {
        push({ ...base, icon: "pause", title: `Vecka ${wk.week}: uppehåll` });
        continue;
      }
      const s = attendanceStats(db, c.id, mon, addDays(mon, 6), { now });
      if (!s.planned) continue;
      const repeated = repeatedWeeks.has(wk.key);
      const sub = [
        repeated ? "Upprepad ogiltig frånvaro" : "",
        s.late ? count(s.late, ["sen ankomst", "sena ankomster"]) : "",
        s.absentValid ? `${s.absentValid} giltig frånvaro` : "",
        s.absentInvalid ? `${s.absentInvalid} ogiltig frånvaro` : "",
        s.unregistered ? (s.unregistered === 1 ? "1 tillfälle är inte registrerat" : `${s.unregistered} tillfällen är inte registrerade`) : "",
      ].filter(Boolean);
      push({
        ...base, icon: repeated ? "alert" : "activity", state: repeated ? "varning" : undefined,
        title: `Vecka ${wk.week}: närvarande ${s.present + s.late} av ${count(s.planned, ["tillfälle", "tillfällen"])}`,
        sub: sub.length ? sub.join(" · ") : undefined,
      });
    }
  }

  // ---- Praktik (teamet också)
  for (const pl of db.placements.filter((x) => x.caseId === c.id)) {
    const emp = db.employers.find((e) => e.id === pl.employerId)?.name ?? "arbetsgivaren";
    push({ id: `pl-start:${pl.id}`, at: pl.startsOn, cat: "insatser", icon: "briefcase", title: `Praktik startar hos ${emp}`, tab: "praktik" });
    if (pl.endsOn && pl.endsOn <= today) push({ id: `pl-end:${pl.id}`, at: pl.endsOn, cat: "insatser", icon: "briefcase", title: `Praktik avslutas hos ${emp}`, tab: "praktik" });
  }

  // ---- Resultat: händelser (teamet bara arbetsgivarkontakter)
  for (const e of db.outcome_events.filter((x) => x.caseId === c.id && (full || TEAM_EVENT_KINDS.includes(x.kind)))) {
    const verified = !!e.verificationKind;
    push({
      id: `ev:${e.id}`, at: e.occurredOn, cat: "resultat", icon: "award", title: eventLabel(e.kind), sub: verified ? "Verifierad" : "Inte verifierad",
      state: verified ? undefined : "ej_verifierad", tab: "handelser",
    });
  }

  // ---- Statushistoriken (teamet bara statusbyten – aldrig orsaken)
  for (const h of db.case_status_history.filter((x) => x.caseId === c.id)) {
    const coachChange = !!h.fromCoach && !!h.toCoach && h.fromCoach !== h.toCoach;
    if (coachChange && h.fromStatus === h.toStatus) {
      if (full) push({ id: `csh:${h.id}`, at: h.changedAt, cat: "ovrigt", icon: "users", title: `Ny huvudcoach: ${name(h.toCoach)}` });
      continue;
    }
    if (h.fromStatus === h.toStatus) continue;
    push({ id: `csh:${h.id}`, at: h.changedAt, cat: "ovrigt", icon: "flag", title: `Status: ${CASE_STATUS_LABEL[h.toStatus] ?? h.toStatus}` });
  }

  // ---- Deltagaren kom inte till första mötet (Karims beslut 2026-11-09 – internt, kommunen läser aldrig raderna): mötet och
  //      slaget, aldrig orsaken (ingen fritext i grundvyn). Posten står kvar när ett nytt första möte bokas. En giltig frånvaro som
  //      registrerades före mötets tid (Karims beslut 2026-11-27) står när den registrerades: "Kan inte komma till första mötet …".
  for (const x of (db.first_meeting_no_shows ?? []).filter((r) => r.caseId === c.id)) {
    const at = registeredBeforeMeeting(x) ? x.registeredAt : x.meetingAt;
    push({ id: `fmns:${x.id}`, at, cat: "insatser", icon: "x-circle", title: noShowTitle(x.meetingAt, x.registeredAt), sub: NO_SHOW_KIND_LABEL[x.kind] });
  }

  // ---- Anteckningar: alla med åtkomst – teamet bara audience team (RLS). Borttagna visas bara för författaren, när
  //      någon annan tog bort dem ("Borttagen av …"). Samma regler som fliken Anteckningar (noteViews).
  for (const v of noteViews(db, c, viewer, today, o.noteContexts)) {
    const n = v.row;
    push({
      id: `note:${n.id}`, at: n.occurredOn, sort: `${n.occurredOn}T${n.createdAt.slice(11, 16)}`, cat: "anteckningar", icon: "edit",
      title: v.title, sub: v.context && !v.note.removed ? `${v.context} · ${v.sub}` : v.sub, note: v.note,
    });
  }

  if (full) {
    // ---- Veckoavstämningar: godkända och utkast – texten, hindren och närvarokommentaren fälls ut på begäran (text:
    // "check_in" när fliken har något att visa: godkänd med anteckning, hinder eller kommentar; utkast bara hindren).
    // AI-utkasten visas aldrig.
    for (const ci of db.check_ins.filter((x) => x.caseId === c.id && x.heldAt <= now)) {
      const w = isoWeek(ci.heldAt).week;
      if (ci.status === "approved") {
        const text = ci.note.trim() || ci.obstacles.length || (ci.attendanceComment ?? "").trim() ? { text: "check_in" as const } : {};
        push({ id: `ci:${ci.id}`, at: ci.heldAt, cat: "insatser", icon: "check-square", title: `Mötesrapport vecka ${w} godkänd`, sub: ci.phase ? phaseLabel(cfg, ci.phase) : undefined, tab: "avstamningar", ...text });
      } else {
        const text = ci.obstacles.length ? { text: "check_in" as const } : {};
        push({ id: `ci:${ci.id}`, at: ci.heldAt, cat: "insatser", icon: "edit", title: `Möte vecka ${w} · Utkast – granskas av coachen`, state: "utkast", tab: "avstamningar", ...text });
      }
    }
    // ---- Progression: kartläggning och godkända månadsbedömningar
    for (const ia of db.intake_assessments.filter((x) => x.caseId === c.id && x.status === "approved" && x.approvedAt)) {
      push({ id: `ia:${ia.id}`, at: ia.approvedAt as string, cat: "progression", icon: "clipboard", title: "Kartläggning godkänd", tab: "kartlaggning" });
    }
    for (const ma of db.monthly_assessments.filter((x) => x.caseId === c.id && x.status === "approved" && x.decidedAt)) {
      const f = progressionFlags(cfg, ma.areas);
      const prog = f.clearCount ? `Tydlig progression i ${count(f.clearCount, ["område", "områden"])}` : "Ingen tydlig progression";
      push({
        id: `ma:${ma.id}`, at: ma.decidedAt as string, cat: "progression", icon: "chart", title: `Månadsbedömning ${monthWord(ma.month)} godkänd${isAutoApproved(ma) ? " automatiskt" : ""}`,
        sub: `Samlad status: ${ma.overallStatus ? LIGHT_TEXT[ma.overallStatus] : "Ej bedömd"} · ${prog}`, light: ma.overallStatus, tab: "manad", month: ma.month,
      });
    }
    // ---- Resultat: avslutet
    if (c.status === "closed" && c.endDate) {
      const result = c.resultClass === "result" ? (c.resultVerifiedAt ? " · Verifierad" : " · Väntar på verifiering") : "";
      push({
        id: `close:${c.id}`, at: c.endDate, sort: `${c.endDate}T23:57`, cat: "resultat", icon: "check-circle", title: "Insatsen avslutades",
        sub: `Avslutsorsak: ${endReasonLabel(c.endReason)}${result}`, state: c.resultClass === "result" && !c.resultVerifiedAt ? "ej_verifierad" : undefined, tab: "oversikt",
      });
    }
    // ---- Övrigt: avvikelser (aldrig texten), samtycken, levererade rapporter, meddelanden (texten fälls ut på begäran)
    for (const d of db.deviations.filter((x) => x.caseId === c.id)) {
      push({ id: `dev:${d.id}`, at: d.createdAt, cat: "ovrigt", icon: "flag", title: "Avvikelse registrerad", tab: "avvikelser" });
      if (d.closedAt) push({ id: `dev-end:${d.id}`, at: d.closedAt, cat: "ovrigt", icon: "check-circle", title: "Avvikelse avslutad", tab: "avvikelser" });
    }
    for (const x of db.consents.filter((k) => k.caseId === c.id)) {
      if (x.givenAt) push({ id: `cons:${x.id}`, at: x.givenAt, cat: "ovrigt", icon: "mic", title: "Samtycke till inspelning och AI registrerat" });
      if (x.revokedAt) push({ id: `cons-rev:${x.id}`, at: x.revokedAt, cat: "ovrigt", icon: "x-circle", title: "Samtycket återkallades" });
      if (x.declinedAt) push({ id: `cons-no:${x.id}`, at: x.declinedAt, cat: "ovrigt", icon: "minus-circle", title: "Deltagaren sa nej till inspelning" });
    }
    if (viewer.role !== "handledare") {
      for (const r of db.reports.filter((x) => x.caseId === c.id && x.deliveredAt && !x.superseded)) {
        const v = (r.version || 1) > 1 ? ` · version ${r.version}` : "";
        const title =
          r.kind === "monthly" && r.month ? `Månadsrapport ${monthWord(r.month)} levererad${v}`
          : r.kind === "final" ? `Slutrapport levererad${v}`
          : r.kind === "order_confirmation" ? `Orderbekräftelse levererad${v}`
          : null;
        if (title) push({ id: `rep:${r.id}`, at: r.deliveredAt as string, cat: "ovrigt", icon: "file", title, tab: "rapporter" });
      }
    }
    const customerOrgs = new Set(db.organizations.filter((x) => x.kind === "customer").map((x) => x.id));
    const fromCustomer = new Set(db.profiles.filter((p) => customerOrgs.has(p.organizationId)).map((p) => p.id));
    for (const m of db.messages.filter((x) => x.caseId === c.id)) {
      push({ id: `msg:${m.id}`, at: m.createdAt, cat: "ovrigt", icon: "message", title: fromCustomer.has(m.senderId) ? "Meddelande från kommunen" : "Meddelande till kommunen", tab: "meddelanden", text: "message" });
    }
  }

  // ---- Månaderna: från den senaste (innevarande månad, eller slutmånaden för ett avslutat ärende) bakåt till beställningen
  const current = monthKey(now);
  const all = out.filter((e) => monthKey(e.at) <= current);
  const latest = all.reduce((m, e) => (monthKey(e.at) > m ? monthKey(e.at) : m), "");
  const top = c.status === "closed" && c.endDate ? [current, [monthKey(c.endDate), latest].sort().pop() as MonthKey].sort()[0] : current;
  const bottom = [monthKey(c.referredAt), ...all.map((e) => monthKey(e.at))].sort()[0];
  const shown = all.filter((e) => monthKey(e.at) <= top && (!o.visa || o.visa === "alla" || e.cat === o.visa));
  const start = o.fore ? addMonths(o.fore, -1) : top;
  const months: CaseTimelineMonth[] = [];
  for (let i = 0, mk = start; i < TIMELINE_PAGE_MONTHS && mk >= bottom; i++, mk = addMonths(mk, -1)) {
    const entries = shown
      .filter((e) => monthKey(e.at) === mk)
      .sort((a, b) => (a.sort === b.sort ? (a.id < b.id ? 1 : -1) : a.sort < b.sort ? 1 : -1))
      .map(({ sort, ...e }) => (void sort, e));
    const st = full && viewer.role !== "handledare" && enrolledIn(c, mk) ? monthReportState(db.reports, c.id, mk) : null;
    months.push({ month: mk, report: st ? { id: st.latest?.id ?? null, statusLabel: monthReportStateLabel(st) } : null, entries });
  }
  const oldest = months.length ? months[months.length - 1].month : start;
  return {
    months,
    more: shown.some((e) => monthKey(e.at) < oldest),
    canWrite,
    empty: all.filter((e) => monthKey(e.at) <= top).length === 0,
  };
}
