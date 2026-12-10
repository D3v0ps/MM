"use client";
// Kartläggning vecka 1 (/kartlaggning/:caseId) – deltagarens reella kompetens, yrkesmål och valt yrkesspår. Längst ned
// kortet "Nivå och yrkesområde" (src/features/grupper/screens/grouping-card.tsx, coachmötet 2026-10-09) – sparas direkt. Nivån
// krävs innan kartläggningen godkänns (Karims beslut 2026-10-22: "Nivåerna bestäms efter kartläggningen").
// Anpassningar beskrivs funktionellt – aldrig diagnoser. Port av prototypens coach.kartlaggning. Utkastet sparas automatiskt
// på servern tills kartläggningen är godkänd (useAutosave, beslut 2026-10-02) – en text som ser ut som en diagnos stoppar
// autosparningen tills den är borttagen. Fälten ligger i utkastminnet (useDraft), så Tillbaka visar dem igen.
// Godkänn med fel (UX-genomgången, paket 1, C7): en felsammanfattning överst med länkar till fälten – också nivån och
// yrkesspåret – får fokus (GOV.UK-mönstret, som mötesformuläret). Ingen kvittens efter godkännandet – rutan "Kartläggningen
// är godkänd" får fokus i stället, så att inget täcker Spara ändringar.
import { useEffect, useRef, useState } from "react";
import { AUTOSAVE_INTAKE } from "@/api/invalidation";
import { fmtDate } from "@/core/time";
import { newEditSession, useAutosave, type AutosaveResult } from "@/shell/autosave";
import { useCommand, useQuery } from "@/shell/backend";
import { rebaseStaleDraft, useDraft, useDraftMemory, useUnsavedGuard } from "@/shell/guard";
import type { ScreenProps } from "@/shell/routes";
import { AutosaveStatus, Badge, Button, Card, ErrorSummary, Field, focusErrorSummary, FormGrid, Input, Notice, Page, Row, Seg, Select, Stack, TextArea, toast } from "@/ui";
import { LEVEL_REQUIRED_TEXT } from "@/core/groupings";
import { caseGroupingsView } from "@/features/grupper/api";
import { GroupingCard } from "@/features/grupper/screens/grouping-card";
import { intakeDiscard, intakePage, intakeSave, type IntakePage } from "../api";
import { MeetingCancel } from "./avbryt";
import { CaseHeadView, caseCrumbs, CasePicker, Chips, customerPerspective, GateView, PageState, Persp, useCaseView } from "./shared";

type Ok = Extract<IntakePage, { kind: "ok" }>;
const DIGITAL = ["Van vid mobil, ovan vid dator", "Använder e-post och BankID själv", "Behöver stöd med digitala tjänster", "Van datoranvändare"];
const LICENCE = ["Inget körkort", "Övningskör", "B-körkort", "C-körkort eller högre", "Truckkort"];
/** Ord som tyder på en diagnos. Diagnoser dokumenteras aldrig i Miljonmatch (CLAUDE.md, klarspråk och funktionella beskrivningar). */
const DIAGNOSIS = /(^|[^a-zåäö0-9])(diagnos|adhd|autism|asperger|depression|ptsd|bipolär|schizofren|diabetes|epilepsi|dyslexi|utmattningssyndrom|ångestsyndrom)/i;
const REQUIRED: Record<string, string> = {
  workExperience: "Beskriv arbetslivserfarenheten.", education: "Fyll i utbildning.", languageNotes: "Beskriv språket.", digitalSkills: "Välj digital vana.",
  drivingLicence: "Välj körkort.", workGoals: "Skriv yrkesmålet.", chosenTrack: "Välj yrkesspår.", firstWeekGoal: "Skriv första veckomålet.",
};
/** Fältens id i formuläret – länkarna i felsammanfattningen. Nivån ligger i kortet Nivå och yrkesområde (gr-niva-<ärende>). */
const FIELD_ID: Record<string, string> = {
  workExperience: "ia-work", education: "ia-edu", languageNotes: "ia-lang", digitalSkills: "ia-dig", drivingLicence: "ia-lic", workGoals: "ia-goal",
  chosenTrack: "ia-track", adaptations: "ia-adapt", firstWeekGoal: "ia-first",
};
/** Ordningen i sammanfattningen: som fälten står på sidan, nivån sist. */
const FIELD_ORDER = ["workExperience", "education", "languageNotes", "digitalSkills", "drivingLicence", "workGoals", "chosenTrack", "adaptations", "firstWeekGoal", "level"];
const SUMMARY_ID = "ia-fel";
const uniq = (xs: string[]) => [...new Set(xs)];
/** Listan med ett sparat värde som inte finns bland alternativen sist. */
const withValue = (list: string[], value: string) => uniq([...list, ...(value && !list.includes(value) ? [value] : [])]);

