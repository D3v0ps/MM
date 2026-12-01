"use client";
// Underbiträden och integrationer (/admin/integrationer, prototypens admin.integrationer): var personuppgifterna behandlas,
// vilka tjänster Miljonmatch är kopplad till och hur bakgrundsjobben går. De flesta integrationerna och jobben är simulerade;
// brevlådan avrop@ (beslut 4c) visar riktigt läge: kopplad, inte kopplad (med stegen) eller simulerad i testdatat.
// Karims designregel (2026-11-11, 2026-11-27): ingen överrubrik, ingress eller förklarande fotnot. PUB-avtalets villkor
// (förteckning, tredje land, nya underbiträden, ansvar, återlämning, incidenter) står som rader (KV) – de krävs, de förklarar inte.
// Fortnox tekniska uppgifter (fynd U35) kommer från servern i Fortnox-kortets rader.
import type { ReactNode } from "react";
import { fmtDate, fmtDateTime } from "@/core/time";
import { useCommand, useQuery } from "@/shell/backend";
import { useRuntime } from "@/shell/runtime";
import { Badge, BuildPhase, Button, Card, CellSub, Grid, Icon, Kpi, Notice, Page, QueryView, Section, Split, Table, toast } from "@/ui";
import { TestDataReset } from "@/features/session/screens/test-data-reset";
import {
  adminIntegrations, adminRunJob, type DataProtectionView, type IntegrationStatus, type IntegrationsView, type JobRow, type SubprocessorStatus,
} from "../api";
import { jobHealth } from "../jobs";
import { JobStatusBadge, KV, Masonry } from "./parts";

const INT_STATUS: Record<IntegrationStatus, ReactNode> = {
  active: <Badge tone="blue" icon="check-circle">Aktiv</Badge>,
  test: <Badge tone="bluetone" icon="sparkles">Test</Badge>,
  chosen: <Chosen />,
  off: <Badge tone="grey" icon="minus-circle">Ej ansluten</Badge>,
  notchosen: <Badge tone="outline" icon="alert-circle">Ej vald</Badge>,
};

/** Vald men inte godkänd: märket "Vald" och meningen i brödtextens storlek (16 px). */
function Chosen() {
  return (
    <span className="flex flex-col items-start gap-1">
      <Badge tone="bluetone" icon="clock">Vald</Badge>
      <span className="text-text-muted">Väntar på kommunens godkännande.</span>
    </span>
  );
}

/** Amerikanskt bolag: en mening (16 px) med ikon, inte en underrad i 14 px. */
function ThirdCountry() {
  return (
    <span className="mt-1 flex items-start gap-1.5 text-text-muted">
      <Icon name="globe" className="mt-1 flex-none" />
      <span>Amerikanskt bolag – åtkomst från tredje land ska godkännas skriftligt.</span>
    </span>
  );
}

export function IntegrationerScreen() {
  const q = useQuery(adminIntegrations, {});
  return (
    <Page title="Underbiträden och integrationer">
      {/* Bara testare i testmiljön: "Läs in testdata på nytt" (renderar ingenting för alla andra och i prototypen). */}
      <TestDataReset />
      <QueryView query={q}>{(d) => <IntegrationsContent d={d} />}</QueryView>
    </Page>
  );
}

