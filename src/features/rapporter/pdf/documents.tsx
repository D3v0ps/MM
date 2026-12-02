// Rapportdokumenten som PDF (react-pdf) – samma avsnitt, ordning och texter som HTML-pappret i
// components/report-document.tsx, byggda av samma vy-modell (ReportDocView från frågan reportDocument). Levererade
// rapporter kommer från den frysta ögonblicksbilden, så en levererad rapport ger alltid samma innehåll.
// Ändras texterna i pappret ska de ändras här också – testet pdf.test.ts jämför rubrikerna och texterna i båda.
//
// Inga personnummer: modellen innehåller bara ärendenummer och id:n, och namnet är det läsaren får se (behörigheten).
import { Text, View } from "@react-pdf/renderer";
import { attLabel } from "@/core/labels";
import { pct } from "@/core/format";
import { fmtTime, monthName as monthText, weekday, WEEKDAYS } from "@/core/time";
import type { ReportDocView } from "../api";
import type { ActivityModel, AttStats, DeviationModel, EventRow, MonthlyProgression } from "../model";
import {
  ATTENDANCE_RATE_RULE, BUYER_REFERENCE_LATER, customerSummaryContent, dayMonth, dFull, dtFull, isDelivered, isDraftDoc, monthRangeText, NO_PNR, NO_PROGRESSION_TEXT, PRINCIPLE, plain,
  progressionRowsShown, reportTitle, statisticsTables, summarySections, ucfirst, weekRange, weekText, type StatTableView, type SummaryTable,
} from "../report-helpers";
// Beställarrapportens märke på förslaget i utkastet (egen rad – importen ovan delas med månads- och slutrapporten).
import { AUTO_SUMMARY_MARK } from "../report-helpers";
import { B, Check, CheckGrid, FixedText, H3, KEEP_TOGETHER_CHARS, Kv, Label, P, PdfDocument, Sec, Small, Stack2, Status, Table, Wait, type KvItem, type Rag } from "./primitives";
import { PDF_COLOR } from "./theme";

type Doc<K extends ReportDocView["kind"]> = Extract<ReportDocView, { kind: K }>;

// ---------------------------------------------------------------- Gemensamt
function baseInfo(doc: ReportDocView, caseNumber: string | null, extra: [string, string][] = []): [string, string][] {
  return [
    ["Beställare", doc.contract.customerName],
    ["Avtal", `${doc.contract.contractNumber} (diarienummer ${doc.contract.dnr})`],
    ...(caseNumber ? ([["Ärende", caseNumber]] as [string, string][]) : []),
    ...extra,
    ["Version", String(doc.version)],
    ["Upprättad", doc.approvedAt ? dFull(doc.approvedAt) : "Utkast – ej godkänd"],
  ];
}
const Superseded = ({ doc }: { doc: ReportDocView }) => (doc.superseded ? <Label>Ersatt av en rättad version</Label> : null);

function ActivityChecklist({ a }: { a: ActivityModel }) {
  const done = new Set(a.done);
  return (
    <CheckGrid>
      {a.types.map((t) => (
        <Check key={t} checked={done.has(t)}>
          {plain(t)}
        </Check>
      ))}
    </CheckGrid>
  );
}

function EventsTable({ evs }: { evs: EventRow[] }) {
  if (evs.length === 0) return <P>Inga händelser registrerade under perioden.</P>;
  return (
    <Table
      cols={[{ label: "Datum", width: 20 }, { label: "Händelse", width: 28 }, { label: "Arbetsgivare eller anordnare", width: 26 }, { label: "Underlag", width: 26 }]}
      rows={evs.map((e) => ({ key: e.id, cells: [e.date, e.label, e.actor, e.basis] }))}
    />
  );
}

