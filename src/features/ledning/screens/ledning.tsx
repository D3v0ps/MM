"use client";
// Ledningsvy för chef/controller (/ledning, prototypens chef.oversikt): resultat mot mål, prognos, trend, flaggor med
// kvittens, tidig uppmärksamhet, SLA, ofakturerat, avtalsavvikelser, per coach, per avtalsområde och deltagarnas röst.
// Mål, minsta antal och övriga avtalsvärden kommer från avtalskonfigurationen via frågorna – aldrig hårdkodade här.
import { useState, type ReactNode } from "react";
import { TESTER_HIDDEN_TEXT } from "@/api/tester-access";
import { kr, pct, plural } from "@/core/format";
import { fmtDate, fmtDateTime, monthName } from "@/core/time";
import { usePrefetch, useQuery } from "@/shell/backend";
import { path, useNav } from "@/shell/nav";
import type { ScreenProps } from "@/shell/routes";
import { DemoOnly, ProtoText, useRuntime } from "@/shell/runtime";
import {
  Badge, BuildPhase, Button, Card, CaseLink, CellSub, Empty, Grid, Icon, Kpi, Kv, Meter, Notice, Page, PerspectiveLink, QueryView, Row, SlaBadge, Split,
  Stack, TabPanel, Table, Tabs, UserName, cn, type MeterMarker, type TabDef,
} from "@/ui";
import { SURVEY } from "@/features/puls/texts";
import {
  LEDNING_TABS, ledningAreas, ledningCoaches, ledningHead, ledningOverview, ledningPulse,
  type AlertView, type CustomerCard as CustomerCardData, type LedningOverview, type LedningTab, type PulseDistView, type ResultTargets,
} from "../api";
import { AckModal, AlertRow, Big, Caps, Details, EarlyCard, KpiStatusBadge, KPI_STATUS, MiniBar, pct0, RR_STATUS, RrBadge, Tiles, TrendChart, WrapBtn, type AckTarget, type BarMarker } from "./parts";

const TABS: TabDef<LedningTab>[] = [
  { id: "kpi", label: "Resultat och KPI:er", icon: "target" },
  { id: "coacher", label: "Per coach", icon: "users" },
  { id: "omraden", label: "Per avtalsområde", icon: "grid" },
  { id: "puls", label: "Puls & kvalitetsmätning", icon: "smile" },
];
const isTab = (v: string | null): v is LedningTab => !!v && (LEDNING_TABS as readonly string[]).includes(v);
const fmtMin = (v: number | null | undefined) => (v == null ? "–" : `${String(Math.round(v * 10) / 10).replace(".", ",")} min`);

/** Målmarkeringar: avtalsmålet i rött, internt mål i antracit. */
function goalMarkers(t: ResultTargets): (MeterMarker & BarMarker)[] {
  const out: (MeterMarker & BarMarker)[] = [];
  if (t.contract != null) out.push({ value: t.contract, label: `Avtalsmål ${pct0(t.contract)}`, tone: "red" });
  if (t.internal != null) out.push({ value: t.internal, label: `Internt mål ${pct0(t.internal)}`, tone: "dark" });
  return out;
}

export function LedningScreen({ query }: ScreenProps) {
  const nav = useNav();
  const flik = query.get("flik");
  const tab: LedningTab = isTab(flik) ? flik : "kpi";
  const head = useQuery(ledningHead, {});
  // Pekar man på en flik hämtas dess data i förväg, så att den visas direkt vid klick.
  const prefetch = usePrefetch();
  const [ackAlert, setAckAlert] = useState<AckTarget | null>(null);
  const h = head.data;
  return (
    <Page
      title="Ledningsvy"
      eyebrow={h ? `Chef och controller · ${h.customerName}, avtal ${h.contractNumber}` : "Chef och controller"}
      lead="Resultat mot mål, flaggor och tidig uppmärksamhet. Allt är i läsläge – du kvitterar flaggor med en kort åtgärdsplan."
    >
      <Tabs
        id="ldg"
        ariaLabel="Ledningsvyns flikar"
        active={tab}
        onChange={(id) => nav.replace(path("/ledning", { flik: id === "kpi" ? null : id }))}
        onIntent={(id) => (id === "kpi" ? prefetch(ledningOverview, {}) : id === "coacher" ? prefetch(ledningCoaches, {}) : id === "omraden" ? prefetch(ledningAreas, {}) : prefetch(ledningPulse, {}))}
        tabs={TABS.map((t) => (t.id === "kpi" ? { ...t, count: h?.alertCount ?? null } : t))}
      />
      <TabPanel tabsId="ldg" active={tab}>
        {tab === "kpi" && <KpiTab onAck={setAckAlert} />}
        {tab === "coacher" && <CoachTab />}
        {tab === "omraden" && <AreaTab />}
        {tab === "puls" && <PulseTab onAck={setAckAlert} />}
      </TabPanel>
      {ackAlert && <AckModal alert={ackAlert} onClose={() => setAckAlert(null)} />}
    </Page>
  );
}

// ================================================================ Flik: Resultat och KPI:er
function KpiTab({ onAck }: { onAck: (a: AckTarget) => void }) {
  const q = useQuery(ledningOverview, {});
  return <QueryView query={q}>{(d) => <KpiContent d={d} onAck={onAck} />}</QueryView>;
}

