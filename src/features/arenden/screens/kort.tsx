"use client";
// Deltagarkortet (prototypens arende.kort): huvud med insatsen, deltagaren och teamet, samtycke, åtgärder och flikar.
// Flikarna (Karims beslut 2026-11-25): sex i raden och resten under Mer – modellen i ../card-tabs.ts.
// Chef och systemadmin läser bara. Handledare (teamet) ser färre flikar – inga coachanteckningar, bedömningar eller rapporter.
// Visningen loggas i revisionsloggen (case.view), liksom försök utan behörighet (case.view_denied).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePageTitle } from "@/shell/page-effects";
import { useCommand, usePrefetch, useQuery } from "@/shell/backend";
import { path, useNav } from "@/shell/nav";
import type { ScreenProps } from "@/shell/routes";
import { useSession } from "@/shell/session";
import { firstMeetingBookingProblem } from "@/core/first-meeting";
import { addWorkingDays, dayOf, fmtDate, fmtDateShort, fmtDateTime, fmtDateTimeLong, fmtTime } from "@/core/time";
import { CASE_STATUS_LABEL } from "@/core/labels";
import {
  Button, Card, Check, DateTimeInput, Empty, ErrorNotice, Field, Icon, Kv, Loading, MaskedPnr, Modal, MoreActions, Notice, Page, PerspectiveLink,
  anchorTabs, PhaseBar, Select, Stack, Tabs, TabPanel, TextArea, toast, useAuditView, useConfirm, UserName, type ButtonKind, type IconName,
} from "@/ui";
import { auditView } from "@/features/session/api";
import { recordingOffered } from "@/features/coach/api";
import {
  caseAttendance, caseBookFirstMeeting, caseCard, caseChangeCoach, caseCheckIns, caseDeviations, caseEvents, caseHistory, caseIntake, caseMessages, caseMonthBasis, caseNotes,
  caseOverview, casePlacements, caseReports, caseRevealPnr, caseTimeline, consentSet, messageRead, type CaseCard, type CaseTab,
} from "../api";
import { cardTabFor, cardTabLabel, cardTabs } from "../card-tabs";
import { caseGoals } from "@/features/delmal/api";
import { DelmalCard } from "@/features/delmal/screens/kort-delmal";
import { canOpen, cap, fd, Facts, Label } from "./common";
import { TabAvstamningar, TabKartlaggning, TabNarvaro, TabOversikt } from "./kort-flikar";
import { TabManad } from "./kort-manad";
import { TabTidslinje } from "./kort-tidslinje";
import { TabAnteckningar } from "./kort-anteckningar";
import { TabAvvikelser, TabHandelser, TabPraktik } from "./kort-arbete";
import { ContactModal } from "./kort-kontakt";
import { DistrictModal } from "./kort-kommundel";
import { ActivityModal, StartModal, TeamModal } from "./kort-start";
import { TabHistorik, TabMeddelanden, TabRapporter } from "./kort-kommunikation";
import { AcceptModal } from "@/features/inkorg/screens/modals";
import { VoiceNotesRow } from "@/features/rost/screens/coach-parts";
import { caseGroupingsView } from "@/features/grupper/api";
import { CaseGroupingRow, GroupingEditButton, LevelRaiseButton } from "@/features/grupper/screens/grouping-card";
import { CaseStartChange, CaseStartHistory } from "./kort-startdatum";
import { NoShowModal, noShowAction } from "./kort-uteblev";
import { CaseAreaChange, CaseAreaHistory } from "./kort-yrkesomrade";

const CUST_WHO = { kommun_handlaggare: "kommunen" } as const;

/** Vad varje flik får från kortet. */
export type TabProps = {
  card: CaseCard;
  /** Byt flik (samma historikpost, ingen hoppning). */
  setTab: (t: CaseTab) => void;
  /** Öppna en post i en annan flik (ny historikpost, så att Tillbaka leder tillbaka). mal = postens id (timeline.ts). */
  openTab: (t: CaseTab, o?: { mal?: string | null; manad?: string | null }) => void;
  openModal: (m: ModalKind) => void;
};
type ModalKind = "coach" | "meeting" | "rebook" | "noshow" | "consent" | "start" | "plan" | "activity" | "team" | "contact" | "district" | "receive";

function useCrumbs() {
  return [{ label: "Ärenden", to: "/arenden" }];
}

export function DeltagarkortScreen({ params, query }: ScreenProps) {
  const caseId = params.caseId;
  const crumbs = useCrumbs();
  const q = useQuery(caseCard, caseId ? { caseId } : null);
  const logView = useCommand(auditView);
  const kind = q.data?.kind;
  useAuditView(kind === "ok" ? `case.view:${caseId}` : kind === "denied" ? `case.view_denied:${caseId}` : null, () =>
    logView.run({ action: kind === "ok" ? "case.view" : "case.view_denied", entity: "case", entityId: caseId }).catch(() => undefined),
  );
  const caseNumber = q.data?.kind === "ok" ? q.data.caseNumber : null;
  usePageTitle(caseNumber ? `Deltagarkort ${caseNumber}` : null);

  if (q.error) return <Page title="Deltagarkort" crumbs={crumbs}><ErrorNotice error={q.error} onRetry={() => void q.refetch()} /></Page>;
  if (!q.data) return <Page title="Deltagarkort" crumbs={crumbs}><Loading /></Page>;
  const d = q.data;
  if (d.kind === "not_found") {
    return (
      <Page title="Ärendet hittades inte" crumbs={crumbs}>
        <Card>
          <Empty icon="search" title="Det finns inget ärende med den länken" action={<Button kind="primary" icon="list" to={crumbs[0].to}>Till ärendelistan</Button>} />
        </Card>
      </Page>
    );
  }
  if (d.kind === "denied") return <NoAccess crumbs={crumbs} />;
  return (
    <CaseView
      card={d} crumbs={crumbs} flik={query.get("flik")} manad={query.get("manad")} mal={query.get("mal")} visa={query.get("visa")} starta={query.get("starta") === "1"}
      uteblev={query.get("uteblev") === "1"} boka={query.get("boka") === "1"} taemot={query.get("taemot") === "1"} veckoplan={query.get("veckoplan") === "1"}
    />
  );
}

