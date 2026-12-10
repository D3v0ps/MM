// Revisionsloggen i klarspråk: åtgärdskoder, objekt och detaljer som läsbar svenska (SPEC: klarspråk).
// Isomorf och utan I/O – hanteraren skickar in uppslagen (namn på användare, ärendenummer, rapporter).
// Texterna är exakt den gamla prototypens (prototyp/src/views/admin.js, ACTION_LABEL m.fl.).
import { fileSizeText } from "@/core/attachments";
import { STEP_ITEM_LABEL } from "@/core/progress-goals";
import { NO_SHOW_KIND_LABEL } from "@/core/first-meeting";
import type { FirstMeetingNoShowKind } from "@/data/schema";
import { attLabel, endReasonLabel, eventLabel, reportKindLabel } from "@/core/labels";
import { fmtDate, fmtDateTime, fmtWeekKey, monthName } from "@/core/time";
import { prioLabel, statusLabel, typeLabel } from "@/features/synpunkter/model";
import { DATASET_LABEL, DIMENSION_LABEL, MEASURE_LABEL, OUTPUT_LABEL, SPLIT_LABEL } from "@/features/rapporter/builder/definition";
import { templateFor } from "@/features/rapporter/builder/templates";

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export const ACTION_LABEL: Record<string, string> = {
  "case.view": "Visade deltagarkort", "pnr.revealed": "Visade personnummer", "report.view": "Visade rapport", "transcript.view": "Visade transkript",
  "voice_note.view": "Visade röstmeddelanden",
  "case.created": "Skapade ärende", "case.accepted": "Accepterade avrop", "case.declined": "Avböjde avrop", "case.updated": "Ändrade ärende",
  "case.buyer_reference_changed": "Ändrade beställarreferens", "case.first_meeting_booked": "Bokade första möte", "case.coach_changed": "Bytte huvudcoach", "case.area_changed": "Bytte yrkesområde", "case.area_change_recomputed": "Räknade om månaden för ett byte av yrkesområde", "case.start_date_changed": "Ändrade startdatum", "case.closed": "Avslutade ärende",
  "case.first_meeting_no_show": "Registrerade att deltagaren inte kom till första mötet",
  "person.contact_changed": "Ändrade kontaktväg",
  "person.birth_year_backfilled": "Fyllde i födelseår ur personnumret",
  "email.received": "Tog emot mejl", "email.handled": "Hanterade mejl", "email.linked": "Kopplade mejl till ärende", "email.supplement_applied": "Förde in komplettering",
  "attendance.registered": "Registrerade närvaro", "attendance.registered_all": "Registrerade närvaro för flera tillfällen", "report.published": "Publicerade veckorapport", "report.approved": "Godkände rapport", "report.delivered": "Levererade rapport", "report.corrected": "Rättade rapport",
  "check_in.saved": "Sparade avstämning", "check_in.approved": "Godkände avstämning", "deviation.created": "Skapade avvikelse", "deviation.saved": "Sparade avvikelse", "deviation.removed": "Tog bort avvikelse i ett utkast till mötesrapport", "deviation.customer_called": "Kallade kommunen till uppföljning",
  "deviation.auto_created": "Skapade avvikelse automatiskt (ogiltig frånvaro)",
  "assessment.saved": "Sparade månadsbedömning", "assessment.approved": "Godkände månadsbedömning",
  "assessment.prefilled": "Fyllde i månadsbedömningen automatiskt", "assessment.ai_accepted": "Godtog AI-förslag till progressionsnivå",
  "assessment.ai_applied": "Fyllde i månadsbedömningen från AI-utkastet", "assessment.ai_apply_conflict": "Fyllde inte i AI-utkastet – bedömningen sparades samtidigt",
  "assessment.ai_redraft": "Gjorde om AI-utkasten för månaden", "assessment.ai_needs_review": "Fyllde inte i AI-utkast som hänvisar till underlaget", "assessment.ai_reverted": "Tog bort AI-utkastets ifyllda uppgifter – samtycket till AI saknas",
  // Månadsbedömningen godkänns automatiskt den 3:e arbetsdagen (Karims beslut 2026-12-03) – en regel i appen, inte AI.
  "assessment.auto_approved": "Godkände månadsbedömningen automatiskt (avtalets arbetsdag)",
  "assessment.auto_approve_seen": "Månadsbedömningen klarade kontrollen – godkänns automatiskt om den står orörd en timme",
  "assessment.auto_approve_held": "Godkände inte månadsbedömningen automatiskt – uppgift till huvudcoachen", "intake.saved": "Sparade kartläggning", "intake.approved": "Godkände kartläggning",
  "check_in.discarded": "Tog bort utkast till mötesrapport", "intake.discarded": "Tog bort utkast till kartläggning",
  "event.added": "Registrerade händelse", "result.verified": "Verifierade resultat", "message.sent": "Skickade meddelande", "alert.acknowledged": "Kvitterade flagga",
  "consent.given": "Registrerade samtycke", "consent.declined": "Registrerade nej till samtycke", "consent.revoked": "Återkallade samtycke",
  "ai.run": "AI-körning", "audio.deleted": "Raderade ljudfil", "transcript.deleted": "Raderade råtranskript",
  "billing.view": "Visade fakturaunderlag", "billing.zero_week_approved": "Godkände vecka utan närvaro", "billing.approved": "Godkände fakturor", "billing.fortnox_created": "Skapade fakturor i Fortnox", "billing.manual": "Markerade manuellt fakturerad",
  "export.billing": "Exporterade fakturaunderlag", "export.audit_log": "Exporterade revisionslogg", "notify.email": "Skickade e-post", "kpi.computed": "Beräknade nyckeltal",
  "org_rule.updated": "Ändrade interna regler", "customer_user.invited": "Bjöd in kommunanvändare", "customer_user.blocked": "Spärrade kommunanvändare", "customer_user.reactivated": "Aktiverade kommunanvändare",
  "template.saved": "Sparade ny mallversion", "job.run_manual": "Körde bakgrundsjobb manuellt", "audit.log_check": "Signerade loggkontroll",
  "pulse.submitted": "Svar i Puls & kvalitetsmätningen", "pulse.campaign_sent": "Skickade Puls & kvalitetsmätningen", "employer.added": "Lade till arbetsgivare", "placement.four_rights_updated": "Ändrade de fyra rätten", "placement.follow_up_added": "Lade till uppföljningsdatum",
  "case.view_denied": "Nekades att öppna deltagarkort", "ai.blocked": "AI stoppades", "notify.suppressed": "Stoppade utskick", "email.registered_by_phone": "Registrerade avrop per telefon", "case.order_details_corrected": "Rättade beställningsuppgifter",
  "billing.fortnox_run": "Körde överföring till Fortnox", "billing.fortnox_status_synced": "Hämtade fakturastatus från Fortnox", "billing.credited_and_reissued": "Krediterade och fakturerade på nytt", "billing.run_closed": "Stängde fakturakörning", "billing.run_created": "Skapade månadens fakturakörning",
  // Fakturan per avtal och månad (beslut 2026-10-07): ekonomen fyller i kommunens referens och inköpsordernummer per faktura.
  "billing.buyer_reference_set": "Fyllde i beställarreferens på faktura", "billing.purchase_order_set": "Fyllde i inköpsordernummer på faktura",
  "task.created": "Skapade uppgift", "task.updated": "Ändrade uppgift", "task.done": "Markerade uppgift som klar", "outbound_message.sent_manually": "Markerade ett SMS till deltagaren som skickat för hand", "auth.login": "Loggade in", "contract_deviation.created": "Registrerade avtalsavvikelse", "contract_deviation.updated": "Ändrade avtalsavvikelse",
  "contract_deviation.action_plan_approved": "Åtgärdsplanen godkänd av kommunen", "contract_deviation.closed": "Stängde avtalsavvikelse", "report.quality_reviewed": "Kvalitetsgranskade rapport", "report.final_text_saved": "Sparade slutrapportens text",
  "report.summary_saved": "Sparade sammanfattning i rapport", "report.correction_reason": "Angav orsak till rättelse", view: "Visade",
  "report.downloaded": "Laddade ner rapport", "report.created": "Skapade rapportutkast",
  // Synpunkter i testmiljön (src/features/synpunkter) – finns inte i prototypen.
  "feedback.created": "Lämnade synpunkt", "feedback.replied": "Svarade på synpunkt", "feedback.status_changed": "Ändrade status på synpunkt",
  // Fria anteckningar i deltagarkortet (rapporter steg 2) – finns inte i prototypen. Loggen har bara id:n, aldrig texten.
  "case_note.created": "Skrev anteckning", "case_note.updated": "Ändrade anteckning", "case_note.removed": "Tog bort anteckning",
  "case_note.used_in_summary": "Använde anteckning i sammanfattningen",
  // Kommunens resultatfil (rapporter steg 3). Loggen har id:n, period, antal och kolumnnamn – aldrig namn eller ärendenummer.
  "export.results": "Exporterade resultat", "export.results_blocked": "Stoppade resultatfilen", "report.facts_drift": "Rapportens fakta kunde inte föras tillbaka helt",
  // Rapportbyggaren (rapporter steg 4). Loggen har id:n, period, antal och vad rapporten räknar – aldrig titlar, namn,
  // ärendenummer eller urvalets värden.
  "saved_report.created": "Sparade rapport", "saved_report.updated": "Ändrade sparad rapport", "saved_report.shared": "Ändrade delning av rapport",
  "saved_report.archived": "Arkiverade rapport", "saved_report.viewed": "Visade sparad rapport", "export.saved_report": "Exporterade rapport",
  // Den interna månadsrapporten (Karims beslut 2026-11-18): avtalet, månaden, yrkesområdets kod och ärendenas id:n – aldrig namn.
  "monthly_overview.viewed": "Visade intern månadsrapport", "monthly_overview.downloaded": "Laddade ner intern månadsrapport",
  "saved_report.export_blocked": "Stoppade rapportfil", "export.results_mb": "Exporterade resultat för hela avtalet",
  // Kontaktlistan (Karims beslut 2026-12-09): bara koder, antal och id:n i detaljerna.
  "export.participant_contacts": "Hämtade kontaktlistan som Excel-fil", "export.participant_contacts_copied": "Kopierade mottagare ur kontaktlistan",
  // Beslut 2026-10-07: självregistrering, egna uppgifter i portalen och bilagor till beställningen. Loggen har id:n, typ,
  // storlek och domän – aldrig e-postadresser eller filnamn.
  "profile.self_registered": "Skapade konto själv", "auth.self_registration_started": "Begärde kod för nytt konto", "profile.updated": "Ändrade egna uppgifter",
  "attachment.upload_started": "Började ladda upp bilaga", "attachment.uploaded": "Laddade upp bilaga", "attachment.rejected": "Bilaga togs inte emot",
  "attachment.linked": "Kopplade bilagor till beställningen", "attachment.removed": "Tog bort bilaga", "attachment.viewed": "Hämtade bilaga", "attachment.deleted": "Raderade bilaga",
  // Skarp drift (beslut 2026-10-08): kollegorna läggs till och får roller i appen; rollväxling; avtalsansvarig väljs på avtalssidan.
  // Loggen har bara id:n, roller och domänen – aldrig namn eller adresser.
  "staff_user.added": "Lade till kollega", "staff_user.roles_changed": "Ändrade kollegas roller", "staff_user.blocked": "Spärrade kollega", "staff_user.reactivated": "Aktiverade kollega",
  "role.switched": "Bytte roll", "contract.manager_changed": "Bytte avtalsansvarig",
  // Intagsansvarig (Karims beslut 2026-11-09): avtalets coach som tar emot nya beställningar – bara id:n i loggen.
  "contract.intake_coach_changed": "Bytte intagsansvarig",
  // Kommunens avtalsansvarig (Karims beslut 2026-11-27): bara vilka fält som ändrades (namn, telefon, e-post) – aldrig värdena.
  "contract.customer_contact_changed": "Ändrade kommunens avtalsansvarig",
  // Kommunens vy och enhetschef (Karims beslut 2026-12-02): bara id:n och rollerna i loggen.
  "customer_user.role_changed": "Ändrade kommunanvändarens roll", "portal.view_as": "Öppnade kommunens vy",
  // Beslut 4 (2026-10-08): beställningar registrerade i inkorgen (mejl, telefon eller annan väg). Loggen har id:n och kanal.
  "email.registered": "Registrerade beställning i inkorgen",
  // Coachmötet 2026-10-09: gruppaktiviteter och automatisk närvaro. Loggen har id:n, antal och tider – aldrig namn.
  "attendance.auto_registered": "Registrerade närvaro automatiskt", "group_activity.created": "Skapade gruppaktivitet", "group_activity.updated": "Ändrade gruppaktivitet",
  "group_activity.invited": "Bjöd in deltagare till gruppaktivitet", "group_activity.removed_participant": "Tog bort deltagare ur gruppaktivitet",
  "group_activity.cancelled": "Ställde in gruppaktivitet", "group_activity.view": "Visade aktivitetsvyn",
  // Spår G: meddelandet till deltagarna (mallen, ärendena och antalen – aldrig adresser) och gruppmålet (ärendet och valet – aldrig målets text).
  "group_activity.notified": "Skickade meddelande om gruppaktivitet till deltagare", "group_goal.marked": "Markerade gruppmål för deltagare",
  // Nivåer, grupper och taggar (coachmötet 2026-10-09, internt). Loggen har id:n och typ – aldrig namnen.
  "grouping.created": "Skapade grupp eller tagg", "grouping.updated": "Bytte namn på nivå, grupp eller tagg", "grouping.archived": "Arkiverade grupp eller tagg",
  "grouping.restored": "Återställde grupp eller tagg", "grouping.defaults_added": "Lade in standardnivåerna",
  "grouping_member.added": "Placerade deltagare i nivå, grupp eller tagg", "grouping_member.removed": "Tog bort deltagare ur nivå, grupp eller tagg",
  // Yrkesområden, nivåer och återkommande aktiviteter (Karims beslut 2026-10-22). Loggen har id:n, koder, tider och antal – aldrig namn.
  "group_activity.audience_synced": "Ändrade inbjudan automatiskt (nivå eller yrkesområde)",
  "group_activity_series.created": "Skapade återkommande aktivitet", "group_activity_series.updated": "Ändrade återkommande aktivitet",
  "group_activity_series.ended": "Avslutade återkommande aktivitet", "group_activity_series.occurrences_created": "Skapade tillfällen i återkommande aktivitet",
  // Ändra tid (Karims beslut 2026-11-11) och deltagarens egna tillfällen. Loggen har id:n och tider – aldrig namn eller plats.
  "activity.moved": "Ändrade tiden för ett tillfälle", "group_activity_series.occurrence_moved": "Ändrade tiden för ett tillfälle i återkommande aktivitet",
  "activity.added": "Lade till tillfälle", "activity.removed": "Tog bort tillfälle",
  // Bonusstegen (Karims beslut 2026-11-04). Loggen har id:n, steg, beslut och vilka fält som ändrades – aldrig underlagets text
  // eller belopp. Prisraderna och avtalets bonusavsnitt läggs in med supabase/manual/2026-11-bonus-botkyrka.sql.
  "bonus_claim.suggested": "Föreslog progressionssteg automatiskt", "bonus_claim.created": "Skapade förslag till underlag om progression och resultat", "bonus_claim.saved": "Sparade underlag om progression och resultat",
  "bonus_claim.submitted": "Skickade underlag om progression och resultat till kommunen", "bonus_claim.withdrawn": "Återtog underlag om progression och resultat", "bonus_claim.decided": "Registrerade kommunens beslut om progression och resultat",
  "bonus_claim.underlag_viewed": "Visade redovisningsunderlag för progression och resultat", "bonus_claim.underlag_downloaded": "Laddade ner redovisningsunderlag för progression och resultat",
  "price_item.created": "Lade till prisrad", "contract.config_updated": "Ändrade avtalets konfiguration",
  // Delmål för progressionerna (Karims beslut 2026-11-11). Loggen har id:n, områdets nyckel, punkterna och datum – aldrig delmålets namn.
  "progress_goal.catalog_seeded": "Lade in startlistan med delmål", "progress_goal.created": "Lade till delmål", "progress_goal.updated": "Ändrade delmål",
  "progress_goal.reordered": "Ändrade ordningen på delmålen", "progress_goal.deactivated": "Inaktiverade delmål", "progress_goal.activated": "Aktiverade delmål",
  "case_progress_goal.training_auto": "Delmål tränas – registrerat automatiskt vid närvaro", "case_progress_goal.achieved": "Markerade delmål som uppnått",
  "case_progress_goal.undone": "Ångrade uppnått delmål", "activity.goals_changed": "Ändrade delmålen för ett tillfälle",
  // Uppdelningen av delmålen (Karims beslut 2026-12-09, supabase/manual/2026-12-delmal-uppdelning-botkyrka.sql): bara antalet.
  "progress_goal.catalog_extended": "Lade till nya delmål i katalogen",
  // Delmålen vid start (Karims beslut 2026-12-02): satta, flyttade till ett nytt startdatum, uppskjutna till startdatumet och
  // markerade att göras (Starta insatsen – jobbet gör klart ett avbrutet steg).
  "case_progress_goal.moved": "Flyttade uppnått delmål till startdatumet", "case_progress_goal.start_deferred": "Delmålen vid start väntar på startdatumet",
  "case_progress_goal.start_done": "Satte delmålen vid start automatiskt", "case_progress_goal.start_pending": "Delmålen vid start ska sättas automatiskt",
};
/** Okänd åtgärdskod blir läsbar text i stället för kod: "billing.new_thing" → "Billing new thing". */
export const actionLabel = (code: string | null | undefined): string => ACTION_LABEL[code ?? ""] ?? cap(String(code || "").replace(/[._]/g, " "));

