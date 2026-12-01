"use client";
// Deltagarkortets flikar Progression och resultat (hette Händelser och utfall före Karims beslut 2026-11-25), Avvikelser (med
// kallelse till kommunen) och Praktik (prototypens views/arenden.js).
import { useState, type FormEvent } from "react";
import { useCommand, useQuery } from "@/shell/backend";
import { useSession } from "@/shell/session";
import { dayOf, fmtDate, fmtDateTime, fmtDateTimeLong } from "@/core/time";
import { RESULT_CLASS_LABEL } from "@/core/labels";
import {
  Badge, BuildPhase, Button, Card, Check, DateInput, DateTimeInput, Empty, Field, FormGrid, Icon, Kv, List, ListItem, Modal, Notice, Select, SlaBadge, Split, Stack,
  TextArea, cn, toast, useConfirm, type IconName,
} from "@/ui";
import { deviationCallCustomer, deviationSave } from "@/features/coach/api";
import { EndPlacementModal, PlacementModal } from "@/features/praktik/screens/placement-modal";
import { caseDeviations, caseEvents, casePlacements, type CaseDeviationRow, type CaseDeviations } from "../api";
import { canOpen, caseLink, clip, fd, FOUR, MiniList, PLACEMENT, PNR_ERROR, PNR_RE, TabQuery, withDot } from "./common";
import { deviationHasPnr } from "@/core/deviations";
import { CustSwitch, type TabProps } from "./kort";
import { BonusCard } from "@/features/bonus/screens/kort-bonus";

// ---------------------------------------------------------------- Progression och resultat (nyckeln handelser)
// Utfallet, händelserna och kortet Progression och resultat (stegen). Delmålen har en egen flik sedan 2026-11-25.
const eventIcon = (kind: string): IconName =>
  kind === "praktik_startad" ? "briefcase" : kind === "arbete_paborjat" || kind === "arbetserbjudande" ? "award" : kind === "studier_paborjade" ? "book" : "target";

