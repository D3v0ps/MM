"use client";
// Kortet "Nivå och yrkesområde" (coachmötet 2026-10-09, Karims beslut 3; Karims beslut 2026-10-22): längst ned i kartläggningen
// och i deltagarkortets "Ändra nivå och yrkesområde" (Fler åtgärder). Den som kartlägger (Adam) eller coachen väljer nivå (1–5
// med namn) och taggen "Vill arbeta".
// Gruppen är deltagarens yrkesområde – den visas, men väljs inte här (den följer ärendets yrkesområde). Nivån krävs innan
// kartläggningen godkänns och tas sedan aldrig bort – den höjs (Höj nivå) eller byts. Valen sparas direkt (som kartläggningens
// fält sparas automatiskt) – ett anrop i taget, alltid det senaste läget. Misslyckas en sparning visas det senast sparade läget.
// Nivåhistoriken ("Nivå 1 från 9 okt (Amira), Nivå 2 från 22 okt (Sara)") visas under valen.
// "En rad till coacherna" är borttagen (UX-genomgången, paket 1, C15): den sparades som en vanlig anteckning (typen Övrigt) –
// raderna som redan finns står kvar i tidslinjen som förut. En anteckning skrivs med "Skriv anteckning" på deltagarkortets Översikt.
// Internt: syns aldrig för kommunen, i rapporter eller exporter och skickas aldrig till AI. AI placerar aldrig någon i en nivå.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { plural } from "@/core/format";
import { fmtDateShort, fmtTime } from "@/core/time";
import { useCommand, useQuery } from "@/shell/backend";
import { Badge, Button, Card, ErrorNotice, Field, Icon, Kv, Loading, Modal, Notice, Seg, Stack, toast, useModalClose, type ButtonKind, type SegOption } from "@/ui";
import { caseGroupingsSave, caseGroupingsView, caseLevelRaise, type CaseGroupings, type CaseGroupingsView, type GroupingOption, type LevelChange } from "../api";

type State = { levelId: string | null; tags: Record<string, string | null> };
const NONE = "";
const stateOf = (v: CaseGroupingsView): State => ({
  levelId: v.current.level?.id ?? null,
  tags: Object.fromEntries(v.options.tags.map((t) => [t.category, v.current.tags.find((x) => x.category === t.category)?.id ?? null])),
});
const opts = (xs: GroupingOption[], none?: string): SegOption<string>[] => [
  ...(none ? [{ value: NONE, label: none }] : []),
  ...xs.map((g) => ({ value: g.id, label: g.archived ? `${g.name} (arkiverad)` : g.name })),
];
/** "Nivå 3" ur "Nivå 3 – På väg" (historiken). */
const shortLevel = (name: string) => name.split(" – ")[0] ?? name;

/** Meningen efter en ny nivå: inbjudningarna till nivåns kommande aktiviteter. */
export function levelChangeText(r: Pick<LevelChange, "invited" | "removed">): string {
  const parts = [
    r.invited ? `Deltagaren är inbjuden till ${plural(r.invited, "kommande aktivitet", "kommande aktiviteter")} för nivån.` : "",
    r.removed ? `Deltagaren är borttagen ur ${plural(r.removed, "kommande aktivitet", "kommande aktiviteter")} för den förra nivån.` : "",
  ].filter(Boolean);
  return parts.join(" ");
}

/**
 * Kortet med valen. Utan skrivrätt (chef, systemadministratör): bara texten. bare: utan kortets ram (i deltagarkortets dialog).
 * requiredForApproval: kartläggningen – nivån krävs innan den godkänns (texten vid fältet).
 */