function KpiContent({ d, onAck }: { d: LedningOverview; onAck: (a: AckTarget) => void }) {
  const demo = useRuntime() === "demo";
  const { targets: t, rolling, sinceStart, forecast } = d;
  const meterMax = Math.max(0.6, Math.ceil((Math.max(rolling.value || 0, forecast.value || 0) + 0.05) * 10) / 10);
  const markers = goalMarkers(t);
  const tone = rolling.status === "below_contract" ? "alert" : rolling.status === "below_internal" ? "watch" : undefined;
  const critical = d.criticalCount;
  const esc = plural(d.escalatedCount, "ärende", "ärenden");
  return (
    <Stack gap="lg">
      <Tiles>
        <Kpi
          label="Resultatgrad, rullande 6 mån"
          value={rolling.value == null ? "–" : pct(rolling.value)}
          tone={tone}
          statusText={tone ? RR_STATUS[rolling.status]?.label : undefined}
          sub={`${rolling.num} av ${rolling.den} avslut · minst ${rolling.minN} krävs för flagga`}
        >
          {!tone && <RrBadge status={rolling.status} noInternal={t.internal == null} />}
        </Kpi>
        <Kpi label="Sedan avtalsstart" value={sinceStart.value == null ? "–" : pct(sinceStart.value)} sub={`${sinceStart.num} av ${sinceStart.den} avslut sedan ${fmtDate(d.contractStart)}`} />
        <Kpi label="Prognos" value={pct(forecast.value)} sub={`Om ${forecast.candidates} deltagare med arbetserbjudande eller i fas 5 når resultat`} />
        <Kpi
          label="Flaggor att hantera"
          value={String(d.alertCount)}
          tone={critical > 0 ? "alert" : undefined}
          statusText={critical > 0 ? plural(critical, "kritisk flagga", "kritiska flaggor") : undefined}
          sub={critical > 0 ? `${esc} med tidig uppmärksamhet` : `Inga kritiska · ${esc} med tidig uppmärksamhet`}
        />
      </Tiles>

      <Split wide>
        <Card title="Resultatgrad mot mål" icon="target" actions={<BuildPhase fas={2} />}>
          <Stack>
            <div className="flex flex-wrap items-end gap-x-7 gap-y-4">
              <Stack gap="xs" className="gap-0.5">
                <Caps>Rullande 6 månader</Caps>
                <Big>{rolling.value == null ? "–" : pct(rolling.value)}</Big>
                <span className="text-small text-text-muted">
                  {rolling.num} av {rolling.den} avslut räknas · {rolling.excluded} räknas inte · {rolling.prelim} väntar på verifiering
                </span>
              </Stack>
              <Stack gap="xs" className="gap-0.5">
                <Caps>Sedan start</Caps>
                <span className="text-[1.5rem] font-bold tabular-nums">{sinceStart.value == null ? "–" : pct(sinceStart.value)}</span>
                <span className="text-small text-text-muted">n = {sinceStart.den}</span>
              </Stack>
              <Stack gap="sm" className="gap-1.5">
                <div>
                  <RrBadge status={rolling.status} noInternal={t.internal == null} />
                </div>
                {d.rrAlert && (
                  <div>
                    <Button icon="check" onClick={() => d.rrAlert && onAck(d.rrAlert)}>
                      Kvittera flaggan
                    </Button>
                  </div>
                )}
                {!d.rrAlert && d.rrAckAt && (
                  <span className="text-small text-text-muted">
                    <Icon name="check" /> Flaggan kvitterad {fmtDateTime(d.rrAckAt)}
                  </span>
                )}
              </Stack>
            </div>
            <Meter
              value={rolling.value || 0}
              max={meterMax}
              markers={markers}
              label={`Resultatgrad ${pct(rolling.value)}. Avtalsmål ${pct0(t.contract)}${t.internal != null ? `, internt mål ${pct0(t.internal)}` : ""}. Skala 0 till ${pct0(meterMax)}.`}
            />
            {t.internal != null ? (
              <div className="text-text-muted">
                Skala 0–{pct0(meterMax)}. Under {pct0(t.internal)} blir flaggan <b>Bevaka</b> (till chef och controller). Under {pct0(t.contract)} blir den <b>Åtgärd krävs</b> (även till
                avtalsansvarig). Ingen flagga förrän minst {t.minN} avslut finns i fönstret.
              </div>
            ) : (
              <div className="text-text-muted">
                Skala 0–{pct0(meterMax)}. Under avtalsmålet {pct0(t.contract)} blir flaggan <b>Åtgärd krävs</b> (till chef, controller och avtalsansvarig). Ingen flagga förrän minst {t.minN}{" "}
                avslut finns i fönstret.
              </div>
            )}
            {d.resultDefinitionUnset && (
              <Notice tone="warn" title="Resultatdefinitionen är inte fastställd med Botkyrka">
                <Stack gap="sm">
                  {d.prototypeDefinition && (
                    <span>
                      <ProtoText>{d.prototypeDefinition}</ProtoText>
                    </span>
                  )}
                  {demo ? (
                    <span>
                      I skarp drift är flaggorna Bevaka och Åtgärd krävs <b>vilande</b> tills definitionen är fastställd tillsammans med Botkyrka.
                    </span>
                  ) : (
                    <span>
                      Flaggorna Bevaka och Åtgärd krävs är <b>vilande</b> tills definitionen är fastställd tillsammans med Botkyrka. Följ prognosen och antalet
                      avslut så länge.
                    </span>
                  )}
                  <DemoOnly>
                    <span>
                      <Button kind="ghost" iconRight="arrow-right" to="/om/fragor">
                        Se de öppna frågorna
                      </Button>
                    </span>
                  </DemoOnly>
                </Stack>
              </Notice>
            )}
            <Stack gap="sm">
              <Caps as="h3">Per månad sedan avtalsstart</Caps>
              <TrendChart rows={d.trend} contract={t.contract} internal={t.internal} minN={t.minN} />
            </Stack>
          </Stack>
        </Card>
        <Stack>
          <Card title="Prognos" icon="trending-up">
            <Stack>
              <Big>{pct(forecast.value)}</Big>
              <p>
                Om de <b>{forecast.candidates}</b> deltagarna med arbetserbjudande eller i fas 5 når resultat blir resultatgraden <b>{pct(forecast.value)}</b>.
              </p>
              <Meter value={forecast.value || 0} max={meterMax} markers={markers} label={`Prognos ${pct(forecast.value)}`} />
              <Stack gap="sm">
                <div>
                  <Caps>Bara de med arbetserbjudande</Caps>
                  <div>
                    <b>{pct(forecast.offerOnly)}</b> ({plural(forecast.withOffer, "deltagare", "deltagare")})
                  </div>
                </div>
                <div>
                  <Caps>Väntar på verifiering</Caps>
                  <div>{forecast.prelim} avslut med resultat räknas med i prognosen.</div>
                </div>
              </Stack>
              <div className="text-text-muted">Prognosen är ett räkneexempel.</div>
            </Stack>
          </Card>
          <CustomerCard c={d.customer} />
        </Stack>
      </Split>

      <Split>
        <Card
          title="Flaggor för chef och controller"
          icon="flag"
          actions={<Badge tone={d.flagAlerts.length ? "dark" : "outline"}>{d.flagAlerts.length} att kvittera</Badge>}
        >
          <Stack>
            {d.flagAlerts.length === 0 ? (
              <Empty icon="check-circle" title="Inga flaggor att kvittera">
                Nya flaggor visas här när de uppstår.
              </Empty>
            ) : (
              <div>
                {d.flagAlerts.map((a) => (
                  <AlertRow key={a.key} a={a} onAck={onAck} />
                ))}
              </div>
            )}
            <div className="text-text-muted">Eskaleringar om utebliven progression visas under Tidig uppmärksamhet.</div>
            {d.acked.length > 0 && (
              <Details summary={`Kvitterade flaggor (${d.acked.length})`}>
                <div>
                  {d.acked.map((a) => (
                    <AlertRow key={a.key} a={a} />
                  ))}
                </div>
              </Details>
            )}
          </Stack>
        </Card>
        <EarlyCard d={d} onAck={onAck} />
      </Split>

      <Grid cols={3}>
        <SlaCard d={d} />
        <UnbilledCard d={d} />
        <Card title="Avtalsavvikelser och varningar" icon="flag">
          <Stack>
            <div className="flex flex-wrap items-center gap-5">
              <Stack gap="xs" className="gap-0">
                <Caps>Öppna</Caps>
                <Big>{d.cds.open}</Big>
              </Stack>
              <Stack gap="xs" className="gap-0">
                <Caps>Varningar</Caps>
                <Big>
                  {d.cds.warnings} av {d.cds.warningsBeforeTermination}
                </Big>
              </Stack>
            </div>
            <Stack gap="sm">
              <span className="text-small font-bold">Öppna åtgärdsplaner</span>
              {d.cds.openPlans.length === 0 ? (
                <span className="text-text-muted">Inga öppna åtgärdsplaner.</span>
              ) : (
                d.cds.openPlans.map((x) => (
                  <Row between key={x.id} className="gap-1.5">
                    <span className="min-w-0 flex-[1_1_140px]">{x.description.length > 60 ? `${x.description.slice(0, 58)}…` : x.description}</span>
                    {x.sla && x.dueAt ? (
                      <SlaBadge sla={x.sla} dueAt={x.dueAt} />
                    ) : x.actionPlanDue ? (
                      <span className="text-small">Klart senast {fmtDate(x.actionPlanDue)}</span>
                    ) : (
                      <span className="text-small text-text-muted">Datum saknas</span>
                    )}
                  </Row>
                ))
              )}
            </Stack>
            <div className="text-text-muted">{d.cds.warningsBeforeTermination} skriftliga varningar kan leda till uppsägning av avtalet.</div>
            <div>
              <Button iconRight="arrow-right" to="/avtalsavvikelser">
                Öppna registret
              </Button>
            </div>
          </Stack>
        </Card>
      </Grid>

      <Stack gap="md" className="gap-3">
        <Card title="Övriga KPI:er" icon="chart" flush>
          <Table
            rowKey="key"
            caption="KPI:er mot mål"
            rows={d.kpis}
            columns={[
              { key: "label", label: "KPI", render: (x) => <span className="font-bold">{x.label}</span> },
              { key: "period", label: "Period", render: (x) => (x.key === "resultatgrad" ? "Rullande 6 mån" : x.key === "nojdhet" ? "Rullande 3 mån" : monthName(d.lastMonth)) },
              { key: "value", label: "Utfall", num: true, nowrap: true, render: (x) => <span className="font-bold">{x.value == null ? "–" : pct(x.value)}</span> },
              { key: "n", label: "Underlag", num: true, nowrap: true, render: (x) => (x.num == null ? "–" : `${x.num} av ${x.den}`) },
              {
                key: "target",
                label: "Mål",
                render: (x) =>
                  x.key === "resultatgrad"
                    ? x.target != null ? `Internt ${pct0(x.target)} · avtal ${pct0(x.contractTarget)}` : `Avtal ${pct0(x.contractTarget)}`
                    : x.status === "target_hidden" ? <span className="text-text-muted">{TESTER_HIDDEN_TEXT}</span> : x.targetUnset ? <Badge tone="plan">Ej fastställt</Badge> : pct0(x.target),
              },
              { key: "status", label: "Status", render: (x) => <KpiStatusBadge status={x.status} /> },
            ]}
          />
        </Card>
        <p className="text-text-muted">
          Mål som inte är fastställda med Botkyrka ger ingen flagga förrän de är fastställda. Sista dag för månadsrapporterna är ett förslag tills kommunen bekräftat den.
        </p>
      </Stack>
    </Stack>
  );
}