export function KartlaggningScreen({ params }: ScreenProps) {
  if (!params.caseId) {
    return (
      <CasePicker kind="kartlaggning" title="Kartläggning" basePath="/kartlaggning" actionLabel="Öppna" />
    );
  }
  return <Kartlaggning caseId={params.caseId} />;
}

function Kartlaggning({ caseId }: { caseId: string }) {
  const q = useQuery(intakePage, { caseId });
  const v = q.data;
  if (!v) return <PageState title="Kartläggning" error={q.error} onRetry={() => void q.refetch()} />;
  if (v.kind === "gate") return <GateView gate={v.gate} title="Kartläggning" listPath="/kartlaggning" />;
  return <IntakeForm key={caseId} v={v} />;
}

type F = { workExperience: string; education: string; languageNotes: string; digitalSkills: string; drivingLicence: string; workGoals: string; chosenTrack: string; adaptations: string; firstWeekGoal: string };

/** Fälten som de trimmas i anropet. */
const trimmed = (f: F): F => Object.fromEntries(Object.entries(f).map(([k, x]) => [k, String(x).trim()])) as F;

function IntakeForm({ v }: { v: Ok }) {
  const save = useCommand(intakeSave);
  const discard = useCommand(intakeDiscard);
  // Nivån (kortet Nivå och yrkesområde) – krävs innan godkännandet. Samma fråga som kortet, så valet syns här direkt.
  const levels = useQuery(caseGroupingsView, { caseId: v.head.caseId });
  // Automatisk utkastsparning räknar bara om deltagarlistan och kortet – inte sidan själv.
  const draftSave = useCommand(intakeSave, { invalidate: AUTOSAVE_INTAKE });
  const [editSession] = useState(newEditSession);
  useCaseView(v.head.caseId);
  const c = v.head;
  const ia = v.intake;
  const initialForm = (): F => ({
    workExperience: ia?.workExperience ?? "", education: ia?.education ?? "", languageNotes: ia?.languageNotes ?? "", digitalSkills: ia?.digitalSkills ?? "",
    drivingLicence: ia?.drivingLicence ?? "", workGoals: ia?.workGoals ?? "", chosenTrack: ia?.chosenTrack ?? "", adaptations: ia?.adaptations ?? "", firstWeekGoal: ia?.firstWeekGoal ?? "",
  });
  // Utkastminne (bara i minnet): fälten, sparat läge och senaste sparningstid finns kvar om sidan lämnas (2.A).
  const draftKey = `kartlaggning|${c.caseId}`;
  // Raden på servern är nyare än utkastet i minnet (t.ex. Byt yrkesområde, som tömmer valt yrkesspår, medan coachen var på
  // deltagarkortet): utkastet lyfts till raden innan formuläret läser det – fält som bara servern ändrat tar serverns värde,
  // coachens osparade ändringar ligger kvar, och versionen blir serverns. Annars skulle ett gammalt yrkesspår visas som valt och
  // nästa sparning få "ändrats i en annan flik" fast ingen annan flik finns. En gång, när formuläret visas.
  const memory = useDraftMemory();
  useState(() =>
    rebaseStaleDraft(memory, { key: draftKey, saved: `${draftKey}|sparat`, version: `${draftKey}|version`, server: initialForm(), serverVersion: ia?.version ?? null }),
  );
  const fDraft = useDraft<F>(draftKey, initialForm);
  const f = fDraft.value;
  const setF = fDraft.set;
  const baselineDraft = useDraft<string>(`${draftKey}|sparat`, () => JSON.stringify(initialForm()));
  const [baseline, setBaseline] = [baselineDraft.value, baselineDraft.set];
  const savedAtDraft = useDraft<string | null>(`${draftKey}|sparadtid`, null);
  // Radens version (0022): skickas som expectedVersion – samma kartläggning sparad i en annan flik ger "conflict", inget skrivs över.
  const versionDraft = useDraft<number | null>(`${draftKey}|version`, ia?.version ?? null);
  const versionRef = useRef<number | null>(versionDraft.value);
  useEffect(() => {
    versionRef.current = versionDraft.value;
  }, [versionDraft.value]);
  const rememberVersion = (version: number) => {
    versionRef.current = version;
    versionDraft.set(version);
  };
  // Kartläggningens id – också när autosparningen skapade raden (sidan hämtas inte om efter en autosparning, och id:t ligger i
  // utkastminnet som versionen så att Avbryt hittar utkastet när sidan visas igen). Avbryt → Ta bort utkastet tar bort just den raden
  // i versionen som skärmen såg.
  const intakeIdDraft = useDraft<string | null>(`${draftKey}|id`, ia?.id ?? null);
  const intakeIdRef = useRef<string | null>(intakeIdDraft.value ?? ia?.id ?? null);
  const rememberIntakeId = (id: string) => {
    intakeIdRef.current = id;
    if (intakeIdDraft.value !== id) intakeIdDraft.set(id);
  };
  const forgetDraft = () => [fDraft, baselineDraft, savedAtDraft, versionDraft, intakeIdDraft].forEach((d) => d.clear());
  const [allTracks, setAllTracks] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savedNow, setSavedNow] = useState<"approved" | "draft" | null>(null);
  // Godkänd: rutan överst får fokus när den har ritats. Den sätts efter anropet (await), så React ritar den i en egen uppgift –
  // en bildruta (requestAnimationFrame) kan komma före renderingen och hitta ingen ruta (E2E under last 2026-12-09).
  useEffect(() => {
    if (savedNow === "approved") document.getElementById("ia-godkand")?.focus();
  }, [savedNow]);
  // Senaste försöket som stoppades: true = Godkänn, false = Spara utkast (titeln i felsammanfattningen), null = inget.
  const [attempt, setAttempt] = useState<boolean | null>(null);
  // Utkastet bygger på det sparade läget och versionen: de läggs i minnet med första ändringen (också i en godkänd kartläggning,
  // som inte sparas automatiskt), så att utkastet kan lyftas till raden på servern om den ändras medan sidan är lämnad.
  const anchorDraft = () => {
    if (!memory.peek(`${draftKey}|sparat`).has) baselineDraft.set(baseline);
    if (!memory.peek(`${draftKey}|version`).has && versionRef.current != null) versionDraft.set(versionRef.current);
  };
  const set = (k: keyof F, val: string) => {
    anchorDraft();
    setF((x) => ({ ...x, [k]: val }));
    if (errors[k]) setErrors((e) => {
      const n = { ...e };
      delete n[k];
      return n;
    });
  };
  const diag = DIAGNOSIS.test(f.adaptations);
  const approved = ia?.status === "approved";
  const req = !approved;
  const persp = customerPerspective(v.referrer);
  const changeKey = JSON.stringify(f);
  const dirty = changeKey !== baseline;
  // Automatisk utkastsparning – bara tills kartläggningen är godkänd ("Spara ändringar" på en godkänd görs av coachen själv).
  const autosave = useAutosave({
    enabled: !approved && !save.pending,
    dirty,
    changeKey,
    initialSavedAt: savedAtDraft.value,
    save: async ({ keepalive }): Promise<AutosaveResult> => {
      const snapshot = JSON.stringify(f);
      if (diag) return { ok: false, reason: "invalid", text: "Sparas inte automatiskt förrän diagnosen är borttagen" };
      const res = await draftSave.run({ caseId: c.caseId, data: trimmed(f), approve: false, autosave: true, editSession, expectedVersion: versionRef.current ?? undefined }, { keepalive }).catch(() => null);
      if (!res) return { ok: false, reason: "failed" };
      if (!res.ok) {
        if (res.error === "conflict") return { ok: false, reason: "invalid", text: "Kartläggningen har ändrats i en annan flik eller på en annan enhet – ladda om sidan. Inget skrivs över." };
        return { ok: false, reason: "failed" };
      }
      rememberVersion(res.version);
      rememberIntakeId(res.intakeId);
      setBaseline(snapshot);
      savedAtDraft.set(res.savedAt);
      return { ok: true, savedAt: res.savedAt };
    },
  });
  useUnsavedGuard(dirty && !save.pending, undefined, { trySave: () => autosave.flush() });
  const restartDraft = () => {
    setF(initialForm());
    setErrors({});
    forgetDraft();
  };

  const doSave = async (approve: boolean) => {
    const e: Record<string, string> = {};
    if (approve) for (const [k, msg] of Object.entries(REQUIRED)) if (!String(f[k as keyof F] || "").trim()) e[k] = msg;
    if (diag) e.adaptations = "Texten ser ut att innehålla en diagnos. Beskriv i stället vad deltagaren behöver i arbetet.";
    // Nivån krävs innan godkännandet (servern prövar igen) – prövas med de andra fälten och felet står vid nivåvalet.
    if (approve && levels.data && !levels.data.current.level) e.level = LEVEL_REQUIRED_TEXT;
    setErrors(e);
    if (Object.keys(e).length) {
      // Felsammanfattningen överst får fokus – länkarna leder till fälten (också nivån och yrkesspåret).
      setAttempt(approve);
      focusErrorSummary(SUMMARY_ID);
      return;
    }
    setAttempt(null);
    // En pågående autosparning får bli klar först.
    await autosave.settle();
    const res = await save.run({ caseId: c.caseId, data: trimmed(f), approve, expectedVersion: versionRef.current ?? undefined }).catch(() => null);
    if (!res || !res.ok) {
      // Spåret hör inte till deltagarens yrkesområde: felet står vid valet.
      if (res && !res.ok && res.error === "track" && res.message) {
        setErrors({ chosenTrack: res.message });
        setAttempt(approve);
        focusErrorSummary(SUMMARY_ID);
        return;
      }
      toast(res && !res.ok && res.message ? res.message : "Kartläggningen kunde inte sparas.", "error");
      return;
    }
    rememberVersion(res.version);
    rememberIntakeId(res.intakeId);
    // Sparat läge först, sedan glöms minnet (sidan hämtas om och visar det sparade).
    setBaseline(JSON.stringify(f));
    autosave.markSaved(res.savedAt);
    forgetDraft();
    // Godkänd: rutan överst säger det och får fokus (effekten ovan) – ingen kvittens som täcker knapparna längst ned.
    setSavedNow(approve ? "approved" : "draft");
    if (!approve) toast("Utkastet är sparat.");
  };
  const summaryItems = attempt === null ? [] : FIELD_ORDER.filter((k) => errors[k]).map((k) => ({ id: k === "level" ? `gr-niva-${c.caseId}` : FIELD_ID[k], text: errors[k] }));

  return (
    <Page
      title="Kartläggning vecka 1"
      crumbs={caseCrumbs(c, "Kartläggning")}
      actions={
        approved ? (
          <Badge tone="blue" icon="check">
            Godkänd {ia?.approvedAt ? fmtDate(ia.approvedAt) : ""}
          </Badge>
        ) : (
          <Badge tone="outline" icon="edit">
            {ia ? "Utkast" : "Ny"}
          </Badge>
        )
      }
    >
      <ErrorSummary id={SUMMARY_ID} items={summaryItems} title={attempt ? "Kartläggningen kan inte godkännas ännu" : "Rätta det här innan du sparar"} />
      <Card>
        <Row between>
          <CaseHeadView head={c} />
          <Persp role={persp.role} userId={persp.userId} to={`/portal/deltagare/${encodeURIComponent(c.caseId)}`} label="Se deltagaren från kommunens håll" />
        </Row>
      </Card>
      {fDraft.restored && dirty && (
        <Notice tone="info" icon="edit" title="Ditt osparade utkast är återställt">
          <Button kind="ghost" icon="reset" onClick={restartDraft}>
            Börja om
          </Button>
        </Notice>
      )}
      {v.stuck && (
        <Notice tone="warn" title={`Fastnat i fas ${v.stuck.phase} (${v.stuck.phaseName})`}>
          {v.stuck.days} dagar i fasen – gränsen är {v.stuck.maxDays} dagar.
        </Notice>
      )}
      {v.backgroundInfo && (
        <Notice tone="info" title="Från beställningen">
          {v.backgroundInfo}
          {v.needsInterpreter ? " Deltagaren behöver tolk." : ""}
        </Notice>
      )}
      {savedNow === "approved" && (
        <Notice tone="ok" title="Kartläggningen är godkänd" id="ia-godkand" tabIndex={-1}>
          <Row className="mt-1">
            <Button kind="primary" iconRight="arrow-right" to={`/avstamning/${encodeURIComponent(c.caseId)}`}>
              Öppna mötet
            </Button>
          </Row>
        </Notice>
      )}

      <Card title="Erfarenhet och utbildning" icon="briefcase">
        <FormGrid>
          <Field full label="Arbetslivserfarenhet" id="ia-work" required={req} error={errors.workExperience}>
            <TextArea rows={3} value={f.workExperience} onValueChange={(x) => set("workExperience", x)} maxLength={800} />
          </Field>
          <Field label="Utbildning" id="ia-edu" required={req} error={errors.education}>
            <Input value={f.education} onValueChange={(x) => set("education", x)} maxLength={160} />
          </Field>
          <Field label="Modersmål och svenska i arbetet" id="ia-lang" required={req} error={errors.languageNotes}>
            <Input value={f.languageNotes} onValueChange={(x) => set("languageNotes", x)} maxLength={200} />
          </Field>
          <Field full label="Digital vana" id="ia-dig" required={req} error={errors.digitalSkills}>
            <Seg id="ia-dig" ariaLabel="Digital vana" value={f.digitalSkills} onValueChange={(x) => set("digitalSkills", x)} options={withValue(DIGITAL, f.digitalSkills)} />
          </Field>
          <Field full label="Körkort" id="ia-lic" required={req} error={errors.drivingLicence}>
            <Seg id="ia-lic" ariaLabel="Körkort" value={f.drivingLicence} onValueChange={(x) => set("drivingLicence", x)} options={withValue(LICENCE, f.drivingLicence)} />
          </Field>
        </FormGrid>
      </Card>

      <Card title="Mål och yrkesspår" icon="target">
        <Stack>
          <Field label="Vilket arbete vill deltagaren ha?" id="ia-goal" required={req} error={errors.workGoals}>
            <Input value={f.workGoals} onValueChange={(x) => set("workGoals", x)} maxLength={200} />
          </Field>
          {/* Ett spår utanför yrkesområdet stoppas av servern – felet står vid valet (error "track"). */}
          <Field label="Valt yrkesspår" id="ia-track" required={req} error={errors.chosenTrack}>
            {allTracks ? (
              <Select value={f.chosenTrack} placeholder="Välj yrkesspår" onValueChange={(x) => set("chosenTrack", x)} options={v.tracks.all} />
            ) : (
              <Seg id="ia-track" ariaLabel="Valt yrkesspår" value={f.chosenTrack} onValueChange={(x) => set("chosenTrack", x)} options={withValue(v.tracks.area, f.chosenTrack)} />
            )}
          </Field>
          <div>
            <Button kind="ghost" icon={allTracks ? "chevron-up" : "chevron-down"} onClick={() => setAllTracks(!allTracks)}>
              {allTracks ? "Visa bara spår i avtalsområdet" : "Visa spår i alla avtalsområden"}
            </Button>
          </div>
          <Field label="Behov av anpassning" id="ia-adapt" error={errors.adaptations}>
            <TextArea rows={2} value={f.adaptations} invalid={diag} onValueChange={(x) => set("adaptations", x)} maxLength={300} />
          </Field>
          {diag && !errors.adaptations && (
            <Notice tone="warn" title="Det ser ut som en diagnos – beskriv i stället vad deltagaren behöver i arbetet." />
          )}
          <Field label="Första veckomål" id="ia-first" required={req} error={errors.firstWeekGoal}>
            <Input value={f.firstWeekGoal} onValueChange={(x) => set("firstWeekGoal", x)} maxLength={140} />
          </Field>
          <Chips label="Förslag på första veckomål" items={v.firstWeekGoals.filter((x) => x !== f.firstWeekGoal)} onPick={(g) => set("firstWeekGoal", g)} />
        </Stack>
      </Card>

      {/* Nivå, yrkesområde och Vill arbeta (coachmötet 2026-10-09, Karims beslut 2026-10-22) – sparas direkt, internt för Miljonbemanning. */}
      <GroupingCard caseId={c.caseId} requiredForApproval={!approved} levelError={errors.level} />

      <Row>
        {approved ? (
          <Button kind="primary" icon="check" pending={save.pending} onClick={() => void doSave(false)}>
            Spara ändringar
          </Button>
        ) : (
          <>
            <Button kind="primary" size="lg" icon="check" pending={save.pending} onClick={() => void doSave(true)}>
              Godkänn kartläggningen
            </Button>
            <Button kind="secondary" icon="file" pending={save.pending} onClick={() => void doSave(false)}>
              Spara utkast
            </Button>
          </>
        )}
        {/* Avbryt (Karims beslut 2026-12-02): sparar det osparade och frågar Behåll utkastet / Ta bort utkastet – en godkänd
            kartläggning tas aldrig bort (bara vaktens fråga om något inte är sparat). */}
        <MeetingCancel
          caseId={c.caseId}
          title="Avbryt kartläggningen?"
          flush={() => autosave.flush()}
          hasDraft={() => !approved && !!intakeIdRef.current}
          canDiscard={() => !approved}
          savedAt={autosave.savedAt}
          discard={async () => {
            const id = intakeIdRef.current;
            const version = versionRef.current;
            if (!id || version == null) return false;
            const res = await discard.run({ caseId: c.caseId, intakeId: id, expectedVersion: version }).catch(() => null);
            if (!res || !res.ok) {
              toast(res && !res.ok && res.message ? res.message : "Utkastet kunde inte tas bort.", "error");
              return false;
            }
            toast("Utkastet är borttaget.");
            return true;
          }}
          forget={forgetDraft}
          pending={save.pending}
        />
        {!approved && <AutosaveStatus state={autosave.state} savedAt={autosave.savedAt} invalidText={autosave.invalidText} />}
      </Row>
    </Page>
  );
}
