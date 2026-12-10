"use client";
// Veckoavstämning (/avstamning/:caseId?avstamning=<id>) – manuellt eller med AI-stöd (samma formulär). AI föreslår med belägg,
// coachen accepterar, ändrar eller avvisar varje förslag. Samlad status föreslås aldrig. Röd status kräver en avvikelse.
// Port av prototypens coach.avstamning (CheckInForm, ConsentPanel, AiCapture, AiSourceSummary, CheckInDone, CheckInReadOnly).
// Utkastet sparas automatiskt på servern (useAutosave, beslut 2026-10-02): 2 s efter senaste ändringen, när sidan lämnas
// och när den döljs – samma kommando som "Spara utkast" (autosave: true, en loggrad per besök). Adressen får inte det nya
// utkastets id (det skulle byta Loaded-nyckeln och nollställa formuläret); efter omladdning visas i stället "Det finns ett
// sparat utkast – Öppna utkastet". Id, version, sparat läge och senaste sparningstid ligger i utkastminnet, så Tillbaka visar
// samma sak och fortsatta ändringar sparas i samma utkast – aldrig ett andra utkast: ett sparat utkast som inte är öppnat
// stoppar autosparningen (coachen öppnar det eller sparar själv som nytt), "Börja om" behåller utkastets id, och "Spara
// utkast" behåller minnet. Samma utkast i en annan flik: servern svarar conflict (versionen, 0022) och inget skrivs över.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AUTOSAVE_CHECKIN } from "@/api/invalidation";
import { DEVIATION_PNR_TEXT, deviationHasPnr } from "@/core/deviations";
import { obstaclesLabel } from "@/core/labels";
import { looksLikePnr } from "@/core/validation";
import { OTHER_OBSTACLE, OTHER_OBSTACLE_MAX } from "@/data/schema";
import { fmtDuration, pct, plural } from "@/core/format";
import { addDays, dayOf, fmtDate, fmtDateShort, fmtDateTime, fmtDateTimeLong, fmtWeekday, fmtWeekKey, monday } from "@/core/time";
import { weekGoalState } from "@/core/weekly-goal";
import { newEditSession, useAutosave, type AutosaveResult } from "@/shell/autosave";
import { useCommand, useQuery, useQueryRunner } from "@/shell/backend";
import { useDraft, useUnsavedGuard } from "@/shell/guard";
import type { ScreenProps } from "@/shell/routes";
import { useSession } from "@/shell/session";
import {
  AiBox, AiTag, AutosaveStatus, Badge, BuildPhase, Button, Card, Check, DateInput, DateTimeInput, DemoNote, ErrorSummary, Evidence, Field, focusFirstError, focusSoon, FormGrid, Grid, Input, Kpi, Kv,
  List, Notice, ProcessSteps, Page,
  Recorder, Row, Seg, Select, SimulatedAiNotice, Stack, Status, STATUS_ICON, STATUS_TEXT, TextArea, Timeline, toast, useAuditView, type IconName, type RecordedAudio, type SegOption,
} from "@/ui";
import { uploadStart } from "@/features/rost/api";
import { runVoiceFlow } from "@/features/rost/client";
import { VoiceNotesForCheckIn } from "@/features/rost/screens/coach-parts";
import { consentSet } from "@/features/arenden/api";
import { auditView } from "@/features/session/api";
import {
  AI_FIELDS, AI_OFF_TEXT, aiRun, aiRunInfo, checkInAttendance, checkinDiscard, checkInPage, checkInReceipt, checkinSave, deviationCallCustomer, recordingFinish, recordingState, type AiField,
  type AiFieldSuggestion, type AiSource, type CheckInPage, type CheckInReceipt, type CheckInSuggestions, type CheckInView, type RecordingState,
} from "../api";
import { cap, CaseHeadView, caseCrumbs, CasePicker, ChipButton, Chips, customerPerspective, GateView, lc, PageState, Persp, useCaseView } from "./shared";
import { MeetingCancel } from "./avbryt";

type Ok = Extract<CheckInPage, { kind: "ok" }>;
type Goal = "yes" | "partly" | "no";
type Rag = "green" | "yellow" | "red";
type Ec = "0" | "1" | "2+";
type Method = "manual" | "ai";
type Clicked = "accepted" | "edit" | "rejected";
type Outcome = "accepted" | "edited" | "rejected";

const TITLE = "Möte";
const AI_BLOCKED = "AI används inte i det här ärendet: samtycke saknas. Dokumentera manuellt.";
const FIELD_ID: Record<AiField, string> = { attendanceComment: "ci-attc", goalStatus: "ci-goal", nextGoal: "ci-nextgoal", phase: "ci-phase", activitiesDone: "ci-acts", employerContacts: "ci-ec", obstacles: "ci-obst", note: "ci-note" };
const FIELD_LABEL: Record<AiField, string> = {
  attendanceComment: "Kommentar om närvaron", goalStatus: "Veckomål uppnått", nextGoal: "Nytt veckomål", phase: "Fas", activitiesDone: "Genomförda aktiviteter", employerContacts: "Arbetsgivarkontakter", obstacles: "Hinder", note: "Anteckning",
};
/** Loggat utfall per AI-förslag: accepted (värdet oförändrat), edited (coachen ändrade värdet), rejected (avvisat). */
const OUTCOME_LABEL: Record<Outcome, string> = { accepted: "Accepterat", edited: "Ändrat", rejected: "Avvisat" };
/** label = underlaget i sammanfattningen, choose = valet av källa. */
const SOURCE: Record<AiSource, { label: string; choose: string; icon: IconName; method: "ai_recording" | "ai_upload" | "teams" | "notes"; audio: boolean }> = {
  recording: { label: "Inspelning i rummet", choose: "Spela in mötet", icon: "mic", method: "ai_recording", audio: true },
  upload: { label: "Uppladdad ljudfil", choose: "Ladda upp ljudfil", icon: "upload", method: "ai_upload", audio: true },
  teams: { label: "Teams-transkript", choose: "Teams-transkript", icon: "video", method: "teams", audio: false },
  notes: { label: "Inklistrade anteckningar", choose: "Inklistrade anteckningar", icon: "clipboard", method: "notes", audio: false },
};
/** Var AI-körningen gjordes, i klarspråk. Leverantör och modell hör hemma i revisionsloggen, inte i coachens formulär. */
const PROVIDER_TEXT = "Transkriberat och tolkat i Sverige/EU";
const GOAL_TEXT: Record<Goal, string> = { yes: "Ja", partly: "Delvis", no: "Nej" };
const GOAL_OPTIONS: SegOption<Goal>[] = [{ value: "yes", label: "Ja", icon: "check" }, { value: "partly", label: "Delvis", icon: "minus" }, { value: "no", label: "Nej", icon: "x" }];
const MODE_OPTIONS: SegOption<"fysiskt" | "telefon" | "video">[] = [{ value: "fysiskt", label: "Fysiskt", icon: "users" }, { value: "telefon", label: "Telefon", icon: "phone" }, { value: "video", label: "Video", icon: "video" }];
const EC_TYPES = ["ansökan", "intervju", "praktikkontakt", "studiebesök"];
const STATUS_OPTIONS: SegOption<Rag>[] = (["green", "yellow", "red"] as const).map((v) => ({ value: v, label: STATUS_TEXT[v], icon: STATUS_ICON[v], tone: v }));
const CONSENT_LANGS = ["lättläst svenska", "arabiska", "somaliska", "tigrinja", "turkiska", "engelska"];
const scrollTop = () => {
  try {
    window.scrollTo({ top: 0 });
  } catch {
    /* ignoreras */
  }
};

// ================================================================ Skärmen
export function AvstamningScreen({ params, query }: ScreenProps) {
  if (!params.caseId) {
    return (
      <CasePicker kind="avstamning" title={TITLE} basePath="/avstamning" actionLabel="Öppna mötet" />
    );
  }
  return <Avstamning caseId={params.caseId} checkInId={query.get("avstamning")} rostId={query.get("rost")} spela={query.get("spela") === "1"} />;
}

function Avstamning({ caseId, checkInId, rostId, spela }: { caseId: string; checkInId: string | null; rostId: string | null; spela: boolean }) {
  const q = useQuery(checkInPage, { caseId, checkInId: checkInId ?? undefined });
  const v = q.data;
  if (!v) return <PageState title={TITLE} error={q.error} onRetry={() => void q.refetch()} />;
  if (v.kind === "gate") return <GateView gate={v.gate} title={TITLE} listPath="/avstamning" />;
  return <Loaded key={`${caseId}|${checkInId ?? ""}`} v={v} rostId={rostId} spela={spela} />;
}

/** Om mötet redan var godkänt när vyn öppnades visas den skrivskyddat. Godkänns den här behålls kvittot. */
function Loaded({ v, rostId, spela }: { v: Ok; rostId: string | null; spela: boolean }) {
  const [wasApproved] = useState(() => v.checkIn?.status === "approved");
  if (v.checkIn && wasApproved) return <CheckInReadOnly v={v} ci={v.checkIn} />;
  return <CheckInForm v={v} rostId={rostId} spela={spela} />;
}

// ================================================================ Skrivskyddad (redan godkänd)
function CheckInReadOnly({ v, ci }: { v: Ok; ci: CheckInView }) {
  const phaseText = (n: number | null) => (n ? `Fas ${n} · ${v.phases.find((p) => p.no === n)?.name ?? ""}` : "–");
  return (
    <Page title={TITLE} crumbs={caseCrumbs(v.head, TITLE)}>
      <Notice tone="ok" title={`Godkänd ${fmtDateTime(ci.approvedAt)} av ${ci.approvedByName ?? "–"}`} />
      <Card title={`Mötesrapport ${fmtDateTimeLong(ci.heldAt)}`} icon="clipboard">
        <Kv
          items={[
            ["Sätt och längd", `${cap(ci.mode || "fysiskt")}, ${ci.durationMin ? fmtDuration(ci.durationMin) : "–"}`],
            ["Fas", phaseText(ci.phase)],
            ["Veckomål uppnått", ci.goalStatus ? GOAL_TEXT[ci.goalStatus] : "–"],
            ["Nytt veckomål", ci.nextGoal || "–"],
            ["Aktiviteter", ci.activitiesDone.join(", ") || "–"],
            ["Arbetsgivarkontakter", ci.employerContacts ? ecText(ci.employerContacts) : "–"],
            ["Samlad status", <Status key="status" value={ci.overallStatus} />],
            ["Hinder", obstaclesLabel(ci.obstacles, ci.otherObstacle) || "Inga"],
            ["Anteckning", ci.note || "–"],
            ["Dokumentationstid", ci.docMinutes != null ? `${ci.docMinutes} min` : "–"],
          ]}
        />
      </Card>
      <Row>
        <Button kind="primary" icon="plus" to={`/avstamning/${encodeURIComponent(v.head.caseId)}`}>
          Nytt möte
        </Button>
        <Button kind="ghost" to="/min-vecka">
          Till Min vecka
        </Button>
      </Row>
    </Page>
  );
}

const ecText = (v: { count: string | null; types?: string[] | null } | null) => (v ? `${v.count}${v.types && v.types.length ? ` (${v.types.join(", ")})` : ""}` : "Framgår inte");