function NoAccess({ crumbs }: { crumbs: { label: string; to: string }[] }) {
  return (
    <Page title="Åtkomst saknas" crumbs={[...crumbs, { label: "Åtkomst saknas" }]}>
      {/* Felet och nästa steg på en rad – försöket loggas (case.view_denied) och raden säger det (Karims designregel 2026-11-27). */}
      <Card tone="sub">
        <div className="flex flex-nowrap items-start gap-4">
          <Icon name="lock" size="xl" />
          <Stack gap="sm" className="min-w-0">
            <h2 className="text-h2 font-extrabold">Du saknar åtkomst till det här deltagarkortet</h2>
            <p>Kontakta samordnaren om du behöver arbeta i ärendet. Försöket är loggat.</p>
          </Stack>
        </div>
      </Card>
      <div className="flex flex-wrap gap-3">
        <Button kind="primary" icon="arrow-left" to={crumbs[0].to}>Tillbaka till listan</Button>
      </div>
    </Page>
  );
}

/** Perspektivbyte till kundens ärendesida (bara i prototypen). Visas inte om ingen kundroll har åtkomst. */
export function CustSwitch({ card, tab, label }: { card: CaseCard; tab?: string | null; label: (who: string) => string }) {
  const r = card.customerRole;
  if (!r) return null;
  return <PerspectiveLink role={r} to={path(`/portal/deltagare/${encodeURIComponent(card.caseId)}`, { flik: tab ?? null })} label={label(CUST_WHO[r])} />;
}

/** Förhämta en fliks data – exakt samma fråga och parametrar som fliken själv använder (samma nyckel i cachen). */
function prefetchCaseTab(prefetch: ReturnType<typeof usePrefetch>, t: CaseTab, caseId: string) {
  const p = { caseId };
  switch (t) {
    case "oversikt": return prefetch(caseOverview, p);
    case "tidslinje": return prefetch(caseTimeline, { caseId, visa: "alla" });
    case "anteckningar": return prefetch(caseNotes, p);
    case "kartlaggning": return prefetch(caseIntake, p);
    case "avstamningar": return prefetch(caseCheckIns, p);
    case "narvaro": return prefetch(caseAttendance, p);
    case "manad": return prefetch(caseMonthBasis, p);
    case "delmal": return prefetch(caseGoals, p);
    case "handelser": return prefetch(caseEvents, p);
    case "avvikelser": return prefetch(caseDeviations, p);
    case "praktik": return prefetch(casePlacements, p);
    case "rapporter": return prefetch(caseReports, p);
    case "meddelanden": return prefetch(caseMessages, p);
    case "historik": return prefetch(caseHistory, p);
  }
}

/** Tidslinjens id (timeline.ts) → postens mål i fliken (data-mal). Flera tidslinjeposter pekar på samma rad. */
export const malOf = (id: string): string =>
  id.replace(/^act:/, "att:").replace(/^dev-end:/, "dev:").replace(/^pl-(start|end):/, "pl:");

/**
 * "Öppna" i tidslinjen: visa posten (?mal=) i sin flik – skrolla dit, fokusera och markera den en stund. Finns den inte
 * (t.ex. kartläggningen) visas flikens början. Bara id:n i adressen.
 */