export const ENTITY_LABEL: Record<string, string> = {
  customer_user: "Kommunanvändare", contract_deviation: "Avtalsavvikelse", task: "Uppgift", case: "Ärende", person: "Person", report: "Rapport", inbound_email: "Mejl", ai_run: "AI-körning",
  attendance: "Närvaro", check_in: "Avstämning", deviation: "Avvikelse", monthly_assessment: "Månadsbedömning", intake_assessment: "Kartläggning", outcome_event: "Händelse", alert: "Flagga",
  consent: "Samtycke", billing_run: "Fakturakörning", contract: "Avtal", org_config: "Interna regler", profile: "Användare", template: "Mall", job: "Bakgrundsjobb", audit_log: "Revisionslogg",
  pulse_response: "Svar i Puls & kvalitetsmätningen", employer: "Arbetsgivare", placement: "Praktikplats", feedback: "Synpunkt", case_note: "Anteckning",
  saved_report: "Sparad rapport", case_attachment: "Bilaga", invoice: "Faktura", group_activity: "Gruppaktivitet",
  grouping: "Nivå, grupp eller tagg", grouping_member: "Placering i nivå, grupp eller tagg", group_activity_series: "Återkommande aktivitet",
  bonus_claim: "Underlag om progression och resultat", price_item: "Prisrad", outbound_message: "Utskick",
  progress_goal: "Delmål", case_progress_goal: "Delmål i ärendet",
};
/** Objektets typ i tabellen: "Ärende", "Mall" … Okänd typ blir läsbar text. */
export const entityLabel = (entity: string | null | undefined): string => ENTITY_LABEL[entity ?? ""] ?? cap(String(entity || "").replace(/_/g, " "));

