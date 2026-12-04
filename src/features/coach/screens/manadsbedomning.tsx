"use client";
// Månadsbedömning (/manadsbedomning/:caseId?manad=2027-01) – progressionsnivå 0–3 per progressionsområde, konkret observation
// från avtalets nivå, samlad status och plan för nästa månad. Karims beslut 2026-12-02: AI-utkastets observation och kontrollerade
// nivåförslag (1–3 med citat) är ifyllda automatiskt och märkta "Ifyllt automatiskt från AI-utkastet – kontrollera", med "Källor"
// under området (internt – aldrig i månadsrapporten). Coachen ändrar det som inte stämmer och godkänner. Automatisk månadsbedömning (Karims beslut 2026-10-22): allt är
// ifyllt när sidan öppnas – varje område har progressionsnivå 0 "Automatiskt – inget belägg" tills coachen väljer eller godtar
// ett AI-förslag (progressionsnivå 1–3 med citat, källa och dag – "Godta", "Godta alla AI-förslag"), samlad status kommer från coachens
// senaste godkända mötesrapport, sammanfattningen och planen är ifyllda och märkta "Ifyllt automatiskt – kontrollera" tills
// coachen ändrar dem. Godkänn kräver kryssrutan "Jag har gått igenom bedömningen" (kryssrutan och Godkänn i en knapprad som följer
// med längst ned; Godkänn utan kryss ger felet vid kryssrutan – UX-genomgången, paket 1, C10). Port av prototypens coach.manad. Utkastet sparas automatiskt på servern (useAutosave, beslut 2026-10-02): 2 s efter
// senaste ändringen, när sidan lämnas och när den döljs – samma kommando som "Spara utkast" (autosave: true, en loggrad per
// besök). Godkända bedömningar sparas aldrig automatiskt.
import { useEffect, useRef, useState } from "react";
import { AUTOSAVE_ASSESSMENT } from "@/api/invalidation";
import { pct, plural } from "@/core/format";
import { DEVIATION_PNR_TEXT, deviationHasPnr } from "@/core/deviations";
import { autoApprovedText } from "@/core/auto-approve";
import { isAutoObservation } from "@/core/monthly-prefill";
import { addMonths, fmtDateShort, fmtDateTime, fmtWeekday, MONTHS, monthName } from "@/core/time";
import { newEditSession, useAutosave, type AutosaveResult } from "@/shell/autosave";
import { useCommand, useQuery } from "@/shell/backend";
import { dropStaleDraft, useDraft, useDraftMemory, useUnsavedGuard } from "@/shell/guard";
import type { ScreenProps } from "@/shell/routes";
import {
  AiBox, AiTag, AutosaveStatus, Badge, Button, Card, Check, cn, Field, Grid, Icon, Input, Kpi, Notice, Page, Row, Seg, Select, Split, Stack, Status,
  STATUS_ICON, STATUS_TEXT, Table, TextArea, toast, type SegOption,
} from "@/ui";
import { appendToSummary, ASSESSMENT_SUMMARY_MAX, assessmentPage, assessmentSave, canAppendToSummary, deviationSave, minVecka, monthlyDraft, noteInSummary, type AssessmentPage } from "../api";
import { breakable, CaseHeadView, caseCrumbs, CasePicker, Chips, customerPerspective, GateView, PageState, Persp, ToCaseButton, useCaseView } from "./shared";

type Ok = Extract<AssessmentPage, { kind: "ok" }>;
type Rag = "green" | "yellow" | "red";
type Level = 0 | 1 | 2 | 3;
const STATUS_OPTIONS: SegOption<Rag>[] = (["green", "yellow", "red"] as const).map((v) => ({ value: v, label: STATUS_TEXT[v], icon: STATUS_ICON[v], tone: v }));
const monShort = (mk: string) => MONTHS[Number(mk.slice(5, 7)) - 1];

export function ManadsbedomningScreen({ params, query }: ScreenProps) {
  const month = query.get("manad") || undefined;
  if (!params.caseId) {
    return (
      <CasePicker
        kind="manad"
        month={month}
        title={(m) => `Månadsbedömning ${monthName(m)}`}
        actions={(x) => (
          <Badge tone="plan" icon="clock" title={x.monthDueNote}>
            Förslag: senast {fmtWeekday(x.monthDueAt)}
          </Badge>
        )}
        basePath="/manadsbedomning"
        actionLabel="Bedöm"
      />
    );
  }
  return <Manad caseId={params.caseId} month={month} />;
}

function Manad({ caseId, month }: { caseId: string; month?: string }) {
  const q = useQuery(assessmentPage, { caseId, month });
  const v = q.data;
  // Appen: AI-utkastet skrivs i bakgrunden – hämta om vyn tills det är klart.
  const running = v?.kind === "ok" && v.aiDraft?.status === "running";
  useEffect(() => {
    if (!running) return undefined;
    const t = setTimeout(() => void q.refetch(), 2000);
    return () => clearTimeout(t);
  }, [running, q]);
  const title = month ? `Månadsbedömning ${monthName(month)}` : "Månadsbedömning";
  if (!v) return <PageState title={title} error={q.error} onRetry={() => void q.refetch()} />;
  if (v.kind === "gate") return <GateView gate={v.gate} title="Månadsbedömning" listPath="/manadsbedomning" />;
  if (v.notNeeded) return <NotNeeded v={v} n={v.notNeeded} />;
  return <ManadForm key={`${caseId}|${v.month}`} v={v} />;
}

/**
 * Månaden behöver ingen månadsbedömning (för få inskrivna dagar – samma regel som rapportjobbet och sparningen): talen i stället
 * för formuläret, så att inget sparas automatiskt och inget AI-utkast läggs för en månad som inte får någon månadsrapport.
 */
function NotNeeded({ v, n }: { v: Ok; n: NonNullable<Ok["notNeeded"]> }) {
  useCaseView(v.head.caseId);
  return (
    <Page title={`Månadsbedömning ${monthName(v.month)}`} crumbs={caseCrumbs(v.head, `Månadsbedömning ${monShort(v.month)}`)}>
      <Notice tone="info" title={`Ingen månadsbedömning för ${monthName(v.month)}`}>
        {plural(n.enrolledDays, "inskriven dag", "inskrivna dagar")} i {monShort(v.month)} – minst {n.minDays} krävs.
      </Notice>
      <Row>
        <ToCaseButton caseId={v.head.caseId} kind="primary" />
        <Button kind="secondary" to="/min-vecka">
          Till Min vecka
        </Button>
      </Row>
    </Page>
  );
}

/** Efter godkännandet: nästa deltagare att bedöma, i samma ordning som Min vecka (coach.minVecka finns oftast redan i cachen). */
function NextToAssess({ caseId, month }: { caseId: string; month: string }) {
  const q = useQuery(minVecka, {});
  if (!q.data) return null;
  // Min veckas lista gäller den månad som ska bedömas just nu; för en annan vald månad finns ingen "nästa" att föreslå.
  const next = q.data.monthly.month === month ? q.data.monthly.open.find((x) => x.caseId !== caseId) : undefined;
  if (!next) {
    return (
      <span className="inline-flex min-h-11 items-center gap-1.5 font-bold">
        <Icon name="check-circle" />
        Alla månadsbedömningar för {monthName(month)} är klara.
      </span>
    );
  }
  return (
    // Texten bryts på smala skärmar (390 px) i stället för att knappen blir bredare än sidan.
    <Button kind="primary" iconRight="arrow-right" className="max-w-full whitespace-normal text-left" to={`/manadsbedomning/${encodeURIComponent(next.caseId)}?manad=${month}`}>
      Nästa att bedöma: {next.name} ({next.caseNumber})
    </Button>
  );
}

