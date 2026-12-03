"use client";
// Rapportdokumentet som PDF-förhandsvisning i MB:s profil (prototypens ReportDocument i views/rapporter.js).
// Samma komponent i Miljonbemannings rapportsida och i kommunportalen.
//
// API (stabilt – kommunportalen använder det):
//   <ReportDocument doc={doc} />            doc = ReportDocView från frågan reportDocument ("rapporter.dokument")
//   <ReportDocumentById reportId={id} />     hämtar själv (Loading/ErrorNotice) och visar dokumentet eller varför det inte visas
// Komponenten har ingen dataåtkomst utöver ReportDocumentById och loggar inte – visningen loggas av sidan (se api.ts).
// Levererade rapporter visas frysta: det är hanteraren som väljer ögonblicksbilden.
import { Fragment, type ReactNode } from "react";
import { attLabel } from "@/core/labels";
import { pct } from "@/core/format";
import { fmtTime, monthName as monthText, weekday, WEEKDAYS } from "@/core/time";
import { useQuery } from "@/shell/backend";
import { Empty, ErrorNotice, Kv, Loading, Paper, PaperFixedText, Status, XBox } from "@/ui";
import { reportDocument, type ReportDocView } from "../api";
import type { ActivityModel, AttStats, DeviationModel, EventRow, MonthlyProgression } from "../model";
import {
  ATTENDANCE_RATE_RULE, BUYER_REFERENCE_LATER, customerSummaryContent, dayMonth, DENIED, dFull, dtFull, isDraftDoc, monthRangeText, NO_PNR, NO_PROGRESSION_TEXT, PRINCIPLE, plain,
  progressionRowsShown, statisticsTables, summarySections, ucfirst, weekRange, weekText, type SummaryTable,
} from "../report-helpers";
// Beställarrapportens märke på förslaget i utkastet (egen rad – importen ovan delas med månads- och slutrapporten).
import { AUTO_SUMMARY_MARK } from "../report-helpers";
import { StatTables } from "./stat-tables";

// ---------------------------------------------------------------- Byggstenar
function Sec({ n, title, children }: { n?: string; title: ReactNode; children?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2>
        {n ? `${n}. ` : ""}
        {title}
      </h2>
      {children}
    </section>
  );
}
const Wait = ({ children }: { children: ReactNode }) => <p className="text-text-muted italic">{children}</p>;
function TWrap({ min = 520, children }: { min?: number; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table style={{ minWidth: min }}>{children}</table>
    </div>
  );
}
/**
 * Progressionens tabeller (månadsrapport och slutrapport): långa ord och texter bryts i stället för att tabellen blir bredare
 * än pappret och sista kolumnen klipps (granskningen 2026-10-13). På smal skärm staplas raderna med kolumnens namn över varje
 * cell (td data-label) – som coachens vy. Ingen minsta bredd: tabellen följer pappret.
 */
const FLUID_TABLE = [
  "[&_td]:[overflow-wrap:anywhere] [&_th]:[overflow-wrap:anywhere]",
  "max-[620px]:block max-[620px]:[&_thead]:hidden max-[620px]:[&_tbody]:block max-[620px]:[&_tr]:block max-[620px]:[&_tr]:border-t max-[620px]:[&_tr]:border-ljusgra max-[620px]:[&_tr]:py-1.5",
  "max-[620px]:[&_td]:block max-[620px]:[&_td]:!border-0 max-[620px]:[&_td]:!px-0 max-[620px]:[&_td]:!py-1",
  "max-[620px]:[&_td]:before:block max-[620px]:[&_td]:before:text-label max-[620px]:[&_td]:before:font-extrabold max-[620px]:[&_td]:before:tracking-[0.08em] max-[620px]:[&_td]:before:text-text-muted max-[620px]:[&_td]:before:uppercase max-[620px]:[&_td]:before:content-[attr(data-label)]",
  // Portalen: kolumnens namn över cellen står i 18 px, som tabellrubrikerna (th) på bred skärm.
  "portal:max-[620px]:[&_td]:before:text-portal",
].join(" ");
function FluidTable({ children }: { children: ReactNode }) {
  return <table className={FLUID_TABLE}>{children}</table>;
}
/** Brytpunkt efter snedstreck: "Yrkesfärdigheter/praktisk förmåga" bryts efter "/" i stället för mitt i ett ord. */
function Slashes({ text }: { text: string }) {
  return (
    <>
      {text.split("/").map((p, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <>
              /<wbr />
            </>
          )}
          {p}
        </Fragment>
      ))}
    </>
  );
}
const Small = ({ children, muted, className }: { children: ReactNode; muted?: boolean; className?: string }) => (
  <p className={`text-small ${muted ? "text-text-muted" : ""} ${className ?? ""}`}>{children}</p>
);
const Watermark = ({ children }: { children: ReactNode }) => (
  <div className="self-start border-2 border-dashed border-antracit px-2.5 py-[3px] text-label font-extrabold tracking-[0.1em] uppercase">{children}</div>
);
const Superseded = ({ doc }: { doc: ReportDocView }) => (doc.superseded ? <Watermark>Ersatt av en rättad version</Watermark> : null);
const NUM = "tabular-nums";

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

