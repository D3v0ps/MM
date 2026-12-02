"use client";
// Rapporter och meddelanden i portalen (/portal/rapporter/:reportId?) – prototypens kom.rapporter.
// Utan reportId: handläggarens rapporter och meddelanden (flikar, ?flik=meddelanden, ?filter=olasta …). Med reportId:
// rapportsidan (PortalReport från området rapporter). Beställarrapporten visas inte i portalen (beslut 2026-10-07).
// Beslut 2026-10-09 ("Vi behöver inte visa så mycket till kommunens handläggare"): inga rutor om rapporter på väg, ingen
// sökning och bara filtren Olästa och Alla. Karims designregel (2026-11-11, 2026-11-27): ingen överrubrik, ingress eller
// förklarande text – olästa har märket "Ny" (text, ingen extra kant), och knappen säger vad den gör.
import { PortalReport } from "@/features/rapporter/components/portal-report";
import { useQuery } from "@/shell/backend";
import { path, useNav } from "@/shell/nav";
import type { ScreenProps } from "@/shell/routes";
import { isCustomerRole } from "@/api/roles";
import { useSession } from "@/shell/session";
import { pickInt, useQueryPatch } from "@/shell/url-state";
import { Badge, Button, Card, Empty, ErrorNotice, List, ListItem, Loading, PerspectiveLink, Seg, Stack, TabPanel, Tabs } from "@/ui";
import { kommunReports, type KomReports } from "../api";
import { fDT, trunc } from "../texts";
import { KOM_TABS, KomHead, KomPage, LeadIcon, MoreButton, ReportRowItem, TitleRow } from "./parts";
import { CaseworkerPicker, useViewFilterParams } from "./visa";

type Filter = "olasta" | "alla";
const REP_FILTERS: [Filter, string][] = [
  ["olasta", "Olästa"],
  ["alla", "Alla"],
];
const isFilter = (v: string | null): v is Filter => REP_FILTERS.some(([k]) => k === v);

export function PortalRapporterScreen({ params, query }: ScreenProps) {
  if (params.reportId) {
    return <PortalReport key={params.reportId} reportId={params.reportId} from={query.get("fran")} query={query} next={<NextUnread currentId={params.reportId} lista={query.get("lista")} />} />;
  }
  return <ReportsScreen query={query} />;
}

/** "Nästa olästa rapport" på rapportsidan (handläggaren): nästa olästa i samma ordning som listan. */
function NextUnread({ currentId, lista }: { currentId: string; lista: string | null }) {
  const { actor } = useSession();
  const filter = useViewFilterParams();
  const q = useQuery(kommunReports, isCustomerRole(actor.role) ? filter : null);
  const next = q.data?.reports.find((r) => r.unread && r.id !== currentId);
  if (!next) return null;
  return (
    <Button kind="primary" iconRight="arrow-right" to={path(`/portal/rapporter/${encodeURIComponent(next.id)}`, { fran: "rapporter", lista })}>
      Nästa olästa rapport
    </Button>
  );
}

const PAGE = 15;

function ReportsScreen({ query }: { query: URLSearchParams }) {
  // Kommunens enhetschef (Karims beslut 2026-12-02): en handläggares rapporter och meddelanden, eller alla.
  const q = useQuery(kommunReports, useViewFilterParams(), { keepPrevious: true });
  if (q.error) return <ErrorNotice error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <Loading />;
  return <Reports d={q.data} query={query} />;
}