type Source = "auto" | "coach" | "ai";
type AreaState = { level: Level | null; observation: string; nextStep: string; levelSource: Source | null };
type PlanKey = keyof Plan;

/** Märket på ett förifyllt fält tills coachen ändrar det (Karims beslut 2026-10-22). ai: ifyllt från AI-utkastet (2026-12-02). */
function PrefillMark({ text = "Ifyllt automatiskt – kontrollera", ai = false }: { text?: string; ai?: boolean }) {
  return (
    <Badge tone="outline" icon={ai ? "sparkles" : "info"}>
      {text}
    </Badge>
  );
}
const AI_PREFILL_TEXT = "Ifyllt automatiskt från AI-utkastet – kontrollera";
/**
 * Märket på ett AI-utkast som hänvisar till underlaget ("Enligt anteckningen …") och därför inte är ifyllt (samordnarens beslut
 * 2026-12-03): coachen ändrar texten eller tar den själv.
 */
const AI_REVIEW_TEXT = "Inte ifyllt automatiskt – kontrollera";
function ReviewMark({ show }: { show: boolean }) {
  return show ? (
    <div data-testid="ai-kontrollera">
      <PrefillMark ai text={AI_REVIEW_TEXT} />
    </div>
  ) : null;
}

/**
 * Källorna för AI:s text i observationen ("Mötesrapport 24 nov", "Anteckning 9 nov", "Närvaroregistrering", "Kartläggning") –
 * internt för Miljonbemanning (Karims beslut 2026-12-02 d). Texten i månadsrapporten hänvisar aldrig till dem.
 */
