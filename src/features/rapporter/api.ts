// Kontrakt för området rapporter (frågor och kommandon). Importeras av skärmar – aldrig hanterarna.
import { z } from "zod";
import { command, query, type Result } from "@/api/contract";
import { NAV, LOG, CASES, COACH, PORTAL, REPORTS, MGMT, INBOX } from "@/api/invalidation";
import { SAVED_REPORT_VISIBILITIES, type ReportKind, type ReportStatus, type SavedReportVisibility } from "@/data/schema";
import type { SlaView } from "@/ui/badge";
import { IdSchema, MonthKeySchema } from "../_shared/schemas";
import type { Dataset, Dimension, MeasureKey } from "./builder/definition";
import type { BuilderAudience, BuilderView } from "./builder/run";
import { TEMPLATE_KEYS } from "./builder/templates";
import type { CustomerFinalModel, CustomerMonthlyModel, CustomerWeeklyModel, CustomerWeeklySection, FinalModel, MonthlyModel, OrderModel, SummaryModel, WeeklyModel, WeeklySection } from "./model";
import type { DeniedReason } from "./report-helpers";

// ---- Delade kommandon (portade från prototypens 03-domain.js)
// Samma beteende och felkoder som prototypens MM.defineAction. Nyckeln är "rapporter.<prototypens namn>".
// Rollregler som i prototypens statuskort (rapporter.js, StatusCard): månads- och slutrapport godkänns av huvudcoachen,
// orderbekräftelse och veckorapport av samordnare/avtalsansvarig, beställarrapporten av avtalsansvarig.
// Leverans och rättelse: huvudcoachen (egna ärenden), samordnare och avtalsansvarig; beställarrapporten bara de två senare.

/**
 * Godkänn en rapport (prototypens report.approve). Bara utkast eller granskad rapport som inte är ersatt. Beställarrapporten
 * godkänns bara med en sparad sammanfattning (summary) – förslaget i utkastet räcker inte.
 */
export const reportApprove = command("rapporter.reportApprove", z.object({
  reportId: IdSchema,
}), { invalidates: [REPORTS, CASES, PORTAL, INBOX, COACH, MGMT, NAV, ...LOG] }).returns<Result<object, "not_found" | "forbidden" | "wrong_status" | "summary">>();

/**
 * Leverera i portalen (prototypens report.deliver): mottagaren får ett mejl utan personuppgifter ("… finns i portalen –
 * logga in för att läsa"). Föregående version markeras som ersatt. Veckorapporten kan levereras när all närvaro är
 * registrerad (incomplete annars), slutrapporten när coachen skrivit rekommenderad fortsättning (final_text). Beställarrapporten
 * registreras som lämnad bara när avtalsansvarig har godkänt den (not_approved annars).
 */
export const reportDeliver = command("rapporter.reportDeliver", z.object({
  reportId: IdSchema,
}), { invalidates: [REPORTS, CASES, PORTAL, INBOX, COACH, MGMT, "admin.integrations", NAV, ...LOG] }).returns<Result<object, "not_found" | "forbidden" | "not_approved" | "incomplete" | "final_text" | "wrong_status">>();

/** Rätta en rapport (prototypens report.correct): ny version som utkast. Den gamla sparas och syns tills rättelsen levererats. */
export const reportCorrect = command("rapporter.reportCorrect", z.object({
  reportId: IdSchema,
}), { invalidates: [REPORTS, CASES, PORTAL, INBOX, COACH, MGMT, NAV, ...LOG] }).returns<Result<{ reportId: string; version: number }, "not_found" | "forbidden" | "wrong_status">>();

/**
 * Kvittens när kommunen öppnar en rapport (prototypens report.open, tyst). Bara mottagaren kvitterar – andra
 * kommunanvändare som läser rapporten loggas men kvitterar inte. Visningen loggas alltid.
 */
export const reportOpen = command("rapporter.reportOpen", z.object({
  reportId: IdSchema,
}), { invalidates: [PORTAL, "rapporter.dokument", "rapporter.lista", "arenden.kortRapporter", "arenden.kortHistorik", NAV] }).returns<Result<{ acknowledged: boolean }, "not_found">>();