/**
 * Den senast lämnade beställarrapportens resultattabell, som kommunen fick den: Period · Resultat (arbete eller studier) ·
 * Avbrott med exakta antal (Karims beslut 2026-11-25). Ingen resultatgrad och inget avtalsmål – de är Miljonbemannings egna.
 */
function CustomerCard({ c }: { c: CustomerCardData }) {
  return (
    <Card title="Så ser kommunen resultatet" icon="building" tone="sub">
      <Stack gap="sm">
        {c.latest ? (
          <Kv items={[["Beställarrapport", monthName(c.latest.month)], ["Lämnad till kommunen", fmtDateTime(c.latest.deliveredAt)]]} />
        ) : (
          <p>Kommunen har inte fått någon beställarrapport ännu.</p>
        )}
        {c.results && (
          <Table
            columns={c.results.cols.map((label, i) => ({ key: String(i), label, num: i > 0, render: (r: { key: string; cells: string[] }) => r.cells[i] }))}
            rows={c.results.rows}
            rowKey="key"
            linkKey={false}
          />
        )}
        {c.correctionPending && <p>En rättad version väntar på att lämnas till kommunen.</p>}
        <Row gap="sm">
          {c.latest && c.canOpenReport && (
            <WrapBtn>
              <Button kind="ghost" iconRight="arrow-right" to={`/rapporter/${encodeURIComponent(c.latest.id)}`}>
                {`Öppna rapporten för ${monthName(c.latest.month)}`}
              </Button>
            </WrapBtn>
          )}
          {c.next && c.canOpenReport && (
            <WrapBtn>
              <Button kind="ghost" iconRight="arrow-right" to={`/rapporter/${encodeURIComponent(c.next.id)}`}>
                {`Öppna utkastet för ${monthName(c.next.month)}`}
              </Button>
            </WrapBtn>
          )}
        </Row>
      </Stack>
    </Card>
  );
}