// ================================================================ Formuläret
type FormState = {
  /** Mötets dag. Ingen tid i formuläret (coachmötet 2026-10-09) – servern sätter klockslaget (se coach.checkinSave, heldOn). */
  date: string;
  durationMin: string;
  mode: "fysiskt" | "telefon" | "video";
  attendanceComment: string;
  goalStatus: Goal | null;
  nextGoal: string;
  phase: string;
  activitiesDone: string[];
  ecCount: Ec | null;
  ecTypes: string[];
  overallStatus: Rag | null;
  obstacles: string[];
  /** Annat hinder (Karims beslut 2026-12-02) – töms när Annat väljs bort. */
  otherObstacle: string;
  note: string;
};
type Dev = { description: string; action: string; ownerId: string; followUpOn: string; needsCustomerDecision: "yes" | "no" | null };
type AiMeta = { runId: string | null; audioDeletedAt: string | null; deleteBy: string | null; transcript: { t: number | null; who: string; text: string }[]; fromSeed?: boolean };
type Proc = { steps: string[]; i: number };
export type LoggedDecision = { field: AiField; decision: Outcome; clicked: Clicked; suggested: unknown; final: unknown };
type Done = { checkInId: string; deviationId: string | null; decisions: LoggedDecision[]; docSecs: number; stopped: number };

const DEV_ERR: Record<keyof Dev, string> = { description: "devDescription", action: "devAction", ownerId: "devOwner", followUpOn: "devFollow", needsCustomerDecision: "devCust" };
const EMPTY_DEV: Dev = { description: "", action: "", ownerId: "", followUpOn: "", needsCustomerDecision: null };
/** Fältet som felet gäller (länkarna i felsammanfattningen). ai pekar på första förslaget som väntar. */
const ERROR_FIELD: Record<string, string> = {
  ec: "ci-ec", overallStatus: "ci-status", otherObstacle: "ci-obst-other",
  devDescription: "dev-desc", devAction: "dev-action", devOwner: "dev-owner", devFollow: "dev-follow", devCust: "dev-cust",
};
const REC_LEAVE = "Inspelningen stoppas och försvinner. Lämna ändå?";
const UNOPENED_DRAFT = "Sparas inte automatiskt – det finns redan ett sparat utkast. Öppna utkastet, eller spara det här som ett nytt med Spara utkast.";
const ALREADY_APPROVED = "Mötesrapporten är redan godkänd – inget sparas. Ladda om sidan.";
const CONFLICT_TEXT = "Utkastet har ändrats i en annan flik eller på en annan enhet – ladda om sidan. Inget skrivs över.";
const DRAFT_GONE_TEXT = "Utkastet är borttaget – inget sparas. Ladda om sidan.";
const DEV_MISSING: Record<string, string> = { devDescription: "beskrivning", devAction: "åtgärd", devOwner: "ansvarig", devFollow: "uppföljningsdatum", devCust: "om kommunen behöver fatta beslut" };

/** Ställs frågan i formuläret? Veckomålets två frågor bara när veckan inte redan har ett svar (Karims beslut 2026-12-09). */
const fieldAsked = (f: AiField, followUp: boolean, newGoal: boolean): boolean => (f === "goalStatus" ? followUp : f === "nextGoal" ? newGoal : true);

function sourceOf(ci: CheckInView | null): AiSource {
  if (!ci?.ai) return "recording";
  return ci.inputMethod === "teams" ? "teams" : ci.inputMethod === "notes" ? "notes" : ci.inputMethod === "ai_upload" ? "upload" : "recording";
}
/** Förslagen ur ett utkast (utan transkript och tider). */
function suggestionsOf(ci: CheckInView | null): CheckInSuggestions | null {
  if (!ci?.ai) return null;
  const { transcript: _t, audioDeletedAt: _a, rawTranscriptDeleteBy: _r, rawTranscriptDeletedAt: _d, ...s } = ci.ai;
  void _t;
  void _a;
  void _r;
  void _d;
  // Utkast sparade innan närvarokommentaren fanns: "Framgår inte", som för de andra fälten utan belägg.
  return { ...s, attendanceComment: s.attendanceComment ?? { value: null, quote: "Framgår inte av underlaget. Fyll i själv.", t: null, noEvidence: true } };
}