const DETAIL_KEY: Record<string, string> = {
  number: "Ärendenummer", source: "Kanal", parseMethod: "Tolkning", template: "Mall", to: "Till", from: "Från", kind: "Typ", provider: "Leverantör", reason: "Orsak", status: "Status",
  linkedProfile: "Handläggare med konto", receivedOn: "Mottagen dag", attachments: "Bilagor", linkedCases: "Kopplade ärenden",
  month: "Månad", week: "Vecka", count: "Antal", format: "Format", rows: "Rader", invoices: "Fakturor", role: "Roll", unit: "Enhet", domain: "Domän", version: "Version", language: "Språk",
  contactRequested: "Vill bli kontaktad", right: "Rätt", value: "Värde", date: "Datum", areas: "Områden", checked: "Kontrollerade poster", deviations: "Avvikelser", withinSla: "Inom SLA",
  leadCoachId: "Huvudcoach", firstMeetingAt: "Första möte", fields: "Fält", missing: "Saknas", classification: "Klassning", via: "Via", kpi: "Nyckeltal", window: "Period",
  audioDeleted: "Ljud raderat", automatic: "Automatiskt", waiting: "Väntar", endReason: "Avslutsorsak", resultClass: "Resultatklass", channel: "Kanal", note: "Anteckning",
  plan: "Åtgärdsplan", filter: "Filter", aiUsed: "AI använd", fromCheckIn: "Från avstämning", deviationId: "Avvikelse", invoiceNo: "Fakturanummer", idempotencyKey: "Idempotensnyckel",
  idempotencyKeys: "Idempotensnycklar", by: "Av", previous: "Tidigare version", at: "Tidpunkt", created: "Skapade", skippedAlreadyCreated: "Redan skapade",
  skippedDuplicates: "Dubbletter som hoppades över", blocked: "Stoppade", notApproved: "Inte godkända", changed: "Ändrade", buyerReference: "Beställarreferens", toRole: "Till roll",
  // Kommunens vy (Karims beslut 2026-12-02): vems vy som visades – bara id:t.
  viewAs: "I kommunens vy som", targetUserId: "Kommunanvändare",
  caseIds: "Ärenden", emailId: "Mejl", method: "Inloggning", hadCustomerApproval: "Godkänd av kommunen", type: "Typ", level: "Nivå", step: "Steg", sentToCustomer: "Skickad till kommunen",
  acknowledged: "Kvitterad", parse: "Tolkning", priority: "Hur viktigt", replyId: "Svar", authorId: "Skriven av", roles: "Roller",
  table: "Tabell", cases: "Antal deltagare", schema: "Schemaversion", columns: "Kolumner", reportIds: "Rapporter",
  savedReportId: "Sparad rapport", dataset: "Uppgifter", audience: "Visning", output: "Visas som", measures: "Mått", groupBy: "Dela upp efter",
  split: "Dela upp per tid", sharingFrom: "Delning före", sharingTo: "Delning efter", column: "Kolumn", visibility: "Delning",
  day: "Dag", activityIds: "Tillfällen", attendanceIds: "Närvaroposter", skippedActivityIds: "Redan registrerade", contractIds: "Avtal", autosave: "Automatiskt",
  mimeType: "Filtyp", bytes: "Storlek", attachmentId: "Bilaga", attachmentIds: "Bilagor", how: "Hur", approvedOn: "Godkänd",
  // Filer på deltagarkortet (Karims beslut 2026-10-29): bara slaget – aldrig filnamnet eller vilken typ av fil det är (loggens
  // läsare, chef och admin, ser inte filerna – samma som Historik på deltagarkortet).
  fileKind: "Slag av fil",
  // Puls & kvalitetsmätningens utskick (Karims beslut 2026-11-25): bara nyckeln och antalen.
  key: "Utskick", invites: "Nya länkar", mails: "Mejl i kön", reminders: "Påminnelser", requeued: "Lagda i kön igen",
  // Svaret (Karims beslut 2026-12-04): bara att något som såg ut som ett personnummer togs bort ur den fria texten – aldrig texten.
  pnrMasked: "Personnummer borttaget ur texten",
  // Första mötet (beslut 7, 2026-10-08): ombokning räknar om slutdatumet och ger en ny orderbekräftelse.
  rebooked: "Ombokat", plannedEnd: "Planerat slut", plannedWeeks: "Planerade veckor",
  // Efter att deltagaren inte kom (Karims beslut 2026-11-27): bara mötet flyttades – orderbekräftelsen står kvar.
  afterNoShow: "Efter att deltagaren inte kom – orderbekräftelsen står kvar",
  // Gruppaktiviteter och automatisk närvaro (coachmötet 2026-10-09).
  groupActivityId: "Gruppaktivitet", days: "Dagar", dayEndsAt: "Dagens slut", manual: "Körd manuellt", wasAuto: "Var automatiskt registrerad", startsAt: "Tid", durationMin: "Längd (minuter)",
  invited: "Inbjudna", removed: "Borttagna tillfällen", holiday: "Helgdag",
  // Spår G: inbjudan per grupp eller nivå, meddelandet till deltagarna och gruppmålet.
  groupingIds: "Nivåer och grupper", skippedCaseIds: "Hoppades över", sent: "Skickat till", tasks: "Uppgifter att ringa", superseded: "Gällde en ändrad aktivitet",
  goal: "Gruppmål", achieved: "Klarade målet",
  // Målgruppen och de återkommande aktiviteterna (Karims beslut 2026-10-22).
  audienceId: "Nivå eller yrkesområde", addedCaseIds: "Inbjudna", removedCaseIds: "Borttagna", weekdays: "Veckodagar", startTime: "Starttid",
  startsOn: "Första dag", endsOn: "Sista dag", notify: "Meddelande till deltagarna", occurrences: "Tillfällen", groupActivityIds: "Tillfällen",
  seriesId: "Återkommande aktivitet", cancelled: "Inställda", kept: "Låg kvar",
  // Spår B (Karims beslut 2026-10-22): byt yrkesområde och automatisk månadsbedömning – koder, id:n och antal.
  fromArea: "Från yrkesområde", toArea: "Till yrkesområde", effectiveMonth: "Fakturan från", previousEffectiveMonth: "Fakturan från tidigare", changeId: "Byte", noteId: "Anteckning med motivering",
  aiQueued: "AI-utkast beställda", reviewed: "Genomgången", autoAreas: "Automatiska områden", coachAreas: "Coachens val", aiAccepted: "Godtagna AI-förslag",
  // AI-utkastet ifyllt (Karims beslut 2026-12-02) och det automatiska godkännandet (Karims beslut 2026-12-03): antal, dagen och orsakernas koder.
  aiLevels: "Nivåer från AI", aiObservations: "Observationer från AI", workingDay: "Arbetsdag i månaden efter", reasons: "Orsaker", reportId: "Rapport",
  // Ändra startdatum (Karims beslut 2026-10-29): datum, id:n och antal – aldrig motiveringen.
  seq: "Ändringens nummer", removedActivityIds: "Borttagna tillfällen", removedAutoAttendanceIds: "Borttagen automatisk närvaro",
  keptActivityIds: "Tillfällen som låg kvar", droppedMonths: "Månader utan månadsrapport", removedReportIds: "Borttagna rapportutkast",
  removedAssessmentIds: "Borttagna bedömningsutkast", removedPlanIds: "Borttagna planutkast", correctionReportIds: "Rapporter att rätta", taskId: "Uppgift",
  draftMonths: "Månader där utkasten togs bort", keptAssessmentIds: "Bedömningar som coachen sparat (låg kvar)", closedTaskIds: "Stängda uppgifter",
  finishedBy: "Gjordes klar av", failed: "Avbröts", error: "Felkod",
  // Bonusstegen (Karims beslut 2026-11-04): steg, beslut och id:n.
  decision: "Beslut", decisionId: "Beslutets id", wasSubmitted: "Var skickat till kommunen", section: "Avsnitt", steps: "Antal progressionssteg", code: "Kod", frozen: "Skickat underlag",
  // Deltagaren kom inte till första mötet (Karims beslut 2026-11-09): id och slaget – aldrig orsaken.
  noShowId: "Registrering",
  // Delmålen (Karims beslut 2026-11-11): id:n, områdets nyckel, punkterna och datum – aldrig delmålets namn.
  goalId: "Delmål", goalIds: "Delmål", ids: "Rader", achievedOn: "Uppnått", evidenceKind: "Underlag", evidenceId: "Underlagets id", areaKey: "Område", stepItems: "Räknas mot",
  progressGoalIds: "Delmål", direction: "Riktning", order: "Ny ordning",
  // Delmålen vid start (Karims beslut 2026-12-02): id:n och datum – aldrig delmålets namn.
  previousOn: "Tidigare datum", keptGoalIds: "Redan uppnådda", skippedGoalIds: "Hoppades över", movedGoalIds: "Delmål flyttade till startdatumet",
  achievedGoalIds: "Delmål uppnådda vid start", goalsDeferred: "Delmålen väntar på startdatumet",
  // Ifyllt i efterhand med en manuell fil (supabase/manual/2026-12-delmal-vid-start-botkyrka.sql).
  backfill: "Ifyllt i efterhand",
  // Jobb som lagts i kön för hand (supabase/manual/2026-11-fodelsear.sql, Karims beslut 2026-11-25): jobbens id. Lagda tillbaka
  // i kön heter requeued, samma som i Puls & kvalitetsmätningens utskick ovan ("Lagda i kön igen").
  queued: "Lagda i kön",
  // Avtalets kommundelar och åldersgrupper (supabase/manual/2026-11-kommundelar-botkyrka.sql): bara antal.
  regions: "Områden", items: "Poster", ageGroups: "Åldersgrupper",
  // Kontaktlistan (Karims beslut 2026-12-09): urvalets koder och antalen – aldrig namn, nummer eller adresser.
  selection: "Vilka deltagare", scope: "Visa", areaCode: "Yrkesområde", telavox: "SMS via Telavox", missingEmail: "Saknar e-postadress",
  missingPhone: "Saknar telefonnummer", missingMobile: "Saknar svenskt mobilnummer", duplicatePhone: "Samma mobilnummer som någon annan",
  missingAddress: "Saknar adress", duplicateAddress: "Samma adress som någon annan",
};
/** Kodvärden i loggen som läsbar svenska. Nyckelberoende först, sedan generella ord. */
const FIELD_WORD: Record<string, string> = {
  buyerReference: "beställarreferens", purchaseOrderNumber: "inköpsordernummer", primaryArea: "avtalsområde", secondaryArea: "andra avtalsområde", vocationalTrack: "yrkesspår",
  desiredStart: "önskad start", plannedWeeks: "antal veckor", plannedEnd: "planerat slut", plannedEndDate: "planerat slut", startDate: "startdatum", endDate: "slutdatum",
  backgroundInfo: "bakgrund", aiConsent: "AI-samtycke", meetingDay: "mötesdag", meetingTime: "mötestid", location: "plats", ordererContact: "beställarens kontaktuppgifter",
  referrerId: "handläggare", leadCoachId: "huvudcoach", phase: "fas", tags: "taggar", pausedWeeks: "pausade veckor", firstMeetingAt: "första möte", team: "team", status: "status",
  area: "avtalsområde", unit: "enhet", contactName: "kontaktperson", contactPhone: "telefon", contactEmail: "e-post", person: "deltagare",
  basis: "underlag", reachedOn: "dag då steget nåddes", verificationKind: "verifiering", verificationOn: "verifieringens datum", checklist: "checklista",
  primaryAreaCode: "avtalsområde", secondaryAreaCode: "andra avtalsområde", referrerUnit: "beställarens enhet", events: "händelser", weeks: "veckor",
  endReason: "avslutsorsak", resultClass: "resultatklass", resultVerified: "verifiering", resultVerifiedAt: "verifieringsdatum", caseNumber: "ärendenummer",
  // Ändra kontaktväg på deltagarkortet (person.contact_changed, coachmötet 2026-10-09): fälten hos personen.
  preferredContact: "kontaktväg", phone: "telefon", email: "e-post", address: "adress",
  // Ändrad gruppaktivitet (group_activity.updated, fields) – samma ord som kortets Historik.
  name: "namn", startsAt: "tid", durationMin: "längd", responsibleId: "ansvarig", goal: "gruppmål",
  // Ändrat delmål i katalogen (progress_goal.updated, fields) – namnet och punkterna i steg 1–2 (också Karims beslut 2026-12-01).
  label: "namn", stepItems: "räknas mot",
};
/** Ett fältnamn i loggen som läsbar svenska ("preferredContact" → "kontaktväg"). Okända namn visas som de är. */
export const fieldWord = (code: string): string => FIELD_WORD[code] ?? code;
const WINDOW: Record<string, string> = { rolling_6m: "rullande 6 månader", since_start: "sedan avtalsstart", month: "per månad", rolling_3m: "rullande 3 månader" };
const VALUE_BY_KEY: Record<string, Record<string, string>> = {
  parseMethod: { template: "Word-mall", ai: "AI", manual: "manuellt", freetext: "fritext" },
  source: { email: "e-post", portal: "portalen", phone: "telefon", manual: "manuellt", auto: "automatiskt (regeln)" },
  decision: { approved: "godkänt", rejected: "avslaget" },
  channel: { email: "e-post", sms: "SMS", portal: "portalen", app: "appen", brev: "brev", letter: "brev", outside_portal: "utanför Miljonmatch", phone: "telefon", other: "annan väg", telavox: "SMS via Telavox" },
  window: WINDOW,
  // Kontaktlistan (Karims beslut 2026-12-09).
  selection: { pagaende: "pågående och pausade", bekraftade: "bekräftade som inte har startat", alla: "bekräftade, pågående och pausade" },
  scope: { mina: "mina ärenden", alla: "alla ärenden i avtalet" },
  by: { customer: "kommunen", coach: "coachen", system: "systemet", registered_by_mb: "kommunen (registrerat av Miljonbemanning)" },
  how: { möte: "på ett möte", brev: "med brev eller e-post", telefon: "på telefon", annat: "på annat sätt" },
  via: {
    grupp: "grupp", niva: "nivå", omrade: "yrkesområde", enskilda: "enskilda deltagare", portal: "portalen", mejl: "mejl (registrerat av Miljonbemanning)",
    intake_coach: "avtalets intagsansvarige",
  },
  weekdays: { "1": "måndag", "2": "tisdag", "3": "onsdag", "4": "torsdag", "5": "fredag" },
  fileKind: { order: "bilaga till beställningen", participant: "fil på deltagarkortet" },
  // Delmålen (Karims beslut 2026-11-11).
  evidenceKind: { activity: "tillfälle", check_in: "mötesrapport", case_note: "anteckning" },
  direction: { up: "upp", down: "ned" },
  stepItems: STEP_ITEM_LABEL,
  // Varför månadsbedömningen inte godkändes automatiskt (Karims beslut 2026-12-03, HOLD_REASONS i src/core/auto-approve.ts).
  reasons: {
    overall_status: "samlad status saknas", incomplete: "ett område saknar observation", ai_without_consent: "AI-text utan samtycke till AI",
    source_refs: "texten hänvisar till underlaget", needs_review: "AI-text märkt kontrollera",
    evidence: "AI-nivå utan citat i underlaget", pnr: "personnummer i texten", sensitive: "känsliga ord i texten",
  },
  mimeType: {
    "application/pdf": "PDF", "application/msword": "Word", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
    "image/jpeg": "bild (JPEG)", "image/png": "bild (PNG)", "image/heic": "bild (HEIC)",
  },
  method: { email_otp: "e-post och engångskod", entra: "Microsoft Entra ID" },
  role: { handlaggare: "handläggare", chef: "chef", admin: "systemadmin", avtalsansvarig: "avtalsansvarig", samordnare: "samordnare", coach: "coach", handledare: "handledare", ekonom: "ekonom" },
  toRole: { samordnare: "samordnare", avtalsansvarig: "avtalsansvarig", chef: "chef", coach: "coach", kommun_handlaggare: "kommunens handläggare", kommun_enhetschef: "kommunens enhetschef" },
  from: { kommun_handlaggare: "handläggare", kommun_enhetschef: "enhetschef" },
  to: { kommun_handlaggare: "handläggare", kommun_enhetschef: "enhetschef" },
  language: { sv: "svenska", en: "engelska", ar: "arabiska", so: "somaliska" },
  right: { uppgift: "rätt arbetsuppgift", handledning: "rätt handledning", timing: "rätt tidpunkt", uppfoljning: "rätt uppföljning" },
  format: { csv: "CSV", xlsx: "Excel", pdf: "PDF", sie: "SIE", peppol: "Peppol" },
  table: { alla: "alla flikar", resultat: "resultat", progression: "progression", handelser: "händelser", avslut: "avslut", faltbeskrivning: "fältbeskrivning" },
  reason: {
    step3_rejected: "kommunen avslog steg 3", columns_changed: "kolumnerna har ändrats – schemaversionen behöver höjas", column_missing: "en kolumn finns inte längre", too_large: "filen blev för stor",
    unlinked_24h: "uppladdad men inte skickad inom 24 timmar", retention: "gallring efter avslut eller avböjande (regeln togs bort 2026-10-08)", removed: "borttagen",
    unconfirmed_24h: "uppladdningen blev aldrig klar inom 24 timmar",
    orphan: "fil i lagringen utan bilaga (avstämning)", first_meeting_rebooked: "första mötet bokades om – ny version av orderbekräftelsen",
    // Starta insatsen före det bokade första mötet (Karims beslut 2026-11-09): mötet flyttades till startdagen.
    came_earlier: "deltagaren kom före det bokade mötet – första mötet flyttades till startdagen",
    // Boka nytt första möte efter att deltagaren inte kom (Karims beslut 2026-11-27): inget till kommunen.
    after_no_show: "nytt första möte efter att deltagaren inte kom – orderbekräftelsen står kvar",
    // Intagsansvarig (Karims beslut 2026-11-09): avtalet står utan intagsansvarig när rollen coach tas bort eller kollegan spärras.
    role_removed: "rollen coach togs bort", blocked: "kollegan spärrades",
    // Delmålen vid start (Karims beslut 2026-12-02).
    start: "insatsen startade", start_date: "startdatumet ändrades",
  },
  // "customer" och "kommun" finns bara i loggrader före 2026-10-07 (kommunens chef är borttagen).
  sharingFrom: { private: "Bara ägaren", mb: "Miljonbemanning i avtalet", customer: "Kommunens chef", __new: "Ny rapport" },
  sharingTo: { private: "Bara ägaren", mb: "Miljonbemanning i avtalet", customer: "Kommunens chef" },
  visibility: { private: "Bara ägaren", mb: "Miljonbemanning i avtalet", customer: "Kommunens chef" },
  audience: { mb: "Miljonbemanning", kommun: "Kommunens chef" },
  output: OUTPUT_LABEL,
  dataset: DATASET_LABEL,
  split: SPLIT_LABEL,
  groupBy: DIMENSION_LABEL,
  measures: MEASURE_LABEL,
};
/** En orsakskod i loggen som läsbar svenska ("unconfirmed_24h" → "uppladdningen blev aldrig klar inom 24 timmar"). Okända visas som de är. */
export const reasonWord = (code: string): string => VALUE_BY_KEY.reason[code] ?? code;
const AI_KIND: Record<string, string> = {
  parse_email: "tolka mejl", transcribe_extract: "transkribering och utkast", extract_notes: "utkast från anteckningar", extract_teams: "utkast från Teams-transkript",
  report_summary: "sammanfattning till rapport", monthly_draft: "utkast till månadsbedömning",
};
/** Delmålets läge i loggen (case_progress_goal.achieved och .undone – från och till). */
const GOAL_STATE_WORD: Record<string, string> = { none: "inte påbörjat", training: "tränar", achieved: "uppnått" };
const STATUS_WORD: Record<string, string> = {
  open: "öppen", closed: "stängd", action_plan: "åtgärdsplan", handled: "hanterat", accepted: "accepterat", declined: "avböjt", protected: "skyddade personuppgifter", other: "övrigt",
  linked: "kopplat", received: "mottaget", acknowledged: "ordererkänt", draft: "utkast", approved: "godkänd", delivered: "levererad", succeeded: "klar", failed: "fel", given: "givet",
  revoked: "återkallat", active: "pågår", paused: "pausad",
};