function SlaCard({ d }: { d: LedningOverview }) {
  const s = d.sla;
  return (
    <Card title="SLA-uppfyllnad" icon="clock">
      <Stack>
        <div className="text-small text-text-muted">
          {monthName(d.lastMonth)}
          {s.targetText ? ` · ${s.targetText}` : ""}
        </div>
        {s.rows.map((x) => {
          const st = KPI_STATUS[x.status] ?? KPI_STATUS.no_data;
          return (
            <div className="flex flex-col gap-1" key={x.key} data-sla-row={x.key}>
              <Row between className="gap-1.5">
                <span className="text-small font-bold">{x.label}</span>
                <span className="font-bold tabular-nums">{x.value == null ? "–" : pct(x.value)}</span>
              </Row>
              <MiniBar
                value={x.value || 0}
                tone={x.status === "ok" ? "blue" : undefined}
                markers={x.target != null ? [{ value: x.target, label: `Mål ${pct0(x.target)}` }] : []}
                label={`${x.label}: ${pct(x.value)}${x.target != null ? `, mål ${pct0(x.target)}` : ""}. ${st.label}.`}
              />
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <span className="text-small text-text-muted">
                  {x.num} av {x.den}
                  {x.target != null ? ` · mål ${pct0(x.target)}` : ""}
                </span>
                <KpiStatusBadge status={x.status} />
              </div>
              {x.provisional && <span className="text-text-muted">Sista dag är inte fastställd med Botkyrka.</span>}
            </div>
          );
        })}
        <Row between>
          <span className="font-bold">Försenat just nu</span>
          <Badge tone={s.overdueCount ? "outline" : "blue"} icon={s.overdueCount ? "alert" : "check"} className={s.overdueCount ? "[&_svg]:text-rod" : undefined}>
            {s.overdueCount ? plural(s.overdueCount, "uppgift", "uppgifter") : "Inget"}
          </Badge>
        </Row>
        {s.canOpenDeadlines && (
          <div>
            <WrapBtn>
              <Button kind="ghost" iconRight="arrow-right" to="/forfaller">
                Förfaller i dag och denna vecka
              </Button>
            </WrapBtn>
          </div>
        )}
      </Stack>
    </Card>
  );
}