export function GroupingCard({
  caseId, title = "Nivå och yrkesområde", bare, requiredForApproval, areaAction, levelError,
}: { caseId: string; title?: string; bare?: boolean; requiredForApproval?: boolean; areaAction?: ReactNode; levelError?: string | null }) {
  const q = useQuery(caseGroupingsView, { caseId });
  const wrap = (children: ReactNode) => (bare ? <>{children}</> : <Card title={title} icon="layers">{children}</Card>);
  if (q.error) return wrap(<ErrorNotice error={q.error} onRetry={() => void q.refetch()} />);
  if (q.data === undefined) return wrap(<Loading />);
  if (q.data === null) return null;
  if (!q.data.canEdit) {
    return wrap(
      <Stack gap="sm">
        <GroupingSummary g={q.data.current} area={q.data.area} />
        <LevelHistory v={q.data} />
      </Stack>,
    );
  }
  return <Editor key={caseId} v={q.data} title={title} bare={bare} requiredForApproval={requiredForApproval} areaAction={areaAction} levelError={levelError} />;
}

/**
 * Raden i deltagarkortets huvud: nivå, yrkesområde och taggar som text och ikon – inga knappar (U9, Karims designregel
 * 2026-11-27). Höj nivå och Ändra nivå och yrkesområde står under Fler åtgärder (LevelRaiseButton, GroupingEditButton i
 * CaseActions). Raden ryms på en rad (etiketten bara för skärmläsare), så att flikraden syns utan att skrolla. Visas inte för den
 * som inte får se medlemskapen (frågan svarar null).
 */
export function CaseGroupingRow({ caseId, className }: { caseId: string; className?: string }) {
  const q = useQuery(caseGroupingsView, { caseId });
  if (!q.data) return null;
  const v = q.data;
  return (
    <div className={className} data-grouping-row="">
      <span className="sr-only">Nivå och yrkesområde:</span>
      {/* Text och ikon i huvudets statusrad – inga piller (Karims designregel 2026-11-27). */}
      <span className="inline-flex items-center gap-1.5">
        <Icon name="layers" />
        {v.current.level ? v.current.level.name : "Ingen nivå än"}
      </span>
      {v.area && (
        <span className="inline-flex items-center gap-1.5">
          <Icon name="users" />
          <span className="sr-only">Yrkesområde: </span>
          {v.area}
        </span>
      )}
      {v.current.tags.map((x) => (
        <span key={x.id} className="inline-flex items-center gap-1.5">
          <Icon name="hash" />
          {x.category}: {x.name}
        </span>
      ))}
    </div>
  );
}

/**
 * Höj nivå (ett klick till nästa nivå) under Fler åtgärder i deltagarkortets huvud. v = caseGroupingsView – CaseActions lägger
 * bara in knappen när den får ändra och det finns en nästa nivå (inte på nivå 5).
 */
export function LevelRaiseButton({ v, kind, className }: { v: CaseGroupingsView; kind?: ButtonKind; className?: string }) {
  const raise = useCommand(caseLevelRaise);
  if (!v.canEdit || !v.current.level || !v.nextLevel) return null;
  const level = v.current.level;
  const doRaise = async () => {
    if (raise.pending) return;
    const res = await raise.run({ caseId: v.caseId, fromLevelId: level.id }).catch(() => null);
    if (!res || !res.ok) {
      toast(res && !res.ok && res.message ? res.message : "Nivån kunde inte höjas.", "error");
      return;
    }
    toast(`Nivån är höjd till ${res.levelName}. ${levelChangeText(res)}`.trim());
  };
  return (
    <Button kind={kind} icon="trending-up" className={className} pending={raise.pending} onClick={() => void doRaise()}>
      Höj nivå<span className="sr-only"> till {v.nextLevel.name}</span>
    </Button>
  );
}

/**
 * Ändra nivå och yrkesområde under Fler åtgärder: samma val som i kartläggningen (Byt nivå, taggar, historiken) i en dialog.
 * areaAction: deltagarkortet lägger Byt yrkesområde i dialogen, vid yrkesområdet (src/features/arenden/screens/kort-yrkesomrade.tsx).
 */
export function GroupingEditButton({ caseId, areaAction, kind, className }: { caseId: string; areaAction?: ReactNode; kind?: ButtonKind; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button kind={kind} icon="edit" className={className} onClick={() => setOpen(true)}>
        Ändra nivå och yrkesområde<span className="sr-only"> och taggar</span>
      </Button>
      {open && (
        <Modal title="Nivå och yrkesområde" onClose={() => setOpen(false)} footer={<DoneButton />}>
          <GroupingCard caseId={caseId} bare areaAction={areaAction} />
        </Modal>
      )}
    </>
  );
}