function DeviationsBlock({ dv }: { dv: DeviationModel }) {
  return (
    <View style={{ flexDirection: "column", gap: 6 }}>
      {dv.items.length === 0 ? (
        <P>Inga avvikelser under perioden.</P>
      ) : (
        dv.items.map((x) => (
          // Ett kort block hålls ihop på en sida; ett långt (beskrivning, bedömning och åtgärd upp till 2000 tecken var) bryts.
          <View
            key={x.id}
            wrap={`${x.description}${x.assessment ?? ""}${x.action}${x.follow}`.length > KEEP_TOGETHER_CHARS}
            minPresenceAhead={40}
            style={{ flexDirection: "column", gap: 3, borderLeftWidth: 2.5, borderLeftColor: PDF_COLOR.antracit, paddingLeft: 7, paddingVertical: 1 }}
          >
            <P>
              <B>{x.description}</B>{" "}
              <Text style={{ fontSize: 8.5, color: PDF_COLOR.muted }}>
                ({x.date} · {x.status})
              </Text>
            </P>
            {x.assessment ? (
              <P>
                <B>Risk och bedömning:</B> {x.assessment}
              </P>
            ) : null}
            <P>
              <B>Åtgärd:</B> {x.action}
            </P>
            <Small>{x.follow}</Small>
          </View>
        ))
      )}
      {dv.repeated.hit && (
        <P>
          <B>Risk:</B> Upprepad ogiltig frånvaro ({dv.repeated.count} tillfällen, regel: minst {dv.repeated.absentInvalid} inom {dv.repeated.withinDays} dagar).
        </P>
      )}
      <P>
        <B>Behöver beslut eller stöd från kommunen?</B> {dv.decision}
      </P>
    </View>
  );
}

/** Avsnitt 4: bara områdena i shown (Karims beslut 2026-12-02, "Bara nivå 3"), annars en rad (progressionRowsShown). */
function ProgressionTable({ p }: { p: MonthlyProgression }) {
  const rows = progressionRowsShown(p);
  if (rows.length === 0) return <P>{NO_PROGRESSION_TEXT}</P>;
  return (
    <View style={{ flexDirection: "column", gap: 5 }}>
      <Small muted>Skala: {p.scale}.</Small>
      <Table
        cols={[{ label: "Område", width: 26 }, { label: "Nivå", width: 16 }, { label: "Observation", width: 34 }, { label: "Nästa steg", width: 24 }]}
        rows={rows.map((a) => ({ key: a.key, cells: [a.label, a.level, a.observation, a.nextStep] }))}
      />
    </View>
  );
}

const assessmentKv = (a: { overallStatus: Rag | null; summary: string; coach: string; date: string }): KvItem[] => [
  ["Samlad status", <Status key="s" value={a.overallStatus} />],
  ["Sammanfattning", a.summary],
  ["Ansvarig coach", a.coach],
  ["Datum", a.date],
];

// ---------------------------------------------------------------- Månadsrapport individ (mall 02, avsnitt 1–8)
function MonthlyPdf({ doc }: { doc: Doc<"monthly"> }) {
  const m = doc.m;
  const draft = !m.approved || isDraftDoc(doc.status);
  const month = m.month ? monthText(m.month) : "";
  return (
    <PdfDocument metaTitle={metaTitle(doc)} title="Månadsrapport individ" label={draft ? "Utkast" : null} watermark={!isDelivered(doc)} info={baseInfo(doc, m.caseNumber, [["Period", month]])}>
      <Superseded doc={doc} />
      {!m.approved && (
        <Small>
          <B>Utkast.</B> Månadsbedömningen för {month} är inte godkänd. Avsnitt 4, 7 och 8 visas först när coachen har godkänt den.
        </Small>
      )}
      <Sec n="1" title="Grunduppgifter">
        <Kv items={[["Deltagare", doc.participant], ...m.basics]} />
        <Small muted>{NO_PNR}</Small>
      </Sec>
      {/* Bara perioden och närvarograden (beslut 2026-10-07, synpunkt #12) – samma som HTML-dokumentet. */}
      <Sec n="2" title="Närvaro">
        <Kv items={[["Period", monthRangeText(m.month)], ["Närvarograd", pct(m.total.rate, 0)]]} />
        <Small muted>{ATTENDANCE_RATE_RULE}</Small>
      </Sec>
      <Sec n="3" title="Genomförda aktiviteter">
        <Small muted>Kryss betyder minst en registrerad aktivitet av typen i en godkänd avstämning.</Small>
        <ActivityChecklist a={m.activities} />
        {/* Bara kryssen (Karims beslut 2026-12-02). En rapport som frystes före beslutet visar dokumentationen som den levererades. */}
        {!m.docTextHidden && (
          <P>
            <B>Dokumentation:</B> {m.docText}
          </P>
        )}
      </Sec>
      <Sec n="4" title="Progression">
        {m.progression ? <ProgressionTable p={m.progression} /> : <Wait>Visas när coachen har godkänt månadsbedömningen.</Wait>}
      </Sec>
      <Sec n="5" title="Resultat och utfall">
        <EventsTable evs={m.events} />
      </Sec>
      <Sec n="6" title="Avvikelse, risk och åtgärd">
        <DeviationsBlock dv={m.deviations} />
      </Sec>
      <Sec n="7" title={`Plan för nästa månad (${m.nextMonth})`}>
        {!m.approved ? <Wait>Visas när coachen har godkänt månadsbedömningen.</Wait> : m.plan ? <Kv items={m.plan} /> : <P>Framgår inte.</P>}
      </Sec>
      <Sec n="8" title="Coachens sammanfattande bedömning">
        {m.assessment ? <Kv items={assessmentKv(m.assessment)} /> : <Wait>Visas när coachen har godkänt månadsbedömningen.</Wait>}
        <FixedText>{PRINCIPLE}</FixedText>
      </Sec>
    </PdfDocument>
  );
}