export function TabHandelser({ card }: TabProps) {
  const q = useQuery(caseEvents, { caseId: card.caseId });
  const role = useSession().actor.role;
  const team = card.access === "team";
  const can = canOpen("coach.handelse", role) && card.edit;
  return (
    <TabQuery q={q}>
      {(e) => {
        const prelim = e.result?.resultClass === "result" && !e.result.verifiedAt;
        const shown = e.events;
        return (
          <Stack>
            {!team && (
              <Card
                title="Utfall"
                icon="target"
                actions={
                  <div className="flex flex-wrap items-center gap-1.5">
                    {can && (card.status === "active" || card.status === "closed") && <Button icon="plus" to={caseLink("/handelse", card.caseId)}>Registrera händelse</Button>}
                    {/* Också ett bekräftat ärende som inte har startat (deltagaren kom aldrig, Karims beslut 2026-11-09) – arenden.caseClose tar emot det. */}
                    {can && (card.status === "active" || card.status === "confirmed") && <Button icon="check-square" to={caseLink("/handelse", card.caseId, { lage: "avslut" })}>Avsluta insatsen</Button>}
                  </div>
                }
              >
                <Stack gap="sm">
                  {card.status === "closed" && e.result ? (
                    <Kv
                      items={[
                        ["Avslutad", fmtDate(e.result.endDate)],
                        ["Avslutsorsak", e.result.endReasonLabel],
                        [
                          "Resultatklass",
                          <span key="rc" className="flex flex-wrap items-center gap-1.5">
                            {e.result.resultClass === "result" ? (
                              <Badge tone="blue" icon="award">{RESULT_CLASS_LABEL.result}</Badge>
                            ) : e.result.resultClass === "excluded" ? (
                              <Badge tone="grey" icon="minus-circle">{RESULT_CLASS_LABEL.excluded}</Badge>
                            ) : (
                              <Badge tone="outline" icon="circle">{e.result.resultClass ? RESULT_CLASS_LABEL[e.result.resultClass] : "Ej klassad"}</Badge>
                            )}
                            {prelim && <Badge tone="red" icon="alert-circle">Preliminärt</Badge>}
                          </span>,
                        ],
                        e.result.resultClass === "result"
                          ? ["Verifiering", e.result.verifiedAt ? `Verifierad ${fmtDate(e.result.verifiedAt)}` : "Saknas"]
                          : null,
                      ]}
                    />
                  ) : (
                    <p>Insatsen {card.status === "active" ? "pågår" : "har inte startat"}.</p>
                  )}
                  {e.resultDefinitionUnset && (
                    <p className="flex items-start gap-1.5">
                      <Icon name="info" className="mt-0.5 flex-none" />
                      Resultatdefinitionen är ej fastställd i avtalet.
                    </p>
                  )}
                </Stack>
              </Card>
            )}
            <Card flush title={team ? `Arbetsgivarkontakter och händelser (${shown.length})` : `Händelser (${shown.length})`} icon="award">
              {team && (
                <div className="px-[18px] pt-4">
                  <p className="text-text-muted">
                    Arbetsgivarkontakter i godkända mötesrapporter: <b>{e.checkInContacts}</b>.
                  </p>
                </div>
              )}
              {shown.length === 0 ? (
                <Empty icon="award" title="Inga händelser ännu" />
              ) : (
                <List>
                  {shown.map((ev) => (
                    <ListItem key={ev.id} data-mal={`ev:${ev.id}`} leading={<Icon name={eventIcon(ev.kind)} size="lg" />} title={ev.label} sub={`${fmtDate(ev.occurredOn)}${ev.actor ? ` · ${ev.actor}` : ""}`}>
                      {ev.note && <span>{ev.note}</span>}
                      <span className="flex flex-wrap items-center gap-1.5">
                        {ev.verificationKind ? <Badge tone="bluetone" icon="paperclip">Verifierad: {ev.verificationKind}</Badge> : <Badge tone="outline" icon="help">Ingen verifiering</Badge>}
                        {ev.needsVerification && <Badge tone="red" icon="alert-circle">Preliminärt</Badge>}
                        {ev.possibleBonus && (
                          <>
                            <Badge tone="outline" icon="star">Möjligt underlag för progression och resultat</Badge>
                            {!e.bonusEnabled && <BuildPhase fas={3} off />}
                          </>
                        )}
                      </span>
                    </ListItem>
                  ))}
                </List>
              )}
            </Card>
            {/* Bonusstegen (beslut 2026-11-04): inte för teamet – bonus är ett ekonomiskt villkor. Kortet döljer sig självt när bonus är
                avstängd eller aktören inte får se bonus (begränsade testare). */}
            {!team && <BonusCard caseId={card.caseId} />}
          </Stack>
        );
      }}
    </TabQuery>
  );
}

// ---------------------------------------------------------------- Avvikelser
const DEV_SUGGEST = [
  "Upprepad ogiltig frånvaro",
  "Planen håller inte – behöver omplanering",
  "Deltagaren har avbrutit praktiken",
  "Praktiska hinder påverkar insatsen (till exempel resor eller barnomsorg)",
];

export function TabAvvikelser({ card }: TabProps) {
  const q = useQuery(caseDeviations, { caseId: card.caseId });
  return <TabQuery q={q}>{(m) => <Deviations card={card} m={m} />}</TabQuery>;
}