function CheckInForm({ v, rostId, spela }: { v: Ok; rostId: string | null; spela: boolean }) {
  const { user } = useSession();
  const save = useCommand(checkinSave);
  const discard = useCommand(checkinDiscard);
  // Automatisk utkastsparning räknar bara om utkastlistor och kortet – inte sidan själv och inte sidopanelens räknare.
  const draftSave = useCommand(checkinSave, { invalidate: AUTOSAVE_CHECKIN });
  const [editSession] = useState(newEditSession);
  const run = useCommand(aiRun);
  const recStart = useCommand(uploadStart);
  const recFinish = useCommand(recordingFinish);
  const runQuery = useQueryRunner();
  const consent = useCommand(consentSet);
  useCaseView(v.head.caseId);
  const c = v.head;
  const ci0 = v.checkIn;
  const today = dayOf(v.now);
  const last = v.lastApproved;
  const held0 = ci0 ? ci0.heldAt : v.todayMeetingAt ?? v.now;
  const phaseOf = (n: number) => `Fas ${n} · ${v.phases.find((p) => p.no === n)?.name ?? ""}`;
  const suggestionText = (field: AiField, val: unknown): string => {
    if (val == null) return "Framgår inte";
    if (field === "goalStatus") return GOAL_TEXT[val as Goal] ?? String(val);
    if (field === "phase") return phaseOf(Number(val));
    if (field === "activitiesDone" || field === "obstacles") return (val as string[]).length ? (val as string[]).join(", ") : "Inga";
    if (field === "employerContacts") return ecText(val as { count: string; types: string[] });
    return String(val);
  };

  const [start] = useState(() => Date.now());
  const initialForm = (): FormState => ({
    date: dayOf(held0), durationMin: String(ci0?.durationMin || last?.durationMin || 45), mode: ci0?.mode || last?.mode || "fysiskt",
    attendanceComment: ci0?.attendanceComment || "", goalStatus: ci0?.goalStatus || null, nextGoal: ci0?.nextGoal || "", phase: String(ci0?.phase || c.phase || 1),
    activitiesDone: ci0?.activitiesDone ?? [], ecCount: (ci0?.employerContacts?.count ?? null) as Ec | null, ecTypes: ci0?.employerContacts?.types ?? [],
    overallStatus: ci0?.overallStatus || null, obstacles: ci0?.obstacles ?? [], otherObstacle: ci0?.otherObstacle ?? "", note: ci0?.note || "",
  });
  // Utkastminne (bara i minnet): det coachen har fyllt i finns kvar om sidan lämnas utan att sparas (2.A).
  const draftKey = `avstamning|${c.caseId}|${ci0?.id ?? "ny"}`;
  const formDraft = useDraft<FormState>(draftKey, initialForm);
  const devDraft = useDraft<Dev>(`${draftKey}|avvikelse`, EMPTY_DEV);
  const form = formDraft.value;
  const setForm = formDraft.set;
  // Det som senast fanns sparat (formuläret som det öppnades, eller efter Spara utkast/autosparning), utkastets id och
  // senaste sparningstid – i samma minne som fälten, så att Tillbaka visar formuläret som sparat (inte "osparat").
  const baselineDraft = useDraft<string>(`${draftKey}|sparat`, () => JSON.stringify([initialForm(), EMPTY_DEV]));
  const baseline = baselineDraft.value;
  const setBaseline = baselineDraft.set;
  const idDraft = useDraft<string | null>(`${draftKey}|id`, ci0 ? ci0.id : null);
  const ciId = idDraft.value;
  const setCiId = idDraft.set;
  const savedAtDraft = useDraft<string | null>(`${draftKey}|sparadtid`, null);
  // Radens version (0022): skickas som expectedVersion – samma utkast sparat i en annan flik ger "conflict", inget skrivs över.
  const versionDraft = useDraft<number | null>(`${draftKey}|version`, ci0 ? ci0.version : null);
  // Senaste kända id och version – också mitt i en autosparning (React-tillståndet hinner inte alltid uppdateras före nästa anrop).
  const ciIdRef = useRef<string | null>(ciId);
  const versionRef = useRef<number | null>(versionDraft.value);
  useEffect(() => {
    ciIdRef.current = ciId;
    versionRef.current = versionDraft.value;
  }, [ciId, versionDraft.value]);
  // Utkastets avvikelse har gett kommunen en uppgift (servern: coach.checkinDiscard nekar) – Avbryt visar bara Behåll utkastet.
  const lockedRef = useRef<boolean>(!!ci0?.deviationLocked);
  const remember = (r: { checkInId: string; version: number; deviationLocked?: boolean }) => {
    ciIdRef.current = r.checkInId;
    versionRef.current = r.version;
    if (r.deviationLocked !== undefined) lockedRef.current = r.deviationLocked;
    setCiId(r.checkInId);
    versionDraft.set(r.version);
  };
  const setF = <K extends keyof FormState>(k: K, val: FormState[K]) => setForm((f) => ({ ...f, [k]: val }));
  /** Hindren: väljs Annat bort töms texten (Karims beslut 2026-12-02) – också när ett AI-förslag godtas eller avvisas. */
  const setObstacles = (next: string[]) => setForm((f) => ({ ...f, obstacles: next, otherObstacle: next.includes(OTHER_OBSTACLE) ? f.otherObstacle : "" }));
  const prot = c.protected;
  // ?spela=1 ("Spela in mötet" på deltagarkortet och Min vecka): AI-stöd med inspelning är förvalt – coachen trycker bara på inspelningsknappen.
  const [method, setMethod] = useState<Method>(ci0?.ai || (spela && !ci0) ? "ai" : "manual");
  const [source, setSource] = useState<AiSource>(spela && !ci0 ? "recording" : sourceOf(ci0));
  const [sugg, setSugg] = useState<CheckInSuggestions | null>(() => suggestionsOf(ci0));
  const [aiMeta, setAiMeta] = useState<AiMeta | null>(() =>
    ci0?.ai ? { runId: ci0.aiRunId, audioDeletedAt: ci0.ai.audioDeletedAt, deleteBy: ci0.ai.rawTranscriptDeleteBy, transcript: ci0.ai.transcript ?? [], fromSeed: true } : null,
  );
  const [decisions, setDecisions] = useState<Partial<Record<AiField, Clicked>>>({});
  const [recActive, setRecActive] = useState(false);
  const [proc, setProc] = useState<Proc | null>(null);
  const [notesText, setNotesText] = useState("");
  const [showTranscript, setShowTranscript] = useState(false);
  const [consentInformed, setConsentInformed] = useState(false);
  const [consentLang, setConsentLang] = useState(v.consentLanguage);
  // "Deltagaren återkallar" pågår (kommandot och frågorna som räknas om): knappen är upptagen och valet av indatasätt låst tills
  // sidan har bytt till Manuellt – annars skriver det sena svaret över ett val som coachen hunnit göra under väntan.
  const [revoking, setRevoking] = useState(false);
  // Fel från servern. Valideringsfelen räknas om medan coachen rättar (attempt = senaste försöket: godkänn eller utkast).
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState<boolean | null>(null);
  const dev = devDraft.value;
  const setDevRaw = devDraft.set;
  const [holdRec, setHoldRec] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach((t) => clearTimeout(t)), []);

  // Avvikelsen fylls aldrig i automatiskt: kravet ska synas som ett stopp. Förslaget från flaggan kan coachen själv välja att använda.
  const repeated = v.repeatedAbsence;
  const devSuggestion = repeated
    ? { description: `Upprepad ogiltig frånvaro (${repeated.count} tillfällen inom ${repeated.withinDays} dagar)`, action: "Samtal om hinder, ny veckoplan och uppföljningsmöte med handläggaren." }
    : null;
  const setDev = (next: Dev) => {
    setDevRaw(next);
    setErrors((e) => {
      const n = { ...e };
      for (const [k, ek] of Object.entries(DEV_ERR) as [keyof Dev, string][]) if (n[ek] && next[k]) delete n[ek];
      return n;
    });
  };
  const aiAllowed = v.aiConsent === "given" && !prot;
  const consentOk = v.aiConsent === "given";
  const lastWeekFrom = form.date ? addDays(form.date, -6) : null;
  const draftElsewhere = !ci0 ? v.drafts.find((x) => x.id !== ciId) ?? null : null;
  // Ett sparat utkast som inte är öppnat (t.ex. efter en omladdning): autosparningen skapar aldrig ett andra utkast –
  // coachen öppnar utkastet, eller sparar det här som ett nytt med "Spara utkast".
  const unopenedDraft = !ciId && !!draftElsewhere && !draftElsewhere.ai;
  // Veckomålet (Karims beslut 2026-12-09): båda frågorna är valfria och ställs högst en gång per ISO-vecka, var fråga för sig –
  // veckan räknas ur mötets dag (inte dagens datum). En fråga som inte ställs har inget AI-förslag att ta ställning till, inget
  // beslut i ai_field_decisions (ingen människa har sett förslaget) och sparas tom. Kartläggningens Första veckomål följs upp när
  // ingen godkänd mötesrapport före mötets dag har satt ett mål (en reserv, src/core/weekly-goal.ts).
  const wg = weekGoalState(v.weekGoals, form.date || today, ciId, v.intakeGoal);
  const askFollowUp = wg.followUp.ask;
  const askNewGoal = wg.newGoal.ask;

  // ---- AI
  const decide = (field: AiField, dec: Clicked) => {
    const s = sugg?.[field] as AiFieldSuggestion<unknown> | undefined;
    if (!s) return;
    setDecisions((x) => ({ ...x, [field]: dec }));
    if (s.noEvidence) return;
    const apply = (val: unknown) => {
      if (field === "employerContacts") {
        const ec = val as { count: Ec | null; types: string[] } | null;
        setForm((f) => ({ ...f, ecCount: ec ? ec.count : null, ecTypes: ec ? ec.types || [] : [] }));
      } else if (field === "phase") setForm((f) => ({ ...f, phase: val == null ? "1" : String(val) }));
      else if (field === "obstacles") setObstacles(Array.isArray(val) ? val.slice() : []);
      else setForm((f) => ({ ...f, [field]: Array.isArray(val) ? val.slice() : val }));
    };
    const blank: Record<AiField, unknown> = { attendanceComment: "", goalStatus: null, nextGoal: "", phase: c.phase || 1, activitiesDone: [], employerContacts: null, obstacles: [], note: "" };
    if (dec === "rejected") apply(blank[field]);
    else apply(s.value);
    if (errors.ai) setErrors((e) => {
      const n = { ...e };
      delete n.ai;
      return n;
    });
    if (dec === "edit") {
      setTimeout(() => {
        const el = document.getElementById(FIELD_ID[field]);
        if (!el) return;
        const f = el.matches("input,textarea,select") ? el : el.querySelector<HTMLElement>("input,textarea,button");
        (f as HTMLElement | null)?.focus();
        try {
          el.scrollIntoView({ block: "center" });
        } catch {
          /* ignoreras */
        }
      }, 40);
    }
  };
  const finishAi = async (src: AiSource) => {
    const audio = SOURCE[src].audio;
    const secs = audio ? Math.max(60, Number(form.durationMin) * 60) : 0;
    if (!aiAllowed) {
      toast(AI_BLOCKED, "error");
      setMethod("manual");
      return;
    }
    const kind = src === "notes" ? "extract_notes" : src === "teams" ? "extract_teams" : "transcribe_extract";
    const res = await run.run({ caseId: c.caseId, kind, source: src, notesText: src === "notes" ? notesText : undefined, audioSeconds: secs, costOre: audio ? 80 : 4 }).catch(() => null);
    if (!res || !res.ok || !res.suggestions) {
      toast(res && !res.ok && res.error === "ai_not_allowed" ? AI_BLOCKED : res && !res.ok && res.error === "ai_unavailable" ? AI_OFF_TEXT : "AI-tolkningen gick inte att göra. Dokumentera manuellt.", "error");
      setMethod("manual");
      return;
    }
    const s = res.suggestions;
    setSugg(s);
    setDecisions({});
    setAiMeta({ runId: res.runId, audioDeletedAt: res.audioDeletedAt, deleteBy: res.rawTranscriptDeleteBy, transcript: res.transcript });
    const missing = AI_FIELDS.filter((f) => fieldAsked(f, askFollowUp, askNewGoal) && s[f]?.noEvidence).length;
    toast(
      `${audio ? "Förslagen är klara. Ljudet raderades direkt efter transkriberingen." : "Förslagen är klara. Granska varje förslag."}${missing ? ` ${plural(missing, "fält framgår", "fält framgår")} inte av underlaget – fyll i dem själv.` : ""}`,
    );
  };
  const startProcessing = (src: AiSource) => {
    const steps =
      src === "recording" ? ["Laddar upp inspelningen …", "Transkriberar …", "Tolkar till formuläret …", "Raderar ljudet …"]
        : src === "upload" ? ["Laddar upp ljudfilen …", "Transkriberar …", "Tolkar till formuläret …", "Raderar ljudet …"]
          : src === "teams" ? ["Hämtar transkriptet från Teams …", "Tolkar till formuläret …"]
            : ["Tolkar anteckningarna …"];
    let i = 0;
    setProc({ steps, i: 0 });
    const step = () => {
      i++;
      if (i >= steps.length) {
        setProc(null);
        void finishAi(src);
        return;
      }
      setProc({ steps, i });
      timers.current.push(setTimeout(step, 650));
    };
    timers.current.push(setTimeout(step, 650));
  };
  /**
   * Inspelning eller ljudfil: laddas upp (appen: direkt till lagringen), transkriberas och tolkas till formuläret. Ljudet
   * raderas direkt efter transkriberingen. Samtycket och skyddet kontrolleras av servern (och igen när jobbet körs).
   * En simulerad inspelning (prototypen) räknas som ett samtal på den valda längden.
   */
  const captureAudio = async (audio: RecordedAudio, src: "recording" | "upload") => {
    if (!aiAllowed || !v.recording.allowed) {
      toast(v.recording.blockText ?? AI_BLOCKED, "error");
      return;
    }
    const steps = [src === "recording" ? "Laddar upp inspelningen …" : "Laddar upp ljudfilen …", "Transkriberar …", "Tolkar till formuläret …", "Raderar ljudet …"];
    setProc({ steps, i: 0 });
    const maxSec = v.recording.maxMinutes * 60;
    const durationSec = audio.simulated ? Math.min(maxSec, Math.max(60, Number(form.durationMin) * 60)) : audio.durationSec;
    const res = await runVoiceFlow<RecordingState>({
      audio,
      durationSec,
      minPhaseMs: 650,
      errorText: "Inspelningen kunde inte tolkas. Dokumentera manuellt eller försök igen.",
      onPhase: (ph) => setProc({ steps, i: ph === "uploading" ? 0 : 1 }),
      start: (meta) => recStart.run({ purpose: "checkin", caseId: c.caseId, ...meta }),
      finish: (ticket) => recFinish.run({ caseId: c.caseId, uploadId: ticket.uploadId, source: src, checkInId: ciId, durationSec }),
      poll: (st) => runQuery(recordingState, { aiRunId: st.aiRunId }),
    });
    const result = res.ok && res.state.status === "succeeded" ? res.state.result : null;
    if (!result || !result.suggestions) {
      setProc(null);
      toast(res.ok ? res.state.error || "Inspelningen kunde inte tolkas. Dokumentera manuellt eller försök igen." : res.message, "error");
      return;
    }
    // Stegen efter transkriberingen är redan gjorda på servern – visas som klara innan förslagen öppnas.
    setProc({ steps, i: steps.length });
    await new Promise((r) => timers.current.push(setTimeout(r, 450)));
    setProc(null);
    const s = result.suggestions;
    setSource(src);
    setSugg(s);
    setDecisions({});
    setAiMeta({ runId: result.runId, audioDeletedAt: result.audioDeletedAt, deleteBy: result.rawTranscriptDeleteBy, transcript: result.transcript });
    const missing = AI_FIELDS.filter((f) => fieldAsked(f, askFollowUp, askNewGoal) && s[f]?.noEvidence).length;
    toast(`Förslagen är klara. Ljudet raderades direkt efter transkriberingen.${missing ? ` ${plural(missing, "fält framgår", "fält framgår")} inte av samtalet – fyll i dem själv.` : ""}`);
  };
  const aiActive = method === "ai" && !!sugg;
  const sOf = (f: AiField) => (sugg ? (sugg[f] as AiFieldSuggestion<unknown> | undefined) : undefined);
  const pendingAi = aiActive ? AI_FIELDS.filter((f) => fieldAsked(f, askFollowUp, askNewGoal) && sOf(f) && !sOf(f)?.noEvidence && !decisions[f]) : [];
  /** Jämför fältets nuvarande värde med förslaget (ordning i listor spelar ingen roll). */
  const norm = (val: unknown): unknown =>
    Array.isArray(val)
      ? [...val].sort()
      : val && typeof val === "object"
        ? (() => {
          const o = val as { count: unknown; types?: string[] };
          return { count: o.count == null ? null : String(o.count), types: o.count && o.count !== "0" ? [...(o.types || [])].sort() : [] };
        })()
        : typeof val === "string"
          ? val.trim()
          : val;
  const currentValue = (f: AiField): unknown =>
    f === "employerContacts" ? { count: form.ecCount, types: form.ecTypes } : f === "phase" ? Number(form.phase) : form[f as Exclude<AiField, "employerContacts" | "phase">];
  const suggestedValue = (f: AiField): unknown => (f === "phase" ? Number(sOf(f)?.value) : sOf(f)?.value);
  /** Det som loggas: avvisat, eller accepterat/ändrat utifrån om värdet faktiskt ändrats. */
  const outcomeOf = (f: AiField): Outcome | null => {
    const dec = decisions[f];
    const s = sOf(f);
    if (!dec || !s || s.noEvidence) return null;
    if (dec === "rejected") return "rejected";
    return JSON.stringify(norm(currentValue(f))) === JSON.stringify(norm(suggestedValue(f))) ? "accepted" : "edited";
  };

  // ---- Spara
  const buildData = () => ({
    heldOn: form.date,
    durationMin: Number(form.durationMin),
    mode: form.mode,
    inputMethod: aiActive ? SOURCE[source].method : ("manual" as const),
    // En fråga som inte ställs sparas tom (null och tom text) – också ett äldre värde i utkastet.
    goalStatus: askFollowUp ? form.goalStatus : null,
    nextGoal: askNewGoal ? form.nextGoal.trim() : "",
    phase: Number(form.phase),
    activitiesDone: form.activitiesDone,
    employerContacts: { count: form.ecCount, types: form.ecCount && form.ecCount !== "0" ? form.ecTypes : [] },
    overallStatus: form.overallStatus,
    obstacles: form.obstacles,
    otherObstacle: form.obstacles.includes(OTHER_OBSTACLE) ? form.otherObstacle.trim() || null : null,
    note: form.note.trim(),
    attendanceComment: form.attendanceComment.trim(),
    docMinutes: Math.max(1, Math.round((Date.now() - start) / 60000)),
    ...(aiActive && aiMeta && !aiMeta.fromSeed && aiMeta.runId ? { aiRunId: aiMeta.runId } : {}),
  });
  const aiDecisionList = (): LoggedDecision[] => {
    if (!aiActive) return [];
    const data = buildData() as Record<string, unknown>;
    return AI_FIELDS.filter((f) => outcomeOf(f)).map((f) => {
      const decision = outcomeOf(f) as Outcome;
      return { field: f, decision, clicked: decisions[f] as Clicked, suggested: sOf(f)?.value ?? null, final: decision === "rejected" ? null : data[f] };
    });
  };
  const validate = (approve: boolean) => {
    const e: Record<string, string> = {};
    if (approve) {
      if (form.ecCount == null) e.ec = "Välj antal arbetsgivarkontakter.";
      if (!form.overallStatus) e.overallStatus = "Välj samlad status.";
      if (pendingAi.length) e.ai = `Ta ställning till alla AI-förslag innan du godkänner: ${pendingAi.map((f) => FIELD_LABEL[f].toLowerCase()).join(", ")}.`;
    }
    // Annat hinder: samma personnummerkontroll som servern (obstacle_pnr) – felet vid fältet, också för ett utkast.
    if (form.obstacles.includes(OTHER_OBSTACLE) && looksLikePnr(form.otherObstacle)) e.otherObstacle = DEVIATION_PNR_TEXT;
    if (form.overallStatus === "red") {
      if (!dev.description.trim()) e.devDescription = "Beskriv avvikelsen.";
      if (!dev.action.trim()) e.devAction = "Skriv vilken åtgärd som ska göras.";
      // Samma personnummerkontroll som servern (checkinSave och deviationSave) – felet vid fältet.
      if (deviationHasPnr({ description: dev.description })) e.devDescription = DEVIATION_PNR_TEXT;
      if (deviationHasPnr({ action: dev.action })) e.devAction = DEVIATION_PNR_TEXT;
      if (!dev.ownerId) e.devOwner = "Välj ansvarig.";
      if (!dev.followUpOn) e.devFollow = "Välj datum för uppföljning.";
      if (!dev.needsCustomerDecision) e.devCust = "Välj om kommunen behöver fatta beslut.";
    }
    return e;
  };
  const shown: Record<string, string> = attempt === null ? errors : { ...validate(attempt), ...errors };
  // Det som saknas i avvikelsen – ett personnummer i texten är inget som saknas (felet står vid fältet).
  const devMissing = Object.keys(DEV_MISSING).filter((k) => shown[k] && shown[k] !== DEVIATION_PNR_TEXT).map((k) => DEV_MISSING[k]);
  const summary = Object.entries(shown).map(([k, text]) => ({ id: k === "ai" ? (pendingAi[0] ? FIELD_ID[pendingAi[0]] : "ci-status") : (ERROR_FIELD[k] ?? "ci-status"), text }));
  const changeKey = JSON.stringify([form, dev]);
  const dirty = changeKey !== baseline;
  /** Avvikelsen i anropet (bara vid röd status). */
  const deviationPayload = () =>
    form.overallStatus === "red"
      ? { description: dev.description.trim(), action: dev.action.trim(), ownerId: dev.ownerId, followUpOn: dev.followUpOn, needsCustomerDecision: dev.needsCustomerDecision === "yes" }
      : undefined;
  // Automatisk utkastsparning: samma kommando som "Spara utkast". Kan inte sparas (röd status utan avvikelse, AI utan
  // samtycke) → "invalid" tills nästa ändring. Lyckad sparning sätter baseline – fälten står kvar, inget hämtas om på sidan.
  const autosave = useAutosave({
    enabled: !done && !save.pending,
    dirty,
    changeKey,
    initialSavedAt: savedAtDraft.value,
    save: async ({ keepalive }): Promise<AutosaveResult> => {
      const snapshot = JSON.stringify([form, dev]);
      if (unopenedDraft) return { ok: false, reason: "invalid", text: UNOPENED_DRAFT };
      const invalid = validate(false);
      if (Object.values(invalid).includes(DEVIATION_PNR_TEXT)) return { ok: false, reason: "invalid", text: DEVIATION_PNR_TEXT };
      if (Object.keys(invalid).length) return { ok: false, reason: "invalid", text: "Sparas inte automatiskt förrän avvikelsen är ifylld" };
      if (aiActive && !aiAllowed) return { ok: false, reason: "invalid", text: "Sparas inte automatiskt – AI-stöd kräver samtycke" };
      const res = await draftSave
        .run(
          { caseId: c.caseId, checkInId: ciIdRef.current || undefined, expectedVersion: versionRef.current ?? undefined, data: buildData(), approve: false, deviation: deviationPayload(), autosave: true, editSession },
          { keepalive },
        )
        .catch(() => null);
      if (!res) return { ok: false, reason: "failed" };
      if (!res.ok) {
        if (res.error === "deviation_required") return { ok: false, reason: "invalid", text: "Sparas inte automatiskt förrän avvikelsen är ifylld" };
        if (res.error === "pnr" || res.error === "obstacle_pnr") return { ok: false, reason: "invalid", text: res.message ?? DEVIATION_PNR_TEXT };
        if (res.error === "gone") return { ok: false, reason: "invalid", text: DRAFT_GONE_TEXT };
        if (res.error === "ai_not_allowed") return { ok: false, reason: "invalid", text: AI_BLOCKED };
        if (res.error === "approved") return { ok: false, reason: "invalid", text: ALREADY_APPROVED };
        if (res.error === "conflict") return { ok: false, reason: "invalid", text: CONFLICT_TEXT };
        return { ok: false, reason: "failed" };
      }
      remember(res);
      setBaseline(snapshot);
      savedAtDraft.set(res.savedAt);
      return { ok: true, savedAt: res.savedAt };
    },
  });
  // Fråga innan sidan lämnas med osparade val eller mitt i en inspelning (inspelningen pausas medan frågan visas).
  // Medan det skickas/sparas (kommandot och omhämtningen efteråt) frågar vakten inte: annars varnar sidan för text som just
  // har skickats, innan fältet hunnit tömmas. Utan inspelning sparas utkastet först (trySave) – frågan visas bara om det inte gick.
  useUnsavedGuard(
    (dirty && !done && !save.pending) || recActive,
    recActive ? REC_LEAVE : undefined,
    recActive ? { onAsk: () => setHoldRec(true), onStay: () => setHoldRec(false) } : { trySave: () => autosave.flush() },
  );
  const forgetDraft = () => {
    formDraft.clear();
    devDraft.clear();
    baselineDraft.clear();
    idDraft.clear();
    savedAtDraft.clear();
    versionDraft.clear();
  };
  // "Börja om": formuläret nollställs men utkastets id behålls – nästa sparning skriver över samma utkast på servern
  // (aldrig ett andra utkast). Inget sparas förrän coachen skrivit något nytt: det tomma formuläret räknas som sparat läge.
  const restartDraft = () => {
    const blank = initialForm();
    setForm(blank);
    setDevRaw(EMPTY_DEV);
    setBaseline(JSON.stringify([blank, EMPTY_DEV]));
    setAttempt(null);
    setErrors({});
    formDraft.clear();
    devDraft.clear();
  };
  const goToDev = () => {
    const el = document.getElementById("dev-card");
    try {
      el?.scrollIntoView({ block: "start" });
    } catch {
      /* ignoreras */
    }
  };
  const doSave = async (approve: boolean) => {
    const e = validate(approve);
    setErrors({});
    setAttempt(approve);
    if (Object.keys(e).length) {
      // Felsammanfattningen vid knapparna läses upp; fokus till första fältet med fel.
      focusFirstError(document.getElementById("main"));
      return;
    }
    if (aiActive && !aiAllowed) {
      toast(AI_BLOCKED, "error");
      return;
    }
    // En pågående autosparning får bli klar först, så att godkännandet gäller samma utkast (aldrig två rader).
    await autosave.settle();
    // En fråga som inte ställs (veckomålet, Karims beslut 2026-12-09) loggas aldrig – ingen människa har sett förslaget.
    const decisionsLogged = approve && aiActive ? aiDecisionList().filter((x) => fieldAsked(x.field, askFollowUp, askNewGoal)) : [];
    const res = await save
      .run({
        caseId: c.caseId,
        checkInId: ciIdRef.current || undefined,
        expectedVersion: versionRef.current ?? undefined,
        data: buildData(),
        approve,
        deviation: deviationPayload(),
        aiDecisions: approve && aiActive ? decisionsLogged.map((x) => ({ field: x.field, decision: x.decision, suggested: x.suggested, final: x.final, changed: x.decision === "edited" })) : undefined,
      })
      .catch(() => null);
    if (!res) {
      toast("Mötesrapporten kunde inte sparas.", "error");
      return;
    }
    if (!res.ok) {
      if (res.error === "deviation_required") {
        setErrors({ devDescription: "Röd status kräver en avvikelse med åtgärd, ansvarig och uppföljningsdatum." });
        toast("Röd status kräver en avvikelse.", "error");
      } else if (res.error === "pnr") {
        // Personnummer i avvikelsens text: felet vid fältet (åtgärden om det är där, annars beskrivningen) och fokus dit.
        const text = res.message ?? DEVIATION_PNR_TEXT;
        setErrors(deviationHasPnr({ action: dev.action }) && !deviationHasPnr({ description: dev.description }) ? { devAction: text } : { devDescription: text });
        toast(text, "error");
        focusFirstError(document.getElementById("main"));
      } else if (res.error === "obstacle_pnr") {
        const text = res.message ?? DEVIATION_PNR_TEXT;
        setErrors({ otherObstacle: text });
        toast(text, "error");
        focusFirstError(document.getElementById("main"));
      } else if (res.error === "ai_not_allowed") toast(AI_BLOCKED, "error");
      else if (res.error === "approved" || res.error === "conflict" || res.error === "gone") toast(res.message ?? "Mötesrapporten kunde inte sparas.", "error");
      else toast("Mötesrapporten kunde inte sparas.", "error");
      return;
    }
    remember(res);
    if (!approve) {
      // Sparat läge: formuläret står kvar som sparat, och fortsatta ändringar sparas i samma utkast (id och version ligger
      // kvar i utkastminnet) – aldrig ett andra utkast. Efter en omladdning visas "Det finns ett sparat utkast".
      setBaseline(JSON.stringify([form, dev]));
      savedAtDraft.set(res.savedAt);
      autosave.markSaved(res.savedAt);
      setAttempt(null);
      toast("Utkastet är sparat. Du kan fortsätta senare.");
      return;
    }
    forgetDraft();
    const stopped = Date.now();
    setDone({ checkInId: res.checkInId, deviationId: res.deviationId, decisions: decisionsLogged, docSecs: Math.round((stopped - start) / 1000), stopped });
    toast("Mötesrapporten är godkänd.");
    scrollTop();
  };

  if (done) return <CheckInDone v={v} done={done} />;

  const ecOn = !!form.ecCount && form.ecCount !== "0";
  const aiBox = (f: AiField) => (method === "ai" && sugg ? <AiSuggestion field={f} s={sOf(f)} decision={decisions[f] ?? null} outcome={outcomeOf(f)} onDecide={decide} text={suggestionText} /> : null);
  /** AI-förslaget till vänster och coachens fält till höger (på bred skärm), annars under varandra. */
  const pair = (f: AiField, control: ReactNode) =>
    method === "ai" && sugg && sOf(f) ? (
      <div className="grid grid-cols-1 items-start gap-x-5 gap-y-3 min-[1100px]:grid-cols-2">
        {aiBox(f)}
        <Stack gap="sm">{control}</Stack>
      </div>
    ) : (
      control
    );
  const goalSuggestions = (v.options.goalsByPhase[Number(form.phase)] ?? []).filter((x) => x !== form.nextGoal);
  const goalQuestion = wg.followUp.ask ? `Nådde deltagaren målet ”${wg.followUp.goal}”?` : "";
  const in7 = addDays(today, 7);

  return (
    <Page title={TITLE} crumbs={caseCrumbs(c, TITLE)}>
      <Card>
        <CaseHeadView head={c} />
      </Card>
      {(formDraft.restored || devDraft.restored) && dirty && (
        <Notice tone="info" icon="edit" title="Ditt osparade utkast är återställt">
          <Button kind="ghost" icon="reset" onClick={restartDraft}>
            Börja om
          </Button>
        </Notice>
      )}

      {v.watch && (
        <Notice tone="info" icon="bell" title={`Påminnelse: ingen dokumenterad progression ${v.watch.streak === 1 ? "förra veckan" : `${v.watch.streak} veckor i rad`}`}>
          Orsak: {lc(v.watch.reason)} ({fmtWeekKey(v.watch.weekKey)}).
        </Notice>
      )}
      {draftElsewhere && (
        <Notice tone="warn" title={draftElsewhere.ai ? "Det finns en mötesrapport från AI att granska" : "Det finns ett sparat utkast"}>
          Möte {fmtDateTimeLong(draftElsewhere.heldAt)}.{" "}
          <Button kind="ghost" to={`/avstamning/${encodeURIComponent(c.caseId)}?avstamning=${encodeURIComponent(draftElsewhere.id)}`}>
            Öppna utkastet
          </Button>
        </Notice>
      )}

      <Card title="Indatasätt" icon="layers" actions={<BuildPhase fas={2} />}>
        <Stack>
          <Seg<Method>
            ariaLabel="Indatasätt"
            value={method}
            onValueChange={setMethod}
            options={[{ value: "manual", label: "Manuellt", icon: "edit" }, { value: "ai", label: "Med AI-stöd", icon: "sparkles" }]}
            busy={revoking}
          />
          {method === "ai" && prot && <Notice tone="critical" title="AI används inte för det här ärendet" />}
          {method === "ai" && !prot && !consentOk && (
            <ConsentPanel
              v={v}
              informed={consentInformed}
              setInformed={setConsentInformed}
              lang={consentLang}
              setLang={setConsentLang}
              pending={consent.pending}
              onAnswer={async (value) => {
                const res = await consent.run({ caseId: c.caseId, value, language: value === "given" ? consentLang : undefined }).catch(() => null);
                if (!res || !res.ok) {
                  toast(res && !res.ok && res.message ? res.message : "Samtycket kunde inte registreras.", "error");
                  return false;
                }
                toast(value === "given" ? `Samtycket är registrerat (textversion v1.0, ${fmtDate(today)}, informerad av ${user.name || "coachen"}).` : "Nejet är registrerat. Dokumentera manuellt.");
                return true;
              }}
            />
          )}
          {method === "ai" && !prot && consentOk && (
            <Stack>
              <Row gap="sm">
                <Badge tone="bluetone" icon="shield">
                  Samtycke registrerat{v.consent?.givenAt ? ` ${fmtDate(v.consent.givenAt)}` : ""}
                </Badge>
                <span className="text-body text-text-muted">
                  {v.consent ? `Version ${v.consent.textVersion}, informerad av ${v.consent.informedByName} på ${v.consent.language || "lättläst svenska"}.` : ""}
                </span>
                {!sugg && !proc && (
                  <Button
                    kind="ghost"
                    pending={revoking}
                    onClick={async () => {
                      setRevoking(true);
                      const res = await consent.run({ caseId: c.caseId, value: "revoked" }).catch(() => null);
                      // Låses upp i samma steg som bytet till Manuellt – coachens nästa val görs på det färdiga läget.
                      setRevoking(false);
                      if (res && res.ok) {
                        toast("Samtycket är återkallat. Dokumentera manuellt.");
                        setMethod("manual");
                      } else toast("Samtycket kunde inte återkallas.", "error");
                    }}
                  >
                    Deltagaren återkallar
                  </Button>
                )}
              </Row>
              {sugg ? (
                <AiSourceSummary
                  source={source}
                  heldAt={ci0?.ai ? ci0.heldAt : null}
                  aiMeta={aiMeta}
                  pending={pendingAi.length}
                  showTranscript={showTranscript}
                  setShowTranscript={setShowTranscript}
                  ciId={ciId}
                />
              ) : (
                <AiCapture
                  source={source}
                  setSource={setSource}
                  locked={recActive}
                  setLocked={setRecActive}
                  hold={holdRec}
                  proc={proc}
                  start={startProcessing}
                  onAudio={(a, src) => void captureAudio(a, src)}
                  recording={v.recording}
                  notesText={notesText}
                  setNotesText={setNotesText}
                  durationMin={Number(form.durationMin)}
                  today={today}
                />
              )}
            </Stack>
          )}
        </Stack>
      </Card>

      <Card title="Mötesrapporten" icon="clipboard">
        <div>
          {/* Avsnitten har inga nummer och ingen rubrik som upprepar fältets etikett (Karims designregel) – rubrik bara när avsnittet har flera fält. */}
          <Section>
            <FormGrid>
              <Field label="Datum" id="ci-date">
                <DateInput value={form.date} onValueChange={(x) => setF("date", x)} />
              </Field>
              <Field label="Längd" id="ci-dur">
                <Seg id="ci-dur" ariaLabel="Längd" value={form.durationMin} onValueChange={(x) => setF("durationMin", x)} options={["30", "45", "60", "90"].map((x) => ({ value: x, label: fmtDuration(Number(x)) }))} />
              </Field>
              <Field label="Sätt" id="ci-mode">
                <Seg id="ci-mode" ariaLabel="Sätt" value={form.mode} onValueChange={(x) => setF("mode", x)} options={MODE_OPTIONS} />
              </Field>
            </FormGrid>
          </Section>

          <AttendanceSection caseId={c.caseId} from={lastWeekFrom} to={form.date} today={today}>
            {repeated && (
              <Notice tone="warn" title="Upprepad ogiltig frånvaro">
                {repeated.count} ogiltiga frånvarotillfällen inom {repeated.withinDays} dagar.
              </Notice>
            )}
            {pair(
              "attendanceComment",
              <Field label="Kommentar om närvaron" id="ci-attc">
                <Input value={form.attendanceComment} onValueChange={(x) => setF("attendanceComment", x)} maxLength={200} />
              </Field>,
            )}
          </AttendanceSection>

          <Section>
            {pair(
              "phase",
              <Field label="Fas" id="ci-phase" required>
                <Seg id="ci-phase" ariaLabel="Fas" value={form.phase} onValueChange={(x) => setF("phase", x)} options={v.phases.map((p) => ({ value: String(p.no), label: `${p.no} ${p.name}` }))} />
              </Field>,
            )}
          </Section>

          {/* Veckomålet (Karims beslut 2026-12-09): valfritt och högst en gång per ISO-vecka, var fråga för sig. Har veckan redan ett svar i en godkänd mötesrapport visas svaret skrivskyddat i stället för frågan. */}
          <Section>
            {wg.followUp.ask
              ? pair(
                "goalStatus",
                // Etiketten är frågan med målet som följs upp (granskningen 2026-12-01) – målet hörs också med skärmläsare i knappgruppen.
                // Valfri: ett andra klick på det valda tömmer valet.
                <Field label={goalQuestion} id="ci-goal">
                  <Seg<Goal> id="ci-goal" ariaLabel={goalQuestion} value={form.goalStatus} onValueChange={(x) => setF("goalStatus", x)} onClear={() => setF("goalStatus", null)} options={GOAL_OPTIONS} />
                </Field>,
              )
              : wg.followUp.answered && <Kv items={[["Veckomål uppnått", GOAL_TEXT[wg.followUp.answered]]]} />}
            {wg.newGoal.ask ? (
              pair(
                "nextGoal",
                <>
                  <Field label="Nytt veckomål" id="ci-nextgoal">
                    <Input value={form.nextGoal} onValueChange={(x) => setF("nextGoal", x)} maxLength={140} />
                  </Field>
                  {goalSuggestions.length > 0 && (
                    <Chips label="Förslag på veckomål" items={goalSuggestions} onPick={(g) => setF("nextGoal", g)} />
                  )}
                </>,
              )
            ) : (
              <Kv items={[["Veckomål", wg.newGoal.answered]]} />
            )}
          </Section>

          <Section>
            {pair(
              "activitiesDone",
              <Field label="Genomförda aktiviteter" id="ci-acts">
                <Seg id="ci-acts" multi ariaLabel="Genomförda aktiviteter" value={form.activitiesDone} onValueChange={(x) => setF("activitiesDone", x)} options={v.options.activityTypes} />
              </Field>,
            )}
          </Section>

          <Section title="Arbetsgivarkontakter">
            {pair(
              "employerContacts",
              <Stack>
                <Field label="Antal" id="ci-ec" required error={shown.ec}>
                  <Seg<Ec> id="ci-ec" ariaLabel="Antal arbetsgivarkontakter" value={form.ecCount} onValueChange={(x) => setF("ecCount", x)} options={["0", "1", "2+"]} />
                </Field>
                {ecOn && (
                  <Field label="Typ" id="ci-ectype">
                    <Seg id="ci-ectype" multi ariaLabel="Typ av arbetsgivarkontakt" value={form.ecTypes} onValueChange={(x) => setF("ecTypes", x)} options={EC_TYPES.map((x) => ({ value: x, label: cap(x) }))} />
                  </Field>
                )}
              </Stack>,
            )}
          </Section>

          <Section>
            {/* Samlad status föreslås aldrig av AI (CLAUDE.md punkt 5) – valen säger vad Grön, Gul och Röd betyder. */}
            <Field label="Samlad status" id="ci-status" required error={shown.overallStatus}>
              <Seg<Rag> id="ci-status" ariaLabel="Samlad status" value={form.overallStatus} onValueChange={(x) => setF("overallStatus", x)} options={STATUS_OPTIONS} />
            </Field>
            {form.overallStatus === "red" && (
              <Card id="dev-card" title="Avvikelse" icon="alert">
                <Stack>
                  {devSuggestion && (
                    <AiBox className="border-dashed bg-vit">
                      <Row gap="sm">
                        <Badge tone="grey" icon="flag">
                          Flagga: upprepad ogiltig frånvaro
                        </Badge>
                      </Row>
                      <div className="text-body">
                        Förslag utifrån flaggan: ”{devSuggestion.description}” – {lc(devSuggestion.action)}
                      </div>
                      <div>
                        <Button
                          kind="secondary"
                          icon="copy"
                          onClick={() =>
                            setDev({
                              ...dev,
                              description: dev.description.trim() ? dev.description : devSuggestion.description,
                              action: dev.action.trim() ? dev.action : devSuggestion.action,
                            })
                          }
                        >
                          Använd förslaget från flaggan
                        </Button>
                      </div>
                    </AiBox>
                  )}
                  <Field label="Beskrivning" id="dev-desc" required error={shown.devDescription}>
                    <TextArea rows={2} value={dev.description} onValueChange={(x) => setDev({ ...dev, description: x })} maxLength={300} />
                  </Field>
                  <Field label="Åtgärd" id="dev-action" required error={shown.devAction}>
                    <TextArea rows={2} value={dev.action} onValueChange={(x) => setDev({ ...dev, action: x })} maxLength={300} />
                  </Field>
                  <FormGrid>
                    <Field label="Ansvarig" id="dev-owner" required error={shown.devOwner}>
                      <Select value={dev.ownerId} placeholder="Välj ansvarig" onValueChange={(x) => setDev({ ...dev, ownerId: x })} options={v.owners.map((o) => ({ value: o.id, label: o.name }))} />
                    </Field>
                    <Field label="Uppföljningsdatum" id="dev-follow" required error={shown.devFollow}>
                      <DateInput value={dev.followUpOn} onValueChange={(x) => setDev({ ...dev, followUpOn: x })} />
                      {dev.followUpOn !== in7 && (
                        <div className="flex flex-wrap gap-1.5">
                          <ChipButton onClick={() => setDev({ ...dev, followUpOn: in7 })}>Om en vecka: {fmtWeekday(in7)}</ChipButton>
                        </div>
                      )}
                    </Field>
                  </FormGrid>
                  {/* Följden för kommunen står i valet (granskningen 2026-12-01) – inte som hjälptext. */}
                  <Field label="Behöver kommunen fatta ett beslut?" id="dev-cust" required error={shown.devCust}>
                    <Seg<"yes" | "no">
                      id="dev-cust"
                      ariaLabel="Behöver kommunen fatta ett beslut?"
                      value={dev.needsCustomerDecision}
                      onValueChange={(x) => setDev({ ...dev, needsCustomerDecision: x })}
                      options={[{ value: "yes", label: "Ja – handläggaren får en uppgift" }, { value: "no", label: "Nej" }]}
                    />
                  </Field>
                </Stack>
              </Card>
            )}
          </Section>

          <Section>
            {pair(
              "obstacles",
              <>
                <Field label="Hinder" id="ci-obst">
                  <Seg id="ci-obst" multi ariaLabel="Hinder" value={form.obstacles} onValueChange={setObstacles} options={v.options.obstacles} />
                </Field>
                {/* Annat hinder (Karims beslut 2026-12-02): rutan visas när Annat är valt och töms när Annat väljs bort. */}
                {form.obstacles.includes(OTHER_OBSTACLE) && (
                  <Field label="Annat hinder" id="ci-obst-other" error={shown.otherObstacle}>
                    <Input
                      value={form.otherObstacle}
                      onValueChange={(x) => {
                        setF("otherObstacle", x);
                        if (errors.otherObstacle) {
                          setErrors((e) => {
                            const n = { ...e };
                            delete n.otherObstacle;
                            return n;
                          });
                        }
                      }}
                      maxLength={OTHER_OBSTACLE_MAX}
                    />
                  </Field>
                )}
              </>,
            )}
          </Section>

          <Section>
            {pair(
              "note",
              <Field label="Anteckning" id="ci-note">
                <TextArea rows={3} value={form.note} onValueChange={(x) => setF("note", x)} maxLength={500} />
              </Field>,
            )}
            <div className="text-right text-body text-text-muted">{form.note.length} av 500 tecken</div>
            {!prot && (
              <VoiceNotesForCheckIn
                caseId={c.caseId}
                highlightId={rostId}
                onUse={(text) => {
                  setForm((f) => ({ ...f, note: (f.note.trim() ? `${f.note.trim()}\n${text}` : text).slice(0, 500) }));
                  toast("Texten är tillagd i anteckningen. Läs och korta den vid behov.");
                }}
              />
            )}
          </Section>
        </div>
      </Card>

      {devMissing.length > 0 && (
        <Notice tone="critical" title="Stopp: röd status kräver en avvikelse">
          Det saknas: {devMissing.join(", ")}.
          <div className="mt-2">
            <Button kind="secondary" icon="chevron-up" onClick={goToDev}>
              Gå till avvikelsen
            </Button>
          </div>
        </Notice>
      )}
      <ErrorSummary items={summary} title={attempt ? "Mötesrapporten kan inte godkännas ännu" : "Rätta det här innan du sparar"} />
      {/* Knapparna ligger kvar längst ned på skärmen medan man fyller i formuläret. */}
      <div data-print="hide" className="sticky bottom-0 z-10 -mx-1 border-t border-ljusgra bg-vit px-1 py-2.5 shadow-[0_-6px_12px_-8px_rgb(30_37_43/0.25)]">
        {/* Smal skärm: knapparna staplas i full bredd så att "Godkänn mötesrapporten" aldrig klipps. Ingen tickande klocka – dokumentationstiden står i kvittot. */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex flex-wrap gap-2 max-[560px]:w-full max-[560px]:flex-col max-[560px]:[&>button]:w-full">
            <Button kind="primary" size="lg" icon="check" pending={save.pending} onClick={() => void doSave(true)}>
              Godkänn mötesrapporten
            </Button>
            <Button kind="secondary" icon="file" pending={save.pending} onClick={() => void doSave(false)}>
              Spara utkast
            </Button>
            {/* Avbryt (Karims beslut 2026-12-02): sparar det osparade och frågar Behåll utkastet / Ta bort utkastet. Inte medan mötet
                spelas in eller tolkas – då frågar vakten (inspelningen stoppas och försvinner) när sidan lämnas. */}
            {!recActive && !proc && <MeetingCancel
              caseId={c.caseId}
              title="Avbryt mötesrapporten?"
              flush={() => autosave.flush()}
              hasDraft={() => !!ciIdRef.current}
              // Samma regel som servern: inte när kommunen har fått en uppgift om utkastets avvikelse.
              canDiscard={() => !lockedRef.current}
              savedAt={autosave.savedAt}
              discard={async () => {
                const id = ciIdRef.current;
                const version = versionRef.current;
                if (!id || version == null) return false;
                // Versionen som skärmen senast sparade (efter Avbryts sparning): en kollegas nyare ändringar tas aldrig bort.
                const res = await discard.run({ caseId: c.caseId, checkInId: id, expectedVersion: version }).catch(() => null);
                if (!res || !res.ok) {
                  toast(res && !res.ok && res.message ? res.message : "Utkastet kunde inte tas bort.", "error");
                  return false;
                }
                toast("Utkastet är borttaget.");
                return true;
              }}
              forget={forgetDraft}
              pending={save.pending}
            />}
          </div>
          <AutosaveStatus state={autosave.state} savedAt={autosave.savedAt} invalidText={autosave.invalidText} />
        </div>
      </div>
    </Page>
  );
}