function Reports({ d, query }: { d: KomReports; query: URLSearchParams }) {
  const nav = useNav();
  const patch = useQueryPatch();
  const tab = query.get("flik") === "meddelanden" ? "meddelanden" : "rapporter";
  const f0 = query.get("filter");
  const filter: Filter = isFilter(f0) ? f0 : "alla";
  // Antal visade i adressen (?visa=): Tillbaka från en rapport visar lika många.
  const limit = pickInt(query, "visa", PAGE);
  const setLimit = (n: number) => patch({ visa: n > PAGE ? n : null });
  const reps = d.reports;
  const unreadR = reps.filter((r) => !r.openedAt);
  const count = (k: Filter) => (k === "alla" ? reps.length : unreadR.length);
  const list = filter === "alla" ? reps : unreadR;
  // Listans val följer med till rapportsidan, så att "Tillbaka till rapporterna" visar samma lista.
  const lista = new URLSearchParams(Object.entries({ filter: filter === "alla" ? "" : filter, visa: limit > PAGE ? String(limit) : "" }).filter(([, v]) => v)).toString();
  // Flik och filter står i adressen (?flik=meddelanden&filter=olasta), så att länkar från startsidan öppnar rätt vy.
  const go = (t: "rapporter" | "meddelanden", f: Filter) => nav.replace(path("/portal/rapporter", { flik: t === "meddelanden" ? t : null, filter: f === "alla" ? null : f, visa: null }));
  const setTab = (t: "rapporter" | "meddelanden") => go(t, filter);
  const setFilter = (f: Filter) => go(tab, f);
  const filterOptions = REP_FILTERS.map(([k, l]) => ({ value: k, label: `${l} (${count(k)})` }));
  return (
    <KomPage>
      <KomHead title="Rapporter och meddelanden" back={{ label: "Till start", to: "/portal" }} />
      <CaseworkerPicker />
      <Tabs
        id="kom-rapporter"
        ariaLabel="Rapporter eller meddelanden"
        className={KOM_TABS}
        active={tab}
        onChange={setTab}
        tabs={[
          { id: "rapporter", label: "Rapporter", icon: "file", count: unreadR.length },
          { id: "meddelanden", label: "Meddelanden", icon: "message", count: d.unreadMessages },
        ]}
      />
      <TabPanel tabsId="kom-rapporter" active={tab}>
        {tab === "rapporter" ? (
          <Stack>
            <Seg ariaLabel="Visa rapporter" value={filter} onValueChange={setFilter} options={filterOptions} />
            <Card flush>
              {list.length === 0 ? (
                <Empty icon="check-circle" title={filter === "olasta" ? "Du har läst alla rapporter" : "Inga rapporter att visa"} />
              ) : (
                <List>
                  {list.slice(0, limit).map((r) => (
                    <ReportRowItem key={r.id} r={r} from="rapporter" lista={lista} />
                  ))}
                </List>
              )}
              <MoreButton shown={Math.min(limit, list.length)} total={list.length} onMore={() => setLimit(limit + PAGE)} />
            </Card>
          </Stack>
        ) : (
          <Stack>
            <Card flush title="Meddelanden per deltagare" icon="message">
              {d.threads.length === 0 ? (
                <Empty icon="message" title="Inga meddelanden än" />
              ) : (
                <List>
                  {d.threads.map((t) => (
                    <ListItem
                      key={t.caseId}
                      to={path(`/portal/deltagare/${encodeURIComponent(t.caseId)}`, { flik: "meddelanden" })}
                      chevron
                      leading={<LeadIcon name={t.meeting ? "calendar" : "message"} />}
                      title={
                        <TitleRow>
                          <span>
                            {t.caseNumber} · {t.name}
                          </span>
                          {t.unread > 0 && (
                            <Badge tone="dark">
                              {t.unread} {t.unread === 1 ? "ny" : "nya"}
                            </Badge>
                          )}
                        </TitleRow>
                      }
                      sub={`${t.lastSender}, ${fDT(t.lastAt)}: ”${trunc(t.lastBody, 90)}”`}
                    />
                  ))}
                </List>
              )}
            </Card>
            <span>
              <Button icon="message" to="/portal/deltagare">
                Skriv om en deltagare
              </Button>
            </span>
          </Stack>
        )}
      </TabPanel>
      <div className="flex flex-wrap items-center gap-3">
        <PerspectiveLink role="samordnare" to="/rapporter" label="Se rapporterna hos Miljonbemanning" />
      </div>
    </KomPage>
  );
}