function ActivityChecklist({ a }: { a: ActivityModel }) {
  const done = new Set(a.done);
  return (
    <ul className="m-0 grid list-none gap-x-[18px] gap-y-1.5 p-0" style={{ gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,230px),1fr))" }}>
      {a.types.map((t) => (
        <li key={t} className="flex items-start gap-0.5">
          <XBox checked={done.has(t)} />
          <span>
            <span className="sr-only">{done.has(t) ? "Genomförd: " : "Inte genomförd: "}</span>
            {plain(t)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function EventsTable({ evs }: { evs: EventRow[] }) {
  if (evs.length === 0) return <p>Inga händelser registrerade under perioden.</p>;
  return (
    <TWrap min={520}>
      <thead>
        <tr>
          <th>Datum</th>
          <th>Händelse</th>
          <th>Arbetsgivare eller anordnare</th>
          <th>Underlag</th>
        </tr>
      </thead>
      <tbody>
        {evs.map((e) => (
          <tr key={e.id}>
            <td className="whitespace-nowrap">{e.date}</td>
            <td>{e.label}</td>
            <td>{e.actor}</td>
            <td>{e.basis}</td>
          </tr>
        ))}
      </tbody>
    </TWrap>
  );
}

function DeviationsBlock({ dv }: { dv: DeviationModel }) {
  return (
    <div className="flex flex-col gap-2">
      {dv.items.length === 0 ? (
        <p>Inga avvikelser under perioden.</p>
      ) : (
        dv.items.map((x) => (
          <div key={x.id} className="flex flex-col gap-2 border-l-[3px] border-antracit py-0.5 pl-2.5">
            <div>
              <b>{x.description}</b>{" "}
              <span className="text-small text-text-muted">
                ({x.date} · {x.status})
              </span>
            </div>
            {x.assessment && (
              <div>
                <b>Risk och bedömning:</b> {x.assessment}
              </div>
            )}
            <div>
              <b>Åtgärd:</b> {x.action}
            </div>
            <div className="text-small">{x.follow}</div>
          </div>
        ))
      )}
      {dv.repeated.hit && (
        <p>
          <b>Risk:</b> Upprepad ogiltig frånvaro ({dv.repeated.count} tillfällen, regel: minst {dv.repeated.absentInvalid} inom {dv.repeated.withinDays} dagar).
        </p>
      )}
      <p>
        <b>Behöver beslut eller stöd från kommunen?</b> {dv.decision}
      </p>
    </div>
  );
}

/** Avsnitt 4: bara områdena i shown (Karims beslut 2026-12-02, "Bara nivå 3"), annars en rad (progressionRowsShown). */
function ProgressionTable({ p }: { p: MonthlyProgression }) {
  const rows = progressionRowsShown(p);
  if (rows.length === 0) return <p>{NO_PROGRESSION_TEXT}</p>;
  return (
    <div className="flex flex-col gap-2">
      <Small muted>Skala: {p.scale}.</Small>
      <FluidTable>
        <thead>
          <tr>
            <th style={{ width: "26%" }}>Område</th>
            <th style={{ width: "16%" }}>Nivå</th>
            <th>Observation</th>
            <th style={{ width: "24%" }}>Nästa steg</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.key}>
              <td data-label="Område">
                <Slashes text={a.label} />
              </td>
              <td data-label="Nivå">
                <Slashes text={a.level} />
              </td>
              <td data-label="Observation">
                <Slashes text={a.observation} />
              </td>
              <td data-label="Nästa steg">
                <Slashes text={a.nextStep} />
              </td>
            </tr>
          ))}
        </tbody>
      </FluidTable>
    </div>
  );
}

const assessmentKv = (a: { overallStatus: Parameters<typeof Status>[0]["value"]; summary: string; coach: string; date: string }): [ReactNode, ReactNode][] => [
  ["Samlad status", <Status key="s" value={a.overallStatus} />],
  ["Sammanfattning", a.summary],
  ["Ansvarig coach", a.coach],
  ["Datum", a.date],
];

// ---------------------------------------------------------------- Månadsrapport individ (mall 02, avsnitt 1–8)
function MonthlyDoc({ doc }: { doc: Extract<ReportDocView, { kind: "monthly" }> }) {
  const m = doc.m;
  const draft = !m.approved || isDraftDoc(doc.status);
  const month = m.month ? monthText(m.month) : "";
  return (
    <Paper title="Månadsrapport individ" draft={draft ? "Utkast" : null} info={baseInfo(doc, m.caseNumber, [["Period", month]])}>
      <Superseded doc={doc} />
      {!m.approved && (
        <Small>
          <b>Utkast.</b> Månadsbedömningen för {month} är inte godkänd. Avsnitt 4, 7 och 8 visas först när coachen har godkänt den.
        </Small>
      )}
      <Sec n="1" title="Grunduppgifter">
        <Kv items={[["Deltagare", doc.participant], ...m.basics]} />
        <Small muted>{NO_PNR}</Small>
      </Sec>
      {/* Bara perioden och närvarograden (beslut 2026-10-07, synpunkt #12). Veckorna, orsakerna och upprepad frånvaro finns internt
          på deltagarkortets flik Närvaro. Modellen och frysta rapporter är oförändrade – bara visningen. */}
      <Sec n="2" title="Närvaro">
        <Kv items={[["Period", monthRangeText(m.month)], ["Närvarograd", pct(m.total.rate, 0)]]} />
        <Small muted>{ATTENDANCE_RATE_RULE}</Small>
      </Sec>
      <Sec n="3" title="Genomförda aktiviteter">
        <Small muted>Kryss betyder minst en registrerad aktivitet av typen i en godkänd avstämning.</Small>
        <ActivityChecklist a={m.activities} />
        {/* Bara kryssen (Karims beslut 2026-12-02). En rapport som frystes före beslutet visar dokumentationen som den levererades. */}
        {!m.docTextHidden && (
          <p>
            <b>Dokumentation:</b> {m.docText}
          </p>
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
        {!m.approved ? <Wait>Visas när coachen har godkänt månadsbedömningen.</Wait> : m.plan ? <Kv items={m.plan} /> : <p>Framgår inte.</p>}
      </Sec>
      <Sec n="8" title="Coachens sammanfattande bedömning">
        {m.assessment ? <Kv items={assessmentKv(m.assessment)} /> : <Wait>Visas när coachen har godkänt månadsbedömningen.</Wait>}
        <PaperFixedText>{PRINCIPLE}</PaperFixedText>
      </Sec>
    </Paper>
  );
}

// ---------------------------------------------------------------- Slutrapport (hela perioden)
function FinalDoc({ doc }: { doc: Extract<ReportDocView, { kind: "final" }> }) {
  const m = doc.m;
  return (
    <Paper title="Slutrapport" draft={isDraftDoc(doc.status) ? "Utkast" : null} info={baseInfo(doc, m.caseNumber, [["Period", m.period]])}>
      <Superseded doc={doc} />
      <Sec n="1" title="Grunduppgifter">
        <Kv items={[["Deltagare", doc.participant], ...m.basics]} />
        <Small muted>{NO_PNR}</Small>
      </Sec>
      {/* Bara perioden och närvarograden, som månadsrapporten (beslut 6, 2026-10-08). Månadsraderna, orsakerna och antalen finns
          internt på deltagarkortets flik Närvaro. Risken "Upprepad ogiltig frånvaro" står kvar i avsnitt 6. Modellen och frysta
          rapporter är oförändrade – bara visningen. */}
      <Sec n="2" title="Närvaro">
        <Kv items={[["Period", m.period], ["Närvarograd", pct(m.total.rate, 0)]]} />
        <Small muted>{ATTENDANCE_RATE_RULE}</Small>
      </Sec>
      <Sec n="3" title="Genomförda aktiviteter">
        <ActivityChecklist a={m.activities} />
        {/* Bara kryssen (Karims beslut 2026-12-02). En rapport som frystes före beslutet visar dokumentationen som den levererades. */}
        {!m.docTextHidden && (
          <p>
            <b>Dokumentation:</b> {m.docText}
          </p>
        )}
      </Sec>
      <Sec n="4" title="Progression">
        {!m.progression ? (
          <p>Ingen godkänd månadsbedömning finns för perioden.</p>
        ) : (
          <div className="flex flex-col gap-2">
            <Small muted>
              Jämförelse mellan första ({m.progression.firstMonth}) och senaste ({m.progression.lastMonth}) godkända månadsbedömning. Skala 0–3.
            </Small>
            <FluidTable>
              <thead>
                <tr>
                  <th style={{ width: "30%" }}>Område</th>
                  <th>Första</th>
                  <th>Senaste</th>
                  <th>Senaste observation</th>
                </tr>
              </thead>
              <tbody>
                {m.progression.rows.map((a) => (
                  <tr key={a.key}>
                    <td data-label="Område">
                      <Slashes text={a.label} />
                    </td>
                    <td data-label="Första" className={NUM}>
                      {a.first}
                    </td>
                    <td data-label="Senaste" className={NUM}>
                      {a.last}
                    </td>
                    <td data-label="Senaste observation">
                      <Slashes text={a.observation} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </FluidTable>
          </div>
        )}
      </Sec>
      <Sec n="5" title="Resultat och utfall">
        <p>
          <b>Resultat:</b> {m.resultText}
        </p>
        <EventsTable evs={m.events} />
      </Sec>
      <Sec n="6" title="Avvikelse, risk och åtgärd">
        <DeviationsBlock dv={m.deviations} />
      </Sec>
      <Sec n="7" title="Kvarstående hinder och rekommenderad fortsättning">
        <p>
          <b>Kvarstående hinder:</b> {m.obstacles}
        </p>
        {m.recommendation ? (
          <p>
            <b>Rekommenderad fortsättning:</b> {m.recommendation}
          </p>
        ) : (
          <Wait>Coachen skriver rekommenderad fortsättning innan rapporten godkänns.</Wait>
        )}
      </Sec>
      <Sec n="8" title="Coachens sammanfattande bedömning">
        {m.assessment ? <Kv items={assessmentKv(m.assessment)} /> : <Wait>Ingen godkänd bedömning finns ännu.</Wait>}
        <PaperFixedText>{PRINCIPLE}</PaperFixedText>
      </Sec>
    </Paper>
  );
}

// ---------------------------------------------------------------- Veckorapport närvaro (en per handläggare och vecka)
type WeeklyDocView = Extract<ReportDocView, { kind: "weekly_attendance" }>;

/**
 * Samma rapport för Miljonbemanning och kommunen: kommunens roller (doc.customer) får per deltagare bara närvarograden
 * (Karims beslut 2026-12-02) – tabellen har Deltagare och Närvarograd i stället för kolumnerna med antal och risk, och
 * räkningens förklaring och avsnittet med tillfällena är borta. Miljonbemannings rapport är oförändrad.
 */
function WeeklyDoc({ doc }: { doc: WeeklyDocView }) {
  const m = doc.m;
  const secs = doc.sections;
  return (
    <Paper
      title="Veckorapport närvaro"
      draft={doc.status === "waiting" ? "Väntar på närvaro" : isDraftDoc(doc.status) ? "Utkast" : null}
      info={[
        ["Beställare", doc.contract.customerName], ["Avtal", doc.contract.contractNumber], ["Mottagare", doc.recipient],
        ["Vecka", `${ucfirst(weekText(m.week))} (${weekRange(m.week)})`], ["Version", String(doc.version)], ["Publicerad", doc.deliveredAt ? dtFull(doc.deliveredAt) : "Inte publicerad"],
      ]}
    >
      <Superseded doc={doc} />
      {secs.length < doc.total && (
        <Small>
          <b>
            Du ser {secs.length} av {doc.total} deltagare
          </b>{" "}
          – bara de ärenden du är tilldelad.
        </Small>
      )}
      {doc.customer ? <WeeklyRates doc={doc} /> : <WeeklyFull doc={doc} />}
      <PaperFixedText>
        Veckorapporten skapas automatiskt från coachernas närvaroregistrering. Den publiceras när alla deltagare är registrerade, senast {doc.pubDay} klockan{" "}
        {doc.pubTime.replace(":", ".")} för föregående vecka.
      </PaperFixedText>
    </Paper>
  );
}

/** Kommunens veckorapport: deltagarna och närvarograden (null = inget registrerat tillfälle i veckan, "–"). */
function WeeklyRates({ doc }: { doc: Extract<WeeklyDocView, { customer: true }> }) {
  const secs = doc.sections;
  return (
    <Sec title="Sammanfattning">
      <Kv items={[["Deltagare", String(secs.length)]]} />
      {secs.length > 0 && (
        <TWrap min={320}>
          <thead>
            <tr>
              <th>Deltagare</th>
              <th>Närvarograd</th>
            </tr>
          </thead>
          <tbody>
            {secs.map((s) => (
              <tr key={s.caseId}>
                <td>
                  {s.restricted ? "Uppgifterna visas inte" : s.name}
                  <div className="text-small text-text-muted">{s.caseNumber}</div>
                </td>
                <td className={NUM}>{s.restricted ? "–" : pct(s.rate, 0)}</td>
              </tr>
            ))}
          </tbody>
        </TWrap>
      )}
    </Sec>
  );
}

/** Miljonbemannings veckorapport: hela rapporten med tillfällena per deltagare. */
function WeeklyFull({ doc }: { doc: Extract<WeeklyDocView, { customer: false }> }) {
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
          <TWrap min={480}>
            <thead>
              <tr>
                <th>Deltagare</th>
                <th>Närvaro</th>
                <th>Giltig frånvaro</th>
                <th>Ogiltig frånvaro</th>
                <th>Risk</th>
              </tr>
            </thead>
            <tbody>
              {open.map((s) => (
                <tr key={s.caseId}>
                  <td>
                    {s.name}
                    <div className="text-small text-text-muted">{s.caseNumber}</div>
                  </td>
                  <td className={NUM}>
                    {s.paused ? "Uppehåll" : `${s.stats.present + s.stats.late} av ${s.stats.planned}`}
                    {s.stats.unregistered > 0 && (
                      <div className="text-small">
                        <b>{s.stats.unregistered} ej registrerade</b>
                      </div>
                    )}
                  </td>
                  <td className={NUM}>{s.stats.absentValid}</td>
                  <td className={NUM}>{s.stats.absentInvalid > 0 ? <b>{s.stats.absentInvalid}</b> : "0"}</td>
                  <td>{s.risk}</td>
                </tr>
              ))}
            </tbody>
          </TWrap>
        )}
      </Sec>
      <Sec title="Deltagare – tillfällen och åtgärder">
        {secs.length === 0 ? (
          <p>Inga deltagare att visa för din roll.</p>
        ) : (
          secs.map((s) =>
            s.restricted ? (
              <div key={s.caseId} className="flex flex-col gap-2 border-t border-ljusgra pt-3">
                <h3 className="text-body font-extrabold">{s.caseNumber} · Uppgifterna visas inte</h3>
                <Small>Visas bara för namngiven coach och avtalsansvarig.</Small>
              </div>
            ) : (
              <div key={s.caseId} className="flex flex-col gap-2 border-t border-ljusgra pt-3">
                <h3 className="text-body font-extrabold">
                  {s.name} · {s.caseNumber}
                </h3>
                {s.paused ? (
                  <p>Uppehåll denna vecka. Ingen närvaro planerad.</p>
                ) : s.rows.length === 0 ? (
                  <p>Inga tillfällen planerade denna vecka.</p>
                ) : (
                  <TWrap min={440}>
                    <thead>
                      <tr>
                        <th>Tillfälle</th>
                        <th>Aktivitet</th>
                        <th>Närvaro</th>
                        <th>Orsak</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.rows.map((a) => (
                        <tr key={a.id}>
                          <td>
                            {ucfirst(WEEKDAYS[weekday(a.startsAt)])} {dayMonth(a.startsAt)} klockan {fmtTime(a.startsAt)}
                          </td>
                          <td>{ucfirst(a.kind)}</td>
                          <td>{a.status ? attLabel(a.status) : a.startsAt > m.now ? "Planerat" : <b>Ej registrerad</b>}</td>
                          <td>{a.status === "absent_valid" ? a.reason || "Giltigt skäl" : "–"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </TWrap>
                )}
                <div className="text-small">
                  Planerade tillfällen {s.stats.planned} · närvaro {s.stats.present + s.stats.late} · giltig frånvaro {s.stats.absentValid} · ogiltig frånvaro {s.stats.absentInvalid}
                </div>
                {s.stats.absentInvalid > 0 && (
                  <p>
                    <b>Åtgärd vid ogiltig frånvaro:</b> {s.actions.length ? s.actions.join(" ") : "Coachen följer upp frånvaron med deltagaren i nästa veckoavstämning."}
                  </p>
                )}
                <p>
                  <b>Risk:</b> {s.risk}
                </p>
              </div>
            ),
          )
        )}
      </Sec>
    </>
  );
}

// ---------------------------------------------------------------- Orderbekräftelse
// Inget pris och inget ordervärde (beslut 2026-10-07, synpunkt #10) – bara omfattningen. Beställarreferensen fyller Miljonbemanning i.
function OrderDoc({ doc }: { doc: Extract<ReportDocView, { kind: "order_confirmation" }> }) {
  const m = doc.m;
  return (
    <Paper title="Orderbekräftelse" draft={isDraftDoc(doc.status) ? "Utkast" : null} info={baseInfo(doc, m.caseNumber, [["Beställarreferens", m.buyerReference || BUYER_REFERENCE_LATER]])}>
      <Superseded doc={doc} />
      <p>
        Miljonbemanning bekräftar beställningen med ärendenummer <b>{m.caseNumber}</b>. Ärendenumret är också ordernummer och står på fakturorna. Använd det i stället för personnummer när ni
        kontaktar oss.
      </p>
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
      <PaperFixedText>Frågor om beställningen? Skicka ett meddelande i portalen och ange ärendenumret. Skriv inte personnummer i e-post.</PaperFixedText>
    </Paper>
  );
}

// ---------------------------------------------------------------- Beställarrapport (lämnas till kommunen av avtalsansvarig)
/** En tabell ur beställarrapportens innehåll (customerSummaryContent): första kolumnen text, resten tal. */
function SummaryTableView({ t, min }: { t: SummaryTable; min: number }) {
  return (
    <TWrap min={min}>
      <thead>
        <tr>
          {t.cols.map((c) => (
            <th key={c}>{c}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {t.rows.map((r) => (
          <tr key={r.key}>
            {r.cells.map((v, i) => (
              <td key={i} className={i > 0 ? NUM : undefined}>
                {v}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </TWrap>
  );
}

/**
 * Karims beslut 2026-11-25: exakta antal, bara yrkesområdet, resultattabellen Period · Resultat · Avbrott utan avtalsmålet,
 * närvaron i procent och inga hjälptexter. Innehållet kommer från customerSummaryContent – samma som PDF:en.
 */
function CustomerSummaryDoc({ doc }: { doc: Extract<ReportDocView, { kind: "customer_summary" }> }) {
  const m = doc.m;
  const c = customerSummaryContent(m);
  // Avsnittens nummer: Statistik är avsnitt 2 (Karims beslut 2026-11-25) – en äldre ögonblicksbild har den gamla numreringen.
  const n = summarySections(m);
  return (
    // Ingen rad Mottagare: beställarrapporten lämnas till kommunen utanför Miljonmatch och har ingen mottagare här (beslut 2026-10-07).
    <Paper title="Beställarrapport" draft={isDraftDoc(doc.status) ? "Utkast" : null} info={baseInfo(doc, null, [["Månad", monthText(m.month)]])}>
      <Superseded doc={doc} />
      <Sec n={n.participants} title="Deltagare">
        <Kv items={c.participants} />
        <SummaryTableView t={c.areas} min={360} />
      </Sec>
      {m.statistics && (
        <Sec n={n.statistics} title="Statistik">
          <StatTables tables={statisticsTables(m.statistics)} />
        </Sec>
      )}
      <Sec n={n.results} title="Resultat">
        <SummaryTableView t={c.results} min={420} />
      </Sec>
      <Sec n={n.progression} title="Progression">
        <Kv items={c.progression} />
        <SummaryTableView t={c.progressionAreas} min={420} />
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
            <p>{m.summary}</p>
            <Small muted>
              Godkänd av {doc.approver}
              {doc.approvedAt ? `, ${dFull(doc.approvedAt)}` : ""}.
            </Small>
          </>
        ) : m.autoSummary ? (
          // Utkastet utan sparad sammanfattning: förslaget ur rapportens siffror, märkt som automatiskt (bara Miljonbemanning ser utkast).
          <>
            <Watermark>{AUTO_SUMMARY_MARK}</Watermark>
            <p>{m.autoSummary}</p>
          </>
        ) : (
          <p>–</p>
        )}
      </Sec>
    </Paper>
  );
}

// ---------------------------------------------------------------- Dokumentet
/** Rapportdokumentet för läsaren (vy-modellen från reportDocument). */
export function ReportDocument({ doc }: { doc: ReportDocView }) {
  // I kommunportalen är brödtexten 18 px även i papperet (stycken, tabellceller, listor) och liten text 16 px – som
  // prototypens portalregler. Papperets rubriker behåller sina storlekar.
  const body = (() => {
    switch (doc.kind) {
      case "monthly":
        return <MonthlyDoc doc={doc} />;
      case "final":
        return <FinalDoc doc={doc} />;
      case "weekly_attendance":
        return <WeeklyDoc doc={doc} />;
      case "order_confirmation":
        return <OrderDoc doc={doc} />;
      case "customer_summary":
        return <CustomerSummaryDoc doc={doc} />;
    }
  })();
  return (
    // Portalen: ingen text under 18 px, också tabellrubrikerna (papperets tabeller har 14 px för MB:s skärmar och PDF:en).
    <div className="rap-doc [&_h3]:text-body [&_h3]:font-extrabold portal:[&_h2:not([data-paper-title])]:text-portal portal:[&_li]:text-portal portal:[&_p]:text-portal portal:[&_td]:text-portal portal:[&_th]:text-portal portal:[&_.text-small]:text-body">
      {body}
    </div>
  );
}

/** Hämtar och visar rapportdokumentet (eller varför det inte visas). Loggar inte visningen. */
export function ReportDocumentById({ reportId }: { reportId: string }) {
  const q = useQuery(reportDocument, { reportId });
  if (q.error) return <ErrorNotice error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <Loading />;
  const res = q.data;
  if (!res.ok) {
    const [t, b] = DENIED[res.reason] ?? DENIED.not_found;
    return (
      <Empty icon="file" title={t}>
        {b}
      </Empty>
    );
  }
  return <ReportDocument doc={res.doc} />;
}