/** Klar stänger som krysset. */
function DoneButton() {
  const close = useModalClose();
  return (
    <Button kind="primary" onClick={close}>
      Klar
    </Button>
  );
}

/** Nivåhistoriken: "Nivå 1 från 9 okt (Amira), Nivå 2 från 22 okt (Sara)". */
function LevelHistory({ v }: { v: CaseGroupingsView }) {
  if (v.levelHistory.length < 1) return null;
  return (
    <p className="m-0 text-text-muted" data-testid="nivahistorik">
      <span className="font-bold">Nivåhistorik: </span>
      {v.levelHistory.map((h) => `${shortLevel(h.name)} från ${fmtDateShort(h.from)}${h.byName ? ` (${h.byName})` : ""}`).join(", ")}
    </p>
  );
}

function Editor({
  v, title, bare, requiredForApproval, areaAction, levelError,
}: { v: CaseGroupingsView; title: string; bare?: boolean; requiredForApproval?: boolean; areaAction?: ReactNode; levelError?: string | null }) {
  const save = useCommand(caseGroupingsSave);
  const raise = useCommand(caseLevelRaise);
  const [state, setState] = useState<State>(() => stateOf(v));
  const [status, setStatus] = useState<{ kind: "idle" | "saving" | "saved" | "failed"; at?: string; text?: string }>({ kind: "idle" });
  const pending = useRef<State | null>(null);
  const running = useRef(false);
  // Senast sparade läget (serverns) – visas när en sparning misslyckas – och senast valda läget (ändringarna bygger på det).
  const saved = useRef<State>(state);
  const latest = useRef<State>(state);

  useEffect(() => {
    saved.current = stateOf(v);
    // Läget ändrades någon annanstans (en annan flik, Höj nivå) och inget sparas härifrån just nu: visa serverns läge.
    if (!running.current && !pending.current) {
      latest.current = saved.current;
      setState(saved.current);
    }
  }, [v]);

  const flush = async () => {
    if (running.current) return;
    running.current = true;
    while (pending.current) {
      const s = pending.current;
      pending.current = null;
      setStatus({ kind: "saving" });
      const res = await save.run({ caseId: v.caseId, levelId: s.levelId, tags: s.tags }).catch(() => null);
      if (!res || !res.ok) {
        pending.current = null;
        setStatus({ kind: "failed", text: res && !res.ok && res.message ? res.message : "Ändringen kunde inte sparas. Försök igen." });
        // Det senast sparade läget (inte läget när kortet visades) – det är det som finns i databasen.
        latest.current = saved.current;
        setState(saved.current);
        break;
      }
      saved.current = s;
      // Ny nivå: samma mening om inbjudningarna som Höj nivå (vid statusraden och som toast).
      const invites = res.invites ? levelChangeText(res.invites) : "";
      setStatus({ kind: "saved", at: res.savedAt, text: invites || undefined });
      if (invites) toast(invites);
    }
    running.current = false;
  };
  /** Ändra från det senast valda läget (aldrig ett läge som fångades när knappen ritades). */
  const change = (next: (prev: State) => State) => {
    const n = next(latest.current);
    latest.current = n;
    setState(n);
    pending.current = n;
    void flush();
  };

  const doRaise = async () => {
    if (!v.current.level || raise.pending || running.current) return;
    const res = await raise.run({ caseId: v.caseId, fromLevelId: v.current.level.id }).catch(() => null);
    if (!res || !res.ok) {
      setStatus({ kind: "failed", text: res && !res.ok && res.message ? res.message : "Nivån kunde inte höjas." });
      return;
    }
    setStatus({ kind: "saved", at: res.savedAt });
    toast(`Nivån är höjd till ${res.levelName}. ${levelChangeText(res)}`.trim());
  };

  const hasLevel = !!v.current.level;
  const statusText =
    status.kind === "saving"
      ? "Sparar…"
      : status.kind === "saved" && status.at
        ? `Sparat ${fmtTime(status.at)}${status.text ? `. ${status.text}` : ""}`
        : status.kind === "failed" ? (status.text ?? "") : "";
  // Inga hjälptexter vid valen (Karims designregel 2026-11-27) – statusraden under säger när valet är sparat. Att valen är interna
  // står i kortets märke "Bara för Miljonbemanning" – utan kortets ram (deltagarkortets dialog) som en rad i uppgifterna.
  const body = (
    <Stack>
      {bare && <Kv items={[["Vem ser valen?", "Bara Miljonbemanning"]]} />}
      {requiredForApproval && !hasLevel && (
        <Notice tone="info" icon="layers" title="Välj nivå innan du godkänner kartläggningen">
          Deltagaren bjuds sedan in automatiskt till nivåns aktiviteter.
        </Notice>
      )}
      <Field label="Nivå" id={`gr-niva-${v.caseId}`} required={requiredForApproval} error={!hasLevel && levelError ? levelError : undefined}>
        <Seg
          id={`gr-niva-${v.caseId}`}
          ariaLabel="Nivå"
          value={state.levelId ?? NONE}
          onValueChange={(x) => x && change((prev) => ({ ...prev, levelId: x }))}
          // "Ingen nivå än" bara innan nivån är satt – sedan byts den, den tas inte bort.
          options={opts(v.options.levels, hasLevel ? undefined : "Ingen nivå än")}
        />
      </Field>
      {hasLevel && v.nextLevel && (
        <div>
          <Button kind="secondary" icon="trending-up" pending={raise.pending} onClick={() => void doRaise()}>
            Höj nivå<span className="sr-only"> till {v.nextLevel.name}</span>
          </Button>
        </div>
      )}
      <LevelHistory v={v} />
      <div className="flex flex-col gap-1">
        <span className="text-ui font-bold">Yrkesområde (gruppen)</span>
        <span className="text-body">{v.area ?? "Yrkesområde saknas"}</span>
        {areaAction && <div>{areaAction}</div>}
      </div>
      {v.options.tags.map((t, i) => (
        <Field key={t.category} label={t.category} id={`gr-tagg-${v.caseId}-${i}`}>
          <Seg
            id={`gr-tagg-${v.caseId}-${i}`}
            ariaLabel={t.category}
            value={state.tags[t.category] ?? NONE}
            onValueChange={(x) => change((prev) => ({ ...prev, tags: { ...prev.tags, [t.category]: x || null } }))}
            options={opts(t.values, "Inte valt")}
          />
        </Field>
      ))}
      <div role="status" aria-live="polite" data-grouping-status={status.kind} className="flex min-h-6 items-center gap-1.5 text-small text-text-muted">
        {status.kind !== "idle" && <Icon name={status.kind === "failed" ? "alert" : status.kind === "saving" ? "clock" : "check"} className={status.kind === "failed" ? "text-rod" : undefined} />}
        <span className={status.kind === "failed" ? "font-bold text-antracit" : undefined}>{statusText}</span>
      </div>
    </Stack>
  );
  if (bare) return body;
  return (
    <Card title={title} icon="layers" actions={<Badge tone="outline" icon="lock">Bara för Miljonbemanning</Badge>}>
      {body}
    </Card>
  );
}

/** Nivå, yrkesområde och taggar som text + ikon (deltagarkortets huvud och läsläget). */
export function GroupingSummary({ g, area, empty = "Ingen nivå eller tagg ännu." }: { g: CaseGroupings; area?: string | null; empty?: string }) {
  if (!g.level && !g.tags.length && !area) return <span className="text-small text-text-muted">{empty}</span>;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {g.level ? (
        <Badge tone="blue" icon="layers">
          {g.level.name}
        </Badge>
      ) : (
        <Badge tone="outline" icon="layers">
          Ingen nivå än
        </Badge>
      )}
      {area && (
        <Badge tone="outline" icon="users">
          <span className="sr-only">Yrkesområde: </span>
          {area}
        </Badge>
      )}
      {g.tags.map((x) => (
        <Badge key={x.id} tone="grey" icon="hash">
          {x.category}: {x.name}
        </Badge>
      ))}
    </span>
  );
}