export type AuditEntryLike = { action: string; entity: string; entityId: string | null; details: Record<string, unknown> };

/** Uppslag som hanteraren skickar in. Deltagare visas aldrig med namn – bara ärendenummer. */
export type AuditLookups = {
  /** Namn på en användare (MB eller kommun), null om id:t inte är en användare. */
  userName(id: string): string | null;
  /** Ärendenummer för ett ärende-id, null om det inte finns. */
  caseNumber(id: string): string | null;
  /** Nyckeltalets etikett i avtalets konfiguration. */
  kpiLabel(key: string): string | null;
  /** Mallens namn (mallkatalogen). */
  templateLabel(key: string): string;
};

function kindWord(a: AuditEntryLike, s: string): string {
  if (a.action === "ai.run" || a.entity === "ai_run") return AI_KIND[s] ?? s;
  if (a.action === "case.first_meeting_no_show") return NO_SHOW_KIND_LABEL[s as FirstMeetingNoShowKind] ?? s;
  if (a.action === "event.added") return eventLabel(s);
  if (String(a.action).startsWith("report.") || a.entity === "report") return reportKindLabel(s);
  return AI_KIND[s] ?? (reportKindLabel(s) !== s ? reportKindLabel(s) : eventLabel(s) !== s ? eventLabel(s) : s);
}