function Deviations({ card, m }: { card: TabProps["card"]; m: CaseDeviations }) {
  const confirm = useConfirm();
  const save = useCommand(deviationSave);
  const [form, setForm] = useState(false);
  // Avvikelsen som fylls i eller ändras (Fyll i åtgärd / Ändra – Karims beslut 2026-11-25).
  const [editing, setEditing] = useState<string | null>(null);
  const [call, setCall] = useState<{ id: string } | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const devs = m.deviations;
  const open = devs.filter((x) => x.open);
  const cr = card.customerRole;
  const close = async (dv: CaseDeviationRow) => {
    void dv;
    const ok = await confirm({ body: <p>Markera avvikelsen som åtgärdad?</p>, confirmLabel: "Markera som åtgärdad" });
    if (!ok) return;
    await save.run({ id: dv.id, caseId: card.caseId, data: { status: "closed" } }).catch(() => null);
    toast("Avvikelsen är markerad som åtgärdad.");
  };
  return (
    <Stack>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {card.edit && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button kind="primary" icon="calendar" className="whitespace-normal" onClick={() => setCall({ id: open[0] ? open[0].id : "" })}>
              Kalla kommunen till uppföljning
            </Button>
            {!form && (
              <Button icon="plus" onClick={() => setForm(true)}>
                Ny avvikelse
              </Button>
            )}
          </div>
        )}
      </div>
      {sent && (
        <Notice tone="ok" title="Kallelsen är skickad">
          <Stack gap="sm">
            <div>Föreslagen tid {fmtDateTimeLong(sent)}.</div>
            {cr && (
              <div>
                <CustSwitch card={card} tab="meddelanden" label={(who) => `Se kallelsen som ${who}`} />
              </div>
            )}
          </Stack>
        </Notice>
      )}
      {form && (
        <Card title="Ny avvikelse" icon="flag">
          <DeviationForm
            card={card}
            m={m}
            onDone={(id, needsCust) => {
              setForm(false);
              if (id && needsCust) setCall({ id });
            }}
          />
        </Card>
      )}
      {m.repeated && open.length === 0 && (
        <Notice tone="warn" title="Upprepad ogiltig frånvaro är flaggad">
          {m.repeated.count} ogiltiga frånvarotillfällen inom {m.repeated.withinDays} dagar.
        </Notice>
      )}
      {devs.length === 0 && !form && (
        <Card>
          <Empty icon="flag" title="Inga avvikelser." />
        </Card>
      )}
      {devs.map((dv) => (
        <Card
          key={dv.id}
          data-mal={`dev:${dv.id}`}
          tone={dv.open ? "red" : undefined}
          title={dv.open ? "Öppen avvikelse" : "Åtgärdad avvikelse"}
          icon={dv.open ? "alert-circle" : "check-circle"}
          actions={
            <span className="inline-flex flex-wrap items-center gap-1.5 text-body text-text-muted">
              {dv.automatic && (
                <Badge tone="outline" icon="refresh">
                  Automatiskt
                </Badge>
              )}
              {fmtDateTime(dv.createdAt)}
              {dv.fromCheckIn ? " · från möte" : ""}
            </span>
          }
          foot={
            card.edit &&
            editing !== dv.id && (
              <>
                <Button icon="edit" onClick={() => setEditing(dv.id)}>{dv.action ? "Ändra" : "Fyll i åtgärd"}</Button>
                {dv.open && (
                  <>
                    <Button icon="calendar" onClick={() => setCall({ id: dv.id })}>Kalla kommunen</Button>
                    <Button kind="ghost" icon="check" onClick={() => void close(dv)}>Markera som åtgärdad</Button>
                  </>
                )}
              </>
            )
          }
        >
          {editing === dv.id ? (
            <DeviationForm
              card={card}
              m={m}
              edit={dv}
              onDone={(id, needsCust) => {
                setEditing(null);
                if (id && needsCust && dv.open) setCall({ id });
              }}
            />
          ) : (
          <Stack gap="sm">
            <div className="text-h3 font-bold">{dv.description}</div>
            {dv.counts && <div data-testid="avvikelse-antal">{dv.counts}</div>}
            <Kv
              items={[
                dv.assessment ? ["Bedömning", dv.assessment] : null,
                ["Åtgärd", dv.action || "–"],
                ["Ansvarig", dv.ownerName ?? "–"],
                [
                  "Uppföljning",
                  dv.followUpOn ? (
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      {fmtDate(dv.followUpOn)}
                      {dv.due && <SlaBadge sla={dv.due.sla} dueAt={dv.due.dueAt} />}
                    </span>
                  ) : (
                    "–"
                  ),
                ],
                ["Kommunens beslut", dv.needsCustomerDecision ? "Behövs" : "Behövs inte"],
                ["Uppföljningsmöte", dv.followUpMeetingAt ? `Föreslaget ${fmtDateTimeLong(dv.followUpMeetingAt)}` : "Inte föreslaget"],
              ]}
            />
          </Stack>
          )}
        </Card>
      ))}
      {call && (
        <CallModal
          card={card}
          m={m}
          devs={open}
          initialId={call.id}
          onClose={(ok, at) => {
            if (ok) setSent(at || m.now);
            setCall(null);
          }}
        />
      )}
    </Stack>
  );
}