function UnbilledCard({ d }: { d: LedningOverview }) {
  const u = d.unbilled;
  // Begränsade testare i testmiljön: fakturaunderlaget lämnas inte ut av servern.
  if (!u) {
    return (
      <Card title="Ofakturerat" icon="card">
        <p className="text-text-muted">{TESTER_HIDDEN_TEXT}</p>
      </Card>
    );
  }
  return (
    <Card
      title="Ofakturerat"
      icon="card"
      actions={
        // Sidans röda ämne är flaggorna – ofakturerat visas med text och röd ikon, utan röd ram (Min veckas stil).
        u.weeks ? (
          <Badge tone="outline" icon="alert" className="[&_svg]:text-rod">
            Kräver åtgärd
          </Badge>
        ) : (
          <Badge tone="blue" icon="check-circle">
            Når målet
          </Badge>
        )
      }
    >
      <Stack>
        <Big>{u.totalOre !== undefined ? kr(u.totalOre) : plural(u.weeks, "vecka", "veckor")}</Big>
        <p>
          {u.weeks === 0 ? (
            `Inga debiterbara veckor äldre än ${u.warningDays} dagar är ofakturerade.`
          ) : (
            <>
              <b>{u.weeks} veckor</b> i {plural(u.cases.length, "ärende", "ärenden")} är äldre än {u.warningDays} dagar utan faktura.
            </>
          )}
        </p>
        {u.cases.length > 0 && (
          <Row gap="sm">
            {u.cases.map((c) => (
              <CaseLink key={c.caseId} caseId={c.caseId} caseNumber={c.caseNumber} />
            ))}
          </Row>
        )}
        <div className="text-text-muted">
          Mål: 0 veckor. Preskription två månader efter utfört arbete. Äldsta veckan: {u.oldestDays != null ? `${u.oldestDays} dagar` : "–"}.
        </div>
        {u.canOpenBilling ? (
          <div>
            <Button kind="ghost" iconRight="arrow-right" to="/ekonomi">
              Till faktureringen
            </Button>
          </div>
        ) : (
          <div className="text-text-muted">Ekonomen hanterar fakturorna.</div>
        )}
      </Stack>
    </Card>
  );
}

// ================================================================ Flik: Per coach
function Num({ strong, children, sub }: { strong?: boolean; children: ReactNode; sub?: ReactNode }) {
  return (
    <>
      <span className={cn(strong !== false && "font-bold")}>{children}</span>
      {sub != null && <CellSub className="whitespace-nowrap">{sub}</CellSub>}
    </>
  );
}

