"use client";
// Fakturering (/ekonomi, prototypens eko.start): listan Att åtgärda – en rad per faktura med alla anmärkningar och en knapp,
// samma rader som ekonomens Min vecka (invoiceTodos, ./start-cards.tsx) – och fakturakörningarna per månad. Bara ekonomen
// (beslut 5). Ekonomens startsida är Min vecka (beslut 2026-10-06); sidan här ligger under fliken Ekonomi.
// Karims designregel (2026-11-11, 2026-11-27; fynd U32–U36): ingen överrubrik, ingress eller informationsruta, varje uppgift
// på ett ställe, ett rött ämne (preskriptionsrisken, eller en försenad tid). Fortnox tekniska uppgifter (inloggning,
// hastighetsgräns, dubbletter) står under Admin → Underbiträden och integrationer; här står bara Fortnox senaste körning och
// statushämtning.
import { sessionPing } from "@/features/session/api";
import { useQuery } from "@/shell/backend";
import { slaStatus } from "@/core/sla";
import { fmtDateShort, fmtDateTime, fmtTime, monthName } from "@/core/time";
import { kr, num } from "@/core/format";
import { BuildPhase, Button, Card, cn, ErrorNotice, Icon, IconText, Kv, Loading, Page, Table } from "@/ui";
import { ekoStart, type BillingStartView, type RunRow } from "../api";
import { monthLabel, plural } from "../model";
import { InvStatus, STATUS_ONE, STATUS_PLURAL, WRAP } from "./parts";
import { AttAtgarda, runPath, useBillingActions } from "./start-cards";

export function StartScreen() {
  const q = useQuery(ekoStart, {});
  // Klockan (session.ping – demoklockan i prototypen): "försenad" och "kvar" i listan.
  const now = useQuery(sessionPing, {}).data?.now ?? null;
  const cur = q.data?.current ?? null;
  const actions = cur ? (
    <Button kind="secondary" iconRight="arrow-right" to={runPath(cur.month)}>
      Öppna körningen {monthName(cur.month).split(" ")[0]}
    </Button>
  ) : undefined;
  if (q.error) return <Page className={WRAP} title="Fakturering"><ErrorNotice error={q.error} onRetry={() => void q.refetch()} /></Page>;
  if (!q.data || !now) return <Page className={WRAP} title="Fakturering"><Loading /></Page>;
  return (
    <Page className={WRAP} title="Fakturering" actions={actions}>
      <Start v={q.data} now={now} />
    </Page>
  );
}

/**
 * Sista dag i Fortnox när bara skapandet återstår: tiden och – när den är nära eller passerad – statusen med text och ikon,
 * samma som i Att åtgärda (försenad: röd varning, brådskar: röd klocka, snart: klocka).
 */
function FortnoxDue({ due, now }: { due: string; now: string }) {
  const s = slaStatus(due, null, { now });
  const red = s.tone === "over" || s.tone === "urgent";
  return (
    <span className="flex flex-col items-start gap-0.5">
      <IconText icon="clock">{`Skapa i Fortnox senast ${fmtDateShort(due)} kl. ${fmtTime(due)}`}</IconText>
      {(red || s.tone === "soon") && (
        <span className={cn("inline-flex items-center gap-1.5", red && "font-bold")}>
          <Icon name={s.tone === "over" ? "alert" : "clock"} className={cn("flex-none", red && "text-rod")} />
          {s.label}
        </span>
      )}
    </span>
  );
}

function Start({ v, now }: { v: BillingStartView; now: string }) {
  const a = useBillingActions(v);
  return (
    <>
      <AttAtgarda v={v} a={a} now={now} />
      <Card title="Fakturakörningar per månad" icon="calendar" flush>
        <Table<RunRow>
          caption="Fakturakörningar per månad"
          rows={v.runs}
          // Månaden är en riktig länk (44 px, ny flik med ctrl/cmd-klick); klick i resten av raden öppnar också körningen.
          rowHref={(r) => runPath(r.month)}
          linkKey="m"
          columns={[
            { key: "m", label: "Månad", nowrap: true, render: (r) => monthLabel(r.month) },
            {
              key: "run",
              label: "Körning",
              // Alla fakturor är godkända och bara Skapa i Fortnox återstår (steg 3, stepNow 2): då har Att åtgärda ingen rad,
              // så körningens sista dag i Fortnox (internt mål) och dess status står här – annars står tiden på fakturans rad (en gång).
              render: (r) =>
                r.status !== "draft" ? (
                  <IconText icon="check">Stängd</IconText>
                ) : v.current?.month === r.month && v.current.status === "draft" && v.current.stepNow === 2 ? (
                  <FortnoxDue due={v.current.due} now={now} />
                ) : (
                  <IconText icon="clock">Pågår</IconText>
                ),
            },
            { key: "invoices", label: "Fakturor", num: true, render: (r) => num(r.invoices) },
            { key: "count", label: "Rader", num: true, render: (r) => num(r.count) },
            { key: "weeks", label: "Veckor", num: true, render: (r) => num(r.weeks) },
            { key: "total", label: "Belopp exkl. moms", num: true, nowrap: true, render: (r) => kr(r.totalOre) },
            {
              key: "status",
              label: "Fakturastatus",
              render: (r) => (
                <div className="flex flex-col items-start gap-1">
                  <InvStatus status={r.entries[0] ? r.entries[0][0] : "draft"} />
                  {r.entries.length > 1 && (
                    <span>
                      {r.entries
                        .slice(1)
                        .map(([s, n]) => `${n} ${(n === 1 ? STATUS_ONE : STATUS_PLURAL)[s] ?? s}`)
                        .join(" · ")}
                    </span>
                  )}
                </div>
              ),
            },
          ]}
        />
      </Card>
      {v.fortnox.connected && (
        <Card title="Fortnox" icon="refresh" actions={<BuildPhase fas={2} off />}>
          <Kv
            items={[
              [
                "Senaste körning",
                v.fortnox.lastRun
                  ? `${fmtDateTime(v.fortnox.lastRun.at)}: ${plural(v.fortnox.lastRun.created, "faktura skapad", "fakturor skapade")}, ${plural(v.fortnox.lastRun.skipped, "dubblett", "dubbletter")} hoppades över`
                  : "Ingen körning ännu",
              ],
              [
                "Senaste statushämtning",
                v.fortnox.lastSync
                  ? `${fmtDateTime(v.fortnox.lastSync.at)} (${plural(v.fortnox.lastSync.changed, "faktura uppdaterad", "fakturor uppdaterade")})`
                  : "Ingen ännu",
              ],
            ]}
          />
        </Card>
      )}
      {a.modal}
    </>
  );
}