function Kallor({ sources }: { sources: readonly string[] }) {
  return (
    <div data-testid="omrade-kallor" className="flex flex-col gap-0.5 text-body leading-normal">
      <span className="font-bold">Källor</span>
      <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5" aria-label="Källor">
        {sources.map((x, i) => (
          <li key={`${x}-${i}`}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Områdets läge som text och ikon: Automatiskt – inget belägg, AI-förslag, ifyllt från AI-utkastet (Karims beslut 2026-12-02 – tills
 * coachen ändrar nivån) eller Ditt val.
 */
function SourceChip({ source, suggestion, filled }: { source: Source | null; suggestion: boolean; filled: boolean }) {
  if (source === "auto") {
    return suggestion ? (
      <Badge tone="bluetone" icon="sparkles">AI-förslag</Badge>
    ) : (
      <Badge tone="grey" icon="info">Automatiskt – inget belägg</Badge>
    );
  }
  if (source === "ai" && filled) return <Badge tone="bluetone" icon="sparkles">{AI_PREFILL_TEXT}</Badge>;
  if (source === "ai") return <Badge tone="blue" icon="check">Ditt val (AI-förslag godtaget)</Badge>;
  if (source === "coach") return <Badge tone="blue" icon="check">Ditt val</Badge>;
  return null;
}
/** Planen för nästa månad: mål 1, mål 2 och planerade aktiviteter (Karims beslut 2026-12-02 – ingen arbetsgivarkontakt, anpassning eller uppföljning med kommunen). */
type Plan = { goal1: string; goal2: string; plannedActivities: string };

function ManadForm({ v }: { v: Ok }) {
  const save = useCommand(assessmentSave);
  // Automatisk utkastsparning räknar bara om utkastlistor och kortet – inte sidan själv och inte sidopanelens räknare.
  const draftSave = useCommand(assessmentSave, { invalidate: AUTOSAVE_ASSESSMENT });
  const [editSession] = useState(newEditSession);
  useCaseView(v.head.caseId);
  const c = v.head;
  const month = v.month;
  const reqFrom = v.requiredFrom;
  const ma0 = v.assessment;
  // Utkastminne (bara i minnet): nivåer, observationer, status, sammanfattning och plan finns kvar om sidan lämnas osparad.
  const initialAreas = (): Record<string, AreaState> =>
    Object.fromEntries(v.areas.map((a) => [a.key, { level: a.level, observation: a.observation || "", nextStep: a.nextStep || "", levelSource: a.levelSource }]));
  const initialPlan = (): Plan => ({ goal1: v.plan?.goal1 ?? "", goal2: v.plan?.goal2 ?? "", plannedActivities: v.plan?.plannedActivities ?? "" });
  const draftKey = `manadsbedomning|${c.caseId}|${month}`;
  // Utkastminnet är äldre än raden på servern (förifyllnaden uppdaterades när en mötesrapport godkändes eller närvaron rättades,
  // eller AI-utkastet lades in) och har inga osparade ändringar: minnet glöms innan formuläret läser det, så att serverns värden
  // och version gäller – annars skulle nästa sparning få "ändrats i en annan flik" fast ingen annan flik finns. Med osparade
  // ändringar ligger minnet kvar (konflikten visas då). En gång, när formuläret visas (en nyckel per ärende och månad).
  const memory = useDraftMemory();
  useState(() =>
    dropStaleDraft(memory, {
      fields: [
        [`${draftKey}|omraden`, initialAreas()], [`${draftKey}|status`, ma0?.overallStatus ?? null], [`${draftKey}|sammanfattning`, ma0?.summary ?? ""],
        [`${draftKey}|plan`, initialPlan()],
      ],
      saved: `${draftKey}|sparat`, version: `${draftKey}|version`, others: [`${draftKey}|sparadtid`], serverVersion: ma0?.version ?? null,
    }),
  );
  const areasDraft = useDraft<Record<string, AreaState>>(`${draftKey}|omraden`, initialAreas);
  const overallDraft = useDraft<Rag | null>(`${draftKey}|status`, ma0?.overallStatus ?? null);
  const summaryDraft = useDraft<string>(`${draftKey}|sammanfattning`, ma0?.summary ?? "");
  const planDraft = useDraft<Plan>(`${draftKey}|plan`, initialPlan);
  const [areas, setAreas] = [areasDraft.value, areasDraft.set];
  const [overall, setOverall] = [overallDraft.value, overallDraft.set];
  const [summary, setSummary] = [summaryDraft.value, summaryDraft.set];
  const [plan, setPlan] = [planDraft.value, planDraft.set];
  // Sparat läge och senaste sparningstid i samma minne som fälten: Tillbaka visar formuläret som sparat, inte "osparat".
  const baselineDraft = useDraft<string>(`${draftKey}|sparat`, () => JSON.stringify([initialAreas(), ma0?.overallStatus ?? null, ma0?.summary ?? "", initialPlan()]));
  const [baseline, setBaseline] = [baselineDraft.value, baselineDraft.set];
  const savedAtDraft = useDraft<string | null>(`${draftKey}|sparadtid`, null);
  // Radens version (0022): skickas som expectedVersion – samma bedömning sparad i en annan flik ger "conflict", inget skrivs över.
  // Visade sidan förifyllnaden utan rad skickas 0: har jobbet (eller AI-utkastet) skapat raden under tiden blir det "conflict".
  const versionDraft = useDraft<number | null>(`${draftKey}|version`, ma0?.version ?? null);
  const versionRef = useRef<number | null>(versionDraft.value);
  useEffect(() => {
    versionRef.current = versionDraft.value;
  }, [versionDraft.value]);
  const rememberVersion = (version: number) => {
    versionRef.current = version;
    versionDraft.set(version);
  };
  const restored = areasDraft.restored || overallDraft.restored || summaryDraft.restored || planDraft.restored;
  const forgetDraft = () => [areasDraft, overallDraft, summaryDraft, planDraft, baselineDraft, savedAtDraft, versionDraft].forEach((d) => d.clear());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [approvedNow, setApprovedNow] = useState(false);
  // "Jag har gått igenom bedömningen" – Godkänn kräver den (servern kontrollerar också). Godkänn är inte avstängd (UX-genomgången,
  // paket 1, C10): ett klick utan kryss ger felet vid kryssrutan och fokus dit.
  const [reviewed, setReviewedRaw] = useState(false);
  const [reviewError, setReviewError] = useState(false);
  const setReviewed = (x: boolean) => {
    setReviewedRaw(x);
    if (x) setReviewError(false);
  };
  const marks = ma0?.prefill ?? {};
  const start = { overall: ma0?.overallStatus ?? null, summary: ma0?.summary ?? "", plan: initialPlan() };
  // Anteckningar som lagts in i sammanfattningen: added = visas som "Tillagd" tills sidan laddas om; used = skickas med
  // nästa sparning (servern loggar dem) och töms när sparningen lyckats.
  const [added, setAdded] = useState<string[]>([]);
  const [used, setUsed] = useState<string[]>([]);
  const summaryTooLong = summary.length > ASSESSMENT_SUMMARY_MAX;
  const setArea = (k: string, patch: Partial<AreaState>) => {
    setAreas((x) => ({ ...x, [k]: { ...x[k], ...patch } }));
    if (errors[k]) setErrors((e) => {
      const n = { ...e };
      delete n[k];
      return n;
    });
  };
  const setP = (k: keyof Plan, val: string) => setPlan((p) => ({ ...p, [k]: val }));
  /** "Ifyllt automatiskt – kontrollera" under ett förifyllt fält i planen tills coachen ändrar det. */
  const planMark = (k: PlanKey) =>
    marks.plan?.[k] && plan[k] === start.plan[k] ? (
      <div className="mt-1.5">
        {marks.plan[k] === "ai" ? <PrefillMark ai text={AI_PREFILL_TEXT} /> : <PrefillMark />}
      </div>
    ) : null;
  /** Observationen som AI-utkastet fyllde i automatiskt och som coachen inte ändrat (Karims beslut 2026-12-02 a). */
  const startObs = Object.fromEntries(v.areas.map((x) => [x.key, x.observation || ""]));
  const obsFromAi = (k: string) => marks.areas?.[k]?.observation === "ai" && (areas[k]?.observation ?? "").trim() === (startObs[k] ?? "").trim();
  /** Nivån som AI-utkastet fyllde i automatiskt och som coachen inte ändrat (Karims beslut 2026-12-02 a). */
  const startLevel = Object.fromEntries(v.areas.map((x) => [x.key, x.level]));
  const levelFromAi = (k: string) => marks.areas?.[k]?.level === "ai" && areas[k]?.levelSource === "ai" && areas[k]?.level === startLevel[k];
  const levels = Object.values(areas).map((a) => a.level).filter((x): x is Level => x != null);
  // Områden som coachen själv valt (eller godtagit AI:s förslag för) – resten står kvar som automatiska. En nivå som AI-utkastet fyllt
  // i och som coachen inte ändrat är inte coachens val.
  const chosen = v.areas.filter((x) => (areas[x.key]?.levelSource === "coach" || areas[x.key]?.levelSource === "ai") && !levelFromAi(x.key)).length;
  // AI-förslag som inte är godtagna i områden som fortfarande är automatiska ("Godta alla AI-förslag (N)"). Förslag som AI-utkastet
  // redan fyllt i (Karims beslut 2026-12-02) är inte kvar att godta.
  const pendingAi = v.areas.filter((x) => x.aiLevelSuggestion != null && areas[x.key]?.levelSource === "auto");
  // Knappen ligger kvar efter "Godta alla" (fokus tappas inte) – annars bara när det finns något att godta.
  const [acceptedAllNow, setAcceptedAllNow] = useState(false);
  /** Godta AI:s förslag: nivån och – om observationen fortfarande är den automatiska – AI:s utkast till observation. */
  const acceptPatch = (k: string): Partial<AreaState> | null => {
    const src = v.areas.find((x) => x.key === k);
    if (!src || src.aiLevelSuggestion == null) return null;
    const a = areas[k];
    const auto = !a.observation.trim() || isAutoObservation(a.observation);
    // AI:s utkast till observation när det finns – annars töms den automatiska texten (den är inget belägg för nivå 1–3).
    const obs = auto && src.aiObservationDraft && !src.aiObservationDraft.noEvidence ? { observation: src.aiObservationDraft.text } : auto ? { observation: "" } : {};
    return { level: src.aiLevelSuggestion as Level, levelSource: "ai", ...obs };
  };
  const accept = (k: string) => {
    const patch = acceptPatch(k);
    if (patch) setArea(k, patch);
  };
  const acceptAll = () => {
    const n = pendingAi.length;
    setAcceptedAllNow(true);
    setAreas((x) => {
      const next = { ...x };
      for (const src of pendingAi) {
        const patch = acceptPatch(src.key);
        if (patch) next[src.key] = { ...next[src.key], ...patch };
      }
      return next;
    });
    toast(`${plural(n, "AI-förslag är godtaget", "AI-förslag är godtagna")}. Kontrollera observationerna.`);
  };
  // Avtalets gränser (assessmentPage.progressionRule) – bara de obligatoriska områdena finns i formuläret.
  const rule = v.progressionRule;
  const clear = levels.some((x) => x >= rule.clearFromLevel);
  const any = levels.some((x) => x >= rule.anyFromLevel);
  const nextMonth = addMonths(month, 1);
  const approved = ma0?.status === "approved";
  const persp = customerPerspective(v.referrer);
  const changeKey = JSON.stringify([areas, overall, summary, plan]);
  const dirty = !approved && changeKey !== baseline;
  const areasPayload = () =>
    Object.fromEntries(
      Object.entries(areas).map(([k, a]) => [k, { level: a.level, observation: a.observation.trim(), nextStep: a.nextStep.trim(), ...(a.levelSource ? { levelSource: a.levelSource } : {}) }]),
    );
  // Automatisk utkastsparning: samma kommando som "Spara utkast". För lång sammanfattning → "invalid" tills den kortats.
  // Anteckningar som lagts in i sammanfattningen skickas med en gång (servern loggar dem) och töms sedan.
  // Egna sparningar som pågår (Spara utkast, Godkänn och den automatiska): serverns nya version kommer då från coachen själv – den
  // sparas först när svaret kommit (rememberVersion). Nekas sparningen för att raden ändrats ("conflict") kryssas genomgången ur där.
  const ownSaves = useRef(0);
  const ownSave = async <T,>(fn: () => Promise<T>): Promise<T> => {
    ownSaves.current++;
    try {
      return await fn();
    } finally {
      ownSaves.current--;
    }
  };
  const autosave = useAutosave({
    enabled: !approved && !approvedNow && !save.pending,
    dirty,
    changeKey,
    initialSavedAt: savedAtDraft.value,
    save: ({ keepalive }): Promise<AutosaveResult> => ownSave(async () => {
      const snapshot = JSON.stringify([areas, overall, summary, plan]);
      if (summary.trim().length > ASSESSMENT_SUMMARY_MAX) return { ok: false, reason: "invalid", text: "Sparas inte automatiskt – sammanfattningen är för lång" };
      const usedNow = used;
      const res = await draftSave
        .run(
          {
            caseId: c.caseId, month, areas: areasPayload(), summary: summary.trim(), overallStatus: overall, approve: false, plan: { ...plan, status: "draft" },
            usedNoteIds: usedNow.length ? usedNow : undefined, autosave: true, editSession, expectedVersion: versionRef.current ?? 0,
          },
          { keepalive },
        )
        .catch(() => null);
      if (!res) return { ok: false, reason: "failed" };
      if (!res.ok) {
        // Godkänd i en annan flik, eller sparad där sedan den här fliken öppnades: inget skrivs över.
        if (res.error === "approved") return { ok: false, reason: "invalid", text: "Bedömningen är redan godkänd – inget sparas. Ladda om sidan." };
        if (res.error === "conflict") {
          setReviewed(false);
          return { ok: false, reason: "invalid", text: "Bedömningen har ändrats i en annan flik eller på en annan enhet – ladda om sidan. Inget skrivs över." };
        }
        // Månaden behöver ingen bedömning längre (startdatumet har ändrats): inget sparas.
        if (res.error === "not_needed") return { ok: false, reason: "invalid", text: res.message };
        return { ok: false, reason: "failed" };
      }
      rememberVersion(res.version);
      setUsed((u) => u.filter((id) => !usedNow.includes(id)));
      setBaseline(snapshot);
      savedAtDraft.set(res.savedAt);
      return { ok: true, savedAt: res.savedAt };
    }),
  });
  // Medan det skickas/sparas (kommandot och omhämtningen efteråt) frågar vakten inte: annars varnar sidan för text som just
  // har skickats, innan fältet hunnit tömmas. Utkastet sparas först (trySave) – frågan visas bara om det inte gick.
  useUnsavedGuard(dirty && !save.pending, undefined, { trySave: () => autosave.flush() });
  /** Börja om: serverns värden och version – utkastminnet glöms. */
  const restartDraft = () => {
    const a = initialAreas();
    const p = initialPlan();
    setAreas(a);
    setOverall(ma0?.overallStatus ?? null);
    setSummary(ma0?.summary ?? "");
    setPlan(p);
    setBaseline(JSON.stringify([a, ma0?.overallStatus ?? null, ma0?.summary ?? "", p]));
    setErrors({});
    forgetDraft();
    versionRef.current = ma0?.version ?? null;
  };
  // Raden ändrades på servern medan sidan var öppen – AI-utkastet skrevs in (Skapa nytt AI-utkast eller jobbet), förifyllnaden
  // uppdaterades eller en annan flik sparade. Det coachen gått igenom gäller inte längre: "Jag har gått igenom bedömningen" kryssas
  // alltid ur, så att Godkänn kräver en ny genomgång av det nya (granskningen efter Karims beslut 2026-12-02). Utan osparade ändringar
  // gäller serverns värden och version, så att det nya syns. Med osparade ändringar står formuläret och dess version kvar: sparningen och
  // Godkänn nekas ("ändrats i en annan flik") tills sidan laddats om – versionsvakten släpps aldrig. Medan coachens egen sparning pågår
  // jämförs inget (den nya versionen är hennes egen); nekas sparningen för att raden ändrats kryssas genomgången ur där.
  const serverVersion = ma0?.version ?? null;
  useEffect(() => {
    if (approved || serverVersion == null || ownSaves.current > 0) return;
    if (versionRef.current == null || serverVersion > versionRef.current) setReviewed(false);
    if (!dirty && (versionRef.current == null || serverVersion > versionRef.current)) restartDraft();
    // Bara när serverns version ändras.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverVersion]);

  const doSave = (approve: boolean) => ownSave(() => doSaveNow(approve));
  const doSaveNow = async (approve: boolean) => {
    // Godkänn kräver att coachen kryssat "Jag har gått igenom bedömningen": felet står vid kryssrutan och den får fokus.
    if (approve && !reviewed) {
      setReviewError(true);
      requestAnimationFrame(() => document.getElementById("cm-reviewed")?.focus());
      return;
    }
    // Sammanfattningen stoppas på skärmen innan anropet – coachen ska aldrig få det allmänna felet "Ogiltiga uppgifter.".
    if (summary.trim().length > ASSESSMENT_SUMMARY_MAX) {
      toast(SUMMARY_TOO_LONG, "error");
      document.getElementById("cm-summary")?.focus();
      return;
    }
    // En pågående autosparning får bli klar först (anteckningarna loggas en gång).
    await autosave.settle();
    const res = await save
      .run({
        caseId: c.caseId,
        month,
        areas: areasPayload(),
        summary: summary.trim(),
        overallStatus: overall,
        approve,
        plan: { ...plan, status: approve ? "approved" : "draft" },
        usedNoteIds: used.length ? used : undefined,
        ...(approve ? { reviewed } : {}),
        expectedVersion: versionRef.current ?? 0,
      })
      .catch(() => null);
    if (!res) {
      toast("Bedömningen kunde inte sparas.", "error");
      return;
    }
    if (!res.ok) {
      if (res.error === "incomplete") {
        const missing = "missing" in res ? res.missing : [];
        const e: Record<string, string> = {};
        for (const k of missing) e[k] = areas[k]?.level == null ? "Välj progressionsnivå." : `Skriv en konkret observation. Mallen kräver belägg från progressionsnivå ${reqFrom}.`;
        if (!overall) e.overall = "Välj samlad status.";
        setErrors(e);
        toast(`Bedömningen kan inte godkännas: ${plural(missing.length, "område saknar", "områden saknar")} uppgifter${!overall ? " och samlad status saknas" : ""}.`, "error");
        setTimeout(() => {
          // Fokus på det fält som saknas: nivån, eller observationen när nivån är vald.
          const k = v.areas.map((x) => x.key).find((x) => missing.includes(x));
          const first = k ? document.getElementById(areas[k]?.level == null ? `lvl-${k}` : `obs-${k}`) : document.getElementById("cm-overall");
          if (!first) return;
          try {
            first.scrollIntoView({ block: "center" });
          } catch {
            /* ignoreras */
          }
          first.focus?.();
        }, 40);
      } else {
        if (res.error === "conflict") setReviewed(false);
        toast(res.message || "Bedömningen kunde inte sparas.", "error");
      }
      return;
    }
    setErrors({});
    setUsed([]);
    rememberVersion(res.version);
    // Sparat läge först, sedan glöms minnet (sidan hämtas om och visar det sparade).
    setBaseline(JSON.stringify([areas, overall, summary, plan]));
    autosave.markSaved(res.savedAt);
    forgetDraft();
    if (approve) {
      setApprovedNow(true);
      toast("Månadsbedömningen är godkänd. Månadsrapporten är granskad och kan godkännas och levereras.");
      try {
        window.scrollTo({ top: 0 });
      } catch {
        /* ignoreras */
      }
    } else toast("Utkastet är sparat.");
  };

  const crumbs = caseCrumbs(c, `Månadsbedömning ${monShort(month)}`);
  if (approved && ma0) {
    return (
      <Page title={`Månadsbedömning ${monthName(month)}`} crumbs={crumbs}>
        {/* Godkänd automatiskt den 3:e arbetsdagen (Karims beslut 2026-12-03): text och ikon – bara internt, aldrig i kommunens rapport. */}
        <Notice
          tone="ok"
          title={approvedNow ? "Bedömningen är godkänd" : ma0.autoApproved ? autoApprovedText(ma0.decidedAt) : `Godkänd ${ma0.decidedAt ? fmtDateTime(ma0.decidedAt) : ""}`}
        >
          {v.report ? `Rapportens status: ${v.report.statusLabel.toLowerCase()}.` : undefined}
        </Notice>
        <Row>
          {v.report && (
            <Button kind="primary" icon="file" to={`/rapporter/${encodeURIComponent(v.report.id)}`}>
              Förhandsgranska månadsrapporten
            </Button>
          )}
          {approvedNow && <NextToAssess caseId={c.caseId} month={v.month} />}
          <ToCaseButton caseId={c.caseId} />
          <Button kind="secondary" to="/min-vecka">
            Till Min vecka
          </Button>
          <Persp role={persp.role} userId={persp.userId} to="/portal/rapporter" label="Se kommunens rapportlista" />
        </Row>
        <Card title="Progressionsområden" icon="chart" flush>
          <Table
            caption="Godkänd bedömning"
            rowKey="key"
            rows={v.areas}
            columns={[
              { key: "a", label: "Område", render: (r) => <span className="font-bold">{r.label}</span> },
              { key: "l", label: "Progressionsnivå", nowrap: true, render: (r) => (r.level != null ? `${r.level} – ${v.scale[r.level]}` : "–") },
              {
                key: "o",
                label: "Konkret observation",
                render: (r) => (
                  <Stack gap="sm">
                    <span>{r.observation || "–"}</span>
                    {r.observationSources && r.observationSources.length > 0 && <Kallor sources={r.observationSources} />}
                  </Stack>
                ),
              },
              { key: "n", label: "Nästa steg", render: (r) => r.nextStep || "–" },
            ]}
          />
        </Card>
        <Card title="Samlad status och sammanfattning" icon="clipboard">
          <Stack gap="sm">
            <Status value={ma0.overallStatus} />
            <p className="whitespace-pre-line">{ma0.summary || "–"}</p>
          </Stack>
        </Card>
        <OtherDeviation v={v} />
        <NotesPanel v={v} />
      </Page>
    );
  }

  const b = v.basis;
  const areaErrors = Object.keys(errors).filter((k) => k !== "overall").length;
  return (
    <Page
      title={`Månadsbedömning ${monthName(month)}`}
      crumbs={crumbs}
      actions={
        <Badge tone="plan" icon="clock" title={v.dueNote}>
          Förslag: senast {fmtWeekday(v.dueAt)}
        </Badge>
      }
    >
      {/* Varje automatiskt värde är märkt där det står (SourceChip, PrefillMark) – ingen ruta som förklarar det (Karims designregel). */}
      {restored && dirty && (
        <Notice tone="info" icon="edit" title="Ditt osparade utkast är återställt">
          <Button kind="ghost" icon="reset" onClick={restartDraft}>
            Börja om
          </Button>
        </Notice>
      )}
      <Card title="Underlag för månaden" icon="book">
        <Stack>
          <CaseHeadView head={c} />
          <Grid cols={3}>
            <Kpi label="Godkända mötesrapporter" value={String(b.checkIns.length)} sub={b.checkIns.length ? b.checkIns.map((x) => fmtDateShort(x)).join(", ") : "Inga i månaden"} />
            <Kpi
              label="Närvarograd"
              value={b.attendance.rate != null ? pct(b.attendance.rate, 0) : "–"}
              sub={`${b.attendance.present + b.attendance.late} av ${b.attendance.planned - b.attendance.unregistered} tillfällen`}
            />
            <Kpi label="Händelser" value={String(b.events.length)} sub={b.events.length ? b.events.join(", ") : "Inga registrerade"} />
          </Grid>
        </Stack>
      </Card>

      {v.aiOk ? (
        <AiDraftCard v={v} />
      ) : (
        <p className="m-0 flex items-start gap-1.5 text-body">
          <Icon name="minus-circle" className="mt-1 flex-none" />
          {c.protected ? "AI-stöd används inte i det här ärendet." : "AI-stöd används inte – deltagaren har inte samtyckt."}
        </p>
      )}

      <Card
        title="Progressionsområden"
        icon="chart"
        flush
        actions={
          <Row gap="sm">
            {/* Tydlig och någon progression med valen hittills (avtalets gränser) – statusen som text och ikon, en gång. */}
            <span data-testid="progression-lage" className="inline-flex flex-wrap items-center gap-x-3 text-body">
              <span className="inline-flex items-center gap-1">
                <Icon name={clear ? "check" : "minus"} className="flex-none" />
                Tydlig progression: {clear ? "ja" : "nej"}
              </span>
              <span className="inline-flex items-center gap-1">
                <Icon name={any ? "check" : "minus"} className="flex-none" />
                Någon progression: {any ? "ja" : "nej"}
              </span>
            </span>
            <span className="text-body text-text-muted">{chosen} av {v.areas.length} valda av dig</span>
            {/* Knappen ligger kvar när alla är godtagna (aria-disabled): fokus stannar på den och skärmläsaren hör det nya läget. */}
            {(pendingAi.length > 0 || acceptedAllNow) && (
              <Button
                kind="secondary"
                icon={pendingAi.length ? "sparkles" : "check"}
                aria-disabled={pendingAi.length ? undefined : "true"}
                onClick={() => {
                  if (pendingAi.length) acceptAll();
                }}
              >
                {pendingAi.length ? `Godta alla AI-förslag (${pendingAi.length})` : "Inga fler AI-förslag att godta"}
              </Button>
            )}
          </Row>
        }
      >
        <div className="overflow-x-auto">
          {/* Nivåkolumnen rymmer den längsta nivån ("0 – Ingen / för tidigt att bedöma") utan att texten klipps. */}
          <table data-testid="progressionsomraden" className="w-full min-w-[920px] table-fixed border-collapse text-body max-[760px]:block max-[760px]:min-w-0">
            <caption className="sr-only">Progressionsområden med progressionsnivå, observation och nästa steg</caption>
            <colgroup className="max-[760px]:hidden">
              <col style={{ width: "15%" }} />
              <col style={{ width: "34%" }} />
              <col style={{ width: "32%" }} />
              <col style={{ width: "19%" }} />
            </colgroup>
            <thead className="max-[760px]:hidden">
              <tr>
                {["Område", "Progressionsnivå 0–3", "Konkret observation", "Nästa steg"].map((h) => (
                  <th key={h} scope="col" className="border-b-2 border-antracit bg-vit px-3 py-2.5 text-left text-label font-extrabold tracking-[0.08em] text-text-muted uppercase">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="max-[760px]:block">
              {v.areas.map((src) => {
                const k = src.key;
                const a = areas[k];
                const err = errors[k];
                const lab = src.label;
                const needObs = a.level != null && a.level >= reqFrom;
                const obsMissing = !a.observation.trim() || isAutoObservation(a.observation);
                const aiObs = src.aiObservationDraft;
                const noEv = !!aiObs?.noEvidence;
                // Servern skickar förslaget bara med citat: utan belägg i utkastet, eller för en nivå som kommer från AI.
                const aiLvl = src.aiLevelEvidence ? src.aiLevelSuggestion : null;
                const ev = src.aiLevelEvidence;
                // Står AI-utkastets text i observationen visas dess källor (internt) i stället för utkastet en gång till.
                const obsIsAi = !!aiObs && !noEv && a.observation.trim() === aiObs.text.trim();
                const obsSources = src.observationSources && a.observation.trim() === src.observation.trim() ? src.observationSources : obsIsAi ? aiObs.sources : null;
                const td = "border-b border-ljusgra px-3 py-2.5 align-top max-[760px]:block max-[760px]:w-full max-[760px]:border-b-0 max-[760px]:px-1 max-[760px]:py-1.5";
                const label = "max-[760px]:before:mb-1 max-[760px]:before:block max-[760px]:before:text-label max-[760px]:before:font-extrabold max-[760px]:before:tracking-[0.08em] max-[760px]:before:text-text-muted max-[760px]:before:uppercase max-[760px]:before:content-[attr(data-label)]";
                return (
                  <tr
                    key={k}
                    data-row-alert={err ? "true" : undefined}
                    className={cn(
                      "max-[760px]:block max-[760px]:border-b-2 max-[760px]:border-ljusgra max-[760px]:py-2",
                      err && "[&>td:first-child]:shadow-[inset_4px_0_0_var(--color-rod)] max-[760px]:pl-2 max-[760px]:shadow-[inset_4px_0_0_var(--color-rod)] max-[760px]:[&>td:first-child]:shadow-none",
                    )}
                  >
                    <td lang="sv" className={cn(td, "font-bold [overflow-wrap:break-word] [hyphens:manual]")}>
                      <Stack gap="sm">
                        <span>{breakable(lab)}</span>
                        <span className="font-normal" data-testid="omrade-lage">
                          <SourceChip source={a.levelSource} suggestion={aiLvl != null} filled={levelFromAi(k)} />
                        </span>
                        {/* Delmål som uppnåddes i månaden (Karims beslut 2026-11-11) – belägg för coachen, aldrig en nivå. */}
                        {src.achievedGoals.length > 0 && (
                          <ul data-testid="omrade-delmal" className="m-0 flex list-none flex-col gap-1 p-0 text-body leading-normal font-normal">
                            {src.achievedGoals.map((g, i) => (
                              <li key={`${g.achievedOn}-${i}`} className="flex items-start gap-1.5">
                                <Icon name="check-circle" size="sm" className="mt-0.5" />
                                <span>{`Uppnått ${fmtDateShort(g.achievedOn)}${g.auto ? " (automatiskt)" : ""}: ${g.label}`}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </Stack>
                    </td>
                    <td data-label="Progressionsnivå 0–3" className={cn(td, label)}>
                      <Stack gap="sm">
                        <label className="sr-only" htmlFor={`lvl-${k}`}>
                          Progressionsnivå för {lab}
                        </label>
                        <Select
                          id={`lvl-${k}`}
                          value={a.level == null ? "" : String(a.level)}
                          invalid={!!(err && a.level == null)}
                          placeholder="Välj progressionsnivå"
                          onValueChange={(x) => {
                            const level = x === "" ? null : (Number(x) as Level);
                            // Den automatiska texten är inget belägg: väljer coachen en nivå över 0 töms fältet, så att det syns att
                            // observationen ska skrivas.
                            setArea(k, { level, levelSource: "coach", ...(level != null && level >= 1 && isAutoObservation(a.observation) ? { observation: "" } : {}) });
                          }}
                          options={([0, 1, 2, 3] as const).map((n) => ({ value: String(n), label: `${n} – ${v.scale[n]}` }))}
                        />
                        {aiLvl != null && ev && (
                          <div data-testid="ai-nivaforslag" className="flex flex-col gap-1.5 rounded-mb border border-bla bg-bla-ton2 px-2.5 py-2 text-body leading-normal">
                            <span>
                              <span className="mr-1.5 align-[1px]">
                                <AiTag>AI</AiTag>
                              </span>
                              AI-förslag: <b>{`progressionsnivå ${aiLvl} – ${v.scale[aiLvl]}`}</b>
                            </span>
                            <q className="italic [overflow-wrap:anywhere]">{ev.quote}</q>
                            <span className="text-text-muted">
                              Källa: {ev.source}
                            </span>
                            {/* Samma knapp i båda lägena (aria-disabled när förslaget är godtaget): fokus stannar kvar, och raden
                                med role=status läser upp det nya läget. */}
                            {/* Ifyllt automatiskt (Karims beslut 2026-12-02): märkningen står i områdets läge – ingen knapp att godta. */}
                            {!levelFromAi(k) && (
                              <div>
                                {a.levelSource === "ai" && a.level === aiLvl ? (
                                  <Button kind="secondary" icon="check" aria-disabled="true">
                                    Godtaget<span className="sr-only"> – AI-förslaget för {lab}</span>
                                  </Button>
                                ) : (
                                  <Button kind="secondary" icon="check" onClick={() => accept(k)}>
                                    Godta<span className="sr-only"> AI-förslaget för {lab}</span>
                                  </Button>
                                )}
                              </div>
                            )}
                            <span role="status" className="sr-only">
                              {a.levelSource === "ai" && a.level === aiLvl && !levelFromAi(k) ? `AI-förslaget för ${lab} är godtaget.` : ""}
                            </span>
                          </div>
                        )}
                        {noEv && aiLvl == null && (
                          <div className="block text-body leading-normal">
                            <span className="mr-1.5 align-[1px]">
                              <AiTag>AI</AiTag>
                            </span>
                            <span className="text-text-muted">Inget AI-förslag</span>
                          </div>
                        )}
                        {/* Felet står vid det fält som saknas: nivån här, observationen i nästa cell. */}
                        {err && a.level == null && (
                          <div role="alert" className="flex items-start gap-1.5 text-body font-bold text-antracit">
                            <Icon name="alert-circle" className="mt-1 flex-none text-rod" />
                            {err}
                          </div>
                        )}
                      </Stack>
                    </td>
                    <td data-label="Konkret observation" className={cn(td, label)}>
                      <Stack gap="sm">
                        <label className="sr-only" htmlFor={`obs-${k}`}>
                          Konkret observation för {lab}
                        </label>
                        <TextArea id={`obs-${k}`} rows={2} value={a.observation} invalid={!!(err && a.level != null)} onValueChange={(x) => setArea(k, { observation: x })} maxLength={400} />
                        {obsFromAi(k) && (
                          <div data-testid="omrade-ai-ifyllt">
                            <PrefillMark ai text={AI_PREFILL_TEXT} />
                          </div>
                        )}
                        {/* Coachen tog ett utkast som hänvisar till underlaget (Använd utkastet, Godta): märket står kvar tills texten ändrats. */}
                        <ReviewMark show={obsIsAi && !!aiObs?.needsReview} />
                        {obsSources && obsSources.length > 0 && <Kallor sources={obsSources} />}
                        {needObs && obsMissing && !err && <span className="text-body text-text-muted">Skriv en konkret observation – obligatorisk från progressionsnivå {reqFrom}.</span>}
                        {err && a.level != null && (
                          <div role="alert" className="flex items-start gap-1.5 text-body font-bold text-antracit">
                            <Icon name="alert-circle" className="mt-1 flex-none text-rod" />
                            {err}
                          </div>
                        )}
                        {aiObs && !noEv && !obsIsAi && (
                          <AiBox>
                            <Row gap="sm">
                              <AiTag>AI-utkast</AiTag>
                              <span className="text-body text-text-muted">Källa: {aiObs.sources.join(", ") || "godkända mötesrapporter"}</span>
                            </Row>
                            <ReviewMark show={aiObs.needsReview} />
                            <div>{aiObs.text}</div>
                            <div>
                              <Button kind="secondary" icon="copy" onClick={() => setArea(k, { observation: aiObs.text })}>
                                Använd utkastet
                              </Button>
                            </div>
                          </AiBox>
                        )}
                        {noEv && (
                          <AiBox className="border-dashed bg-vit">
                            <Row gap="sm">
                              <AiTag>AI-utkast</AiTag>
                              <span className="font-bold">Framgår inte</span>
                            </Row>
                            {aiObs?.text && aiObs.text !== "Framgår inte" ? <div className="text-body text-text-muted">{aiObs.text}</div> : null}
                          </AiBox>
                        )}
                      </Stack>
                    </td>
                    <td data-label="Nästa steg" className={cn(td, label)}>
                      <label className="sr-only" htmlFor={`next-${k}`}>
                        Nästa steg för {lab}
                      </label>
                      <Input id={`next-${k}`} value={a.nextStep} onValueChange={(x) => setArea(k, { nextStep: x })} maxLength={160} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <NotesPanel
        v={v}
        summary={summary}
        added={added}
        onAdd={(id, text) => {
          setSummary((s0) => appendToSummary(s0, text));
          setAdded((a) => [...a, id]);
          setUsed((u) => (u.includes(id) ? u : [...u, id]));
          // Fältet ligger längre ned i ett annat kort – kvittensen läses upp (role=status) och knappen behåller fokus.
          toast("Anteckningen är tillagd i sammanfattningen. Skriv om texten så att den passar kommunen.");
        }}
      />

      <Split>
        <Card title="Samlad status och sammanfattning" icon="clipboard">
          <Stack>
            {/* Den förifyllda statusen märks "Från mötesrapporten …" (PrefillMark) – ingen hjälptext. */}
            <Field label="Samlad status" id="cm-overall" required error={errors.overall}>
              <Seg<Rag>
                id="cm-overall"
                ariaLabel="Samlad status"
                value={overall}
                onValueChange={(x) => {
                  setOverall(x);
                  setErrors((e) => {
                    const n = { ...e };
                    delete n.overall;
                    return n;
                  });
                }}
                options={STATUS_OPTIONS}
              />
              {marks.overallStatus && overall === start.overall && (
                <div className="mt-1.5">
                  <PrefillMark text={`Från mötesrapporten ${fmtDateShort(marks.overallStatus.heldAt)}`} />
                </div>
              )}
            </Field>
            {/* Etiketten säger vem som läser texten (granskningen 2026-12-01): sammanfattningen går till kommunen – anteckningarna gör det inte. */}
            <Field label="Sammanfattning i månadsrapporten till kommunen" id="cm-summary" error={summaryTooLong ? SUMMARY_TOO_LONG : undefined}>
              <TextArea rows={4} value={summary} onValueChange={setSummary} aria-describedby="cm-summary-count" />
              {marks.summary && summary === start.summary && (
                <div>
                  {marks.summary === "ai" ? <PrefillMark ai text={AI_PREFILL_TEXT} /> : <PrefillMark />}
                </div>
              )}
              <ReviewMark show={!!ma0?.aiSummaryDraft && !!ma0.aiSummaryDraftNeedsReview && summary.trim() === ma0.aiSummaryDraft.trim()} />
              {/* Räknaren läses som beskrivning av fältet – inte vid varje tangenttryckning. Över gränsen läses felet upp (role=alert i Field). */}
              <div id="cm-summary-count" className={cn("text-body", summaryTooLong ? "font-bold" : "text-text-muted")}>
                {summary.length} av {ASSESSMENT_SUMMARY_MAX} tecken
              </div>
            </Field>
            {ma0?.aiSummaryDraft && summary.trim() !== ma0.aiSummaryDraft.trim() && (
              <AiBox>
                <Row gap="sm">
                  <AiTag>AI-utkast</AiTag>
                </Row>
                <ReviewMark show={!!ma0.aiSummaryDraftNeedsReview} />
                <div>{ma0.aiSummaryDraft}</div>
                <div>
                  <Button kind="secondary" icon="copy" onClick={() => setSummary(ma0.aiSummaryDraft ?? "")}>
                    Använd utkastet
                  </Button>
                </div>
              </AiBox>
            )}
          </Stack>
        </Card>
        <Card title={`Plan för ${monthName(nextMonth)}`} icon="target">
          <Stack>
            <Field label="Mål 1" id="pl-g1">
              <Input value={plan.goal1} onValueChange={(x) => setP("goal1", x)} maxLength={140} />
              {planMark("goal1")}
            </Field>
            <Field label="Mål 2" id="pl-g2">
              <Input value={plan.goal2} onValueChange={(x) => setP("goal2", x)} maxLength={140} />
              {planMark("goal2")}
            </Field>
            {v.goals.length > 0 && <Chips label="Förslag på mål" items={v.goals} onPick={(g) => setP(plan.goal1 ? "goal2" : "goal1", g)} />}
            {v.aiDraft?.plan && !v.aiDraft.plan.noEvidence && plan.plannedActivities.trim() !== v.aiDraft.plan.text.trim() && (
              <AiBox>
                <Row gap="sm">
                  <AiTag>AI-utkast</AiTag>
                  <span className="text-body text-text-muted">Källa: {v.aiDraft.plan.sources.join(", ") || "godkända mötesrapporter"}</span>
                </Row>
                <ReviewMark show={v.aiDraft.plan.needsReview} />
                <div>{v.aiDraft.plan.text}</div>
                <div>
                  <Button kind="secondary" icon="copy" onClick={() => setP("plannedActivities", v.aiDraft?.plan?.text ?? "")}>
                    Använd utkastet<span className="sr-only"> i planerade aktiviteter</span>
                  </Button>
                </div>
              </AiBox>
            )}
            <Field label="Planerade aktiviteter" id="pl-act">
              <TextArea rows={3} value={plan.plannedActivities} onValueChange={(x) => setP("plannedActivities", x)} maxLength={2000} />
              {planMark("plannedActivities")}
              <ReviewMark show={!!v.aiDraft?.plan && !v.aiDraft.plan.noEvidence && v.aiDraft.plan.needsReview && plan.plannedActivities.trim() === v.aiDraft.plan.text.trim()} />
            </Field>
          </Stack>
        </Card>
      </Split>
      <OtherDeviation v={v} />

      {Object.keys(errors).length > 0 && (
        <Notice tone="critical" title="Bedömningen är inte komplett">
          {plural(areaErrors, "område är markerat", "områden är markerade")}
          {errors.overall ? " och samlad status saknas" : ""}.
        </Notice>
      )}
      {/* Kryssrutan och knapparna ligger kvar längst ned på skärmen medan man skrollar – som i mötet. */}
      <div data-print="hide" data-testid="manad-knapprad" className="sticky bottom-0 z-10 -mx-1 border-t border-ljusgra bg-vit px-1 py-2 shadow-[0_-6px_12px_-8px_rgb(30_37_43/0.25)]">
        <div className="flex flex-col gap-1">
          <Check
            id="cm-reviewed"
            checked={reviewed}
            onCheckedChange={setReviewed}
            invalid={reviewError}
            aria-describedby={reviewError ? "cm-reviewed-fel" : undefined}
            className="self-start pr-2"
          >
            <b>Jag har gått igenom bedömningen</b>
          </Check>
          {reviewError && (
            <p id="cm-reviewed-fel" className="m-0 flex items-start gap-1.5 text-body font-bold">
              <Icon name="alert-circle" className="mt-0.5 flex-none text-rod" />
              Kryssa i att du har gått igenom bedömningen innan du godkänner.
            </p>
          )}
          {/* Smal skärm: knapparna staplas i full bredd så att Godkänn bedömningen aldrig klipps. */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex flex-wrap gap-2 max-[560px]:w-full max-[560px]:flex-col max-[560px]:[&>button]:w-full">
              <Button kind="primary" size="lg" icon="check" pending={save.pending} onClick={() => void doSave(true)}>
                Godkänn bedömningen
              </Button>
              <Button kind="secondary" icon="file" pending={save.pending} onClick={() => void doSave(false)}>
                Spara utkast
              </Button>
            </div>
            <AutosaveStatus state={autosave.state} savedAt={autosave.savedAt} invalidText={autosave.invalidText} />
          </div>
        </div>
      </div>
    </Page>
  );
}

/**
 * ÖVRIG AVVIKELSE (Karims beslut 2026-11-25): "Övriga avvikelser, där kan coachen klicka i månadsrapporten … t.ex. att hon inte vill
 * ta del av tjänsten." Kryssrutan visar ett fält och en knapp; sparas med coach.deviationSave och månaden (en per ärende och månad –
 * att spara igen ändrar samma). Den kommer med i månadsrapportens avsnitt 6. Låst med samma regler som servern
 * (otherDeviation.lock): låst utan sparad avvikelse visas ingenting, låst med en visas texten.
 */
function OtherDeviation({ v }: { v: Ok }) {
  const save = useCommand(deviationSave);
  const saved = v.otherDeviation.description;
  const [on, setOn] = useState(saved != null);
  const [text, setText] = useState(saved ?? "");
  const [err, setErr] = useState<string | null>(null);
  if (v.otherDeviation.lock) {
    if (saved == null) return null;
    return (
      <Card title="Övrig avvikelse" icon="flag">
        <p className="m-0 whitespace-pre-line" data-testid="ovrig-avvikelse">{saved}</p>
      </Card>
    );
  }
  const submit = async () => {
    const t = text.trim();
    if (!t) return setErr("Skriv vad som har hänt.");
    if (deviationHasPnr({ description: t })) return setErr(DEVIATION_PNR_TEXT);
    setErr(null);
    const res = await save.run({ caseId: v.head.caseId, month: v.month, data: { description: t } }).catch(() => null);
    if (!res || !res.ok) {
      setErr((res && !res.ok ? res.message : null) ?? "Avvikelsen sparades inte.");
      return;
    }
    toast("Avvikelsen är sparad.");
  };
  return (
    <Card title="Övrig avvikelse" icon="flag">
      <Stack gap="sm">
        <Check id="cm-ovrig" checked={on} disabled={saved != null} onCheckedChange={setOn} className="self-start pr-2">
          Övrig avvikelse
        </Check>
        {on && (
          <>
            <Field label="Vad har hänt?" id="cm-ovrig-text" required error={err}>
              <TextArea rows={3} value={text} onValueChange={(x) => {
                setText(x);
                if (err) setErr(null);
              }} maxLength={2000} />
            </Field>
            <Row>
              <Button kind="secondary" icon="check" pending={save.pending} onClick={() => void submit()}>
                Spara avvikelsen
              </Button>
            </Row>
          </>
        )}
      </Stack>
    </Card>
  );
}

const SUMMARY_TOO_LONG = `Sammanfattningen får vara högst ${ASSESSMENT_SUMMARY_MAX} tecken. Korta texten innan du lägger till fler anteckningar.`;

/**
 * ANTECKNINGAR FRÅN MÅNADEN (rapporter steg 2): de fria anteckningarna kommer inte med i rapporten av sig själva. Coachen
 * lägger in det som behövs i sammanfattningen, skriver om texten för kommunen och godkänner. Utan onAdd (godkänd
 * bedömning) visas panelen utan knappar. Med deltagarens samtycke till AI är anteckningarna också underlag för AI-utkastet
 * (personnummer tvättade, aldrig vem som skrev – beslut 4 2026-10-09); de kommer aldrig in i rapporten utan coachens val.
 */
function NotesPanel({ v, summary = "", added = [], onAdd }: { v: Ok; summary?: string; added?: string[]; onAdd?: (id: string, text: string) => void }) {
  const word = MONTHS[Number(v.month.slice(5, 7)) - 1];
  return (
    <Card title={`Anteckningar från ${word}`} icon="edit">
      <Stack gap="sm">
        {v.notes.length === 0 ? (
          <p className="m-0 text-text-muted">Inga anteckningar från {word}.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label={`Anteckningar från ${word}`}>
            {v.notes.map((n) => {
              // Tillagd nu, eller texten finns redan i sammanfattningen (till exempel efter omladdning).
              const done = added.includes(n.id) || noteInSummary(summary, n.body);
              const fits = canAppendToSummary(summary, n.body);
              return (
                <li key={n.id} className="flex flex-col gap-1.5 rounded-mb border border-ljusgra px-3.5 py-3">
                  <div className="text-body text-text-muted">
                    <b className="text-antracit">{fmtDateShort(n.occurredOn)}</b> · {n.kindLabel} · {n.authorName}
                  </div>
                  <p className="m-0 whitespace-pre-line [overflow-wrap:anywhere]">{n.body}</p>
                  {onAdd && (
                    <div className="flex flex-col items-start gap-1">
                      {/* aria-disabled i stället för disabled: knappen behåller fokus när den byter till "Tillagd", och skärmläsaren hör varför den inte går att använda. */}
                      {done ? (
                        <Button icon="check" aria-disabled="true">Tillagd i sammanfattningen</Button>
                      ) : (
                        <Button
                          icon="plus"
                          aria-disabled={fits ? undefined : "true"}
                          aria-describedby={fits ? undefined : `note-${n.id}-fel`}
                          onClick={() => {
                            if (fits) onAdd(n.id, n.body);
                          }}
                        >
                          Lägg till i sammanfattningen
                        </Button>
                      )}
                      {!done && !fits && <span id={`note-${n.id}-fel`} className="text-body font-bold">{SUMMARY_TOO_LONG}</span>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Stack>
    </Card>
  );
}

/**
 * "Skapa AI-utkast" (coach.monthlyDraft): utkast till observation per område, sammanfattning och plan – bara från månadens
 * godkända mötesrapporter, registrerad närvaro, anteckningarna i deltagarkortet och den godkända kartläggningen (med samtycke,
 * personnummer borttagna, aldrig vem som skrev – beslut 4 2026-10-09 och Karims beslut 2026-12-02). Aldrig nivå, grupper eller
 * taggar till AI. AI föreslår progressionsnivå 1–3 bara med ett citat ur underlaget (Karims beslut 2026-10-22); utkastet fylls i
 * automatiskt där fälten fortfarande är AI:s och märks (Karims beslut 2026-12-02) – coachen ändrar och godkänner. Utkastet skapas
 * automatiskt en gång per ärende och månad (rapportjobbet); "Skapa nytt AI-utkast" gör om det.
 */
function AiDraftCard({ v }: { v: Ok }) {
  const draft = useCommand(monthlyDraft);
  const d = v.aiDraft;
  // AI av (produktion utan leverantör, beslut 2026-10-08): klartext i stället för en knapp som inte fungerar.
  if (v.aiOff) {
    return (
      <Card title="AI-utkast" icon="sparkles">
        <Notice tone="warn" title="Tal till text är inte kopplat ännu" />
      </Card>
    );
  }
  const create = async () => {
    const res = await draft.run({ caseId: v.head.caseId, month: v.month }).catch(() => null);
    if (!res || !res.ok) {
      toast(res && !res.ok && res.message ? res.message : "AI-utkastet kunde inte skapas. Skriv observationerna själv.", "error");
      return;
    }
    if (res.status === "failed") toast(res.error ?? "AI-utkastet kunde inte skapas. Skriv observationerna själv.", "error");
    else if (res.status === "succeeded") toast("AI-utkasten är ifyllda. Gå igenom dem och ändra det som inte stämmer.");
    else toast("AI skriver utkasten. De visas här när de är klara.");
  };
  return (
    <Card title="AI-utkast" icon="sparkles">
      <Stack gap="sm">
        <Row gap="sm">
          <Button kind="secondary" icon="sparkles" pending={draft.pending || d?.status === "running"} onClick={() => void create()}>
            {d?.status === "succeeded" || v.areas.some((a) => a.aiObservationDraft) ? "Skapa nytt AI-utkast" : "Skapa AI-utkast"}
          </Button>
          {d?.status === "running" && (
            <span role="status" className="text-body font-bold">
              AI skriver utkasten …
            </span>
          )}
          {d?.status === "succeeded" && (
            <span className="text-body text-text-muted">
              <AiTag>AI-utkast</AiTag> Skapade {fmtDateTime(d.createdAt)}
            </span>
          )}
        </Row>
        {d?.status === "succeeded" && d.newerCheckIn && (
          <Notice tone="info" title="En mötesrapport har godkänts efter AI-utkastet">
            Den finns inte med i utkastet.
          </Notice>
        )}
        {d?.status === "failed" && (
          <Notice tone="warn" title="AI-utkastet kunde inte skapas">
            {d.error ?? "Skriv observationerna själv."}
          </Notice>
        )}
      </Stack>
    </Card>
  );
}