function CoachTab() {
  const q = useQuery(ledningCoaches, {});
  return (
    <QueryView query={q}>
      {(d) => {
        const t = d.targets;
        const markers = goalMarkers(t);
        // Begränsade testare: inget internt mål (docGoalMinutes saknas) – då ingen Bevaka-flagga.
        const docGoal = d.docGoalMinutes;
        const docOver = docGoal != null && d.allDoc != null && d.allDoc > docGoal;
        const all = d.all;
        const allTone = all.status === "below_contract" ? "alert" : all.status === "below_internal" ? "watch" : undefined;
        const tot = d.total;
        const lm = monthName(d.lastMonth);
        return (
          <Stack gap="lg">
            <Tiles>
              <Kpi label="Aktiva ärenden just nu" value={String(tot.active)} sub={`status aktiv i dag · fördelade på ${d.rows.length} coacher`} />
              <Kpi
                label="Resultatgrad, alla"
                value={all.value == null ? "–" : pct(all.value)}
                sub={`${d.rows.filter((r) => r.rr.status === "below_contract").length} av ${d.rows.length} coacher under avtalsmålet`}
                tone={allTone}
                statusText={allTone ? RR_STATUS[all.status]?.label : undefined}
              />
              <Kpi
                label="Dokumentationstid"
                value={fmtMin(d.allDoc)}
                tone={docOver ? "watch" : undefined}
                statusText={docOver ? "Bevaka – över internt mål" : undefined}
                sub={`median utan AI, ${lm} · ${docGoal != null ? `internt mål högst ${docGoal} min` : `internt mål ${TESTER_HIDDEN_TEXT.toLowerCase()}`}`}
              />
              <Kpi label="Påminnelser denna vecka" value={String(tot.reminders)} sub={`${tot.escalated} ärenden eskalerade till dig`} />
            </Tiles>
            <Card title="Per coach" icon="users" flush actions={<span className="text-small text-text-muted">Aktiva just nu · resultatgrad rullande 6 mån · övrigt {lm}</span>}>
              <div className="[&_td]:px-2 [&_td:first-child]:pl-3 [&_th]:px-2 [&_th]:whitespace-normal [&_th:first-child]:pl-3">
                <Table
                  caption="Nyckeltal per coach"
                  rows={d.rows}
                  columns={[
                    { key: "name", label: "Coach", nowrap: true, render: (r) => <UserName name={r.name} /> },
                    { key: "active", label: "Aktiva nu", num: true },
                    {
                      key: "rr",
                      label: "Resultatgrad",
                      render: (r) => (
                        <div className="flex min-w-[136px] flex-col gap-[5px]">
                          <Row between className="gap-1.5">
                            <span className="font-bold tabular-nums">{r.rr.value == null ? "–" : pct(r.rr.value)}</span>
                            <span className="text-small text-text-muted tabular-nums">
                              {r.rr.num} av {r.rr.den}
                            </span>
                          </Row>
                          <MiniBar value={r.rr.value || 0} max={0.6} markers={markers} tone={r.rr.status === "ok" ? "blue" : undefined} label={`Resultatgrad ${pct(r.rr.value)}`} />
                          <div>
                            <RrBadge status={r.rr.status} short noInternal={t.internal == null} />
                          </div>
                        </div>
                      ),
                    },
                    { key: "att", label: "Närvaro", num: true, render: (r) => <Num sub={`${r.att} av ${r.reg}`}>{r.attRate == null ? "–" : pct(r.attRate)}</Num> },
                    { key: "ci", label: "Mötesrapporter", num: true, render: (r) => <Num sub={`${r.wkOk} av ${r.wk} veckor`}>{r.ciRate == null ? "–" : pct(r.ciRate)}</Num> },
                    { key: "doc", label: "Dokumentation", num: true, render: (r) => <Num sub="median utan AI"><span className="whitespace-nowrap">{fmtMin(r.docMedian)}</span></Num> },
                    { key: "rem", label: "Påminnelser", num: true, render: (r) => <Num sub={`${r.escalated} eskalerade`}>{r.reminders}</Num> },
                  ]}
                  footer={
                    <tr>
                      <td>Alla coacher</td>
                      <td className="text-right tabular-nums">{tot.active}</td>
                      <td>
                        {all.value == null ? "–" : pct(all.value)}
                        <CellSub className="whitespace-nowrap">
                          {all.num} av {all.den}
                        </CellSub>
                      </td>
                      <td className="text-right tabular-nums">{tot.reg ? pct(tot.att / tot.reg) : "–"}</td>
                      <td className="text-right tabular-nums">{tot.wk ? pct(tot.wkOk / tot.wk) : "–"}</td>
                      <td className="text-right tabular-nums">{fmtMin(d.allDoc)}</td>
                      <td className="text-right tabular-nums">
                        {tot.reminders}
                        <CellSub className="whitespace-nowrap">{tot.escalated} eskalerade</CellSub>
                      </td>
                    </tr>
                  }
                />
              </div>
            </Card>
            <Grid cols={3}>
              <Notice tone="info" title="Så räknas det">
                Resultatgrad: avslut med verifierat resultat delat med avslut som räknas. Under {t.minN} avslut markeras underlaget som för litet och ingen flagga sätts. Närvarograd: närvarande
                eller sen delat med registrerade tillfällen. Godkända mötesrapporter: andel veckor med en godkänd mötesrapport (startveckor och pausade veckor räknas inte).
              </Notice>
              <Notice tone="info" title="Dokumentationstid – baslinje">
                Median minuter från mötets slut till godkänd mötesrapport, för möten dokumenterade <b>utan AI</b>. Baslinjen mäts i fas 1.{docGoal != null && ` Internt mål: högst ${docGoal} minuter.`}
                Tidsvinsten med AI-stöd jämförs mot baslinjen i fas 2.
              </Notice>
              <Notice tone="warn" title="Påminnelser och eskaleringar">
                Coachen får en påminnelse när ett ärende saknar progression en vecka. Efter {d.escalateAfterWeeks} veckor i rad eskaleras det till dig. Coachen ser bara sina påminnelser – aldrig
                eskaleringen eller den här jämförelsen.
              </Notice>
            </Grid>
          </Stack>
        );
      }}
    </QueryView>
  );
}