// ---------------------------------------------------------------- Slutrapport (hela perioden)
function FinalPdf({ doc }: { doc: Doc<"final"> }) {
  const m = doc.m;
  return (
    <PdfDocument metaTitle={metaTitle(doc)} title="Slutrapport" label={isDraftDoc(doc.status) ? "Utkast" : null} watermark={!isDelivered(doc)} info={baseInfo(doc, m.caseNumber, [["Period", m.period]])}>
      <Superseded doc={doc} />
      <Sec n="1" title="Grunduppgifter">
        <Kv items={[["Deltagare", doc.participant], ...m.basics]} />
        <Small muted>{NO_PNR}</Small>
      </Sec>
      {/* Bara perioden och närvarograden (beslut 6, 2026-10-08) – samma som HTML-dokumentet. */}
      <Sec n="2" title="Närvaro">
        <Kv items={[["Period", m.period], ["Närvarograd", pct(m.total.rate, 0)]]} />
        <Small muted>{ATTENDANCE_RATE_RULE}</Small>
      </Sec>
      <Sec n="3" title="Genomförda aktiviteter">
        <ActivityChecklist a={m.activities} />
        {/* Bara kryssen (Karims beslut 2026-12-02). En rapport som frystes före beslutet visar dokumentationen som den levererades. */}
        {!m.docTextHidden && (
          <P>
            <B>Dokumentation:</B> {m.docText}
          </P>
        )}
      </Sec>
      <Sec n="4" title="Progression">
        {!m.progression ? (
          <P>Ingen godkänd månadsbedömning finns för perioden.</P>
        ) : (
          <View style={{ flexDirection: "column", gap: 5 }}>
            <Small muted>
              Jämförelse mellan första ({m.progression.firstMonth}) och senaste ({m.progression.lastMonth}) godkända månadsbedömning. Skala 0–3.
            </Small>
            <Table
              cols={[{ label: "Område", width: 30 }, { label: "Första", width: 12, num: true }, { label: "Senaste", width: 12, num: true }, { label: "Senaste observation", width: 46 }]}
              rows={m.progression.rows.map((a) => ({ key: a.key, cells: [a.label, String(a.first), String(a.last), a.observation] }))}
            />
          </View>
        )}
      </Sec>
      <Sec n="5" title="Resultat och utfall">
        <P>
          <B>Resultat:</B> {m.resultText}
        </P>
        <EventsTable evs={m.events} />
      </Sec>
      <Sec n="6" title="Avvikelse, risk och åtgärd">
        <DeviationsBlock dv={m.deviations} />
      </Sec>
      <Sec n="7" title="Kvarstående hinder och rekommenderad fortsättning">
        <P>
          <B>Kvarstående hinder:</B> {m.obstacles}
        </P>
        {m.recommendation ? (
          <P>
            <B>Rekommenderad fortsättning:</B> {m.recommendation}
          </P>
        ) : (
          <Wait>Coachen skriver rekommenderad fortsättning innan rapporten godkänns.</Wait>
        )}
      </Sec>
      <Sec n="8" title="Coachens sammanfattande bedömning">
        {m.assessment ? <Kv items={assessmentKv(m.assessment)} /> : <Wait>Ingen godkänd bedömning finns ännu.</Wait>}
        <FixedText>{PRINCIPLE}</FixedText>
      </Sec>
    </PdfDocument>
  );
}