type DevForm = { description: string; assessment: string; action: string; ownerId: string; followUpOn: string; needsCustomerDecision: boolean };

/**
 * Ny avvikelse, eller en befintlig som fylls i eller ändras (edit – Fyll i åtgärd / Ändra, Karims beslut 2026-11-25). En befintlig
 * behåller sin status och typ; beskrivningen ändras inte när den är låst (systemets text, eller en övrig avvikelse i en låst månad).
 */
function DeviationForm({ card, m, edit, onDone }: { card: TabProps["card"]; m: CaseDeviations; edit?: CaseDeviationRow; onDone: (id: string | null, needsCust?: boolean) => void }) {
  const save = useCommand(deviationSave);
  const [f, setF] = useState<DevForm>(
    edit
      ? {
          description: edit.description, assessment: edit.assessment, action: edit.action, ownerId: edit.ownerId ?? m.defaultOwnerId ?? "", followUpOn: edit.followUpOn ?? m.defaultFollowUpOn,
          needsCustomerDecision: edit.needsCustomerDecision,
        }
      : { description: "", assessment: "", action: "", ownerId: m.defaultOwnerId ?? "", followUpOn: m.defaultFollowUpOn, needsCustomerDecision: false },
  );
  const lockedText = !!edit?.descriptionLocked;
  const [err, setErr] = useState<Partial<Record<keyof DevForm, string | null>>>({});
  const set = <K extends keyof DevForm>(k2: K) => (v: DevForm[K]) => {
    setF((cur) => ({ ...cur, [k2]: v }));
    if (err[k2]) setErr((e) => ({ ...e, [k2]: null }));
  };
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const x: Partial<Record<keyof DevForm, string>> = {};
    if (!lockedText && !f.description.trim()) x.description = "Beskriv vad som har hänt.";
    if (!f.action.trim()) x.action = "En avvikelse ska alltid ha en åtgärd.";
    if (!f.ownerId) x.ownerId = "Välj vem som ansvarar för åtgärden.";
    if (!f.followUpOn) x.followUpOn = "Välj datum för uppföljning.";
    else if (f.followUpOn < m.today && f.followUpOn !== edit?.followUpOn) x.followUpOn = "Datumet har redan passerat.";
    // Samma personnummerkontroll som servern, på alla textfält.
    if (deviationHasPnr({ description: f.description })) x.description = PNR_ERROR;
    if (deviationHasPnr({ assessment: f.assessment })) x.assessment = PNR_ERROR;
    if (deviationHasPnr({ action: f.action })) x.action = PNR_ERROR;
    setErr(x);
    if (Object.values(x).some(Boolean)) return;
    const data = {
      ...(lockedText ? {} : { description: f.description.trim() }), assessment: f.assessment.trim(), action: f.action.trim(), ownerId: f.ownerId, followUpOn: f.followUpOn,
      needsCustomerDecision: !!f.needsCustomerDecision,
    };
    const res = await save
      .run(edit ? { id: edit.id, caseId: card.caseId, data } : { caseId: card.caseId, data: { ...data, followUpMeetingAt: null, status: "open" } })
      .catch(() => null);
    if (!res || !res.ok) {
      toast((res && !res.ok ? res.message : null) ?? "Avvikelsen sparades inte.", "error");
      return;
    }
    toast(`Avvikelsen är sparad. Uppföljning senast ${fmtDate(f.followUpOn)}.`);
    onDone(res.deviationId, f.needsCustomerDecision && !edit?.needsCustomerDecision);
  };
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
      {!edit && (
        <div className="flex flex-wrap items-center gap-1.5">
          {DEV_SUGGEST.map((s) => (
            <Button key={s} kind="ghost" className="h-auto max-w-full px-2.5 py-1.5 text-left whitespace-normal" onClick={() => set("description")(s)}>
              {s}
            </Button>
          ))}
        </div>
      )}
      <FormGrid>
        {lockedText ? (
          <div className="col-span-full text-h3 font-bold">{f.description}</div>
        ) : (
          <Field label="Vad har hänt?" id="arn-dev-desc" required full error={err.description}>
            <TextArea value={f.description} onValueChange={set("description")} rows={2} />
          </Field>
        )}
        <Field label="Bedömning" id="arn-dev-assess" full error={err.assessment}>
          <TextArea value={f.assessment} onValueChange={set("assessment")} rows={2} />
        </Field>
        <Field label="Åtgärd" id="arn-dev-action" required full error={err.action}>
          <TextArea value={f.action} onValueChange={set("action")} rows={2} />
        </Field>
        <Field label="Ansvarig" id="arn-dev-owner" required error={err.ownerId}>
          <Select value={f.ownerId} onValueChange={set("ownerId")} placeholder="Välj ansvarig" options={m.owners.map((u) => ({ value: u.id, label: u.label }))} />
        </Field>
        <Field label="Följs upp senast" id="arn-dev-follow" required error={err.followUpOn}>
          <DateInput value={f.followUpOn} onValueChange={set("followUpOn")} />
        </Field>
        <div className="col-span-full">
          <Check id="arn-dev-cust" checked={f.needsCustomerDecision} onCheckedChange={set("needsCustomerDecision")}>
            Kräver beslut av kommunen
          </Check>
        </div>
      </FormGrid>
      <div className="flex flex-wrap items-center gap-3">
        <Button kind="primary" type="submit" icon="check" pending={save.pending}>Spara avvikelsen</Button>
        <Button kind="ghost" onClick={() => onDone(null)}>Avbryt</Button>
      </div>
    </form>
  );
}