// ================================================================ Rapporter: frågor och egna kommandon
// Frågorna returnerar vy-modeller: bara det skärmen visar och rollen får se. Rapportens innehåll (modellen) byggs av
// hanteraren (model.ts) – bara av godkända uppgifter (CLAUDE.md punkt 6). Levererade rapporter visas frysta.
//
// Kommunportalen (området kommun) använder:
//   reportDocument ("rapporter.dokument", briefens rapport.dokument) – rapportdokumentet med behörighetskontroll: kommunen
//     får bara levererade rapporter till sig och bara det frysta innehållet. Ett utkast till rättelse visas som den senast
//     levererade versionen. Frågan loggar inte själv – visningen loggas en gång per sidvisning med reportOpen (kommunen,
//     kvitterar också när mottagaren öppnar) eller session.auditView (MB). PortalReport gör det åt er.
//   ReportDocument ({ doc }) i components/report-document.tsx – "papperet" med MB:s profil.
//   PortalReport ({ reportId, from? }) i components/portal-report.tsx – hela rapportsidan i portalen (prototypens
//     PortalReport): tillbakaknapp, kvittens, rättelse, dokumentet, frågor och perspektivbyte.
//   report-helpers.ts – reportTitle, periodText, statusLabel, effStatus, statusLook, isDelivered, DENIED …
export type { ReportKind, ReportStatus } from "@/data/schema";
export type {
  AttStats, AttRow, CustomerFinalModel, CustomerMonthlyModel, CustomerWeeklyModel, CustomerWeeklySection, FinalModel, MonthlyModel, OrderModel, SummaryModel, WeeklyModel, WeeklySection, WeeklyRow,
  ReportModel,
} from "./model";

// ---------------------------------------------------------------- Rapportlistan
export type ReportListRow = {
  id: string;
  kind: ReportKind;
  title: string;
  /** "BOT-26-0143 · Nadia Warsame", "Till Maria Ekdahl · 25 jan–31 jan" … (namnet enligt behörigheten). */
  sub: string;
  status: ReportStatus;
  /** Status där levererad och öppnad = "opened". */
  eff: ReportStatus;
  statusLabel: string;
  next: { key: string; label: string };
  overdue: boolean;
  /** Förfaller denna vecka. */
  week: boolean;
  delivered: boolean;
  dueAt: string | null;
  deliveredAt: string | null;
  /** SLA-klockan: mot leveransen för levererade, annars mot klockan. */
  sla: SlaView | null;
  /** "Förfaller 5 feb kl. 23.59" / "Levererad 1 feb kl. 09.12" (null när klockan redan säger det). */
  dueText: string | null;
  /** Förklaringen när förfallotiden inte är fastställd (null = fastställd). */
  provisional: string | null;
  version: number;
  periodStart: string | null;
  periodEnd: string | null;
  /** Söktext (rubrik och underrad, gemener). */
  search: string;
};
export type ReportList = {
  rows: ReportListRow[];
  /** Coachens lista ("Alla ärenden i avtalet" – alla coacher ser alla deltagare, Karims beslut 2026-11-11). */
  coach: boolean;
  customerName: string;
  contractNumber: string;
  /** Perioder i filtret: innevarande månad bakåt till avtalets start. */
  months: string[];
  /** Söndag kl. 23.59 denna vecka. */
  weekEnd: string;
  emailAttachmentAllowed: boolean;
};
/** Rapportlistan (prototypens rapporter.lista): alla rapporter till kommunen, coachen bara sina ärenden och veckorapporter där hon har deltagare. */
export const reportList = query("rapporter.lista", z.object({})).returns<ReportList>();

// ---------------------------------------------------------------- Rapportdokumentet
export type DocBase = {
  id: string;
  status: ReportStatus;
  version: number;
  approvedAt: string | null;
  deliveredAt: string | null;
  superseded: boolean;
  contract: { customerName: string; contractNumber: string; dnr: string };
  /** Mottagaren med enhet ("Maria Ekdahl, Arbetsmarknadsenheten Alby"). */
  recipient: string;
};
/** En deltagare i veckorapporten som läsaren inte får se (skyddade personuppgifter): bara ärendenumret. */
export type WeeklyDocRestricted = { restricted: true; caseId: string; caseNumber: string };
/** En sektion i veckorapporten som Miljonbemanning ser: hela sektionen med tillfällena. */
export type WeeklyDocSection = (WeeklySection & { restricted: false; name: string }) | WeeklyDocRestricted;
/** En deltagare i veckorapporten som kommunens roller ser (Karims beslut 2026-12-02): ärendet, namnet och närvarograden. */
export type CustomerWeeklyDocSection = (CustomerWeeklySection & { restricted: false; name: string }) | WeeklyDocRestricted;
type WeeklyDocBase = DocBase & {
  kind: "weekly_attendance";
  /** Alla deltagare i rapporten (för "Du ser 3 av 12 deltagare"). */
  total: number;
  /** Klockslaget då veckorapporten senast publiceras ("16:00"). */
  pubTime: string;
  /** Veckodagen då veckorapporten senast publiceras, veckan efter ("måndag") – sla[veckorapport_publicering].weekday. */
  pubDay: string;
};
/**
 * Orderbekräftelsen som läsaren ser – utan pris och ordervärde för alla (beslut 2026-10-07, synpunkt #10). Frysta rapporter
 * från före beslutet (reports.snapshot) kan ha ett veckopris; det tas bort i vyn, och omfattningen räknas fram ur veckorna.
 */