// ---------------------------------------------------------------- Delar av formuläret
/** Ett avsnitt i mötesrapporten: linje mellan avsnitten, rubrik bara när avsnittet har flera fält (inga nummer). */
function Section({ title, extra, children }: { title?: string; extra?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5 border-b border-ljusgra py-4 first:pt-0 last:border-b-0 last:pb-0">
      {title && (
        <h3 className="m-0 flex flex-wrap items-center gap-x-2 text-body font-extrabold">
          <span>{title}</span>
          {extra}
        </h3>
      )}
      {children}
    </div>
  );
}

/** Sektion 2: närvaron senaste veckan fram till avstämningens datum (från närvaroregistreringen). */
function AttendanceSection({ caseId, from, to, today, children }: { caseId: string; from: string | null; to: string; today: string; children?: ReactNode }) {
  const q = useQuery(checkInAttendance, from && to ? { caseId, date: to } : null);
  const att = q.data;
  return (
    <Section title="Närvaro senaste veckan" extra={<span className="font-normal text-text-muted">{from ? `${fmtDateShort(from)}–${fmtDateShort(to)}` : "–"}</span>}>
      {att && (
        <Row gap="sm">
          {/* Nollor döljs – bara "närvarande" visas alltid, så att raden inte blir fyra nollor. */}
          <Badge tone="blue" icon="check-circle">
            {att.present} närvarande
          </Badge>
          {att.late > 0 && (
            <Badge tone="grey" icon="clock">
              {att.late} sen
            </Badge>
          )}
          {att.absentValid > 0 && (
            <Badge tone="outline" icon="minus-circle">
              {att.absentValid} giltig frånvaro
            </Badge>
          )}
          {att.absentInvalid > 0 && (
            <Badge tone="red" icon="x-circle">
              {att.absentInvalid} ogiltig frånvaro
            </Badge>
          )}
          {att.unregistered > 0 && (
            // Kontur och ring (som närvarosidan): rött är bara för det som brådskar.
            <Badge tone="outline" icon="circle">
              {att.unregistered} ej registrerade
            </Badge>
          )}
          {att.rate != null ? (
            <span className="text-body text-text-muted">{`Närvarograd ${pct(att.rate, 0)} av ${att.planned} planerade`}</span>
          ) : att.unregistered === 0 ? (
            <span className="text-body text-text-muted">Inga passerade tillfällen</span>
          ) : null}
        </Row>
      )}
      {att && att.unregistered > 0 && (
        <div>
          <Button kind="ghost" icon="check-square" to={`/narvaro?vecka=${monday(to) === monday(today) ? "denna" : "forra"}`}>
            Registrera närvaron först
          </Button>
        </div>
      )}
      {children}
    </Section>
  );
}