// ---------------------------------------------------------------- Veckorapport närvaro (en per handläggare och vecka)
/**
 * Samma rapport för Miljonbemanning och kommunen: kommunens roller (doc.customer) får per deltagare bara närvarograden
 * (Karims beslut 2026-12-02) – tabellen har Deltagare och Närvarograd i stället för kolumnerna med antal och risk, och
 * räkningens förklaring och avsnittet med tillfällena är borta. Miljonbemannings rapport är oförändrad.
 */
function WeeklyPdf({ doc }: { doc: Doc<"weekly_attendance"> }) {
  const m = doc.m;
  const secs = doc.sections;
  return (
    <PdfDocument
      metaTitle={metaTitle(doc)}
      title="Veckorapport närvaro"
      label={doc.status === "waiting" ? "Väntar på närvaro" : isDraftDoc(doc.status) ? "Utkast" : null}
      watermark={!isDelivered(doc)}
      info={[
        ["Beställare", doc.contract.customerName], ["Avtal", doc.contract.contractNumber], ["Mottagare", doc.recipient],
        ["Vecka", `${ucfirst(weekText(m.week))} (${weekRange(m.week)})`], ["Version", String(doc.version)], ["Publicerad", doc.deliveredAt ? dtFull(doc.deliveredAt) : "Inte publicerad"],
      ]}
    >
      <Superseded doc={doc} />
      {secs.length < doc.total && (
        <Small>
          <B>
            Du ser {secs.length} av {doc.total} deltagare
          </B>{" "}
          – bara de ärenden du är tilldelad.
        </Small>
      )}
      {doc.customer ? <WeeklyRatesPdf doc={doc} /> : <WeeklyFullPdf doc={doc} />}
      <FixedText>
        Veckorapporten skapas automatiskt från coachernas närvaroregistrering. Den publiceras när alla deltagare är registrerade, senast {doc.pubDay} klockan {doc.pubTime.replace(":", ".")} för föregående vecka.
      </FixedText>
    </PdfDocument>
  );
}

/** Kommunens veckorapport: deltagarna och närvarograden (null = inget registrerat tillfälle i veckan, "–"). */
function WeeklyRatesPdf({ doc }: { doc: Extract<Doc<"weekly_attendance">, { customer: true }> }) {
  const secs = doc.sections;
  return (
    <Sec title="Sammanfattning">
      <Kv items={[["Deltagare", String(secs.length)]]} />
      {secs.length > 0 && (
        <Table
          cols={[{ label: "Deltagare", width: 70 }, { label: "Närvarograd", width: 30, num: true }]}
          rows={secs.map((s) => ({
            key: s.caseId,
            cells: [<Stack2 key="n" main={s.restricted ? "Uppgifterna visas inte" : s.name} sub={s.caseNumber} />, s.restricted ? "–" : pct(s.rate, 0)],
          }))}
        />
      )}
    </Sec>
  );
}