export type OrderDocModel = OrderModel;
export type ReportDocView =
  // Kommunens roller får månads- och slutrapporten utan närvarons detaljer (Customer*Model, Karims beslut 2026-11-25).
  | (DocBase & { kind: "monthly"; participant: string; m: MonthlyModel | CustomerMonthlyModel })
  | (DocBase & { kind: "final"; participant: string; m: FinalModel | CustomerFinalModel })
  | (DocBase & { kind: "order_confirmation"; participant: string; m: OrderDocModel })
  // Veckorapporten om närvaro: Miljonbemanning får hela rapporten, kommunens roller (customer) per deltagare bara närvarograden
  // (CustomerWeeklyModel, Karims beslut 2026-12-02).
  | (WeeklyDocBase & { customer: false; m: Omit<WeeklyModel, "sections">; sections: WeeklyDocSection[] })
  | (WeeklyDocBase & { customer: true; m: Omit<CustomerWeeklyModel, "sections">; sections: CustomerWeeklyDocSection[] })
  | (DocBase & {
      kind: "customer_summary";
      m: SummaryModel;
      approver: string;
      // Ingen resultatdefinition och inga regeltexter för progressionen (inga hjälptexter, Karims beslut 2026-11-25).
    });

/** Rapportsidan i kommunportalen (prototypens PortalReport). */
export type PortalReportInfo = {
  /** Rapporten som efterfrågades (kan vara ett utkast till rättelse). */
  requestedId: string;
  /** Rubriken för den version som visas ("Månadsrapport januari 2027"). */
  title: string;
  caseId: string | null;
  caseNumber: string | null;
  /** Deltagarens namn, null vid skyddade personuppgifter. */
  participant: string | null;
  /** Levererad: "fredag 8 januari 2027 klockan 14.25". */
  deliveredText: string;
  version: number;
  isRecipient: boolean;
  openedAt: string | null;
  recipientName: string;
  /** Miljonbemanning rättar rapporten (en ny version är ett utkast). */
  correcting: boolean;
  /** Mottagaren får ett mejl när rapporten (den rättade versionen) levereras – reportDeliveryEmail. */
  emailOnDelivery: boolean;
  superseded: boolean;
  /** Den rättade versionen om den är levererad. */
  newerId: string | null;
  /** Kan skriva till coachen i ärendet. */
  canMessage: boolean;
  /** Huvudcoachen (bara för prototypens perspektivbyte). */
  leadCoachId: string | null;
};
export type ReportDocResult =
  | { ok: true; doc: ReportDocView; portal: PortalReportInfo | null; needsSnapshot: boolean }
  | { ok: false; reason: DeniedReason; title: string; caseId: string | null; caseNumber: string | null };
/**
 * Rapportdokumentet (prototypens modelFor + ReportDocument) för läsarens roll. Kommunen: bara levererade rapporter till
 * sig, bara det frysta innehållet, portal = uppgifterna till rapportsidan. needsSnapshot = levererad men inte fryst än
 * (skärmen kör snapshot, som prototypen gör efter leveransen).
 */
export const reportDocument = query("rapporter.dokument", z.object({ reportId: IdSchema })).returns<ReportDocResult>();