function fmtDetail(k: string, v: unknown, a: AuditEntryLike, l: AuditLookups): string {
  if (v === true) return "Ja";
  if (v === false) return "Nej";
  if (Array.isArray(v)) return v.map((x) => fmtDetail(k, x, a, l)).join(", ");
  if (v && typeof v === "object") return Object.entries(v).map(([kk, vv]) => `${(DETAIL_KEY[kk] ?? FIELD_WORD[kk] ?? kk).toLowerCase()} ${fmtDetail(kk, vv, a, l)}`).join(", ");
  const s = String(v);
  // Synpunkter i testmiljön: typ, hur viktigt och status med samma etiketter som dialogen (src/features/synpunkter/model.ts).
  if (a.entity === "feedback") {
    if (k === "type") return typeLabel(s);
    if (k === "priority") return prioLabel(s);
    if (k === "from" || k === "to") return statusLabel(s);
  }
  // Rapportbyggarens mallar (nycklar i koden) – inte utskickens mallar.
  if (k === "template" && (a.entity === "saved_report" || a.action === "export.saved_report")) return templateFor(s)?.name ?? s;
  if (k === "template") return l.templateLabel(s);
  if (["fields", "checked", "missing"].includes(k)) return FIELD_WORD[s] ?? s;
  if (k === "kind") return kindWord(a, s);
  if (k === "kpi") return l.kpiLabel(s) ?? s;
  if (k === "bytes" && Number.isFinite(Number(s))) return fileSizeText(Number(s));
  if (k === "endReason") return endReasonLabel(s);
  if (k === "status" && (a.action === "attendance.registered" || a.action === "attendance.registered_all")) return attLabel(s);
  if (k === "status") return STATUS_WORD[s] ?? s;
  if ((k === "from" || k === "to") && a.entity === "case_progress_goal") return GOAL_STATE_WORD[s] ?? s;
  if (k === "audience" && GROUP_ENTITIES.has(a.entity)) return AUDIENCE_WORD[s] ?? s;
  if (VALUE_BY_KEY[k]?.[s]) return VALUE_BY_KEY[k][s];
  if (/^(u|k)-[a-z]+$/.test(s)) return l.userName(s) ?? "–";
  if (/^case-\d+$/.test(s)) return l.caseNumber(s) ?? s;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return fmtDateTime(s);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fmtDate(s);
  if (/^\d{4}-W\d{2}$/.test(s)) return fmtWeekKey(s);
  if (/^\d{4}-\d{2}$/.test(s) && (k === "month" || k === "effectiveMonth" || k === "previousEffectiveMonth" || k === "droppedMonths" || (a.action.startsWith("export.") && (k === "from" || k === "to")))) return monthName(s);
  return s;
}