// ================================================================ Flik: Per avtalsområde
function AreaTab() {
  const q = useQuery(ledningAreas, {});
  return (
    <QueryView query={q}>
      {(d) => {
        const maxActive = Math.max(1, ...d.rows.map((r) => r.active));
        const smallCount = d.rows.filter((r) => r.rr.den < d.minN).length;
        const lm = monthName(d.lastMonth);
        return (
          <Stack gap="lg">
            <Tiles>
              <Kpi label="Aktiva just nu" value={String(d.total.active)} sub={`Deltagare med status aktiv i dag, i ${d.rows.filter((r) => r.active > 0).length} av ${d.rows.length} avtalsområden`} />
              <Kpi label={`Aktiva under ${lm}`} value={String(d.monthActive)} sub="Aktiva någon gång under månaden – samma räknesätt som i beställarrapporten till kommunen" />
              <Kpi label="Avslutade sedan start" value={String(d.total.closed)} sub={`${d.all.num} med verifierat resultat`} />
              <Kpi label="Områden med litet underlag" value={String(smallCount)} sub={`färre än ${d.minN} avslut som räknas`} />
            </Tiles>
            <Card title="Per avtalsområde" icon="grid" flush actions={<span className="text-small text-text-muted">Resultatgrad sedan avtalsstart</span>}>
              <Table
                caption="Deltagare och resultat per avtalsområde"
                rowKey="code"
                rows={d.rows}
                columns={[
                  {
                    key: "name",
                    label: "Avtalsområde",
                    render: (r) => (
                      <>
                        <span className="font-bold">{r.code}</span> {r.name}
                      </>
                    ),
                  },
                  {
                    key: "active",
                    label: "Aktiva nu",
                    render: (r) => (
                      <div className="flex min-w-[110px] flex-nowrap items-center gap-1.5">
                        <span className="min-w-[2ch] text-right font-bold tabular-nums">{r.active}</span>
                        <div className="flex-1">
                          <MiniBar value={r.active} max={maxActive} tone="blue" label={`${r.active} aktiva just nu`} />
                        </div>
                      </div>
                    ),
                  },
                  { key: "closed", label: "Avslutade", num: true },
                  {
                    key: "rr",
                    label: "Resultatgrad",
                    num: true,
                    nowrap: true,
                    render: (r) =>
                      r.rr.value == null ? (
                        <span className="text-text-muted">–</span>
                      ) : (
                        <>
                          <span className={r.rr.den < d.minN ? "text-text-muted" : "font-bold"}>{pct(r.rr.value)}</span>
                          <CellSub>
                            {r.rr.num} av {r.rr.den}
                          </CellSub>
                        </>
                      ),
                  },
                  {
                    key: "n",
                    label: "Underlag",
                    render: (r) =>
                      r.rr.den >= d.minN ? (
                        <Badge tone="outline" icon="check">
                          Tillräckligt
                        </Badge>
                      ) : (
                        <div className="flex flex-col gap-0.5">
                          <span>
                            <Badge tone="grey" icon="alert-circle">
                              Litet underlag
                            </Badge>
                          </span>
                        </div>
                      ),
                  },
                ]}
                footer={
                  <tr>
                    <td>Alla områden</td>
                    <td>{d.total.active}</td>
                    <td className="text-right tabular-nums">{d.total.closed}</td>
                    <td className="text-right tabular-nums">{d.all.value == null ? "–" : pct(d.all.value)}</td>
                    <td />
                  </tr>
                }
              />
            </Card>
            <Grid cols={2}>
              <Notice tone="info" title="Små grupper">
                Resultatgrad i områden med färre än {d.minN} avslut svänger kraftigt och ska inte jämföras rakt av.
              </Notice>
              <Notice tone="info" title="Två sätt att räkna aktiva">
                &quot;Aktiva just nu&quot; är deltagare med status aktiv i dag. Beställarrapporten räknar i stället alla som var aktiva någon gång under månaden, även de som avslutades eller
                startade under månaden.
                {d.monthActive !== d.total.active ? ` Därför skiljer sig talen åt: ${d.total.active} just nu och ${d.monthActive} under ${lm}.` : ""}
              </Notice>
            </Grid>
          </Stack>
        );
      }}
    </QueryView>
  );
}

// ================================================================ Flik: Puls & kvalitetsmätning (Karims beslut 2026-11-25)
/** Den äldre enkätens frågor (v1, skala 1–5). */
const OLD_Q = [
  { key: "overall", text: "Hur trivs du hos oss?" },
  { key: "closer", text: "Känner du att du kommer närmare jobb eller studier?" },
  { key: "support", text: "Får du det stöd du behöver av din coach?" },
] as const;
const PRIORITY: Record<string, string> = { jobb: "Hitta jobb", praktik: "Praktik", utbildning: "Utbildning", svenska: "Bli säkrare på svenska", annat: "Annat" };

/** Fördelningsrader: etikett, stapel och antal (prototypens ldg-dist). */
function DistGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,10.5em)_minmax(0,1fr)_6.5em] items-center gap-x-3 gap-y-2 text-ui max-[520px]:grid-cols-[minmax(0,1fr)_6em] max-[520px]:[&>[role=img]]:order-3 max-[520px]:[&>[role=img]]:col-span-full">
      {children}
    </div>
  );
}
/** Fördelningen 1–max, högsta värdet överst. Nöjd (från satisfiedFrom) är blå. Under minsta antal svar: bara antalet. */
function Dist({ d, max, satisfiedFrom, low, high, minN }: { d: PulseDistView; max: number; satisfiedFrom: number; low: string; high: string; minN: number }) {
  if (!d.counts) return <span className="text-text-muted">Färre än {minN} svar</span>;
  const total = d.counts.reduce((a, b) => a + b, 0);
  const label = (v: number) => (v === 1 ? `1 – ${low}` : v === max ? `${max} – ${high}` : String(v));
  return (
    <DistGrid>
      {d.counts
        .map((n, i) => ({ n, v: i + 1 }))
        .reverse()
        .map(({ n, v }) => (
          <DistRow key={v} label={label(v)} value={total ? n / total : 0} tone={v >= satisfiedFrom ? "blue" : undefined} aria={`${label(v)}: ${n} svar`}>
            {n} · {total ? pct0(n / total) : "–"}
          </DistRow>
        ))}
    </DistGrid>
  );
}
function DistRow({ label, value, tone, aria, children }: { label: string; value: number; tone?: "blue"; aria: string; children: ReactNode }) {
  return (
    <>
      <span className="text-small">{label}</span>
      <MiniBar value={value} tone={tone} label={aria} />
      <span className="text-right text-small whitespace-nowrap tabular-nums">{children}</span>
    </>
  );
}