/** Miljonbemannings veckorapport: hela rapporten med tillfällena per deltagare. */
function WeeklyFullPdf({ doc }: { doc: Extract<Doc<"weekly_attendance">, { customer: false }> }) {
  const m = doc.m;
  const secs = doc.sections;
  const open = secs.filter((s): s is Extract<typeof s, { restricted: false }> => !s.restricted);
  const hiddenProt = secs.length - open.length;
  const total = (k: keyof Omit<AttStats, "reasons" | "rate">) => open.reduce((acc, s) => acc + s.stats[k], 0);
  const reg = total("planned") - total("unregistered");
  const rate = reg ? (total("present") + total("late")) / reg : null;
  return (
    <>
      <Sec title="Sammanfattning">
        <Kv
          items={[
            ["Deltagare", String(secs.length)], ["Planerade tillfällen", String(total("planned"))], ["Närvarograd", pct(rate, 0)], ["Giltig frånvaro", String(total("absentValid"))],
            ["Ogiltig frånvaro", String(total("absentInvalid"))], total("unregistered") > 0 && ["Ej registrerade", String(total("unregistered"))],
          ]}
        />
        <Small muted>
          Närvarograd = närvarotillfällen delat med registrerade planerade tillfällen. Giltig frånvaro redovisas separat. Bara orsakskategori anges.
          {hiddenProt > 0 ? ` Siffrorna räknar inte med ${hiddenProt === 1 ? "en deltagare" : `${hiddenProt} deltagare`} vars uppgifter inte visas.` : ""}
        </Small>
        {open.length > 0 && (
          <Table
            cols={[{ label: "Deltagare", width: 30 }, { label: "Närvaro", width: 20, num: true }, { label: "Giltig frånvaro", width: 13, num: true }, { label: "Ogiltig frånvaro", width: 13, num: true }, { label: "Risk", width: 24 }]}
            rows={open.map((s) => ({
              key: s.caseId,
              cells: [
                <Stack2 key="n" main={s.name} sub={s.caseNumber} />,
                <Stack2 key="a" main={s.paused ? "Uppehåll" : `${s.stats.present + s.stats.late} av ${s.stats.planned}`} sub={s.stats.unregistered > 0 ? `${s.stats.unregistered} ej registrerade` : undefined} />,
                String(s.stats.absentValid), s.stats.absentInvalid > 0 ? <B key="i">{s.stats.absentInvalid}</B> : "0", s.risk,
              ],
            }))}
          />
        )}
      </Sec>
      <Sec title="Deltagare – tillfällen och åtgärder">
        {secs.length === 0 ? (
          <P>Inga deltagare att visa för din roll.</P>
        ) : (
          secs.map((s) =>
            s.restricted ? (
              <View key={s.caseId} wrap={false} style={{ flexDirection: "column", gap: 4, borderTopWidth: 0.75, borderTopColor: PDF_COLOR.ljusgra, paddingTop: 7 }}>
                <H3>{s.caseNumber} · Uppgifterna visas inte</H3>
                <Small>Visas bara för namngiven coach och avtalsansvarig.</Small>
              </View>
            ) : (
              <View key={s.caseId} style={{ flexDirection: "column", gap: 4, borderTopWidth: 0.75, borderTopColor: PDF_COLOR.ljusgra, paddingTop: 7 }}>
                <H3>
                  {s.name} · {s.caseNumber}
                </H3>
                {s.paused ? (
                  <P>Uppehåll denna vecka. Ingen närvaro planerad.</P>
                ) : s.rows.length === 0 ? (
                  <P>Inga tillfällen planerade denna vecka.</P>
                ) : (
                  <Table
                    cols={[{ label: "Tillfälle", width: 34 }, { label: "Aktivitet", width: 22 }, { label: "Närvaro", width: 22 }, { label: "Orsak", width: 22 }]}
                    rows={s.rows.map((a) => ({
                      key: a.id,
                      cells: [
                        `${ucfirst(WEEKDAYS[weekday(a.startsAt)])} ${dayMonth(a.startsAt)} klockan ${fmtTime(a.startsAt)}`, ucfirst(a.kind),
                        a.status ? attLabel(a.status) : a.startsAt > m.now ? "Planerat" : <B key="e">Ej registrerad</B>,
                        a.status === "absent_valid" ? a.reason || "Giltigt skäl" : "–",
                      ],
                    }))}
                  />
                )}
                <Small>
                  Planerade tillfällen {s.stats.planned} · närvaro {s.stats.present + s.stats.late} · giltig frånvaro {s.stats.absentValid} · ogiltig frånvaro {s.stats.absentInvalid}
                </Small>
                {s.stats.absentInvalid > 0 && (
                  <P>
                    <B>Åtgärd vid ogiltig frånvaro:</B> {s.actions.length ? s.actions.join(" ") : "Coachen följer upp frånvaron med deltagaren i nästa veckoavstämning."}
                  </P>
                )}
                <P>
                  <B>Risk:</B> {s.risk}
                </P>
              </View>
            ),
          )
        )}
      </Sec>
    </>
  );
}