/** Långa listor som visas som antal i loggtabellen ("74 rapporter") och i sin helhet i detaljvyn. */
const COUNTED: Record<string, [string, string]> = {
  columns: ["kolumn", "kolumner"], reportIds: ["rapport", "rapporter"], measures: ["mått", "mått"],
  activityIds: ["tillfälle", "tillfällen"], attendanceIds: ["närvaropost", "närvaroposter"], skippedActivityIds: ["tillfälle", "tillfällen"], caseIds: ["ärende", "ärenden"],
  skippedCaseIds: ["ärende", "ärenden"], groupingIds: ["nivå eller grupp", "nivåer eller grupper"],
  addedCaseIds: ["ärende", "ärenden"], removedCaseIds: ["ärende", "ärenden"], groupActivityIds: ["tillfälle", "tillfällen"],
  removedActivityIds: ["tillfälle", "tillfällen"], removedAutoAttendanceIds: ["närvaropost", "närvaroposter"], keptActivityIds: ["tillfälle", "tillfällen"],
  removedReportIds: ["rapport", "rapporter"], removedAssessmentIds: ["bedömning", "bedömningar"], removedPlanIds: ["plan", "planer"], correctionReportIds: ["rapport", "rapporter"],
  ids: ["rad", "rader"], goalIds: ["delmål", "delmål"], order: ["delmål", "delmål"], keptGoalIds: ["delmål", "delmål"], skippedGoalIds: ["delmål", "delmål"],
  movedGoalIds: ["delmål", "delmål"], achievedGoalIds: ["delmål", "delmål"],
  personIds: ["person", "personer"],
};
/** Detaljernas namn för födelseåren (Karims beslut 2026-11-25) – bara för den åtgärden: id:n och antal, aldrig år eller nummer. */
const BIRTH_YEAR_DETAIL: Record<string, string> = { personIds: "Personer", count: "Ifyllda", skipped: "Kunde inte läsas" };
/** Gruppaktiviteternas målgrupp (audience) – samma nyckel som rapportbyggarens visning, så ordet beror på objektet. */
const GROUP_ENTITIES = new Set(["group_activity", "group_activity_series"]);
const AUDIENCE_WORD: Record<string, string> = { level: "nivå", area: "yrkesområde", manual: "inbjudna för hand" };
const keyLabel = (k: string, a: AuditEntryLike): string =>
  a.action === "person.birth_year_backfilled" && BIRTH_YEAR_DETAIL[k] ? BIRTH_YEAR_DETAIL[k] :
  k === "audience" && GROUP_ENTITIES.has(a.entity) ? "Målgrupp" : k === "changeId" && a.action === "case.start_date_changed" ? "Ändring" :
  k === "source" && a.entity === "bonus_claim" ? "Skapat" : k === "source" && a.entity === "case_progress_goal" ? "Källa" : DETAIL_KEY[k] ?? cap(FIELD_WORD[k] ?? k);