function IntegrationsContent({ d }: { d: IntegrationsView }) {
  const run = useCommand(adminRunJob);
  const demo = useRuntime() === "demo";
  const health = jobHealth(d.jobs, demo);
  const failed = d.jobs.filter((j) => j.status === "failed").length;
  // Korten byggs på servern (admin.integrations), så att leverantörerna och regionerna inte ligger i webbläsarens kod.
  const INT = d.integrations;
  const active = INT.filter((x) => x.status === "active").length;
  const runJob = async (j: JobRow) => {
    const r = await run.run({ key: j.key as never }).catch(() => null);
    if (!r || !r.ok) toast(r && !r.ok && r.message ? r.message : "Jobbet kunde inte köras.", "error");
    else if (r.queued || (j.key === "inbox" && d.inboxState === "connected")) toast(`${j.name} körs nu – sidan uppdateras inom någon minut.`);
    // Den automatiska närvaron körs på riktigt även i minnesläget (samma funktion som jobbet).
    else toast(j.key === "auto_attendance" ? `${j.name} kördes.` : `${j.name} kördes (simulerat).`);
  };
  const dp = d.dataProtection;
  return (
    <>
      <Grid cols={dp ? 4 : 3}>
        {dp && <SubprocessorKpi dp={dp} />}
        <Kpi label="Integrationer" value={`${active} av ${INT.length}`} sub="aktiva" />
        {/* x av y: jobben med läget Klar av alla jobb – samma räkning som Min vecka (jobHealth). */}
        <Kpi label="Bakgrundsjobb" value={`${health.ok.length} av ${d.jobs.length}`} sub={`går som de ska${failed ? ` · ${failed} med fel` : ""}`} />
        {/* Ordet (t.ex. "Stockholm") krymper i en smal ruta i stället för att gå utanför den (fyra rutor vid 1024 px). */}
        <Kpi className="[container-type:inline-size] [&>div:nth-child(2)]:text-[clamp(1.25rem,14cqi,2rem)]" label="Data lagras i" value={d.storage.place} sub={d.storage.detail} />
      </Grid>

      {/* Saknas för begränsade testare (servern lämnar inte ut uppgifterna). */}
      {dp ? (
        <DataProtection dp={dp} />
      ) : (
        <Notice tone="info" title="Underbiträdena, regionlåsningen och kommunens villkor visas inte för testare." />
      )}

      <Section title="Integrationer">
        <Masonry
          items={INT.map((x) => (
            <Card key={x.id} title={x.name} icon={x.icon} actions={<>{x.phase && <BuildPhase fas={x.phase} off={x.status === "off"} />}{INT_STATUS[x.status]}</>}>
              {/* Vad integrationen används till är en rad bland de andra – ingen underrubrik. */}
              <KV items={[["Används till", x.sub], ...x.items]} />
            </Card>
          ))}
        />
      </Section>

      <Card title="Bakgrundsjobb" icon="refresh" flush>
        <Table
          caption="Bakgrundsjobb"
          rows={d.jobs}
          rowKey="key"
          columns={[
            {
              key: "name", label: "Jobb och schema",
              render: (j) => (
                <>
                  <span className="font-bold">{j.name}</span>
                  <CellSub>{j.schedule}</CellSub>
                </>
              ),
            },
            { key: "last", label: "Senaste körning", nowrap: true, render: (j) => (j.last ? <>{fmtDateTime(j.last)}{j.manual && <CellSub>Manuellt av {j.manualBy}</CellSub>}</> : "–") },
            { key: "status", label: "Status", render: (j) => <JobStatusBadge j={j} /> },
            { key: "result", label: "Resultat", render: (j) => <span>{j.result}</span> },
            {
              key: "run", label: "Kör",
              render: (j) => (
                <Button kind="ghost" icon="play" disabled={j.disabled} title={`Kör ${j.name.toLowerCase()} nu`} onClick={() => void runJob(j)}>
                  Kör nu
                </Button>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}

function SubprocessorKpi({ dp }: { dp: DataProtectionView }) {
  const n = (st: SubprocessorStatus[]) => dp.subprocessors.filter((s) => st.includes(s.status)).length;
  const approved = n(["approved", "approved_test"]);
  const pending = n(["chosen"]);
  const notChosen = n(["not_chosen"]);
  const parts = [
    `${approved} ${approved === 1 ? "godkänd" : "godkända"}`,
    pending ? `${pending} väntar på godkännande` : null,
    notChosen ? `${notChosen} ej ${notChosen === 1 ? "vald" : "valda"}` : null,
  ];
  return <Kpi label="Underbiträden" value={dp.subprocessors.length} sub={parts.filter(Boolean).join(", ")} />;
}

/** Underbiträdena, Botkyrkas besked, regionlåsningen och "Så ser kommunen det" (bara för den som får se dem). */
function DataProtection({ dp }: { dp: DataProtectionView }) {
  const subStatus = (s: SubprocessorStatus) =>
    s === "approved" ? (
      <>
        <Badge tone="blue" icon="check">Godkänd</Badge>
        <CellSub>{fmtDate(dp.approvedOn)}</CellSub>
      </>
    ) : s === "approved_test" ? (
      <>
        <Badge tone="blue" icon="check">Godkänd</Badge>
        <CellSub>{fmtDate(dp.approvedOn)} · simulerad tills kontot i Google Cloud finns</CellSub>
      </>
    ) : s === "chosen" ? (
      <Chosen />
    ) : (
      <Badge tone="outline" icon="alert-circle">Ej vald</Badge>
    );
  // Regionlåsningens punkter kommer från servern (leverantörer och regioner ligger inte i webbläsarens kod).
  const regions = dp.regions;
  // Botkyrkas besked gäller underbiträdena som fanns då – en leverantör som valts senare väntar på godkännande.
  const pending = dp.subprocessors.filter((s) => s.status === "chosen").map((s) => s.name);
  const title = `Botkyrka godkände underbiträdena ${fmtDate(dp.approvedOn)}${pending.length ? ` – ${pending.join(", ")} väntar på godkännande` : ""}`;
  return (
    <>
      <Notice tone="warn" title={title} />

      <Card title="Underbiträden" icon="shield" flush>
        {/* PUB-avtalets krav (förut en förklarande ruta och en fotnot) som rader. */}
        <div className="border-b border-ljusgra px-[18px] py-3.5">
          <KV
            items={[
              ["Skriftligt besked", "Ska in i PUB-avtalets bilaga (förteckning över underbiträden) – inte klart ännu (fas 0)"],
              ["Åtkomst från tredje land", "Kräver kommunens uttryckliga skriftliga godkännande, till exempel för leverantörernas support"],
              ["Nytt underbiträde", "Läggs till här och godkänns av kommunen först"],
            ]}
          />
        </div>
        <Table
          caption="Underbiträden"
          rows={dp.subprocessors}
          columns={[
            { key: "name", label: "Leverantör", render: (s) => <span className="font-bold">{s.name}</span> },
            { key: "what", label: "Behandling" },
            { key: "where", label: "Plats", render: (s) => (<>{s.where}{s.us && <ThirdCountry />}</>) },
            { key: "status", label: "Status", render: (s) => subStatus(s.status) },
          ]}
        />
      </Card>

      <Split>
        <Card title="Regionlåsning" icon="map-pin">
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {regions.map((t, i) => (
              <li key={i} className="flex flex-nowrap items-start gap-1.5">
                <Icon name="check-circle" className="mt-0.5 flex-none" />
                <span>{t}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="PUB-avtalet med Botkyrka" icon="building">
          <KV
            items={[
              ["Personuppgiftsansvarig", "Kommunen"],
              ["Personuppgiftsbiträde", "Miljonbemanning"],
              ["Ingår i avtalet", "Underbiträdesförteckningen och instruktionerna"],
              ["Vid avtalsslut", `Data lämnas tillbaka inom ${dp.returnDataWithinDays ?? "–"} dagar och raderas sedan`],
              ["Incidenter", "Rapporteras till kommunen enligt PUB-avtalet"],
            ]}
          />
        </Card>
      </Split>
    </>
  );
}