// ---------------------------------------------------------------- Rapportsidan (Miljonbemanning)
export type ReportVersion = { id: string; version: number; current: boolean; text: string; status: ReportStatus; statusLabel: string; openedAt: string | null };
export type ReportView = {
  ok: true;
  id: string;
  kind: ReportKind;
  title: string;
  /** Ärendenumret och deltagaren ("BOT-26-0143 · Namn") eller mottagaren ("Till …") – raden Ärende i statuskortet. */
  eyebrow: string;
  /** Brödsmulor via listan (listans roller) eller via ärendet. */
  listCrumb: boolean;
  caseId: string | null;
  caseNumber: string | null;
  status: ReportStatus;
  eff: ReportStatus;
  statusLabel: string;
  overdue: boolean;
  version: number;
  delivered: boolean;
  deliveredAt: string | null;
  superseded: boolean;
  lifecycleIndex: number;
  next: { key: string; label: string };
  due: { dueAt: string; sla: SlaView; long: string } | null;
  /** Förklaringen när förfallotiden inte är fastställd. */
  provisional: string | null;
  approved: string | null;
  qualityReviewed: string | null;
  recipient: string;
  recipientId: string | null;
  deliveredText: string;
  openedText: string;
  correction: string | null;
  /** Månadsrapport som väntar på månadsbedömningen. */
  blocked: { monthText: string; missing: boolean; canOpen: boolean; caseId: string; month: string } | null;
  /** Godkänd slutrapport utan rekommenderad fortsättning. */
  missingRecommendation: boolean;
  pendingCorrection: { id: string; version: number } | null;
  actions: { approve: boolean; quality: boolean; deliver: boolean; correct: boolean };
  idleText: string | null;
  /** Underlaget har ändrats efter leveransen. canCorrect = rollen kan rätta. */
  drift: { canCorrect: boolean } | null;
  /** Veckorapport som väntar på närvaroregistrering. */
  /** Veckodagarna (regDay, pubDay: "måndag") och klockslagen kommer från avtalets sla-regler. */
  waiting: { regDay: string; regTime: string; pubDay: string; pubTime: string; byCoach: { coach: string; items: string[] }[]; canRegister: boolean } | null;
  /** Coachens text till slutrapporten. null = visas inte. */
  finalText: { canEdit: boolean; obstacles: string; recommendation: string } | null;
  /** Beställarrapportens sammanfattning: förslaget ur siffrorna och den sparade texten (tom = ingen). null = visas inte. */
  summary: { suggestion: string; text: string; canApprove: boolean; manager: string } | null;
  /** Kommunen ser inte svarstider (customerVisibility.seesSlaStats). */
  slaHidden: boolean;
  /**
   * Leveransen. outside = beställarrapporten, som lämnas till kommunen utanför Miljonmatch (ingen mottagare, inget mejl) –
   * notice är då texten vid knappen. Annars notice = mejlets notis till mottagaren.
   */
  /** email: mottagaren får ett mejl med notisen när rapporten levereras (reportDeliveryEmail – inte veckorapporten om närvaro i Botkyrkaavtalet, Karims beslut 2026-11-11). */
  delivery: { outside: boolean; channel: string; recipientName: string | null; attachmentAllowed: boolean; notice: string; email: boolean };
  versions: ReportVersion[];
  /** Levererad men inte fryst än – skärmen kör snapshot. */
  needsSnapshot: boolean;
};
export type ReportViewDenied = { ok: false; reason: DeniedReason; title: string; listCrumb: boolean; caseId: string | null; caseNumber: string | null };
/** Rapportsidan för Miljonbemanning (prototypens rapport.visa, MbReport): status och nästa steg, kort och versioner. Dokumentet: reportDocument. */
export const reportView = query("rapporter.visa", z.object({ reportId: IdSchema })).returns<ReportView | ReportViewDenied>();

// ---------------------------------------------------------------- Egna kommandon (prototypens rap.*)
/**
 * Frys en levererad rapports innehåll (prototypens rap.snapshot, tyst). Körs direkt efter leveransen och första gången
 * en levererad rapport utan ögonblicksbild visas. Rapporter som redan är frysta hoppas över.
 */
export const reportSnapshot = command("rapporter.snapshot", z.object({
  reportIds: z.array(IdSchema).min(1).max(50),
}), { invalidates: "none" }).returns<Result<{ reportIds: string[] }>>();

/**
 * Ladda ner rapporten som PDF (tyst). Servern kontrollerar behörigheten med samma regler som för att visa rapporten
 * (reportAccess och policyn/RLS) och loggar report.downloaded (rapportens id, typ, version och period – inga namn).
 * Svaret är filnamnet (utan personuppgifter). Själva PDF:en byggs sedan i webbläsaren av samma dokument som visas
 * (reportDocument – för levererade rapporter den frysta ögonblicksbilden): components/pdf-button.tsx gör det åt er.
 * reportId = id:t på dokumentet som visas (kommunen ser den senast levererade versionen).
 */