/**
 * Detaljerna i en loggrad som läsbar text: "Tolkning: Word-mall · Kanal: e-post". full = hela listorna (detaljvyn) i stället
 * för antal (tabellen).
 */
export function detailText(a: AuditEntryLike, l: AuditLookups, opts: { full?: boolean } = {}): string {
  // En ny sparad rapport som delas direkt: "Delning före: Ny rapport" (värdet null visas annars inte).
  const x = a.action === "saved_report.shared" && a.details?.sharingFrom === null ? { ...a.details, sharingFrom: "__new" } : (a.details ?? {});
  if (a.action === "org_rule.updated" && isSnapshot(x.from) && isSnapshot(x.to)) return ruleDiffText(x.from, x.to);
  return Object.entries(x)
    .filter(([k, v]) => v != null && v !== "" && k !== "caseId" && k !== "editSession" && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => {
      const counted = COUNTED[k];
      const text = counted && Array.isArray(v) && !opts.full ? `${v.length} ${v.length === 1 ? counted[0] : counted[1]}` : fmtDetail(k, v, a, l);
      return `${keyLabel(k, a)}: ${text}`;
    })
    .join(" · ");
}

/** Har loggraden listor som tabellen visar som antal (och som detaljvyn visar i sin helhet)? */
export const hasFullDetail = (a: Pick<AuditEntryLike, "details">): boolean => {
  const x = a.details ?? {};
  return Object.keys(COUNTED).some((k) => Array.isArray(x[k]) && (x[k] as unknown[]).length > 0);
};