// ---------------------------------------------------------------- AI-förslag
function AiSuggestion({
  field, s, decision, outcome, onDecide, text,
}: {
  field: AiField;
  s: AiFieldSuggestion<unknown> | undefined;
  decision: Clicked | null;
  outcome: Outcome | null;
  onDecide: (f: AiField, d: Clicked) => void;
  text: (f: AiField, v: unknown) => string;
}) {
  if (!s) return null;
  const label = `AI-förslag för ${FIELD_LABEL[field].toLowerCase()}`;
  if (s.noEvidence) {
    return (
      <div role="group" aria-label={label}>
        <AiBox className="border-dashed bg-vit">
          <Row gap="sm">
            <AiTag />
          </Row>
          <div className="font-bold">Framgår inte</div>
          {/* Citatet bara när det säger något mer än "Framgår inte". */}
          {s.quote && !/^Framgår inte/.test(s.quote) ? <div className="text-body text-text-muted">{s.quote}</div> : null}
        </AiBox>
      </div>
    );
  }
  const badge = !decision ? null : outcome === "rejected" ? (
    <Badge tone="outline" icon="x">
      Avvisat
    </Badge>
  ) : outcome === "edited" ? (
    <Badge tone="bluetone" icon="edit">
      Ändrat
    </Badge>
  ) : decision === "edit" ? (
    <Badge tone="outline" icon="edit">
      Oförändrat
    </Badge>
  ) : (
    <Badge tone="bluetone" icon="check">
      Accepterat
    </Badge>
  );
  return (
    <div role="group" aria-label={label}>
      <AiBox>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <AiTag />
          {badge}
        </div>
        <div data-testid="ai-forslag-varde" className="font-bold">
          {text(field, s.value)}
        </div>
        <Evidence quote={s.quote} t={s.t} />
        <Row gap="sm">
          <Button kind={decision === "accepted" ? "primary" : "secondary"} icon="check" ariaPressed={decision === "accepted"} onClick={() => onDecide(field, "accepted")}>
            Acceptera
          </Button>
          <Button kind={decision === "edit" ? "primary" : "secondary"} icon="edit" ariaPressed={decision === "edit"} onClick={() => onDecide(field, "edit")}>
            Ändra
          </Button>
          <Button kind={decision === "rejected" ? "primary" : "ghost"} icon="x" ariaPressed={decision === "rejected"} onClick={() => onDecide(field, "rejected")}>
            Avvisa
          </Button>
        </Row>
      </AiBox>
    </div>
  );
}