const firstName = (name: string) => String(name || "").split(" ")[0];

function CallModal({
  card: c,
  m,
  devs,
  initialId,
  onClose,
}: {
  card: TabProps["card"];
  m: CaseDeviations;
  devs: CaseDeviationRow[];
  initialId: string;
  onClose: (ok: boolean, at?: string) => void;
}) {
  const { user } = useSession();
  const send = useCommand(deviationCallCustomer);
  const k = c.referrer;
  const defAt = m.defaultCallAt;
  const [devId, setDevId] = useState(initialId || (devs[0] ? devs[0].id : ""));
  const [at, setAt] = useState(defAt);
  const makeText = (id: string, when: string) => {
    const dv = devs.find((x) => x.id === id);
    return [
      `Hej ${k ? firstName(k.name) : ""}!`.replace(" !", "!"),
      `Vi vill kalla till ett uppföljningsmöte om ärende ${c.caseNumber}.`,
      dv
        ? [`Anledning: ${withDot(dv.description)}`, dv.assessment && `Vår bedömning: ${withDot(dv.assessment)}`, dv.action && `Förslag på åtgärd: ${withDot(dv.action)}`].filter(Boolean).join("\n")
        : "Anledning: vi behöver stämma av planen för insatsen tillsammans.",
      `Förslag på tid: ${when && /T\d{2}:\d{2}$/.test(when) ? fmtDateTimeLong(when) : "(välj tid)"} hos Miljonbemanning i ${c.location || "Alby"}. Det går också bra att ses via Teams. Passar tiden? Svara gärna här i portalen.`,
      `Med vänlig hälsning\n${user.name || "Miljonbemanning"}${user.title ? `, ${user.title.toLowerCase()}` : ""}\nMiljonbemanning`,
    ].join("\n\n");
  };
  const [body, setBody] = useState(() => makeText(devId, defAt));
  const [edited, setEdited] = useState(false);
  const [err, setErr] = useState<{ at?: string | null; body?: string | null }>({});
  const regen = (id: string, when: string) => {
    if (!edited) setBody(makeText(id, when));
  };
  const submit = async () => {
    const x: { at?: string; body?: string } = {};
    if (!at || !/T\d{2}:\d{2}$/.test(at)) x.at = "Välj datum och tid att föreslå.";
    else if (at < m.now) x.at = "Tiden har redan passerat. Välj en senare tid.";
    if (!body.trim()) x.body = "Skriv ett meddelande till kommunen.";
    else if (PNR_RE.test(body)) x.body = PNR_ERROR;
    setErr(x);
    if (Object.values(x).some(Boolean)) return;
    const res = await send.run({ caseId: c.caseId, deviationId: devId || null, body: body.trim(), proposedAt: at }).catch(() => null);
    if (!res || !res.ok) {
      toast("Kallelsen kunde inte skickas.", "error");
      return;
    }
    toast(`Kallelsen är skickad till ${k ? k.name : "kommunen"} som säkert meddelande. Mejlet innehåller bara ärendenumret.`);
    onClose(true, at);
  };
  return (
    <Modal
      wide
      title="Kalla kommunen till uppföljning"
      onClose={() => onClose(false)}
      footer={
        <>
          <Button kind="ghost" onClick={() => onClose(false)}>Avbryt</Button>
          <Button kind="primary" icon="send" pending={send.pending} onClick={() => void submit()}>Skicka kallelsen</Button>
        </>
      }
    >
      <FormGrid>
        <Field label="Vilken avvikelse gäller det?" id="arn-call-dev">
          <Select
            value={devId}
            onValueChange={(v) => {
              setDevId(v);
              regen(v, at);
            }}
            placeholder="Ingen specifik avvikelse"
            options={devs.map((x) => ({ value: x.id, label: `${fd(x.createdAt, dayOf(m.now))} – ${clip(x.description, 60)}` }))}
          />
        </Field>
        <Field label="Föreslagen tid" id="arn-call-at" required error={err.at}>
          <DateTimeInput
            value={at}
            onValueChange={(v) => {
              setAt(v);
              regen(devId, v);
              if (err.at) setErr({ ...err, at: null });
            }}
          />
        </Field>
        <Field label="Meddelande till kommunen" id="arn-call-body" required full error={err.body}>
          <TextArea
            value={body}
            onValueChange={(v) => {
              setBody(v);
              setEdited(true);
              if (err.body) setErr({ ...err, body: null });
            }}
            rows={11}
          />
        </Field>
      </FormGrid>
    </Modal>
  );
}