export const reportDownload = command("rapporter.download", z.object({
  reportId: IdSchema,
}), { invalidates: "none" }).returns<Result<{ filename: string }, DeniedReason>>();

/** Samordnarens valfria kvalitetsgranskning (prototypens rap.qualityReview). */
export const reportQualityReview = command("rapporter.qualityReview", z.object({
  reportId: IdSchema,
}), { invalidates: [REPORTS, CASES, PORTAL, INBOX, COACH, MGMT, NAV, ...LOG] }).returns<Result<object, "not_found">>();

/**
 * Slutrapportens kvarstående hinder och rekommenderade fortsättning – huvudcoachens text (prototypens rap.saveFinal).
 * Rapporten blir granskad. En ändrad text i en godkänd rapport måste godkännas igen. Bara slutrapporten (wrong_status annars).
 */
export const reportSaveFinal = command("rapporter.saveFinal", z.object({
  reportId: IdSchema,
  obstacles: z.string().max(400),
  recommendation: z.string().max(600),
}), { invalidates: [REPORTS, CASES, PORTAL, INBOX, COACH, MGMT, NAV, ...LOG] }).returns<Result<object, "not_found" | "forbidden" | "wrong_status" | "delivered" | "recommendation">>();

/**
 * Beställarrapportens sammanfattning – avtalsansvarigs text (prototypens rap.saveSummary). aiUsed = texten är förslaget ur
 * rapportens siffror oförändrat (fältet är ifyllt med förslaget, Karims fråga 2026-12-02).
 * Texten får aldrig nämna Miljonbemannings interna mål (internal_target). Innehållet loggas inte – bara att det sparats.
 */
export const reportSaveSummary = command("rapporter.saveSummary", z.object({
  reportId: IdSchema,
  summary: z.string().max(900),
  aiUsed: z.boolean(),
}), { invalidates: [REPORTS, CASES, PORTAL, INBOX, COACH, MGMT, NAV, ...LOG] }).returns<Result<object, "not_found" | "delivered" | "summary" | "internal_target">>();

/**
 * Orsak till rättelsen på den nya versionen (prototypens rap.correctionNote). Nollställer kvalitetsgranskningen. Bara på en
 * rättelse som ännu inte är lämnad (ny version, utkast eller granskad) – en lämnad rapport och dess ögonblicksbild rörs aldrig
 * (wrong_status, granskningen 2026-12-03).
 */
export const reportCorrectionNote = command("rapporter.correctionNote", z.object({
  reportId: IdSchema,
  reason: z.string().max(300),
}), { invalidates: [REPORTS, CASES, PORTAL, INBOX, COACH, MGMT, NAV, ...LOG] }).returns<Result<object, "not_found" | "wrong_status" | "reason">>();

// ================================================================ Rapportbyggaren (rapporter steg 4, SPEC §7.11 k)
// Miljonbemanning (samordnare, avtalsansvarig och chef) bygger rapporter av de levererade rapporternas frysta fakta – samma
// urval och register som kommunens resultatfil (steg 3). Skyddade ärenden kommer aldrig med (inte heller för avtalsansvarig).
// En sparad rapport kan delas inom Miljonbemanning – aldrig med kommunen (beslut 2026-10-07). Listor med en rad per
// deltagare visar bara antal och kolumnnamn – raderna finns bara i filen. Varje fil och varje visning av en sparad rapport
// loggas på servern (bara id:n – aldrig namn, ärendenummer, titlar eller urvalets värden).
export type { BuilderAudience, BuilderChart, BuilderColumn, BuilderRow, BuilderView } from "./builder/run";
export {
  canonicalJson, charCount, DATASET_HELP, DATASET_LABEL, DATASETS, datasetDimensions, definitionError, definitionIssue, DIMENSION_LABEL, firstChars, MAX_COLUMNS, MAX_MEASURES, MEASURE_LABEL, MEASURES_BY_DATASET,
  MULTI_COLUMN_MEASURES, OUTPUT_LABEL, periodDefText, SPLIT_LABEL, SPLITS, TITLE_HELP, titleError,
  type Dataset, type DefinitionStep, type Dimension, type Filters, type MeasureKey, type Output, type PeriodDef, type ReportDefinition, type Split,
} from "./builder/definition";
export { STANDARD_COLUMNS, TEMPLATE_KEYS, TEMPLATES, type Template, type TemplateKey } from "./builder/templates";