// ---------------------------------------------------------------- Samtycke
/**
 * Information och registrering av samtycke till inspelning och AI (SPEC §8.1 punkt 2). Frivilligheten som layout, inte som text
 * (granskningen 2026-12-01): efter ett nej eller ett återkallat samtycke frågar coachen inte igen. Frågan ligger då bakom knappen
 * "Deltagaren vill ändra sitt svar" – ett steg som bara tas när deltagaren själv tar upp det. Rubriken säger hur informationen ges.
 */
function ConsentPanel({
  v, informed, setInformed, lang, setLang, pending, onAnswer,
}: {
  v: Ok;
  informed: boolean;
  setInformed: (x: boolean) => void;
  lang: string;
  setLang: (x: string) => void;
  pending: boolean;
  /** true när svaret är registrerat. */
  onAnswer: (value: "given" | "declined") => Promise<boolean>;
}) {
  const status = v.aiConsent;
  const answered = status === "declined" || status === "revoked";
  const [asking, setAsking] = useState(!answered);
  // Stängs frågan (eller registreras ett nytt nej) börjar nästa gång från en tom kryssruta.
  const close = () => {
    setInformed(false);
    setAsking(false);
  };
  const answer = async (value: "given" | "declined") => {
    if ((await onAnswer(value)) && value === "declined") close();
  };
  return (
    <Stack>
      {/* Läget som status – samtyckestexten nedan och kryssrutan är det deltagaren och coachen behöver (Karims designregel). */}
      <Notice tone="warn" title="Samtycke saknas">
        {status === "declined"
          ? `Deltagaren sa nej${v.consent?.declinedAt ? ` ${fmtDate(v.consent.declinedAt)}` : ""}.`
          : status === "revoked"
            ? "Deltagaren har återkallat sitt samtycke."
            : undefined}
      </Notice>
      {answered && (
        <Row>
          <Button
            kind="secondary"
            icon={asking ? "chevron-up" : "refresh"}
            aria-expanded={asking}
            aria-controls={asking ? "cons-ask" : undefined}
            onClick={() => {
              if (asking) close();
              else {
                // Alltid från en tom kryssruta – också efter ett ja som sedan återkallades i samma besök.
                setInformed(false);
                setAsking(true);
                focusSoon("cons-ask");
              }
            }}
          >
            Deltagaren vill ändra sitt svar
          </Button>
        </Row>
      )}
      {asking && (
        <div id="cons-ask" tabIndex={-1} className="flex flex-col gap-4 outline-none">
          <div className="flex flex-col gap-1.5 border-l-4 border-bla bg-vit px-3.5 py-2.5">
            <span className="text-label font-bold tracking-[0.09em] text-text-muted uppercase">Läs upp eller ge informationen i skrift</span>
            <p>Vi vill spela in samtalet. Då kan din coach skriva anteckningarna snabbare.</p>
            <p>Ljudet raderas direkt när det har skrivits ut. Texten raderas när din coach har godkänt anteckningarna.</p>
            <p>Det är frivilligt. Du kan säga nej eller ändra dig när du vill. Ett nej påverkar inte ditt stöd.</p>
          </div>
          <Field label="Språk för informationen" id="cons-lang">
            <Seg id="cons-lang" ariaLabel="Språk för informationen" value={lang} onValueChange={setLang} options={CONSENT_LANGS.map((x) => ({ value: x, label: cap(x) }))} />
          </Field>
          <Check id="cons-informed" checked={informed} onCheckedChange={setInformed}>
            Jag har informerat deltagaren och deltagaren har förstått informationen.
          </Check>
          <Row>
            <Button kind="primary" icon="check" disabled={!informed} pending={pending} onClick={() => void answer("given")}>
              Deltagaren säger ja
            </Button>
            <Button kind="secondary" icon="x" disabled={!informed} pending={pending} onClick={() => void answer("declined")}>
              Deltagaren säger nej
            </Button>
          </Row>
        </div>
      )}
    </Stack>
  );
}