// ---------------------------------------------------------------- Orderbekräftelse
// Inget pris och inget ordervärde (beslut 2026-10-07, synpunkt #10) – bara omfattningen. Beställarreferensen fyller Miljonbemanning i.
function OrderPdf({ doc }: { doc: Doc<"order_confirmation"> }) {
  const m = doc.m;
  return (
    <PdfDocument metaTitle={metaTitle(doc)} title="Orderbekräftelse" label={isDraftDoc(doc.status) ? "Utkast" : null} watermark={!isDelivered(doc)} info={baseInfo(doc, m.caseNumber, [["Beställarreferens", m.buyerReference || BUYER_REFERENCE_LATER]])}>
      <Superseded doc={doc} />
      <P>
        Miljonbemanning bekräftar beställningen med ärendenummer <B>{m.caseNumber}</B>. Ärendenumret är också ordernummer och står på fakturorna. Använd det i stället för personnummer när ni kontaktar oss.
      </P>
      <Sec title="Insatsen">
        <Kv
          items={[
            ["Deltagare", doc.participant], ["Ärendenummer", m.caseNumber], ["Avtalsområde", m.area], ["Yrkesspår", m.track], ["Startdatum", m.start], ["Huvudcoach", m.coach],
            ["Första mötet", m.firstMeeting], ["Planerad omfattning", `${m.period}${m.plannedEnd ? ` (till och med ${m.plannedEnd})` : ""}`],
          ]}
        />
      </Sec>
      <Sec title="Fakturering">
        <Kv
          items={[
            ["Beställarreferens", m.buyerReference || BUYER_REFERENCE_LATER],
            ["Kommunens inköpsordernummer", m.purchaseOrderNumber || "Inget angivet"],
            ["Faktureringsobjekt", `Ärende ${m.caseNumber}`],
          ]}
        />
      </Sec>
      <FixedText>Frågor om beställningen? Skicka ett meddelande i portalen och ange ärendenumret. Skriv inte personnummer i e-post.</FixedText>
    </PdfDocument>
  );
}

// ---------------------------------------------------------------- Beställarrapport (lämnas till kommunen av avtalsansvarig)
/** En tabell ur beställarrapportens innehåll (customerSummaryContent) med kolumnbredderna i procent; kolumnerna efter den första är tal. */
const summaryTable = (t: SummaryTable, widths: readonly number[]) => (
  <Table cols={t.cols.map((label, i) => ({ label, width: widths[i] ?? 0, num: i > 0 }))} rows={t.rows} />
);

/**
 * Statistiktabellerna (Karims beslut 2026-11-25) – samma text som pappret (statisticsTables). Två tabeller i bredd; områdena och
 * Totalt i fetstil. Varje tabell hålls ihop på en sida.
 */
export function StatTablesPdf({ tables }: { tables: readonly StatTableView[] }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 14, rowGap: 10 }}>
      {tables.map((t) => (
        <View key={t.key} wrap={false} style={{ width: "48%" }}>
          <Table
            cols={[{ label: t.title, width: 72 }, { label: "Antal", width: 28, num: true }]}
            rows={t.rows.map((r) => ({ key: r.key, cells: [r.label, r.count], bold: r.kind === "region" || r.kind === "total" }))}
          />
        </View>
      ))}
    </View>
  );
}

/**
 * Karims beslut 2026-11-25: exakta antal, bara yrkesområdet, resultattabellen Period · Resultat · Avbrott utan avtalsmålet,
 * närvaron i procent och inga hjälptexter. Innehållet kommer från customerSummaryContent – samma som HTML-pappret.
 */
