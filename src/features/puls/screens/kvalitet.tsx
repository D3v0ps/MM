"use client";
// Puls & kvalitetsmätning (/puls-och-kvalitet, Karims beslut 2026-11-25): avtalets utskick – läge, datum, deltagare, utan
// e-postadress, svar och svarsfrekvens, och det första mejlet jämfört med påminnelsen. Bara antal. Samordnare, avtalsansvarig och
// chef (Min vardag). Inga hjälptexter (Karims designregel).
import { pct } from "@/core/format";
import { fmtDateFull, fmtTime, MONTHS, weekday, WEEKDAYS } from "@/core/time";
import { useQuery } from "@/shell/backend";
import type { ScreenProps } from "@/shell/routes";
import { Badge, Card, Empty, Grid, Kpi, Kv, Page, QueryView, Stack, Table, type IconName } from "@/ui";
import { pulseCampaignList, type CampaignMailCounts, type CampaignStatus, type CampaignView } from "../api";

const TITLE = "Puls & kvalitetsmätning";
const STATUS: Record<CampaignStatus, { label: string; icon: IconName; tone: "plan" | "blue" | "grey" }> = {
  planned: { label: "Planerad", icon: "calendar", tone: "plan" },
  running: { label: "Pågår", icon: "clock", tone: "blue" },
  done: { label: "Avslutad", icon: "check-circle", tone: "grey" },
};

/** "Utskick december 2026" för nyckeln "2026-12", annars nyckeln. */
function campaignTitle(key: string): string {
  const m = key.match(/^(\d{4})-(\d{2})$/);
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `Utskick ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : `Utskick ${key}`;
}
const day = (s: string) => `${WEEKDAYS[weekday(s)]} ${fmtDateFull(s)}`;
const at = (s: string) => `${day(s)} klockan ${fmtTime(s)}`;

type MailRow = { id: string; label: string; c: CampaignMailCounts };

function Campaign({ c }: { c: CampaignView }) {
  const st = STATUS[c.status];
  const mails: MailRow[] = [{ id: "invite", label: "Första mejlet", c: c.invite }, ...(c.reminder ? [{ id: "reminder", label: "Påminnelsen", c: c.reminder }] : [])];
  return (
    <Card
      title={campaignTitle(c.key)}
      icon="mail"
      actions={
        <Badge tone={st.tone} icon={st.icon}>
          {st.label}
        </Badge>
      }
    >
      <Stack gap="lg">
        <Kv items={[["Första mejlet", at(c.sendAt)], c.remindAt ? ["Påminnelsen", at(c.remindAt)] : null, ["Sista dag att svara", day(c.validThrough)]]} />
        <Grid cols={4}>
          <Kpi label="Deltagare" value={c.participants} />
          <Kpi label="Utan e-postadress" value={c.withoutEmail} />
          <Kpi label="Svar" value={c.responses} />
          <Kpi label="Svarsfrekvens" value={c.responseRate == null ? "–" : pct(c.responseRate)} />
        </Grid>
        <Table
          caption={`Mejlen i ${campaignTitle(c.key).toLowerCase()}`}
          rows={mails}
          linkKey={false}
          columns={[
            { key: "label", label: "Mejl", render: (r) => r.label },
            { key: "sent", label: "Skickade", num: true, render: (r) => r.c.sent },
            { key: "queued", label: "Väntar", num: true, render: (r) => r.c.queued },
            { key: "blocked", label: "Stoppade av spärrlistan", num: true, render: (r) => r.c.blocked },
            { key: "failed", label: "Kunde inte skickas", num: true, render: (r) => r.c.failed },
          ]}
        />
      </Stack>
    </Card>
  );
}

export function KvalitetScreen(_: ScreenProps) {
  void _;
  const q = useQuery(pulseCampaignList, {});
  return (
    <Page title={TITLE}>
      <QueryView query={q}>
        {(d) =>
          d.campaigns.length === 0 ? (
            <Card>
              <Empty icon="mail" title="Inga utskick" />
            </Card>
          ) : (
            <Stack gap="lg">
              {d.campaigns.map((c) => (
                <Campaign key={c.key} c={c} />
              ))}
            </Stack>
          )
        }
      </QueryView>
    </Page>
  );
}