// ---------------------------------------------------------------- Praktik
export function TabPraktik({ card }: TabProps) {
  const q = useQuery(casePlacements, { caseId: card.caseId });
  const role = useSession().actor.role;
  // Ny praktik (beslut 2026-10-08): huvudcoachen, samordnare och avtalsansvarig i ett pågående ärende.
  const canPlan = card.edit && (card.status === "active" || card.status === "paused");
  const [modal, setModal] = useState<"new" | { end: { id: string; employerName: string | null; startsOn: string } } | null>(null);
  const newButton = canPlan ? <Button kind="primary" icon="plus" onClick={() => setModal("new")}>Ny praktik</Button> : null;
  return (
    <TabQuery q={q}>
      {(p) => (
        <Stack>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {canOpen("praktik.arbetsgivare", role) && <Button icon="briefcase" to="/praktik">Arbetsgivarregistret</Button>}
            {newButton}
          </div>
          {p.placements.length === 0 && (
            <Card>
              <Empty icon="briefcase" title="Ingen praktik ännu" />
            </Card>
          )}
          {p.placements.map((pl) => {
            const missing = FOUR.filter(([key]) => !pl.fourRights[key]);
            const ongoing = pl.status === "ongoing";
            return (
              <Card
                key={pl.id}
                data-mal={`pl:${pl.id}`}
                title={pl.employerName ?? "Praktikplats"}
                icon="building"
                tone={missing.length && ongoing ? "red" : undefined}
                actions={
                  <>
                    <Badge tone={ongoing ? "blue" : "grey"} icon={ongoing ? "play" : "check"}>{PLACEMENT[pl.status] ?? pl.status}</Badge>
                    {canPlan && pl.status !== "completed" && (
                      <Button kind="ghost" icon="check" onClick={() => setModal({ end: { id: pl.id, employerName: pl.employerName, startsOn: pl.startsOn } })}>Avsluta praktik</Button>
                    )}
                  </>
                }
              >
                <Stack>
                  <Split>
                    <Kv
                      items={[
                        ["Period", `${fmtDate(pl.startsOn)} – ${fmtDate(pl.endsOn)}`],
                        ["Arbetsuppgifter", pl.tasks || "–"],
                        ["Mål", pl.goals || "–"],
                        ["Handledare", pl.supervisorName || "–"],
                      ]}
                    />
                    <Kv
                      items={[
                        ["Kontaktperson", pl.contactName ?? "–"],
                        ["Telefon", pl.phone ?? "–"],
                        [
                          "Uppföljning",
                          pl.followUpDates.length ? (
                            <MiniList
                              key="f"
                              items={pl.followUpDates.map((x) => ({
                                key: x,
                                icon: x < p.today ? "check" : "calendar",
                                children: (
                                  <>
                                    {fmtDate(x)}
                                    <span className="text-text-muted"> · {x < p.today ? "genomförd" : x === p.today ? "i dag" : "planerad"}</span>
                                  </>
                                ),
                              }))}
                            />
                          ) : (
                            "Inga datum planerade"
                          ),
                        ],
                      ]}
                    />
                  </Split>
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-2">
                    {FOUR.map(([key, label]) => {
                      const ok = !!pl.fourRights[key];
                      return (
                        // Kortet är redan rött när något saknas – rutan får tjockare antracit ram och röd ikon, inte en röd ram i den röda rutan.
                        <div key={key} className={cn("flex min-w-0 items-start gap-2.5 rounded-mb border-[1.5px] border-ljusgra px-3 py-2.5", !ok && "border-2 border-antracit")}>
                          <Icon name={ok ? "check-circle" : "x-circle"} className={ok ? undefined : "text-rod"} />
                          <div className="font-bold">
                            {label} · {ok ? "Uppfyllt" : "Saknas"}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </Stack>
              </Card>
            );
          })}
          <Card title="Arbetsgivarkontakter" icon="users" flush>
            <div className="px-[18px] pt-4 pb-1">
              <p>
                I godkända mötesrapporter: <b>{p.checkInContacts}</b> kontakter. Registrerade händelser: <b>{p.contacts.length}</b>.
              </p>
            </div>
            {p.contacts.length === 0 ? (
              <div className="px-[18px] py-4">
                <p className="text-text-muted">Inga registrerade arbetsgivarkontakter ännu.</p>
              </div>
            ) : (
              <List>
                {p.contacts.map((e) => (
                  <ListItem key={e.id} icon="building" title={e.actor || "Arbetsgivare"} sub={`${e.label} · ${fmtDate(e.occurredOn)}`} />
                ))}
              </List>
            )}
          </Card>
          {modal === "new" && (
            <PlacementModal cases={[{ caseId: card.caseId, caseNumber: card.caseNumber, name: card.displayName, plannedEnd: card.plannedEnd }]} now={card.now} onClose={() => setModal(null)} />
          )}
          {modal && modal !== "new" && (
            <EndPlacementModal placementId={modal.end.id} employerName={modal.end.employerName ?? "arbetsgivaren"} startsOn={modal.end.startsOn} now={card.now} onClose={() => setModal(null)} />
          )}
        </Stack>
      )}
    </TabQuery>
  );
}