function useScrollToTarget(mal: string | null, tab: CaseTab, panelId: string) {
  useEffect(() => {
    if (!mal) return;
    const want = malOf(mal);
    let stop = false;
    let clear = 0;
    const t0 = performance.now();
    const tick = () => {
      if (stop) return;
      const panel = document.getElementById(panelId);
      // Flera träffar (tabell och lista för smal skärm): den som syns.
      const el = [...(panel?.querySelectorAll<HTMLElement>(`[data-mal="${CSS.escape(want)}"]`) ?? [])].find((x) => x.getClientRects().length > 0);
      const waited = performance.now() - t0;
      if (el) {
        // Direkt, utan mjuk skroll: Tillbaka direkt efteråt ska inte krocka med en pågående skrollanimation.
        if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
        el.scrollIntoView({ block: "center" });
        el.focus({ preventScroll: true });
        el.setAttribute("data-mal-active", "");
        clear = window.setTimeout(() => el.removeAttribute("data-mal-active"), 2000);
        return;
      }
      if (panel && ((waited > 400 && !panel.querySelector("[data-loading]")) || waited > 3000)) {
        anchorTabs(panel.parentElement?.querySelector<HTMLElement>("[data-tabs-sticky]") ?? null, panelId, true);
        panel.focus({ preventScroll: true });
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return () => {
      stop = true;
      window.clearTimeout(clear);
    };
  }, [mal, tab, panelId]);
}

/** "Visa alla uppgifter" kommer ihåg läget under sessionen (bara i minnet, aldrig i adressen). */
let showAllFacts = false;

function CaseView({ card, crumbs, flik, manad, mal, visa, starta, uteblev, boka, taemot, veckoplan }: {
  card: CaseCard; crumbs: { label: string; to: string }[]; flik: string | null; manad: string | null; mal: string | null; visa: string | null; starta: boolean;
  /** ?uteblev=1 ("Deltagaren kom inte" på Min vecka) och ?boka=1 ("Boka nytt första möte" på Min vecka): dialogen öppnas en gång. */
  uteblev: boolean; boka: boolean;
  /** ?taemot=1 (notisen "Ny beställning att ta emot"): dialogen Ta emot öppnas en gång – bara för avtalets intagsansvarige. */
  taemot: boolean;
  /** ?veckoplan=1 ("Ändra veckoplan" på coachens Närvaro, Karims beslut 2026-11-11): dialogen öppnas en gång. */
  veckoplan?: boolean;
}) {
  const nav = useNav();
  const role = useSession().actor.role;
  const team = card.access === "team";
  // Sex flikar i raden och resten under Mer (Karims beslut 2026-11-25). Vilka flikar rollen får är desamma som förut.
  const model = cardTabs(card);
  const tabIds = model.all;
  // ?visa=rost ("Läs röstmeddelandet" på Min vecka) öppnar Meddelanden (under Mer).
  const { tab, blocked } = cardTabFor(flik, visa, model);
  const [modal, setModal] = useState<ModalKind | null>(null);
  // ?starta=1 (knappen Starta insatsen på Min vecka): dialogen öppnas en gång när kortet har laddats.
  const autoStarted = useRef(false);
  const canStart = !!card.start;
  // Deltagaren kom inte till första mötet (Karims beslut 2026-11-09): ?uteblev=1 och ?boka=1 från Min vecka öppnar dialogerna på samma sätt.
  const canNoShow = !!card.noShow?.canRegister;
  const canRebook = !!card.noShow?.current && !!card.noShow.canRebook;
  const auto: ModalKind | null = starta && canStart ? "start" : uteblev && canNoShow ? "noshow" : boka && canRebook ? "rebook" : taemot && card.canReceive ? "receive"
    : veckoplan && card.weekPlan ? "plan" : null;
  useEffect(() => {
    if (auto && !autoStarted.current) {
      autoStarted.current = true;
      setModal(auto);
    }
  }, [auto]);
  const base = `/arenden/${encodeURIComponent(card.caseId)}`;
  // Flikbyte: samma historikpost (replace) och ingen hoppning – Tillbaka lämnar kortet. Länkar i kortet byter flik likadant.
  const setTab = (t: CaseTab) => nav.replace(path(base, { flik: t === "oversikt" ? null : t }));
  // "Öppna" från tidslinjen: en ny historikpost med målet, så att Tillbaka leder tillbaka till tidslinjen.
  const openTab = (t: CaseTab, o: { mal?: string | null; manad?: string | null } = {}) =>
    nav.push(path(base, { flik: t === "oversikt" ? null : t, manad: o.manad ?? null, mal: o.mal ?? null }));
  const prefetch = usePrefetch();
  const prefetchTab = (t: CaseTab) => {
    if (tabIds.includes(t)) prefetchCaseTab(prefetch, t, card.caseId);
  };
  // När kortet har laddats och webbläsaren är ledig: förhämta de flikar som öppnas oftast.
  useEffect(() => {
    const run = () => {
      for (const t of ["tidslinje", "narvaro"] as const) if (tabIds.includes(t)) prefetchCaseTab(prefetch, t, card.caseId);
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(run, { timeout: 2000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(run, 500);
    return () => window.clearTimeout(t);
    // tabIds följer team och progressGoals.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.caseId, team, card.progressGoals, prefetch]);
  useScrollToTarget(mal, tab, "arende-panel");
  const read = useCommand(messageRead);
  const unread = card.unread;
  useEffect(() => {
    if (tab === "meddelanden" && unread > 0) void read.run({ caseId: card.caseId }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, unread, card.caseId]);
  const tabDef = (id: CaseTab) => ({
    id,
    label: cardTabLabel(id, card.access),
    count: id === "meddelanden" ? unread : id === "avvikelser" ? card.openDeviations : id === "oversikt" ? card.flags.length : null,
  });
  const props: TabProps = { card, setTab, openTab, openModal: setModal };

  return (
    // Ingen överrubrik och ingen ingress (Karims designregel 2026-11-27): ärendenumret och yrkesområdet står i huvudets statusrad.
    <Page
      title={card.displayName}
      crumbs={[...crumbs, { label: card.caseNumber }]}
      actions={!team && <CustSwitch card={card} tab={tab === "rapporter" || tab === "meddelanden" ? tab : null} label={(who) => `Se ärendet som ${who}`} />}
    >
      {card.readOnly && (
        // Läget och att visningen loggas – en rad. Systemadministratörens Ändra vid kontaktvägen (card.contact, 0032) syns där den står.
        <Notice tone="info" icon="eye" title="Läsläge">
          Visningen loggas.
        </Notice>
      )}
      {team && (
        <Notice tone="info" icon="users" title={`Du ingår i teamet som ${(card.myTeamRoleLabel ?? "").toLowerCase()}`} />
      )}
      {!team && card.myTeamRoleLabel && (
        <Notice tone="info" icon="users" title={`Du ingår i teamet som ${card.myTeamRoleLabel.toLowerCase()}`} />
      )}

      <CaseSummary card={card} openModal={setModal} />

      <Stack>
        <Tabs
          id="arende"
          tabs={model.main.map(tabDef)}
          more={model.more.map(tabDef)}
          active={tab}
          onChange={setTab}
          onIntent={prefetchTab}
          sticky
          ariaLabel="Delar av deltagarkortet"
          className="relative [&_[role=tab]]:px-3"
        />
        {blocked && (
          <Notice tone="info" title="Den delen visas inte för din roll" />
        )}
        {mal && tab !== "tidslinje" && (
          <div>
            <Button kind="ghost" icon="arrow-left" onClick={() => nav.back()}>
              Tillbaka till tidslinjen
            </Button>
          </div>
        )}
        {/* Minsta höjd: flikraden kan alltid ligga överst efter ett flikbyte, även när fliken är kort eller laddar. */}
        <TabPanel tabsId="arende" active={tab} className="min-h-[calc(100dvh-var(--mm-sticky-top,0px)-9rem)]">
          {tab === "oversikt" && <TabOversikt {...props} />}
          {tab === "tidslinje" && <TabTidslinje {...props} />}
          {tab === "anteckningar" && <TabAnteckningar {...props} />}
          {tab === "kartlaggning" && <TabKartlaggning {...props} />}
          {tab === "avstamningar" && <TabAvstamningar {...props} />}
          {tab === "narvaro" && <TabNarvaro {...props} />}
          {tab === "manad" && <TabManad {...props} month={manad && /^\d{4}-\d{2}$/.test(manad) ? manad : null} />}
          {/* Delmålen (Karims beslut 2026-11-11, egen flik 2026-11-25): Miljonbemanning med full- eller teamåtkomst – aldrig kommunen. */}
          {tab === "delmal" && <DelmalCard caseId={card.caseId} />}
          {tab === "handelser" && <TabHandelser {...props} />}
          {tab === "avvikelser" && <TabAvvikelser {...props} />}
          {tab === "praktik" && <TabPraktik {...props} />}
          {tab === "rapporter" && <TabRapporter {...props} />}
          {tab === "meddelanden" && (
            <Stack>
              {/* Deltagarens röstmeddelanden (flyttade hit från kortets topp 2026-10-09) läses av coach, samordnare, avtalsansvarig, chef och admin (rost.caseVoice) – inte handledaren. */}
              {!team && role !== "handledare" && (
                <div className="rounded-card border border-ljusgra bg-vit px-[18px] py-4">
                  <VoiceNotesRow caseId={card.caseId} autoOpen={visa === "rost"} />
                </div>
              )}
              <TabMeddelanden {...props} />
            </Stack>
          )}
          {tab === "historik" && <TabHistorik {...props} />}
        </TabPanel>
      </Stack>

      {modal === "coach" && <CoachModal card={card} onClose={() => setModal(null)} />}
      {modal === "meeting" && <MeetingModal card={card} onClose={() => setModal(null)} />}
      {modal === "rebook" && card.noShow?.canRebook && <MeetingModal card={card} rebook onClose={() => setModal(null)} />}
      {modal === "noshow" && card.noShow?.canRegister && <NoShowModal card={card} onClose={() => setModal(null)} />}
      {modal === "consent" && <ConsentModal card={card} onClose={() => setModal(null)} />}
      {modal === "start" && card.start && <StartModal card={card} mode="start" onClose={() => setModal(null)} />}
      {modal === "plan" && <StartModal card={card} mode="plan" onClose={() => setModal(null)} />}
      {modal === "activity" && (
        <ActivityModal cases={[{ caseId: card.caseId, caseNumber: card.caseNumber, name: card.displayName, location: card.location }]} now={card.now} onClose={() => setModal(null)} />
      )}
      {modal === "team" && <TeamModal card={card} onClose={() => setModal(null)} />}
      {modal === "contact" && card.contact && <ContactModal card={card} onClose={() => setModal(null)} />}
      {modal === "district" && card.homeDistrict?.options && <DistrictModal card={card} onClose={() => setModal(null)} />}
      {/* Ta emot (Karims beslut 2026-11-09): inkorgens acceptdialog, delad – för avtalets intagsansvarige. Dialogen öppnas bara med
          canReceive (knappen, rutan och ?taemot=1) men står kvar när beställningen är mottagen, så att kvittensen hinner läsas. */}
      {modal === "receive" && <AcceptModal intake caseId={card.caseId} caseNumber={card.caseNumber} onClose={() => setModal(null)} />}
    </Page>
  );
}

// ---------------------------------------------------------------- Huvud (kompakt)
// Det viktigaste på några rader så att flikarna syns utan att skrolla (Karims designregel 2026-11-27, Min veckas lugna stil):
// en textrad med ärendenummer, status, fas, nivå och yrkesområde (text och ikon – inga piller), huvudcoach, start, slut och
// handläggare, varningar, två åtgärder och Fler åtgärder, och samtyckets läge (U9: bara text utom åtgärdsraden). Samtyckets
// knappar och uppgifter (datum, vem som informerade, textversion) och allt annat ligger under "Visa alla uppgifter".
// Röstmeddelandena ligger under fliken Meddelanden.
const STATUS_ICON: Record<string, IconName> = {
  received: "inbox", acknowledged: "mail", confirmed: "check", active: "activity", paused: "pause", closed: "check-square", declined: "x-circle",
};

function CaseSummary({ card: c, openModal }: { card: CaseCard; openModal: (m: ModalKind) => void }) {
  const team = c.access === "team";
  const [all, setAll] = useState(showAllFacts);
  const toggle = () => {
    showAllFacts = !all;
    setAll(!all);
  };
  const k = c.referrer;
  const fact = (label: string, value: ReactNode) => (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
      <span className="text-text-muted">{label}:</span>
      <span className="font-semibold">{value}</span>
    </span>
  );
  // Varningarna som text med röd ikon (en signal per rad) – inte röda piller.
  const warn: { key: string; text: ReactNode }[] = [];
  if (c.buyer && !c.buyer.reference) warn.push({ key: "ref", text: "Beställarreferens saknas" });
  if (c.buyer?.reference && c.buyer.problem) warn.push({ key: "refp", text: <>Beställarreferensen: {c.buyer.problem}</> });
  if (c.endDate && c.resultPrelim) warn.push({ key: "prel", text: "Preliminärt – verifiering saknas" });
  const row = "flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-ljusgra pt-3";
  // En ruta med kortets utseende men utan egen rubrik (div, inte section): flikarnas och rutornas rubriker står för sig.
  return (
    <div role="group" aria-label="Ärendet i korthet" className="flex min-w-0 flex-col gap-3 rounded-card border border-ljusgra bg-vit px-[18px] py-4">
      {/* Rad A: ärendenummer, status, fas, nivå och yrkesområde – en textrad. Fasen står en gång: stapeln är dold för skärmläsare
          (texten bredvid säger samma sak). Läsläget står i rutan överst på sidan. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-status-row="">
        <span className="font-bold tabular-nums">{c.caseNumber}</span>
        <span className="inline-flex items-center gap-1.5" data-case-status="">
          <Icon name={STATUS_ICON[c.status] ?? "circle"} />
          {CASE_STATUS_LABEL[c.status as keyof typeof CASE_STATUS_LABEL] ?? c.status}
        </span>
        <span className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="w-16 flex-none [&_[role=img]>div]:h-2">
            <PhaseBar phase={c.phase} total={c.phaseCount} />
          </span>
          <span>
            Fas {c.phase} av {c.phaseCount} · {c.phaseName}
            {c.phaseSince ? ` sedan ${fd(c.phaseSince, dayOf(c.now))}` : ""}
          </span>
        </span>
        {c.stuck && (
          // Kvitterad flagga (Min vecka, listan): texten säger det – annars ser det ut som att kvitteringen inte tog.
          <span className="inline-flex items-center gap-1.5">
            <Icon name={c.stuck.acked ? "check" : "clock"} />
            Fastnat: {c.stuck.days} dagar i fas {c.stuck.phase} (gräns {c.stuck.maxDays})
            {c.stuck.acked ? ` · kvitterad av ${c.stuck.acked.byName} ${fmtDateShort(c.stuck.acked.at)}` : ""}
          </span>
        )}
        {/* Nivå, yrkesområde (deltagarens grupp) och taggar – internt, coachmötet 2026-10-09 och Karims beslut 2026-10-22 – bara som
            text. Höj nivå och Ändra nivå och yrkesområde står under Fler åtgärder (U9). */}
        <CaseGroupingRow caseId={c.caseId} className="contents" />
      </div>
      {/* Rad B: de viktigaste uppgifterna. Ändra startdatum (Karims beslut 2026-10-29) står bland åtgärderna – raden här ska
          rymmas på en rad (det kompakta huvudet, tests/e2e/navigering.spec.ts) – och ändringarna under raden. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        {fact("Huvudcoach", c.leadCoach ? c.leadCoach.name : "Inte tilldelad")}
        <span className="inline-flex" data-start-fact="">
          {fact("Start", c.startDate ? fmtDate(c.startDate) : c.firstMeetingAt ? `Planerad ${fmtDate(c.firstMeetingAt)}` : "Inte bestämd")}
        </span>
        {c.endDate
          ? fact("Avslutad", `${fmtDate(c.endDate)} · ${c.endReasonLabel ?? "–"}`)
          : fact("Planerat slut", c.plannedEnd ? fmtDate(c.plannedEnd) : "Inte angivet")}
        {fact("Handläggare", k ? k.name : "–")}
      </div>
      {/* Ändringarna av startdatum och bytena av yrkesområde (bara när ärendet har sådana), med motiveringen */}
      <CaseStartHistory caseId={c.caseId} changes={c.startChange.changes} />
      <CaseAreaHistory caseId={c.caseId} />
      {warn.length > 0 && (
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          {warn.map((w) => (
            <span key={w.key} className="inline-flex items-center gap-1.5 font-bold">
              <Icon name="alert-circle" className="text-rod" />
              {w.text}
            </span>
          ))}
        </div>
      )}
      {/* Rad C: åtgärder – två knappar och Fler åtgärder */}
      <CaseActions card={c} openModal={openModal} />
      {/* Rad D: samtycke (inte för teamet) – bara läget; knapparna och uppgifterna under Visa alla uppgifter (U9) */}
      {!team && <ConsentRow card={c} className={row} />}
      {/* Rad F: alla uppgifter */}
      <div className={row}>
        <Button kind="ghost" icon={all ? "chevron-up" : "chevron-down"} aria-expanded={all} aria-controls="arende-uppgifter" onClick={toggle}>
          {all ? "Dölj uppgifterna" : "Visa alla uppgifter"}
        </Button>
      </div>
      <div id="arende-uppgifter" hidden={!all}>
        <CaseFacts card={c} onRegister={() => openModal("consent")} onEditContact={() => openModal("contact")} onEditDistrict={() => openModal("district")} />
      </div>
    </div>
  );
}

/** Alla uppgifter i huvudet: insatsen, deltagaren, kommunen och teamet – och vad kommunen ser. */
function CaseFacts({ card: c, onRegister, onEditContact, onEditDistrict }: { card: CaseCard; onRegister: () => void; onEditContact: () => void; onEditDistrict: () => void }) {
  const reveal = useCommand(caseRevealPnr);
  const team = c.access === "team";
  const insats: ([string, ReactNode] | null)[] = [
    ["Avtalsområde", `${c.areaName}${c.secondaryAreaName ? ` (även ${c.secondaryAreaName})` : ""}`],
    ["Yrkesspår", c.vocationalTrack || "Inte valt"],
    ["Beställd", `${fmtDate(c.referredAt)} kl. ${fmtTime(c.referredAt)} via ${c.sourceText}`],
    // Första mötet som gäller – också det flyttade när deltagaren kom före det bokade mötet (Karims beslut 2026-11-09).
    c.firstMeetingAt ? ["Första mötet", fmtDateTimeLong(c.firstMeetingAt)] : null,
    ["Start", c.startDate ? fmtDate(c.startDate) : c.firstMeetingAt ? `Planerad ${fmtDate(c.firstMeetingAt)}` : "Inte bestämd"],
    ["Planerat slut", c.plannedEnd ? fmtDate(c.plannedEnd) : "Inte angivet"],
    // "Preliminärt – verifiering saknas" står en gång – bland varningarna i huvudet.
    c.endDate ? ["Avslutad", `${fmtDate(c.endDate)} · ${c.endReasonLabel ?? "–"}`] : null,
    c.order
      ? [
          "Beställning",
          c.order.weeks ? (
            `${c.order.weeks} ${c.order.weeks === 1 ? "vecka" : "veckor"}`
          ) : (
            "Omfattning inte angiven"
          ),
        ]
      : null,
  ];
  const deltagare: [string, ReactNode][] = [
    [
      "Personnummer",
      <MaskedPnr
        key="pnr"
        masked={c.pnr.masked}
        hidden={c.pnr.hidden}
        onReveal={
          c.pnr.canReveal
            ? async () => {
                const res = await reveal.run({ caseId: c.caseId });
                return res.ok ? res.pnr : null;
              }
            : undefined
        }
      />,
    ],
    [
      "Kontaktväg",
      // Kommunen anger inte längre kontaktvägen (beslut 2026-10-09) – Miljonbemanning frågar vid första mötet och ändrar här.
      c.contact ? (
        <span key="kontakt" className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{c.contactText}</span>
          <Button kind="ghost" icon="edit" ariaLabel="Ändra kontaktväg" onClick={onEditContact}>Ändra</Button>
        </span>
      ) : (
        c.contactText
      ),
    ],
    // Kommundelen (Karims beslut 2026-11-25) – bara när avtalet har kommundelar.
    ...(c.homeDistrict
      ? [[
          "Kommundel",
          c.homeDistrict.options ? (
            <span key="kommundel" className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{c.homeDistrict.label}</span>
              <Button kind="ghost" icon="edit" ariaLabel="Ändra kommundel" onClick={onEditDistrict}>Ändra</Button>
            </span>
          ) : (
            c.homeDistrict.label
          ),
        ] as [string, ReactNode]]
      : []),
    ["Språk", c.languageText],
    ["Anpassning", c.accessibilityNeeds],
    // Samtyckets uppgifter (datum, vem som informerade, textversion) – läget står i huvudet.
    ...(!team && c.consent ? [["Samtycke till inspelning och AI", <ConsentDetail key="samtycke" card={c} />] as [string, ReactNode]] : []),
  ];
  const k = c.referrer;
  const kommun: ([string, ReactNode] | null)[] = [
    [
      "Handläggare",
      k ? (
        <>
          {k.name}
          {(k.title || k.unit) && <div className="text-body text-text-muted">{[k.title, k.unit].filter(Boolean).join(", ")}</div>}
        </>
      ) : (
        "–"
      ),
    ],
    c.buyer
      ? [
          "Beställarreferens",
          // Saknas eller fel står en gång – bland varningarna i huvudet.
          c.buyer.reference ? <span className="tabular-nums">{c.buyer.reference}</span> : "Saknas",
        ]
      : null,
    c.buyer?.purchaseOrderNumber ? ["Inköpsorder", <span key="po" className="tabular-nums">{c.buyer.purchaseOrderNumber}</span>] : null,
    ["Huvudcoach", c.leadCoach ? <UserName key="lc" name={c.leadCoach.name} /> : <span className="text-text-muted">Inte tilldelad</span>],
    [
      "Team",
      c.team.length ? (
        <div className="flex flex-col gap-1">
          {c.team.map((t) => (
            <div key={t.userId}>
              {t.name}
              <div className="text-body text-text-muted">{t.roleLabel}</div>
            </div>
          ))}
        </div>
      ) : c.hasLeadInTeam ? (
        "Bara huvudcoach"
      ) : (
        "–"
      ),
    ],
  ];
  return (
    <Stack>
      <div className="grid grid-cols-3 gap-5 max-[1100px]:grid-cols-1 [&>*]:min-w-0">
        <div>
          <Label>Insatsen</Label>
          <Facts items={insats} />
        </div>
        <div className="max-[1100px]:border-t max-[1100px]:border-ljusgra max-[1100px]:pt-4">
          <Label>Deltagaren</Label>
          <Facts items={deltagare} />
        </div>
        <div className="max-[1100px]:border-t max-[1100px]:border-ljusgra max-[1100px]:pt-4">
          <Label>Kommunen och teamet</Label>
          <Facts items={kommun} />
        </div>
      </div>
      {/* Samtyckets knappar ligger här på alla skärmar – huvudet visar bara läget (U9: två knappar och Fler åtgärder i huvudet). */}
      {!team && c.consent && <ConsentButtons card={c} onRegister={onRegister} />}
    </Stack>
  );
}

// ---------------------------------------------------------------- Samtycke (inspelning och AI, fas 2)
const CONSENT_STATE = {
  given: ["blue", "check-circle", "Samtycke registrerat"],
  declined: ["grey", "minus-circle", "Deltagaren har avböjt"],
  revoked: ["red", "x-circle", "Samtycket är återkallat"],
  not_asked: ["outline", "help", "Inte tillfrågad ännu"],
} as const;

/**
 * Samtycket på en rad: läget som text och ikon. Knapparna (ConsentButtons) och datum, vem som informerade och textversionen
 * (ConsentDetail) står under "Visa alla uppgifter".
 */
function ConsentRow({ card, className }: { card: CaseCard; className?: string }) {
  const cons = card.consent;
  if (!cons) return null;
  const state = CONSENT_STATE[cons.value] ?? CONSENT_STATE.not_asked;
  return (
    <div role="group" aria-labelledby="arende-samtycke" className={className}>
      <h2 id="arende-samtycke" className="flex items-center gap-1.5 text-body font-bold">
        <Icon name="mic" />
        Samtycke till inspelning och AI
      </h2>
      <span className="inline-flex items-center gap-1.5">
        <Icon name={state[1]} className={cons.value === "revoked" ? "text-rod" : undefined} />
        {state[2]}
      </span>
    </div>
  );
}

/** Samtyckets knappar: Återkalla / Registrera (nytt) samtycke och Deltagaren avböjer – bara för den som får ändra, i ett öppet ärende. */
function ConsentButtons({ card, onRegister, className }: { card: CaseCard; onRegister: () => void; className?: string }) {
  const confirm = useConfirm();
  const set = useCommand(consentSet);
  const cons = card.consent;
  const active = card.status !== "closed" && card.status !== "declined";
  if (!cons || !card.edit || !active) return null;
  const v = cons.value;
  const revoke = async () => {
    const ok = await confirm({
      title: "Återkalla samtycket?",
      confirmLabel: "Återkalla samtycket",
      tone: "danger",
      body: <p>Inspelning och AI-stöd stängs av direkt för det här ärendet. Redan godkända mötesrapporter påverkas inte. Deltagaren kan lämna nytt samtycke senare.</p>,
    });
    if (!ok) return;
    const res = await set.run({ caseId: card.caseId, value: "revoked" }).catch(() => null);
    if (!res || !res.ok) {
      toast("Samtycket kunde inte ändras.", "error");
      return;
    }
    toast("Samtycket är återkallat. Inspelning och AI är avstängt för ärendet.");
  };
  const decline = async () => {
    await set.run({ caseId: card.caseId, value: "declined" }).catch(() => null);
    toast("Registrerat att deltagaren avböjer. Mötena dokumenteras manuellt.");
  };
  return (
    <span className={`flex flex-wrap items-center gap-1.5 ${className ?? ""}`}>
      {v === "given" ? (
        // Textknapp: återkallandet är ovanligt och har en bekräftelsedialog – det ska inte dra blicken från huvudhandlingen.
        <Button kind="ghost" icon="x-circle" onClick={() => void revoke()} className="whitespace-normal">
          Återkalla samtycke
        </Button>
      ) : (
        <Button icon="check" onClick={onRegister} className="whitespace-normal">
          {v === "revoked" ? "Registrera nytt samtycke" : "Registrera samtycke"}
        </Button>
      )}
      {v === "not_asked" && (
        <Button kind="ghost" onClick={() => void decline()}>
          Deltagaren avböjer
        </Button>
      )}
    </span>
  );
}

/** Samtyckets uppgifter under "Visa alla uppgifter": datum, vem som informerade och textversionen – eller när det återkallades. */
function ConsentDetail({ card }: { card: CaseCard }) {
  const cons = card.consent;
  if (!cons) return null;
  const v = cons.value;
  if (v === "given" && cons.givenAt)
    return (
      <span>
        Lämnat {fd(cons.givenAt, dayOf(card.now))} · informerad av {cons.informedByName ?? "–"} · <ConsentVersion version={cons.textVersion} />
        {cons.language ? ` på ${cons.language}` : ""}.
      </span>
    );
  if (v === "revoked" && cons.revokedAt) return <span>Återkallat {fmtDateTime(cons.revokedAt)}</span>;
  return <span>{(CONSENT_STATE[v] ?? CONSENT_STATE.not_asked)[2]}</span>;
}

/** "informationstext version 1.0" – datumet i textversionen ("v1.0 (2026-10-01)") ligger i title-attributet. */
function ConsentVersion({ version }: { version: string | null }) {
  const m = /^v?([^\s(]+)\s*(?:\((.+)\))?$/.exec(version ?? "");
  if (!m) return <>informationstext {version ?? "–"}</>;
  return <span title={m[2] ? `Textversionen är från ${m[2]}` : undefined}>informationstext version {m[1]}</span>;
}

function ConsentModal({ card, onClose }: { card: CaseCard; onClose: () => void }) {
  const set = useCommand(consentSet);
  const langs = [...new Set(["lättläst svenska", card.language && card.language !== "svenska" ? card.language : null, "engelska", "arabiska", "somaliska"].filter((x): x is string => !!x))];
  const [lang, setLang] = useState(langs[0]);
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (!ok) {
      setErr("Bekräfta att deltagaren har fått informationen och själv har sagt ja.");
      return;
    }
    const res = await set.run({ caseId: card.caseId, value: "given", language: lang }).catch(() => null);
    if (!res || !res.ok) {
      toast(res && !res.ok && res.message ? res.message : "Samtycket kunde inte registreras. Försök igen.", "error");
      return;
    }
    toast("Samtycket är registrerat. Inspelning och AI-stöd kan nu användas i mötena.");
    onClose();
  };
  return (
    <Modal
      title="Registrera samtycke"
      onClose={onClose}
      footer={
        <>
          <Button kind="ghost" onClick={onClose}>Avbryt</Button>
          <Button kind="primary" icon="check" pending={set.pending} onClick={() => void save()}>Registrera samtycke</Button>
        </>
      }
    >
      <p>Samtycket gäller inspelning av möten och AI-stöd för utkast till mötesrapporter. Ljudet raderas direkt efter transkribering.</p>
      <Field label="Informationen gavs på" id="arn-cons-lang">
        <Select value={lang} onValueChange={setLang} options={langs.map((x) => ({ value: x, label: cap(x) }))} />
      </Field>
      <Field id="arn-cons-ok-field" error={err}>
        <Check
          id="arn-cons-ok"
          checked={ok}
          onCheckedChange={(v) => {
            setOk(v);
            setErr(null);
          }}
        >
          Deltagaren har fått informationen muntligt och skriftligt och har själv sagt ja. Deltagaren vet att samtycket kan återkallas när som helst.
        </Check>
      </Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- Åtgärder
/**
 * Åtgärderna (samma villkor som tidigare åtgärdskortet) i en fast prioritetsordning: de två första som knappar och resten under
 * Fler åtgärder (Karims designregel 2026-11-27, Min veckas stil). Bara nästa steg (ta emot, boka, starta, mötet) kan vara den
 * svarta knappen, och bara den första. Nästa steg står alltid bland de två första – rutorna på Översikt har därför ingen egen knapp.
 */
function CaseActions({ card: c, openModal }: { card: CaseCard; openModal: (m: ModalKind) => void }) {
  const role = useSession().actor.role;
  // Nivå och yrkesområde (internt): samma fråga som raden i huvudet (CaseGroupingRow) – null för den som inte ser medlemskapen.
  const g = useQuery(caseGroupingsView, { caseId: c.caseId }).data;
  // Läsläge (chef, systemadministratör): rutan överst säger det – ingen tom åtgärdsrad.
  if (c.readOnly) return null;
  const team = c.access === "team";
  const active = c.status !== "closed" && c.status !== "declined";
  const id = encodeURIComponent(c.caseId);
  // main = ett nästa steg som får vara den svarta knappen. b(kind) ritar knappen.
  const acts: { key: string; main?: boolean; b: (kind: ButtonKind, className: string) => ReactNode }[] = [];
  const add = (key: string, b: (kind: ButtonKind, className: string) => ReactNode, main?: boolean) => acts.push({ key, b, main });
  // Ta emot (Karims beslut 2026-11-09): avtalets intagsansvarige tar emot beställningen här – samma dialog som inkorgens Acceptera.
  if (c.canReceive) add("receive", (kind, cls) => <Button key="receive" kind={kind} icon="check" className={cls} onClick={() => openModal("receive")}>Ta emot</Button>, true);
  if (c.manage && (c.status === "received" || c.status === "acknowledged") && canOpen("sam.inkorg", role)) {
    add("inbox", (kind, cls) => <Button key="inbox" kind={kind} icon="inbox" className={cls} to={`/inkorg?arende=${id}`}>Hantera avropet i inkorgen</Button>, true);
  }
  // Deltagaren kom inte till första mötet (Karims beslut 2026-11-09): är det registrerat är nästa steg att boka ett nytt första möte.
  const ns = c.noShow;
  if (ns?.current && ns.canRebook) add("rebook", (kind, cls) => <Button key="rebook" kind={kind} icon="calendar" className={cls} onClick={() => openModal("rebook")}>Boka nytt första möte</Button>, true);
  if (c.manage && c.status === "confirmed" && !c.firstMeetingAt) add("meet", (kind, cls) => <Button key="meet" kind={kind} icon="calendar" className={cls} onClick={() => openModal("meeting")}>Boka första möte</Button>, true);
  // Starta insatsen (beslut 2026-10-08): det självklara nästa steget när första mötet är bokat. Inte när deltagaren inte kom till
  // det bokade mötet (servern skickar inget start då) – först ett nytt första möte.
  if (c.start) add("start", (kind, cls) => <Button key="start" kind={kind} icon="play" className={cls} onClick={() => openModal("start")}>Starta insatsen</Button>, true);
  if (ns?.canRegister) add("noshow", (kind, cls) => <Button key="noshow" kind={kind} icon="x-circle" className={cls} onClick={() => openModal("noshow")}>{noShowAction(ns.kinds)}</Button>);
  // Mötet (beslut 2026-10-09): "Spela in mötet" är coachens huvudväg – inspelning, AI-utkast till mötesrapport, granskning och godkännande på samma skärm.
  // Har deltagaren sagt nej eller återkallat samtycket erbjuds ingen inspelning: huvudknappen är "Nytt möte" (manuell dokumentation).
  if (c.edit && c.status === "active" && canOpen("coach.avstamning", role)) {
    if (recordingOffered(c.consent?.value)) {
      add("rec", (kind, cls) => <Button key="rec" kind={kind} icon="mic" className={cls} to={`/avstamning/${id}?spela=1`}>Spela in mötet</Button>, true);
      add("ci", (kind, cls) => <Button key="ci" kind={kind} icon="edit" className={cls} to={`/avstamning/${id}`}>Nytt möte utan inspelning</Button>);
    } else {
      add("ci", (kind, cls) => <Button key="ci" kind={kind} icon="edit" className={cls} to={`/avstamning/${id}`}>Nytt möte</Button>, true);
    }
  }
  if ((c.edit || team) && c.status === "active" && canOpen("coach.narvaro", role)) {
    add("att", (kind, cls) => <Button key="att" kind={kind} icon="calendar" className={cls} to={`/narvaro?arende=${encodeURIComponent(c.caseId)}`}>Registrera närvaro</Button>);
  }
  if (c.edit && (c.status === "active" || c.status === "closed") && canOpen("coach.handelse", role)) {
    add("ev", (kind, cls) => <Button key="ev" kind={kind} icon="award" className={cls} to={`/handelse/${id}`}>Registrera händelse</Button>);
  }
  // Ändra startdatum (Karims beslut 2026-10-29): coach, samordnare och avtalsansvarig i en pågående eller pausad insats.
  if (c.startChange.canChange) add("startdate", (kind, cls) => <CaseStartChange key="startdate" card={c} kind={kind} className={cls} />);
  // Ändra veckoplan (Karims beslut 2026-11-11: lätt att hitta) – den som får ändra i en pågående eller pausad insats (card.weekPlan).
  if (c.weekPlan) add("plan", (kind, cls) => <Button key="plan" kind={kind} icon="calendar" className={cls} onClick={() => openModal("plan")}>Ändra veckoplan</Button>);
  if (c.manage && active && c.leadCoach) add("coach", (kind, cls) => <Button key="coach" kind={kind} icon="users" className={cls} onClick={() => openModal("coach")}>Byt huvudcoach</Button>);
  if (c.manage && active && c.teamOptions) add("team", (kind, cls) => <Button key="team" kind={kind} icon="users" className={cls} onClick={() => openModal("team")}>Ändra team</Button>);
  // Höj nivå och Ändra nivå och yrkesområde (dialogen har Byt yrkesområde) står alltid under Fler åtgärder – aldrig bland de två
  // första – så att statusraden är bara text (U9, Karims designregel 2026-11-27).
  const grouping: typeof acts = [];
  if (g?.canEdit && g.current.level && g.nextLevel) grouping.push({ key: "raise", b: (kind, cls) => <LevelRaiseButton key="raise" v={g} kind={kind} className={cls} /> });
  if (g?.canEdit) {
    grouping.push({
      key: "grouping",
      b: (kind, cls) => <GroupingEditButton key="grouping" caseId={c.caseId} areaAction={<CaseAreaChange caseId={c.caseId} />} kind={kind} className={cls} />,
    });
  }
  if (acts.length === 0 && grouping.length === 0) return null;
  // Smal skärm: de två knapparna staplas lika breda.
  const btn = "whitespace-normal max-[560px]:w-full";
  const shown = acts.length > 2 ? acts.slice(0, 2) : acts;
  const more = [...acts.slice(shown.length), ...grouping];
  return (
    <div role="group" aria-label="Åtgärder" className="flex flex-wrap items-center gap-2">
      {shown.map((a, i) => a.b(i === 0 && a.main ? "primary" : "secondary", btn))}
      {more.length > 0 && (
        <MoreActions label="Fler åtgärder" className="max-[560px]:w-full max-[560px]:[&>button]:w-full">
          {more.map((a) => a.b("ghost", ""))}
        </MoreActions>
      )}
    </div>
  );
}

function CoachModal({ card: c, onClose }: { card: CaseCard; onClose: () => void }) {
  const change = useCommand(caseChangeCoach);
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<{ to?: string | null; reason?: string | null }>({});
  const k = c.referrer;
  const kName = k ? k.name : "Handläggaren";
  const save = async () => {
    const e: { to?: string; reason?: string } = {};
    if (!to) e.to = "Välj ny huvudcoach.";
    if (!reason.trim()) e.reason = "Skriv orsaken till bytet. Den sparas i historiken.";
    setErr(e);
    if (Object.keys(e).length) return;
    const res = await change.run({ caseId: c.caseId, toCoachId: to, reason: reason.trim() }).catch(() => null);
    if (!res || !res.ok) {
      toast("Bytet sparades inte.", "error");
      return;
    }
    const name = c.coachOptions.find((x) => x.id === to)?.name ?? "";
    toast(`${name} är ny huvudcoach för ${c.caseNumber}. ${kName} och ${name} har fått notis.`);
    onClose();
  };
  return (
    <Modal
      title="Byt huvudcoach"
      onClose={onClose}
      footer={
        <>
          <Button kind="ghost" onClick={onClose}>Avbryt</Button>
          <Button kind="primary" icon="check" pending={change.pending} onClick={() => void save()}>Byt huvudcoach</Button>
        </>
      }
    >
      {/* Avtalets krav – den enda raden som står kvar i dialogen (Karims designregel 2026-11-27). */}
      {c.keyPersonnelChangeRequiresApproval && (
        <Notice tone="warn" title="Avtalet kräver kommunens godkännande vid byte av nyckelpersonal." />
      )}
      <Kv items={[["Ärende", <span key="n" className="font-bold tabular-nums">{c.caseNumber}</span>], ["Nuvarande huvudcoach", c.leadCoach?.name ?? "–"]]} />
      <Field label="Ny huvudcoach" id="arn-coach-to" required error={err.to}>
        <Select
          value={to}
          onValueChange={(v) => {
            setTo(v);
            setErr({ ...err, to: null });
          }}
          placeholder="Välj coach"
          options={c.coachOptions.map((u) => ({ value: u.id, label: `${u.name} – ${u.active} aktiva ärenden` }))}
        />
      </Field>
      <Field label="Varför byts huvudcoachen?" id="arn-coach-reason" required error={err.reason}>
        <TextArea
          value={reason}
          onValueChange={(v) => {
            setReason(v);
            if (err.reason) setErr({ ...err, reason: null });
          }}
          rows={3}
        />
      </Field>
    </Modal>
  );
}

/** Boka första möte – eller boka ett nytt (rebook) när deltagaren inte kom till det bokade (Karims beslut 2026-11-09). */
function MeetingModal({ card: c, onClose, rebook }: { card: CaseCard; onClose: () => void; rebook?: boolean }) {
  const book = useCommand(caseBookFirstMeeting);
  const today = dayOf(c.now);
  const [at, setAt] = useState(`${addWorkingDays(today, 1)}T10:00`);
  const [err, setErr] = useState<string | null>(null);
  // Ingen varning för en tid efter avtalets gräns (Karims beslut 2026-11-11: "Det ska inte vara med") – nyckeltalet och
  // uppföljningen räknas som förut.
  const save = async () => {
    if (!at || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)) {
      setErr("Välj datum och tid för mötet.");
      return;
    }
    // Samma regel som servern (arenden.caseBookFirstMeeting): inte passerad, inte före beställningen, en ny tid, inte en registrerad
    // tid och en arbetsdag.
    const problem = firstMeetingBookingProblem(c, at, c.now, c.noShow?.registeredMeetings);
    if (problem) {
      setErr(problem.text);
      return;
    }
    const res = await book.run({ caseId: c.caseId, at }).catch(() => null);
    if (!res || !res.ok) {
      toast(res && !res.ok && res.message ? res.message : "Mötet kunde inte bokas.", "error");
      return;
    }
    toast(`${rebook ? "Det nya första mötet" : "Första mötet"} är bokat ${fmtDateTimeLong(at)}. ${res.invitation}`);
    onClose();
  };
  return (
    <Modal
      title={rebook ? "Boka nytt första möte" : "Boka första möte"}
      onClose={onClose}
      footer={
        <>
          <Button kind="ghost" onClick={onClose}>Avbryt</Button>
          <Button kind="primary" icon="calendar" pending={book.pending} onClick={() => void save()}>{rebook ? "Boka det nya mötet" : "Boka mötet"}</Button>
        </>
      }
    >
      <Kv
        items={[
          ["Ärende", <span key="n" className="font-bold tabular-nums">{c.caseNumber}</span>],
          ["Huvudcoach", c.leadCoach?.name ?? "–"],
          ["Beställt", fmtDateTimeLong(c.referredAt)],
          ...(rebook && c.noShow?.current ? [["Registrerat för mötet", fmtDateTimeLong(c.noShow.current.meetingAt)] as [string, ReactNode]] : []),
          ["Plats", `Miljonbemanning ${c.location || ""}`.trim()],
        ]}
      />
      <Field
        label="Datum och tid"
        id="arn-meet-at"
        required
        error={err}
      >
        <DateTimeInput
          value={at}
          onValueChange={(v) => {
            setAt(v);
            setErr(null);
          }}
        />
      </Field>
      {c.contactMissing && <Notice tone="warn" title="Kallelsen når inte fram: deltagaren saknar telefonnummer och e-postadress." />}
    </Modal>
  );
}