/** Delningen i klarspråk (listorna, sidan och valet i byggaren och delningsdialogen). Vilka som ser en delad rapport står i etiketten – ingen rad under. */
export const VISIBILITY_LABEL: Record<SavedReportVisibility, string> = { private: "Bara jag", mb: "Delad med samordnare, avtalsansvarig och chef" };

export type BuilderCatalog = {
  /** Avtalen att välja (bara de i drift). Valet visas bara när det finns fler än ett. */
  contracts: { id: string; label: string }[];
  contractId: string | null;
  templates: { key: string; name: string; sentence: string; definition: Record<string, unknown> }[];
  datasets: {
    key: Dataset;
    label: string;
    help: string;
    dimensions: { key: Dimension; label: string; joined: boolean; choices: { value: string; label: string }[] | null }[];
    measures: { key: MeasureKey; label: string; help: string; columns: { key: string; label: string; unit: "antal" | "andel" }[]; chartable: boolean }[];
    /** Kolumnerna i datamängdens egen tabell (bara listor): "resultat.namn", beskrivning ur registret, avsnitt och klass. */
    columns: { qualified: string; key: string; description: string; section: string; cls: string }[];
  }[];
  /** Månaderna som kan väljas (från avtalets start till innevarande månad), senaste först. */
  months: { value: string; label: string }[];
  maxMonths: number;
  role: string;
};
export const builderCatalog = query("rapporter.byggKatalog", z.object({ contractId: IdSchema.optional() })).returns<BuilderCatalog>();

const DefinitionInput = z.record(z.string(), z.unknown());
const exactlyOne = (p: { savedReportId?: string; definition?: unknown; contractId?: string }) => (p.savedReportId ? !p.definition : !!p.definition && !!p.contractId);

export type BuilderError = "not_found" | "definition" | "period" | "empty" | "column_missing" | "too_many_groups";
/**
 * Förhandsvisningen – ett tyst kommando (inte en fråga): den kan behöva frysa rapporter som saknar fakta, och den körs bara när
 * användaren klickar "Visa förhandsvisning" (och en gång när en sparad rapport öppnas). Med savedReportId loggas
 * saved_report.viewed; ett osparat utkast loggas inte. Alltid Miljonbemannings läge (audience "mb").
 */
export const builderPreview = command("rapporter.byggForhandsvisning", z.object({
  contractId: IdSchema.optional(),
  savedReportId: IdSchema.optional(),
  definition: DefinitionInput.optional(),
  templateKey: z.enum(TEMPLATE_KEYS).optional(),
}).refine(exactlyOne), { invalidates: "none" }).returns<Result<BuilderView, BuilderError>>();

export type BuilderFileResult =
  | { filename: string; mime: string; encoding: "text" | "base64"; content: string; rows: number; cases: number | null }
  | { filename: string; pdf: BuilderView & { title: string; contractNumber: string; customerName: string; fetchedAt: string } };
/** Hämta filen (Excel, CSV eller PDF – PDF bara för sammanställningar). Loggas export.saved_report innan svaret. */
export const builderExport = command("rapporter.byggExport", z.object({
  contractId: IdSchema.optional(),
  savedReportId: IdSchema.optional(),
  definition: DefinitionInput.optional(),
  templateKey: z.enum(TEMPLATE_KEYS).optional(),
  format: z.enum(["xlsx", "csv", "pdf"]),
}).refine(exactlyOne), { invalidates: "none" }).returns<Result<BuilderFileResult, "forbidden" | BuilderError | "too_large">>();

export type SavedReportRow = {
  id: string;
  title: string;
  outputLabel: string;
  datasetLabel: string;
  periodText: string;
  visibility: SavedReportVisibility;
  /** "Skapad av {namn}" – null för mina egna. */
  createdBy: string | null;
  /** "Ändrad 3 februari 2027" eller "Delad 25 januari 2027" (eller "Skapad …"). */
  dateText: string;
};
export type SavedReportLists = { contractId: string | null; mine: SavedReportRow[]; sharedMb: SavedReportRow[] };
export const savedReportList = query("rapporter.sparadeLista", z.object({ contractId: IdSchema.optional() })).returns<SavedReportLists>();