function CustomerSummaryPdf({ doc }: { doc: Doc<"customer_summary"> }) {
  const m = doc.m;
  const c = customerSummaryContent(m);
  // Avsnittens nummer: Statistik är avsnitt 2 (Karims beslut 2026-11-25) – en äldre ögonblicksbild har den gamla numreringen.
  const n = summarySections(m);
  return (
    // Ingen rad Mottagare: beställarrapporten lämnas till kommunen utanför Miljonmatch och har ingen mottagare här (beslut 2026-10-07).
    <PdfDocument metaTitle={metaTitle(doc)} title="Beställarrapport" label={isDraftDoc(doc.status) ? "Utkast" : null} watermark={!isDelivered(doc)} info={baseInfo(doc, null, [["Månad", monthText(m.month)]])}>
      <Superseded doc={doc} />
      <Sec n={n.participants} title="Deltagare">
        <Kv items={c.participants} />
        {summaryTable(c.areas, [46, 18, 18, 18])}
      </Sec>
      {m.statistics && (
        <Sec n={n.statistics} title="Statistik">
          <StatTablesPdf tables={statisticsTables(m.statistics)} />
        </Sec>
      )}
      <Sec n={n.results} title="Resultat">
        {/* Tre rader: rubrikraden och raderna hålls ihop på samma sida (annars kan rubrikraden upprepas ensam överst på nästa sida). */}
        <View wrap={false}>{summaryTable(c.results, [34, 40, 26])}</View>
      </Sec>
      <Sec n={n.progression} title="Progression">
        <Kv items={c.progression} />
        {summaryTable(c.progressionAreas, [52, 24, 24])}
      </Sec>
      <Sec n={n.attendance} title="Närvaro">
        <Kv items={c.attendance} />
      </Sec>
      <Sec n={n.deviations} title="Avvikelser">
        <Kv items={c.deviations} />
      </Sec>
      <Sec n={n.pulse} title="Nöjdhet">
        <Kv items={c.pulse} />
      </Sec>
      {m.sla && (
        <Sec n={n.sla} title="Svarstider">
          <Kv items={m.sla} />
        </Sec>
      )}
      <Sec n={n.summary} title="Sammanfattning">
        {m.summary ? (
          <>
            <P>{m.summary}</P>
            <Small muted>
              Godkänd av {doc.approver}
              {doc.approvedAt ? `, ${dFull(doc.approvedAt)}` : ""}.
            </Small>
          </>
        ) : m.autoSummary ? (
          // Utkastet utan sparad sammanfattning: förslaget ur rapportens siffror, märkt som automatiskt (som pappret).
          <>
            <Label>{AUTO_SUMMARY_MARK}</Label>
            <P>{m.autoSummary}</P>
          </>
        ) : (
          <P>–</P>
        )}
      </Sec>
    </PdfDocument>
  );
}

// ---------------------------------------------------------------- Dokumentet
/** PDF:ens titel i metadata: rapportens rubrik och ärendenumret (inga namn). */
export function metaTitle(doc: ReportDocView): string {
  const head = {
    kind: doc.kind,
    month: doc.kind === "monthly" || doc.kind === "customer_summary" ? doc.m.month : null,
    week: doc.kind === "weekly_attendance" ? doc.m.week : null,
    periodStart: null,
  };
  const caseNumber = doc.kind === "monthly" || doc.kind === "final" || doc.kind === "order_confirmation" ? doc.m.caseNumber : null;
  return `${reportTitle(head)}${caseNumber ? ` – ${caseNumber}` : ""}`;
}

/** Rapportdokumentet som PDF för läsaren (samma vy-modell som HTML-pappret). */
export function ReportPdf({ doc }: { doc: ReportDocView }) {
  switch (doc.kind) {
    case "monthly":
      return <MonthlyPdf doc={doc} />;
    case "final":
      return <FinalPdf doc={doc} />;
    case "weekly_attendance":
      return <WeeklyPdf doc={doc} />;
    case "order_confirmation":
      return <OrderPdf doc={doc} />;
    case "customer_summary":
      return <CustomerSummaryPdf doc={doc} />;
  }
}