// ---------------------------------------------------------------- Inspelning och bearbetning
/**
 * Val av underlag och bearbetning. Spela in samtalet (webbläsarens mikrofon, i prototypen går det också att simulera) eller
 * ladda upp en ljudfil – ljudet transkriberas och raderas direkt. Teams-transkript och inklistrade anteckningar som förut.
 */
function AiCapture({
  source, setSource, locked, setLocked, hold, proc, start, onAudio, recording, notesText, setNotesText, durationMin, today,
}: {
  source: AiSource;
  setSource: (s: AiSource) => void;
  /** En inspelning pågår – källan kan inte bytas. */
  locked: boolean;
  setLocked: (x: boolean) => void;
  /** Pausa inspelningen (frågan om att lämna sidan visas). */
  hold: boolean;
  proc: Proc | null;
  start: (s: AiSource) => void;
  onAudio: (audio: RecordedAudio, src: "recording" | "upload") => void;
  recording: Ok["recording"];
  notesText: string;
  setNotesText: (x: string) => void;
  durationMin: number;
  today: string;
}) {
  // Felet "Skriv minst 20 tecken." vid anteckningarna (före de tidiga return-satserna – hookar anropas alltid).
  const [notesErr, setNotesErr] = useState<string | null>(null);
  if (proc) {
    return (
      <ProcessSteps title={proc.steps.length > 2 ? "Inspelningen bearbetas" : "Underlaget tolkas"} steps={proc.steps} current={proc.i} />
    );
  }
  const maxSeconds = Math.max(60, recording.maxMinutes * 60);
  // AI av (produktion utan leverantör, beslut 2026-10-08): ingen källa att välja – klartext och den manuella vägen.
  if (recording.block === "ai_off") {
    return (
      <Notice tone="warn" title="Tal till text är inte kopplat ännu" />
    );
  }
  const blocked =
    !recording.allowed && (source === "recording" || source === "upload") ? (
      <Notice tone="warn" title="Inspelning används inte">
        {recording.blockText}
      </Notice>
    ) : null;
  return (
    <Stack>
      <Field label="Källa" id="ai-src">
        <Seg<AiSource>
          id="ai-src"
          ariaLabel="Källa"
          value={source}
          onValueChange={(x) => {
            if (!locked) setSource(x);
          }}
          options={(Object.entries(SOURCE) as [AiSource, (typeof SOURCE)[AiSource]][]).map(([k, x]) => ({ value: k, label: x.choose, icon: x.icon, disabled: locked && k !== source }))}
        />
      </Field>
      {source === "recording" &&
        (blocked ?? (
          <Stack gap="sm">
            {/* Ingen förklarande text runt inspelningen (Karims designregel) – prototypen har kvar knappen Simulera en inspelning. */}
            <Recorder
              idPrefix="ci-rec"
              maxSeconds={maxSeconds}
              onActiveChange={setLocked}
              hold={hold}
              texts={{ stop: "Stoppa och tolka", simulateNote: "" }}
              onRecorded={(a) => onAudio(a, "recording")}
            />
          </Stack>
        ))}
      {source === "upload" &&
        (blocked ?? (
          <Stack gap="sm">
            <Recorder
              idPrefix="ci-up"
              record={false}
              upload
              maxSeconds={maxSeconds}
              texts={{ fileLabel: "Ljudfil", fileButton: "Ladda upp och tolka" }}
              onRecorded={(a) => onAudio(a, "upload")}
            />
            <DemoNote>
              <span className="flex flex-col items-start gap-2">
                <Button
                  kind="secondary"
                  icon="paperclip"
                  onClick={() =>
                    onAudio(
                      { blob: null, mimeType: "audio/mp4", durationSec: null, bytes: durationMin * 60 * 4000, simulated: true, source: "file", fileName: `avstamning_${today}.m4a` },
                      "upload",
                    )
                  }
                >
                  Använd exempelfil
                </Button>
              </span>
            </DemoNote>
          </Stack>
        ))}
      {source === "teams" && (
        <Stack gap="sm">
          <div>
            <Button kind="primary" icon="video" onClick={() => start("teams")}>
              Hämta transkript från Teams
            </Button>
          </div>
        </Stack>
      )}
      {source === "notes" && (
        <Stack gap="sm">
          {/* Minst 20 tecken: felet vid fältet när coachen trycker Tolka (ingen avstängd knapp och ingen hjälptext). */}
          <Field label="Anteckningar från mötet" id="ai-notes" error={notesErr}>
            <TextArea
              rows={4}
              value={notesText}
              onValueChange={(x) => {
                setNotesText(x);
                if (notesErr && x.trim().length >= 20) setNotesErr(null);
              }}
              maxLength={3000}
            />
          </Field>
          <div>
            <Button
              kind="primary"
              icon="sparkles"
              onClick={() => {
                if (notesText.trim().length < 20) setNotesErr("Skriv minst 20 tecken.");
                else start("notes");
              }}
            >
              Tolka anteckningarna
            </Button>
          </div>
        </Stack>
      )}
    </Stack>
  );
}