export type SavedReportDetail =
  | { found: false }
  | {
      found: true;
      id: string;
      contractId: string;
      title: string;
      templateKey: string | null;
      templateName: string | null;
      /** Den sparade definitionen (kan vara ogiltig – se definitionError). */
      definition: Record<string, unknown>;
      definitionError: string | null;
      datasetLabel: string;
      outputLabel: string;
      periodText: string;
      visibility: SavedReportVisibility;
      createdBy: string;
      createdAt: string;
      updatedAt: string | null;
      sharedAt: string | null;
      archived: boolean;
      isOwner: boolean;
      /** Ändra titel och definition (bara ägaren). */
      canEdit: boolean;
      /** Ägarens dialog "Ändra delning". */
      canChangeSharing: boolean;
      canArchive: boolean;
      /** Varför stegen är låsta, eller null. */
      lockedText: string | null;
    };
export const savedReport = query("rapporter.sparad", z.object({ savedReportId: IdSchema })).returns<SavedReportDetail>();

/** Spara en ny rapport eller ändra titel och definition (bara ägaren). Oförändrat = ok utan skrivning och utan loggrad. */
export const savedReportSave = command("rapporter.sparadSpara", z.object({
  contractId: IdSchema,
  savedReportId: IdSchema.optional(),
  title: z.string().max(200),
  definition: DefinitionInput,
  visibility: z.enum(SAVED_REPORT_VISIBILITIES).optional(),
  templateKey: z.enum(TEMPLATE_KEYS).optional(),
}), { invalidates: ["rapporter.sparadeLista", "rapporter.sparad", NAV, ...LOG] }).returns<Result<{ savedReportId: string }, "forbidden" | "title" | "definition">>();

/** Ändra delningen. Samma delning som förut = ok utan skrivning och utan loggrad. */
export const savedReportShare = command("rapporter.sparadDela", z.object({
  savedReportId: IdSchema,
  visibility: z.enum(SAVED_REPORT_VISIBILITIES),
}), { invalidates: ["rapporter.sparadeLista", "rapporter.sparad", NAV, ...LOG] }).returns<Result<object, "forbidden">>();

/** Arkivera rapporten – den visas inte längre i listorna. */
export const savedReportArchive = command("rapporter.sparadArkivera", z.object({ savedReportId: IdSchema }), { invalidates: ["rapporter.sparadeLista", "rapporter.sparad", NAV, ...LOG] }).returns<Result<object, "forbidden">>();

// ---------------------------------------------------------------- Resultatfil för hela avtalet (färdigrapporten)
/** Förhandsvisningen av resultatfilen för alla ärenden i avtalet (skyddade ärenden kommer aldrig med – spärren är vilande). */
export type ContractResultPreview = {
  allowed: boolean;
  contractId: string | null;
  contracts: { id: string; label: string }[];
  months: { value: string; label: string }[];
  from: string;
  to: string;
  periodLabel: string;
  periodError: string | null;
  maxMonths: number;
  participants: number;
  reports: number;
};
export const contractResultPreview = query("rapporter.resultatfilForhandsvisning", z.object({
  contractId: IdSchema.optional(),
  from: MonthKeySchema.optional(),
  to: MonthKeySchema.optional(),
})).returns<ContractResultPreview>();

/**
 * Resultatfilen för hela avtalet. Avtalsansvarig lämnar den till kommunen (kommunen hämtar den inte själv sedan 2026-10-07).
 * Loggas export.results_mb. Kolumnspärren: kolumnerna i den senast utlämnade filen måste vara början av de nya ("schema").
 */
export const contractResultExport = command("rapporter.resultatfilExport", z.object({
  contractId: IdSchema,
  from: MonthKeySchema,
  to: MonthKeySchema,
  format: z.enum(["xlsx", "csv"]),
  table: z.enum(["resultat", "progression", "handelser", "avslut", "faltbeskrivning"]).optional(),
}), { invalidates: "none" }).returns<Result<{ filename: string; mime: string; encoding: "text" | "base64"; content: string; rows: number; cases: number }, "forbidden" | "period" | "empty" | "schema">>();

/** Läget för förhandsvisningen (skärmens växel). */
export type { BuilderAudience as PreviewAudience };

// ================================================================ Intern månadsrapport (Karims beslut 2026-11-18)
export * from "./manad/api";