/** Hela detaljtexten när den skiljer sig från tabellens (listor som visas som antal), annars null. */
export function detailFullText(a: AuditEntryLike, l: AuditLookups): string | null {
  if (!hasFullDetail(a)) return null;
  return detailText(a, l, { full: true });
}

// ---------------------------------------------------------------- Interna regler (ändringshistorik)
/** Ögonblicksbild av reglerna för påminnelser och eskalering (sparas i revisionsloggen före och efter en ändring). */
export type RuleSnapshot = { remind: number; esc: number; to: string[]; channels: string[]; assign: string[] };
const isSnapshot = (v: unknown): v is RuleSnapshot => !!v && typeof v === "object" && "remind" in v && "esc" in v;

const ESC_WORD: Record<string, string> = { chef: "chef/controller", avtalsansvarig: "avtalsansvarig", samordnare: "samordnare" };
export const escWord = (r: string): string => ESC_WORD[r] ?? r;
export const weeksWord = (n: number): string => (n === 1 ? "1 vecka" : `${n} veckor`);
const chWord = (c: string) => (c === "app" ? "appen" : "e-post");

/** "Påminnelse efter 1 vecka → 2 veckor; mottagare chef/controller → chef/controller, avtalsansvarig". */
export function ruleDiffText(a: RuleSnapshot, b: RuleSnapshot): string {
  const parts: string[] = [];
  if (a.remind !== b.remind) parts.push(`påminnelse efter ${weeksWord(a.remind)} → ${weeksWord(b.remind)}`);
  if (a.esc !== b.esc) parts.push(`eskalering efter ${weeksWord(a.esc)} → ${weeksWord(b.esc)} i rad`);
  if (a.to.join() !== b.to.join()) parts.push(`mottagare ${a.to.map(escWord).join(", ")} → ${b.to.map(escWord).join(", ")}`);
  if (a.channels.join() !== b.channels.join()) parts.push(`kanaler ${a.channels.map(chWord).join(" och ")} → ${b.channels.map(chWord).join(" och ")}`);
  if ((a.assign ?? []).join() !== (b.assign ?? []).join()) parts.push(`kanaler vid tilldelning → ${(b.assign ?? []).map(chWord).join(" och ")}`);
  return parts.length ? cap(parts.join("; ")) : "Inga ändringar";
}

// ---------------------------------------------------------------- Bakgrundsjobb
export const JOB_NAME: Record<string, string> = {
  inbox: "Läs avrop@-inkorgen", auto_attendance: "Registrera närvaro automatiskt", weekly: "Publicera veckorapporter", att_remind: "Påminnelser om närvaroregistrering", progress: "Progressionspåminnelser",
  audio: "Radera ljud efter transkribering", transcripts: "Radera råtranskript", kpi: "Beräkna nyckeltal", retention: "Gallring enligt PUB-avtalet",
};
export const JOB_KEYS = ["inbox", "auto_attendance", "weekly", "att_remind", "progress", "audio", "transcripts", "kpi", "retention"] as const;
export type JobKey = (typeof JOB_KEYS)[number];

/** Visningar och exporter som chef/controller stickprovar i första hand (SPEC §10). */
export const VIEW_ACTIONS = [
  "case.view", "pnr.revealed", "report.view", "transcript.view", "saved_report.viewed", "group_activity.view",
  // Den interna månadsrapporten (Karims beslut 2026-11-18) – visning och nedladdning.
  "monthly_overview.viewed", "monthly_overview.downloaded",
  // Redovisningsunderlaget för bonus (Karims beslut 2026-11-04) – visning och nedladdning.
  "bonus_claim.underlag_viewed", "bonus_claim.underlag_downloaded",
] as const;