/** Sammanfattning av AI-körningen och dataminimeringen (ljud och råtranskript). */
function AiSourceSummary({
  source, heldAt, aiMeta, pending, showTranscript, setShowTranscript, ciId,
}: {
  source: AiSource;
  heldAt: string | null;
  aiMeta: AiMeta | null;
  pending: number;
  showTranscript: boolean;
  setShowTranscript: (x: boolean) => void;
  ciId: string | null;
}) {
  const src = SOURCE[source] ?? SOURCE.recording;
  const info = useQuery(aiRunInfo, aiMeta?.runId ? { runId: aiMeta.runId } : null);
  const transcript = aiMeta?.transcript ?? [];
  return (
    <Stack>
      <Row gap="sm">
        <AiTag>Mötesrapport – utkast från AI</AiTag>
        <span className="font-bold">
          {src.label}
          {heldAt ? ` · ${fmtDateTimeLong(heldAt)}` : ""}
        </span>
        {info.data && info.data.provider !== "simulated" && <span className="text-body text-text-muted">{PROVIDER_TEXT}</span>}
      </Row>
      {/* Testmiljön: den simulerade AI-leverantören ger påhittad text (beslut 2026-10-07, synpunkt #8). */}
      {info.data?.provider === "simulated" && <SimulatedAiNotice who="you" />}
      <Timeline
        items={[
          src.audio
            ? { icon: "trash", filled: true, title: "Ljudet är raderat", sub: aiMeta?.audioDeletedAt ? `${fmtDateTimeLong(aiMeta.audioDeletedAt)} – direkt efter transkriberingen` : "Direkt efter transkriberingen" }
            : { icon: "info", title: "Inget ljud" },
          { icon: "file", title: "Råtranskriptet raderas när du godkänner", sub: aiMeta?.deleteBy ? `Senast ${fmtDate(aiMeta.deleteBy)}` : "" },
          { icon: "check", title: pending > 0 ? `${pending} förslag väntar på ditt beslut` : "Alla förslag är granskade" },
        ]}
      />
      {transcript.length > 0 && (
        <Stack gap="sm">
          <div>
            <Button kind="ghost" icon={showTranscript ? "eye-off" : "eye"} ariaPressed={showTranscript} onClick={() => setShowTranscript(!showTranscript)}>
              {showTranscript ? "Dölj råtranskriptet" : "Visa råtranskriptet"}
            </Button>
          </div>
          {showTranscript && <TranscriptPanel ciId={ciId} transcript={transcript} />}
          {showTranscript && <span className="text-body text-text-muted">Visningen är loggad.</span>}
        </Stack>
      )}
    </Stack>
  );
}

const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

/** Råtranskriptet. Visningen loggas i revisionsloggen (CLAUDE.md punkt 3). */
function TranscriptPanel({ ciId, transcript }: { ciId: string | null; transcript: AiMeta["transcript"] }) {
  const log = useCommand(auditView);
  useAuditView(`transcript.view:${ciId ?? "ny"}`, () => log.run({ action: "transcript.view", entity: "check_in", entityId: ciId }).catch(() => undefined));
  return (
    <div data-testid="ratranskript" tabIndex={0} aria-label="Råtranskript" className="flex max-h-[260px] flex-col gap-1.5 overflow-y-auto rounded-mb border border-ljusgra px-3 py-2.5 text-body">
      {transcript.map((x, i) => (
        <div key={i}>
          {x.t != null && <span className="mr-2 font-bold tabular-nums">{mmss(x.t)}</span>}
          <b>{x.who}:</b> {x.text}
        </div>
      ))}
    </div>
  );
}

// ================================================================ Kvittot efter godkännandet
/** Efter godkännande: sammanfattning, dataminimering och "Kalla kommunen till uppföljning". */
function CheckInDone({ v, done }: { v: Ok; done: Done }) {
  const q = useQuery(checkInReceipt, { caseId: v.head.caseId, checkInId: done.checkInId, deviationId: done.deviationId });
  const r = q.data;
  if (!r) return <PageState title="Mötesrapporten är godkänd" error={q.error} onRetry={() => void q.refetch()} />;
  if (r.kind === "gate") return <GateView gate={r.gate} title={TITLE} listPath="/avstamning" />;
  return <Receipt v={v} r={r} done={done} />;
}

function Receipt({ v, r, done }: { v: Ok; r: Extract<CheckInReceipt, { kind: "ok" }>; done: Done }) {
  const call = useCommand(deviationCallCustomer);
  const ref = r.referrer;
  const [proposed, setProposed] = useState(r.proposedAt);
  const template = (at: string) =>
    `Hej${ref.name ? ` ${ref.name.split(" ")[0]}` : ""}! Mötet för ärende ${r.caseNumber} visar att planen behöver ses över. Jag föreslår ett uppföljningsmöte ${
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at) ? fmtDateTimeLong(at) : "en tid som passar dig"
    } hos oss i ${r.location}. Svara gärna här om tiden passar eller föreslå en annan. Hälsningar ${r.coachName}, Miljonbemanning`;
  const [edited, setEdited] = useState<string | null>(null);
  const body = edited ?? template(proposed);
  const [sent, setSent] = useState(false);
  const count = (k: Outcome) => done.decisions.filter((x) => x.decision === k).length;
  const m = Math.floor(done.docSecs / 60);
  const s = done.docSecs % 60;
  const ci = r.checkIn;
  const dv = r.deviation;
  const persp = customerPerspective(ref);
  const phaseText = (val: unknown) => `Fas ${Number(val)} · ${v.phases.find((p) => p.no === Number(val))?.name ?? ""}`;
  const text = (field: AiField, val: unknown): string => {
    if (val == null) return "Framgår inte";
    if (field === "goalStatus") return GOAL_TEXT[val as Goal] ?? String(val);
    if (field === "phase") return phaseText(val);
    if (field === "activitiesDone" || field === "obstacles") return (val as string[]).length ? (val as string[]).join(", ") : "Inga";
    if (field === "employerContacts") return ecText(val as { count: string; types: string[] });
    return String(val);
  };
  const send = async () => {
    if (!dv) return;
    const res = await call.run({ caseId: v.head.caseId, deviationId: dv.id, body: body.trim(), proposedAt: proposed }).catch(() => null);
    if (!res || !res.ok) {
      toast(res && !res.ok && res.message ? res.message : "Mötesförfrågan kunde inte skickas.", "error");
      return;
    }
    setSent(true);
    toast("Mötesförfrågan är skickad till kommunen.");
  };
  return (
    <Page title="Mötesrapporten är godkänd" crumbs={caseCrumbs({ caseId: v.head.caseId, caseNumber: r.caseNumber }, TITLE)}>
      <Grid cols={3}>
        <Kpi label="Dokumentationstid" value={`${m} min ${String(s).padStart(2, "0")} s`} sub={m < 5 ? "Under målet 5 min" : "Över målet 5 min"} tone={m < 5 ? undefined : "watch"} />
        <Kpi label="Samlad status" value={<Status value={ci?.overallStatus ?? null} short />} sub={ci?.phaseLabel ?? ""} />
        <Kpi
          label="AI-förslag"
          value={done.decisions.length ? `${count("accepted")} / ${count("edited")} / ${count("rejected")}` : "–"}
          sub={done.decisions.length ? "accepterade / ändrade / avvisade" : "Manuell dokumentation"}
        />
      </Grid>
      {done.decisions.length > 0 && (
        <Card title="Loggade AI-beslut" icon="check-square" flush>
          <List>
            {done.decisions.map((x) => (
              <div key={x.field} className="flex min-w-0 flex-wrap items-start gap-3 border-b border-ljusgra px-[18px] py-3 last:border-b-0">
                <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
                  <div className="font-bold">{FIELD_LABEL[x.field]}</div>
                  <div className="text-body text-text-muted">
                    Förslag: {text(x.field, x.suggested)}
                    {x.decision === "edited" ? ` · Sparat: ${text(x.field, x.final)}` : ""}
                  </div>
                </div>
                <div className="flex flex-none">
                  <Badge tone={x.decision === "rejected" ? "outline" : "bluetone"} icon={x.decision === "rejected" ? "x" : x.decision === "edited" ? "edit" : "check"}>
                    {OUTCOME_LABEL[x.decision]}
                  </Badge>
                </div>
              </div>
            ))}
          </List>
        </Card>
      )}
      {ci?.ai && (
        <Card title="Dataminimering" icon="shield">
          <Timeline
            items={[
              ci.ai.audioDeletedAt
                ? { icon: "trash", filled: true, title: "Ljudet raderades direkt efter transkriberingen", sub: fmtDateTimeLong(ci.ai.audioDeletedAt) }
                : { icon: "info", title: "Inget ljud användes" },
              { icon: "trash", filled: true, title: "Råtranskriptet raderades vid godkännandet", sub: ci.ai.rawTranscriptDeletedAt ? fmtDateTimeLong(ci.ai.rawTranscriptDeletedAt) : "" },
            ]}
          />
        </Card>
      )}
      {dv && (
        <Card tone="red" title="Avvikelse skapad" icon="alert">
          <Stack>
            <Kv
              items={[
                ["Beskrivning", dv.description],
                ["Åtgärd", dv.action],
                ["Ansvarig", dv.ownerName],
                ["Uppföljning", fmtDate(dv.followUpOn)],
                ["Beslut från kommunen", dv.needsCustomerDecision ? "Behövs" : "Behövs inte"],
              ]}
            />
            {dv.needsCustomerDecision && dv.taskCreated && (
              <p className="text-body">Handläggaren {ref.name ?? ""} har fått en uppgift i portalen om att beslutet behövs.</p>
            )}
            {!sent ? (
              <Stack>
                <span className="text-label font-extrabold tracking-[0.1em] uppercase">Kalla kommunen till uppföljning</span>
                <Kv items={[["Till", ref.name ? `${ref.name}${ref.unit ? `, ${ref.unit}` : ""}` : "Handläggaren"]]} />
                <FormGrid>
                  <Field label="Föreslagen tid" id="call-at">
                    <DateTimeInput value={proposed} onValueChange={setProposed} />
                  </Field>
                </FormGrid>
                <Field label="Meddelande" id="call-body">
                  <TextArea rows={4} value={body} onValueChange={setEdited} maxLength={800} />
                </Field>
                <Row>
                  <Button kind="primary" icon="send" disabled={!body.trim() || !proposed} pending={call.pending} onClick={() => void send()}>
                    Kalla kommunen till uppföljning
                  </Button>
                </Row>
              </Stack>
            ) : (
              <Stack>
                <Notice tone="ok" title="Mötesförfrågan är skickad">
                  Föreslagen tid: {fmtDateTimeLong(proposed)}.
                </Notice>
                <Row>
                  <Persp role={persp.role} userId={persp.userId} to={`/portal/deltagare/${encodeURIComponent(v.head.caseId)}`} label="Se mötesförfrågan som kommunen" />
                </Row>
              </Stack>
            )}
          </Stack>
        </Card>
      )}
      <Row>
        <Button kind="primary" icon="calendar" to="/min-vecka">
          Till Min vecka
        </Button>
        <Button kind="secondary" to={`/arenden/${encodeURIComponent(v.head.caseId)}?flik=avstamningar`}>
          Öppna deltagarkortet
        </Button>
      </Row>
    </Page>
  );
}