function PulseTab({ onAck }: { onAck: (a: AlertView) => void }) {
  const q = useQuery(ledningPulse, {});
  return (
    <QueryView query={q}>
      {(d) => {
        // Begränsade testare: inget internt mål (responseGoal saknas) – då varken "Når målet" eller "Under målet".
        const goal = d.responseGoal;
        const rateOk = goal == null || (d.responseRate != null && d.responseRate >= goal);
        const cur = d.current;
        const share = (x: PulseDistView) => (x.share == null ? "–" : pct(x.share));
        const oldScale = { max: 5, satisfiedFrom: 4, low: "Mycket dåligt", high: "Mycket bra" };
        const prioTotal = d.old.priorities ? d.old.priorities.reduce((a, [, n]) => a + n, 0) : 0;
        return (
          <Stack gap="lg">
            <Row between>
              <BuildPhase fas={2} />
              <Row gap="sm">
                <Button kind="secondary" icon="mail" to="/puls-och-kvalitet">
                  Utskick
                </Button>
                <DemoOnly>
                  <WrapBtn>
                    <PerspectiveLink role="deltagare" to="/puls" label="Se Puls & kvalitetsmätningen som deltagaren" />
                  </WrapBtn>
                </DemoOnly>
              </Row>
            </Row>
            <Tiles>
              <Kpi
                label="Svarsfrekvens"
                value={pct(d.responseRate)}
                tone={rateOk ? undefined : "watch"}
                statusText={rateOk ? undefined : "Under målet"}
                sub={`internt mål ${goal != null ? pct0(goal) : TESTER_HIDDEN_TEXT.toLowerCase()}`}
              >
                {goal != null && rateOk && d.responseRate != null && (
                  <div>
                    <Badge tone="blue" icon="check-circle">
                      Når målet
                    </Badge>
                  </div>
                )}
              </Kpi>
              <Kpi label={`Andel nöjda (${d.satisfiedRange})`} value={d.satisfaction == null ? "–" : pct(d.satisfaction)} />
              <Kpi label="Kontakten med coachen" value={share(cur.coach)} />
              <Kpi label="Nytta av aktiviteterna" value={share(cur.activities)} />
              <Kpi label="Närmare arbete eller studier" value={share(cur.closer)} />
              <Kpi label="Önskar kontakt" value={plural(d.contactRequested, "deltagare", "deltagare")} />
            </Tiles>
            <Split>
              <Card title="Fördelning per fråga" icon="chart">
                <Stack gap="lg">
                  {SURVEY.scale.map((x, i) => (
                    <Stack gap="sm" key={x.key}>
                      <div className="font-bold">
                        {i + 1}. {x.text}
                      </div>
                      <Dist d={[cur.overall, cur.coach, cur.activities, cur.closer][i]} max={cur.max} satisfiedFrom={cur.satisfiedFrom} low={x.low} high={x.high} minN={d.minN} />
                    </Stack>
                  ))}
                </Stack>
              </Card>
              <Card
                title="Lågt betyg på kontakten med coachen"
                icon="frown"
                tone={d.lowOpen > 0 ? "red" : undefined}
                actions={
                  d.lowOpen > 0 ? (
                    <Badge tone="outline" icon="alert" className="[&_svg]:text-rod">
                      {d.lowOpen} att kvittera
                    </Badge>
                  ) : (
                    <Badge tone="outline" icon="check">
                      Inget att kvittera
                    </Badge>
                  )
                }
              >
                {d.lowAlerts.length === 0 ? (
                  <span className="text-text-muted">Inga låga betyg de senaste veckorna.</span>
                ) : (
                  <div>
                    {d.lowAlerts.map((a) => (
                      <AlertRow key={a.key} a={a} onAck={onAck} />
                    ))}
                  </div>
                )}
              </Card>
            </Split>
            {d.old.n > 0 && (
              <Card title="Den äldre enkäten" icon="clock">
                <Stack gap="lg">
                  {OLD_Q.map((x, i) => (
                    <Stack gap="sm" key={x.key}>
                      <div className="font-bold">
                        {i + 1}. {x.text}
                      </div>
                      <Dist d={d.old[x.key]} max={oldScale.max} satisfiedFrom={oldScale.satisfiedFrom} low={oldScale.low} high={oldScale.high} minN={d.minN} />
                    </Stack>
                  ))}
                  <Stack gap="sm">
                    <div className="font-bold">4. Vad är viktigast för dig just nu?</div>
                    {d.old.priorities ? (
                      <DistGrid>
                        {d.old.priorities.map(([key, n]) => (
                          <DistRow key={key} label={PRIORITY[key] ?? key} value={prioTotal ? n / prioTotal : 0} aria={`${PRIORITY[key] ?? key}: ${n}`}>
                            {n} · {prioTotal ? pct0(n / prioTotal) : "–"}
                          </DistRow>
                        ))}
                      </DistGrid>
                    ) : (
                      <span className="text-text-muted">Färre än {d.minN} svar</span>
                    )}
                  </Stack>
                </Stack>
              </Card>
            )}
            <Card title="Per coach" icon="users" flush>
              <Table
                caption="Puls & kvalitetsmätning per coach"
                rows={d.perCoach}
                columns={[
                  { key: "name", label: "Coach", render: (r) => <UserName name={r.name} /> },
                  { key: "n", label: "Svar", num: true, render: (r) => r.responses },
                  { key: "sat", label: `Andel nöjda (${d.satisfiedRange})`, num: true, render: (r) => (r.satisfaction == null ? <span className="text-text-muted">–</span> : pct(r.satisfaction)) },
                  { key: "coach", label: "Kontakten med coachen", num: true, render: (r) => (r.coach == null ? <span className="text-text-muted">–</span> : pct(r.coach)) },
                  { key: "rate", label: "Svarsfrekvens", num: true, render: (r) => (r.responseRate == null ? <span className="text-text-muted">–</span> : pct(r.responseRate)) },
                ]}
              />
            </Card>
          </Stack>
        );
      }}
    </QueryView>
  );
}
