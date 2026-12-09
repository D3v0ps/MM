# Databasen – migrationer, RLS och seed (Supabase/Postgres)

Allt här verifieras lokalt i PGlite (Postgres i processen) med `npx vitest run src/data/supabase/rls-parity.test.ts`.
Supabase-projekten (staging och produktion, båda i **eu-north-1 Stockholm**) skapas av samordnaren.

## Filer

| Fil | Innehåll |
|---|---|
| `migrations/0001_grund.sql` | Tidszon, schemat `mm`, `holidays`, `organizations`, `contracts`, `contract_areas`, `price_items` |
| `migrations/0002_anvandare.sql` | `profiles`, `memberships`, `app_settings`, `tester_sessions`, `login_attempts`; `mm.current_profile_id()`, `mm.current_role()`, `mm.my_contract_ids()` …; vyn `contracts_public`; `public.current_actor()` |
| `migrations/0003_arenden.sql` | `buyer_references`, `persons`, `cases`, `case_status_history`, `case_counters`, `case_team`; `mm.case_access(case_id)` (port av `caseAccess`), `mm.next_case_number()` |
| `migrations/0004_avrop.sql` | `inbound_emails` + privat bucket `inbound-emails` |
| `migrations/0005_coachning.sql` | Kartläggning, aktiviteter, närvaro, avstämningar, månadsbedömningar och -planer, händelser, avvikelser, samtycken, arbetsgivare, praktik |
| `migrations/0006_rapporter.sql` | `reports` (+ privat bucket `reports`), `messages`, `user_notifications`, `notification_reads`, `tasks`, `outbound_messages`, `case_seen` |
| `migrations/0007_uppfoljning.sql` | `contract_deviations`, `alerts`, `alert_acks`, `deadlines`, `kpi_snapshots`, `pulse_invites`, `pulse_responses`, `bonus_claims` |
| `migrations/0008_fakturering.sql` | `billing_runs`, `invoice_drafts`, `invoice_lines`, `billing_week_approvals`, `invoice_credits`, `fortnox_runs`, `integrations` |
| `migrations/0009_drift.sql` | `jobs` + `mm.claim_jobs()`, `ai_runs`, `ai_field_decisions`, `audit_log` (append-only), `org_settings`, `template_versions`, `log_checks`, `demo_tags` |
| `migrations/0010_testdata.sql` | `mm.reset_test_data(p_demo_epoch)` (och `public.reset_test_data` för `.rpc`): tömmer appens tabeller inför "Läs in testdata på nytt". Bara testmiljön, bara service role |
| `migrations/0011_hardning.sql` | Härdning enligt Supabases rådgivare: fast `search_path` på `mm`-funktionerna som saknade det, index på främmande nycklar utan index |
| `migrations/0012_inloggningsgrans.sql` | `mm.login_attempt_gate()` (och `public.login_attempt_gate` för `.rpc`): inloggningens gränser kontrolleras och försöket registreras i samma transaktion, med lås per adress och IP. Bara service role |
| `migrations/0013_arenden_vy.sql` | Vyn `cases_public`: detaljerna (plats, mötestider, bakgrund) döljs i skyddade ärenden (`restricted`) och för ekonomen (`billing`). Direkt läsning av `cases` bara kolumnen `id` |
| `migrations/0014_kvittenser.sql` | Triggrar på `reports` och `messages`: kommunens kvittens ändrar bara `opened_at`/`opened_by`, läskvittot bara `read_by`/`read_at` |
| `migrations/0015_rost.sql` | Röstinspelning (SPEC §8, `docs/PLAN-ROST.md`): `voice_links` (deltagarens länk `/rost/:token`, bara tokenhash), `participant_voice_notes`, `audio_uploads` (spåret – aldrig ljudet) + privat bucket **`ljud`** (högst 25 MB, bara ljud, inga policyer på `storage.objects`) |
| `migrations/0016_puls_unik.sql` | Unik nyckel på `pulse_responses.invite_id` – ett svar per pulslänk, även när två svar kommer samtidigt (ersätter indexet från 0007) |
| `migrations/0017_synpunkter.sql` | Synpunkter i testmiljön ("Lämna synpunkt", beslut 2026-10-01): `feedback` och `feedback_replies`. Bara inloggade testare i testmiljön läser och skriver (`mm.auth_is_tester()`), nya rader i eget namn, i en synpunkt ändras bara status (triggern `feedback_protect_columns`), ingen tar bort. `path` är alltid en egen sökväg (aldrig `//värd/…`). `submitted_at` = riktig tid, sätts alltid av databasen (triggern `feedback_submitted_at`) – listan sorteras på den, eftersom testklockan börjar om. `mm.reset_test_data()` ersätts så att synpunkterna inte töms |
| `migrations/0018_rapportutkast.sql` | Rapportutkast som skapas automatiskt (rapporter steg 1): unika index på `reports` per avtal + mottagare/ärende + period (`previous_id is null`), så att två samtidiga körningar inte skapar dubbletter. Inga nya tabeller, RLS oförändrad |
| `migrations/0019_anteckningar.sql` | Fria anteckningar i deltagarkortet (rapporter steg 2, SPEC §7.18): `case_notes`. Läses som coachanteckningar (full eller team, aldrig ekonom eller kommunen – inte heller med `seesCoachNotes`), `audience = 'full'` bara med full åtkomst. Ny rad av den som arbetar i ärendet (`mm.work_on`) i eget namn och i ärendets avtal; ändras av författaren; döljs (`removed_at`, `removed_by`) av författaren eller av samordnare/avtalsansvarig med full åtkomst. Triggern `case_notes_protect_columns`: avtalet vid insert, en borttagen anteckning är låst, en ändring måste ändra något, ärende/avtal/författare/tid ändras aldrig, den som inte är författaren ändrar bara `removed_at`/`removed_by`. Ingen delete-policy och ingen delete-rättighet. `mm.case_contract_id()` |
| `migrations/0020_progressionsgranser.sql` | Datamigration (rapporter steg 2): `progression.clearFromLevel` och `anyFromLevel` läggs in i befintliga avtal, utlästa ur avtalets egen `progression.statDefinition` (">= N"). Idempotent, ofarlig för en äldre version av appen |
| `migrations/0021_sparade_rapporter.sql` | Rapportbyggarens sparade rapporter (rapporter steg 4, SPEC §7.11 k): `saved_reports`. Läses av samordnare, avtalsansvarig och chef i avtalet (egna och delade – också arkiverade, eftersom `update … select` läser tillbaka raden; hanterarna visar bara `archived_at is null`) och av kommunens chef (bara `visibility = 'customer'`, inte arkiverade, avtalet i `mm.individual_report_contract_ids()`). Ny rad i eget namn (`owner_id = mm.current_profile_id()`); `customer` bara av avtalsansvarig. Ändras av ägaren eller (när raden inte är privat) avtalsansvarig; en rad delad med kommunen bara av avtalsansvarig; avtalsansvarig gör aldrig någon annans rapport privat. Triggern `saved_reports_protect_columns`: en ändring måste ändra något; avtal, ägare och skapad-tid ändras aldrig; `updated_*`/`archived_*` parvis i eget namn; ändras `visibility` sätts `shared_*` i eget namn (värdena får vara desamma – minutprecision); `shared_*` bara med `visibility`; bara ägaren ändrar titel och definition (tillägg 2026-10-02). Ingen delete-policy och ingen delete-rättighet |
| `migrations/0028_mejlbilagor.sql` | Mejlinläsningens bilagor (beslut 4c, 2026-10-08): `case_attachments.uploaded_by` får vara `system` för bilagor ur mejl till avrop@ som inläsningsjobbet (`inbox_import`) sparar innan ärendet finns – främmande nyckeln till `profiles` tas bort, kolumnen obligatorisk, RLS oförändrad. Idempotent. (0022–0027: se `docs/DRIFT.md` avsnitt 1.4 och ström A) |
| `migrations/0032_kontaktvag.sql` | Kontaktväg på deltagarkortet (coachmötet 2026-10-09): `mm.person_write` ger också systemadministratören skrivrätt till personen med full åtkomst till ett av personens ärenden, och triggern `persons_admin_contact_only` begränsar hen till kontaktuppgifterna (`preferred_contact`, `phone`, `email`, `address`). Samordnare, avtalsansvarig och coach oförändrade. Idempotent |
| `migrations/0037_deltagarfiler.sql` | Filer på deltagarkortet (Karims beslut 2026-10-29): `case_attachments.kind` (`order` – standard, alla befintliga rader – eller `participant`) och `category` (`cv`, `personligt_brev`, `betyg_intyg`, `ovrigt`; null för beställningens bilagor) med kontroller (en deltagarfil har alltid typ och ärende). Policyn `case_attachments_select` skrivs om: kommunens handläggare läser bara `kind = 'order'`, samordnare, avtalsansvarig och coach med full åtkomst båda slagen, aldrig ekonom, chef, admin eller deltagare. Skrivs fortfarande bara av servern (service role). Idempotent, appliceras före koden (`docs/DRIFT.md`, "Migration 0037") |
| `migrations/0039_bonus.sql` | Bonussteg 1–5 (Karims beslut 2026-11-04, SPEC §7.17): `bonus_claims` får bonussteg, läge (suggested/submitted/approved/rejected/withdrawn), källa, händelse, steg 3-anspråket, verifiering, checklista och det frysta redovisningsunderlaget – aldrig belopp (`amount_ore` alltid null) eller dokument. Ett anspråk som räknas per ärende och steg (partiellt unikt index). `bonus_claim_decisions` (kommunens beslut, append-only för alla roller, ett per anspråk – portal av handläggaren som beställde, eller mejl) ändrar anspråket i samma transaktion, och ett avslag av steg 3 återtar steg 4 och 5 som bygger på det. Ett beslutat eller återtaget anspråk ändras aldrig, inte heller av service role. Övergångarna i triggern `bonus_claims_guard`. Kommunen läser bara skickade och beslutade anspråk. `invoice_lines.bonus_claim_id` (en rad per bonussteg på bonusfakturan) och `mm.customer_safe_config` utan bonusens tak. Vyn `bonus_claims_public` (som `cases_public`): ekonomen läser anspråken utan underlag, kommentar, checklista, verifieringens typ och motivering; direkt i tabellen läser inloggade bara id, ärende, avtal, steg och läge. Idempotent, appliceras före koden (`docs/DRIFT.md`, "Migration 0039 och prislistan") |
| `migrations/0040_uteblivet_forsta_mote.sql` | Deltagaren kom inte till första mötet (Karims beslut 2026-11-09, SPEC §7.4): `first_meeting_no_shows` – ärendet, avtalet, mötet (`meeting_at` = ärendets första möte), slaget (uteblev/giltig), orsaken (krävs vid giltig frånvaro, högst 300 tecken), vem och när; unik på ärende och möte. Internt: läses av Miljonbemanning med åtkomst full eller team – aldrig kommunen eller ekonomen; skapas av den som arbetar i ärendet i eget namn. Triggern `first_meeting_no_shows_check` för alla roller (bekräftat ärende utan startdatum, ärendets första möte, mötets tid har varit; för inloggade bara den som arbetar i ärendet – annars ett och samma nekande – och aktuell tid). Ändras aldrig; raderas bara av service role (gallring), ingen truncate. Triggern `cases_start_date_no_show_guard` på `cases`: inget startdatum så länge ärendets första möte är registrerat (alla roller, också Ändra startdatum). Ingen närvaro och inga tillfällen – inget fakturerar raden; nyckeltalet Första möte inom en vecka läser bara mötets tid (det första bokade mötet). Idempotent, appliceras före koden (`docs/DRIFT.md`, "Migration 0040") |
| `manual/2026-11-bonus-botkyrka.sql` | **Körs en gång för hand efter Karims ja**, efter 0039 och koden – ingen migration: bonusstegens fem prisrader och avsnittet `bonus` i Botkyrkas avtalskonfiguration, med rader i revisionsloggen utan belopp. Tål att köras igen (`src/data/supabase/manual-bonus.test.ts`) |
| `migrations/0041_intagsansvarig.sql` | Intagsansvarig tar emot nya beställningar (Karims beslut 2026-11-09, SPEC §4 och §7.4): `contracts.intake_coach_id` (nullbar, `profiles` med `on delete set null`; tom = samordnaren tar emot, som förut). Triggern `contracts_intake_coach_check` för alla roller (personen har rollen coach i avtalet när kolumnen sätts eller byts). Bara systemadministratören ändrar avtalet (policyn från 0002). Kommunen läser aldrig kolumnen: `mm.visible_contracts()` och vyn `contracts_public` byggs om med kolumnen sist och `null` för kommunens roller. `mm.is_intake_coach(contract_id)` och triggern `cases_accept_guard` på `cases` (för inloggade, before update of status, confirmed_at, contract_id): en beställning som väntar på svar tas emot bara av samordnaren, avtalsansvarig eller avtalets intagsansvarige (i ärendets avtal före ändringen) och avböjs bara av samordnaren eller avtalsansvarig; en beställning som aldrig togs emot tas aldrig emot i efterhand, `confirmed_at` ändras bara när beställningen tas emot, och ärendets avtal (`contract_id`) ändras aldrig av en inloggad. **`grant select (status) on public.cases to authenticated`**: hanterarna tar emot och startar med ett villkor på statusen (`SupabaseRepo.updateIf`), och Postgres kräver läsrätt på kolumnerna i villkoret – utan 0041 nekas Acceptera, Ta emot och Starta insatsen för alla roller. Listan över sådana kolumner är `USER_FILTER_COLUMNS` i `src/data/schema.ts`, prövad mot databasen i `src/data/supabase/villkorade-andringar.test.ts`. Speglas i `policy.ts` (`contracts.guard`, `contracts.project`, `caseAcceptGuard`). Inga rader ändras. Idempotent, lås- och tidsgräns överst – kör hela filen som en transaktion (SQL Editor och CLI gör det; psql alltid med `-1`) |
| `manual/2026-11-intagsansvarig-botkyrka.sql` | **Körs en gång för hand efter Karims ja**, efter 0041 och koden – ingen migration: sätter intagsansvarig i avtalet med avtalsnummer 332026110 till profilen som fylls i på raden FYLL I HÄR (platshållaren `ERSÄTT_MED_PROFILENS_ID` – skriv aldrig ett riktigt id i repot). Vägrar om 0041 saknas, om id:t inte är ifyllt eller om profilen saknas, är spärrad eller inte har rollen coach i avtalet. En rad i revisionsloggen med bara id:n. Tål att köras igen (`src/data/supabase/manual-intagsansvarig.test.ts`). Samma sak går att göra i appen på avtalssidan |
| `migrations/0043_delmal.sql` | Delmål för progressionerna (Karims beslut 2026-11-11, SPEC §7.7 och §7.17): katalogen `progress_goals` per avtal (område ur avtalets `progression.areas`, namn 1–120 tecken, ordning, aktiv, `step_items` – bara kända punkter i steg 1–2) och läget `case_progress_goals` (training eller achieved, källan auto eller manual, dagen, valfritt underlag i ärendet; unikt per ärende och delmål). Katalogen läses av Miljonbemanning i avtalet utom ekonomen och skrivs av avtalsansvarig och systemadministratören – ingen rättighet att ta bort, inte ens för service role. Lägena läses med `mm.case_ids('{full,team}')` och skrivs med `mm.work_on` i eget namn med källan manual; Tränar automatiskt skrivs av servern. Namnet är unikt i området (`progress_goals_label_key`). Delmålen på deltagarens egna tillfällen i `activity_progress_goals` (id = tillfällets id, `on delete cascade`; läses med full- eller teamåtkomst, skrivs med `mm.work_on` i eget namn, ingen delete för inloggade) – inte på `activities`, som kommunen och ekonomen läser. `progress_goal_ids text[] not null default '{}'` på `group_activities` och `group_activity_series` med kontroller (högst 20) och triggrar (delmålen finns i avtalet, de som läggs till är aktiva). Triggrarna prövar inte den som inte får skriva (policyn nekar, 42501). Speglas i `policy.ts` (`progress_goals`, `case_progress_goals`, `activity_progress_goals`, `groupGoalTagsGuard`). Inga befintliga rader, policyer eller rättigheter ändras. Idempotent, lås- och tidsgräns överst |
| `manual/2026-11-delmal-botkyrka.sql` | **Körs en gång för hand efter Karims ja**, efter 0043 och koden – ingen migration: startlistan med 25 delmål (id `pg-<avtalets id>-01 … 25`, samma som `DEFAULT_PROGRESS_GOALS`) i avtalet med avtalsnummer 332026110 och `bonus.stepItemMin` (`{"ansokningshandlingar": 2}`) i avtalskonfigurationen, med rader i revisionsloggen utan namn. Rör inte ett delmål som redan finns. Tål att köras igen (`src/data/supabase/manual-delmal.test.ts`) |
| `migrations/0044_kommun_utan_narvaro.sql` | Kommunen läser inte deltagarnas närvaro, tillfällen eller möten (Karims beslut 2026-11-25, SPEC §4 och §7.0). Policyerna `activities_select`, `activities_update` (using), `attendance_select` och `attendance_update` (using) skrivs om utan åtkomsten `customer`: `mm.case_ids('{full,team,billing}')` – Miljonbemanning och ekonomen som förut. Ändringarnas with check är oförändrad (`mm.work_on(case_id)`; för närvaron också `source = 'manual'`, 0030). `check_ins_select` ändras inte – kommunen har aldrig läst mötesrapporterna (`{full,team}`, inte ekonomen, 0005). Veckorapporterna om närvaro levereras som förut (`reports`, oförändrad) och byggs i ett systemsteg. Speglas i `policy.ts` (`activities.read`, `attendance.read`). Inga rader, kolumner eller rättigheter ändras. Idempotent, lås- och tidsgräns överst – kör hela filen som en transaktion. **Driftordning: koden före eller samtidigt med 0044** (docs/DRIFT.md) |
| `migrations/0046_kommundel.sql` | Kommundel i beställningen (Karims beslut 2026-11-25, SPEC §6.1 och §7.11 e och l): `cases.home_district` (nullbar text, kontrollen `cases_home_district_format` `^[a-z][a-z0-9_]{0,39}$` – nyckeln i avtalets `districts`, inga kommundelar i databasen). Triggern `cases_district_guard` (före ändring av `home_district`, bara inloggade): samordnaren, avtalsansvarig och coachen ändrar när som helst; kommunens handläggare bara medan ärendet har status received eller acknowledged (med flit vidare än yrkesområdet); alla andra nekas med 42501, också ekonomen. `mm.visible_cases()` och `cases_public` byggs om med kolumnen sist – null för ekonomen och för skyddade ärenden utan full åtkomst. Speglas i `policy.ts` (`caseDistrictGuard`, formatet i `cases`-spärren, kolumnen dold i `project`). Inga rader eller rättigheter ändras. Idempotent, lås- och tidsgräns överst – kör hela filen som en transaktion. **Driftordning: 0046 före koden** (docs/DRIFT.md) |
| `manual/2026-11-kommundelar-botkyrka.sql` | **Körs en gång för hand**, efter 0046 och koden – ingen migration: `districts` (tre områden, tio kommundelar) och `statistics.ageGroups` (sex åldersgrupper) i avtalet med avtalsnummer 332026110, samma som `BOTKYRKA_CONFIG`; `onRequestMaxPerYear` och `free` behålls. Vägrar om 0046 saknas eller om avtalet inte finns exakt en gång. En rad i revisionsloggen (`contract.config_updated`, bara avsnitten och antal) när något ändrats. Tål att köras igen (`src/data/supabase/manual-kommundelar.test.ts`) |
| `manual/2026-11-fodelsear.sql` | **Körs en gång för hand**, efter 0046 och koden – ingen migration: lägger jobbet `birth_year_backfill` (`job-birth_year_backfill-2026-11`) i kön och lägger tillbaka misslyckade jobb av slaget. Jobbet fyller i `persons.birth_year` ur personnumret på servern, 100 personer per körning, skriver aldrig över ett år och loggar id:n och antal per 50 personer (och antalet nummer som inte gick att läsa). Saknas nyckeln för personnummer misslyckas jobbet utan nya försök; filen lägger tillbaka det. En rad i revisionsloggen (`job.run_manual`, bara antal). Tål att köras igen (`src/server/jobs/birth-year-db.test.ts`) |
| `migrations/0048_teknisk_kompetens.sql` | Teknisk kompetens är en punkt i steg 2 (Karims beslut 2026-12-01, SPEC §7.17): kontrollen `progress_goals_step_items_check` skapas om med `teknisk_kompetens` tillagd (samma lista som `STEP_ITEMS` och `policy.ts`). Bara vidare – inga rader, policyer eller rättigheter ändras, och koden från före 0048 fungerar som förut. Körs före koden. 0043 får inte köras ensam igen efter 0048 (den skapar kontrollen utan punkten) – kör i nummerordning. Idempotent, lås- och tidsgräns överst och återställda sist (`src/data/supabase/migration-0048.test.ts`) |
| `migrations/0054_kommunens_enhetschef.sql` | Rollen Kommunens enhetschef (Karims beslut 2026-12-02, SPEC §4): `mm.customer_roles()` får `kommun_enhetschef`; `mm.case_access_level` ger henne `customer` i alla ärenden i avtalet; skrivningar (ärendet, personen, meddelanden, läskvitton, `case_seen`, bonusbeslut) bara i egna beställningar; `reports_select`/`reports_update` läser alla levererade rapporter i avtalet och kvitterar bara rapporter till henne; triggrarna `guard_case_area` och `guard_case_district` och `case_attachments_select` gäller kommunens båda roller; avtalsansvarig bjuder in, ändrar och tar bort bara handläggare (memberships). Ärendet fryses för kommunens båda roller: `cases_update` bara på en egen beställning, ny trigger `cases_customer_guard` (bara beställarens kontaktuppgifter – kommundelen och yrkesområdena via sina egna spärrar – allt annat 42501) och `mm.case_write_check` (en ny beställning gäller en ny person). Inga tabeller, kolumner, rader eller rättigheter ändras. Handläggarens läsning och allt som appen skriver är oförändrat – det som stängs är skrivningar som bara gick direkt mot databasens API. Körs före koden (docs/DRIFT.md, "Kommunens enhetschef"). Idempotent, lås- och tidsgräns överst och återställda sist (`src/data/supabase/rls-parity.test.ts`) |
| `manual/2026-12-teknisk-kompetens-botkyrka.sql` | **Körs en gång för hand efter Karims ja**, efter 0048 och koden – ingen migration: delmålet `pg-c-bot-27` i avtalet med avtalsnummer 332026110 räknas mot `teknisk_kompetens` (bara om det saknar punkter), med en rad `progress_goal.updated` i revisionsloggen utan namn. Vägrar utan 0048, avtalet eller delmålet, och när delmålet redan räknas mot andra punkter (fråga Karim). Tål att köras igen (`src/data/supabase/manual-teknisk-kompetens.test.ts`) |
| `manual/2026-12-delmal-uppdelning-botkyrka.sql` | **Körs en gång för hand, efter koden** (när den är mergad och driftsatt; Karims ja till namnen och punkterna 2026-12-09, SPEC §13 fråga 55) – ingen migration; 0048 och filen för teknisk kompetens är redan körda i produktionen (`docs/DRIFT.md`, "Delmålen delas upp", Karims beslut 2026-12-09): 44 nya delmål `pg-c-bot-29 … 72` i avtalet med avtalsnummer 332026110 (samma som `SPLIT_PROGRESS_GOALS_2026_12_09`; 28 är produktionens, lagt in för hand 2026-12-01), sist i sitt område i listans ordning; punkterna (Karims beslut 2026-12-09): 36–41 räknas mot `teknisk_kompetens`, 50 mot `branschintroduktion`, 63 mot `arbetsgivarnara`, övriga mot ingen punkt. Befintliga delmål, lägen, tillfällen och avtalskonfigurationen rörs inte. En rad `progress_goal.catalog_extended` i revisionsloggen med bara antalet. Alla eller inget: vägrar utan 0048, utan exakt ett avtal (id `c-bot`), när ett område saknas, när något av id:na redan finns och när ett namn redan finns i området – också en andra körning vägrar och ändrar ingenting (`src/data/supabase/manual-delmal-uppdelning.test.ts`) |
| `migrations/0049_yrkesomrade_bytesmanaden.sql` | Ett byte av yrkesområde gäller fakturan och kommunens rapporter från bytesmånaden (Karims beslut 2026-12-02, SPEC beslutet överst och §7.15). Ny funktion `mm.area_change_effective_month(avtal, tid)` – avtalets regel `billing.areaChangeFrom` (bara `next_month` ger månaden efter, annars bytesmånaden – samma standard som `areaChangeFrom` i appen). Kontrollen `mm.check_case_area_change` skrivs om: `effective_month` ska vara avtalets månad, och det nya yrkesområdet ska vara aktivt när bytet skapas eller `to_area` ändras. Alla befintliga byten räknas om efter regeln, med en rad `case.area_change_recomputed` i revisionsloggen per ändrat byte (id:n, månaderna och beslutet). Inga tabeller, policyer eller rättigheter ändras. Körs direkt före koden; tål att köras igen och körs igen om regeln ändras i ett avtal. 0036 får inte köras igen efter 0049 (den lägger tillbaka kontrollen med månaden efter) (`src/data/supabase/migration-0049.test.ts`) |
| `manual/2026-12-yrkesomrade-bytesmanaden-botkyrka.sql` | **Körs en gång för hand**, efter 0049 och koden – ingen migration: sätter `billing.areaChangeFrom = "change_month"` i avtalet med avtalsnummer 332026110 när nyckeln saknas (samma som standarden, så inga byten räknas om), med en rad `contract.config_updated` i revisionsloggen med bara id:n och nyckeln. Vägrar utan 0049, när avtalet inte finns exakt en gång och när nyckeln redan har ett annat värde. Aldrig före koden (den äldre koden validerar avtalskonfigurationen strikt). Tål att köras igen (`src/data/supabase/manual-yrkesomrade-bytesmanaden.test.ts`) |
| `migrations/0050_delmal_vid_start.sql` | Delmålen vid start (Karims beslut 2026-12-02, SPEC beslutet 2026-12-02): `mm.customer_safe_config` skrivs om (`create or replace`) – kommunens version av avtalet (`contracts_public`) saknar `progression.goalsAchievedAtStart`, som 0039 i övrigt. Att servern sätter delmålen till Uppnått med källan auto kräver ingen ändring (0043 tar emot källan auto från service role). Inga tabeller, rader, policyer eller rättigheter ändras. Före avtalskonfigurationen; koden och 0050 i valfri ordning (`docs/DRIFT.md`, "Delmålen vid start"). Idempotent, lås- och tidsgräns överst och återställda sist (`src/data/supabase/migration-0050.test.ts`) |
| `manual/2026-12-delmal-vid-start-botkyrka.sql` | **Körs en gång för hand**, efter koden, 0050 och Karims svar på SPEC §13 fråga 42 – ingen migration (`docs/DRIFT.md`, "Delmålen vid start"). Sätter `progression.goalsAchievedAtStart` (`pg-c-bot-26`, `pg-c-bot-20`, `pg-c-bot-21`) i avtalet med avtalsnummer 332026110 och fyller i de startade ärendena som regeln: Uppnått med källan `auto`, `set_by` system och startdatumet, Tränar uppgraderas, Uppnått och ångrade delmål rörs aldrig; `start_done` per ifyllt ärende och `start_deferred` för ärenden vars startdatum inte har kommit. Revisionsloggen bara med id:n och datum. Vägrar utan 0050, avtalet, de tre aktiva delmålen och deras punkter, och när avtalet redan har en annan lista. Kan inte se om koden är driftsatt – den äldre koden nekar nyckeln. Tål att köras igen (`src/data/supabase/manual-delmal-vid-start.test.ts`) |
| `manual/2026-12-manadsrapport-progression-botkyrka.sql` | **Körs en gång för hand**, efter koden – ingen migration (`docs/DRIFT.md`, "Månadsrapportens innehåll"): sätter `progression.reportFromLevel = 3` i avtalet med avtalsnummer 332026110 när nyckeln saknas – månadsrapportens avsnitt 4 visar då bara områdena på nivå 3 (Karims beslut 2026-12-02, "Bara nivå 3"; utan nyckeln alla områden). En rad `contract.config_updated` i revisionsloggen med bara id:n och nyckeln. Inga rapporter, bedömningar eller ögonblicksbilder ändras. Vägrar när avtalet inte finns exakt en gång, saknar progressionsavsnittet eller redan har en annan gräns. Aldrig före koden (den äldre koden validerar avtalskonfigurationen strikt). Tål att köras igen (`src/data/supabase/manual-manadsrapport-progression.test.ts`) |
| `migrations/0056_incitamentsmodellen_faktura.sql` | Incitamentsmodellen i faktureringen (Karims beslut 2026-12-03, SPEC §7.15 och §7.17): `mm.check_invoice_line_kind` och triggern `invoice_lines_bonus_check` skapas om – en bonusrad får stå på månadens (periodiska) faktura eller en bonusfaktura: en debitering (antal över 0) för ett skickat eller godkänt anspråk – på en faktura som registrerats från Fortnox också ett förslag –, en kreditering (antal under 0) för ett avslaget eller återtaget anspråk som är debiterat på en skapad faktura, aldrig antal 0. Triggern körs också när `quantity` ändras. Ny kolumn `invoice_drafts.registered_externally` (standard false, bara periodiska fakturor – kontrollen `invoice_drafts_registered_externally_check` – och aldrig ändrad efter att raden skapats, triggern `invoice_drafts_registered_externally_guard`): en faktura som skapats för hand i Fortnox och registrerats i appen (Karims beslut 2026-12-03, I). Inga rader, policyer eller rättigheter ändras. Körs FÖRE koden (`docs/DRIFT.md`, "Incitamentsmodellen i faktureringen"). Speglas i `policy.ts` (`invoiceLineKindOk`, vakten för `invoice_drafts`), prövas i `src/data/supabase/migration-0056.test.ts` och `rls-parity.test.ts` |
| `manual/2026-12-manuella-fakturor-okt-nov-botkyrka.sql` | **Körs en gång för hand**, efter 0056 och koden och när Karim gett fakturanumren – ingen migration (`docs/DRIFT.md`, "Incitamentsmodellen i faktureringen", steg 3): registrerar oktobers och novembers fakturor, som Karim skapade för hand i Fortnox (Karims beslut 2026-12-03, I och H3), med appens id:n – oktober 2 veckor, november 26 ärenden, 66 veckor och steg 2 i sju ärenden (anspråken slås upp på ärende och steg). Platshållare för de två fakturanumren och Er referens, som fylls i bara i kopian som körs; vägrar tills de är ifyllda. Jämför med appens regel (avtalsområdet för månaden, torsdagsregeln, uppehåll, insatsens datum, veckor på en skapad faktura, priset, anspråken och summorna) och vägrar vid avvikelse. En transaktion, tål att köras igen, revisionsloggen `billing.registered_external` med id:n och antal – aldrig referensen (`src/data/supabase/manual-manuella-fakturor.test.ts`) |
| `manual/2026-12-incitamentsmodellen-faktura-botkyrka.sql` | **Körs en gång för hand**, efter 0056, koden och fakturorna från Fortnox – ingen migration (`docs/DRIFT.md`, "Incitamentsmodellen i faktureringen", steg 4): sätter i avtalet med avtalsnummer 332026110 `bonus.invoiceOn = "submitted"`, `bonus.separateInvoice = false`, `bonus.step1Evidence` (kartläggningen och en månadsbedömning) och `bonus.autoSubmit = true` (Karims beslut 2026-12-03, G) och tar bort `bonus.stepItemActivities` och `bonus.eventActivities` (G2). En rad `contract.config_updated` i revisionsloggen med bara nycklarna. Inga anspråk, fakturor eller fakturarader ändras. Vägrar utan 0056, utan påslagen bonus, när en nyckel har andra värden eller när en bonusfaktura är godkänd men inte skapad. Aldrig före koden. Tål att köras igen (`src/data/supabase/manual-incitamentsmodellen-faktura.test.ts`) |
| `manual/2026-12-aktiviteter-progression-botkyrka.sql` | **Ersatt – körs inte.** Aktiviteterna före progressionsersättning (Karims beslut 2026-12-02) är upphävda av Karims beslut 2026-12-03 (G2, "Nej, delmålet räcker"); filen vägrar alltid och ändrar ingenting (`src/data/supabase/manual-aktiviteter-progression.test.ts`) |
| `manual/2026-12-automatiskt-godkannande-botkyrka.sql` | **Körs en gång för hand**, efter koden, AI-utkasten för november (`redraft_monthly`, klara) och kontrollfilen `manual/2026-12-ai-text-kallhanvisningar-kontroll.sql` – ingen migration (`docs/DRIFT.md`, "Månadsbedömningen godkänns automatiskt", Karims beslut 2026-12-03): sätter `progression.autoApprove = { "workingDay": 3 }` i avtalet med avtalsnummer 332026110 – bara om nyckeln saknas. Vägrar utan exakt ett avtal, utan progressionsavsnittet, med en annan dag och medan `draft_monthly`- eller `redraft_monthly`-jobb ligger i kön eller pågår. Revisionsloggen bara med id:n, nyckeln och dagen. Godkänner ingenting själv – rapportjobbet gör det inom tio minuter. Tål att köras igen (`src/data/supabase/manual-automatiskt-godkannande.test.ts`) |
| `migrations/0057_bestallarrapport_godkannande.sql` | Beställarrapporten godkänns bara av avtalsansvarig och lämnas bara när den är godkänd (granskningen 2026-12-03, SPEC §7.11 e). Triggern `reports_customer_summary_guard` (`mm.guard_customer_summary()`, före insert och update på `reports`, bara inloggade): en ny beställarrapport är ett utkast utan godkännande, leverans och ögonblicksbild; slaget ändras aldrig till eller från beställarrapport; id, avtal, ärende, månad, period, version och föregående version ändras aldrig; ögonblicksbilden får bara tömmas och aldrig i en lämnad rapport (den skrivs av systemsteget); en lämnad rapport förblir lämnad; status approved, `approved_by` och `approved_at` bara av avtalsansvarig i eget namn och aldrig i en lämnad rapport; status delivered och `delivered_at` bara från approved; sammanfattningen bara av avtalsansvarig. Tidigare gav `reports_insert`/`reports_update` samordnaren skrivrätt till hela raden – också till ögonblicksbilden och perioden bakom avtalsansvarigs godkännande. Speglas i `policy.ts` (`customerSummaryWrite`). Inga tabeller, kolumner, rader, policyer eller rättigheter ändras. 0057 och koden i valfri ordning (`docs/DRIFT.md`, "Beställarrapporten godkänns av avtalsansvarig"). Idempotent, lås- och tidsgräns överst och återställda sist (`src/data/supabase/migration-0057.test.ts`, `rls-parity.test.ts`) |
| `seed.sql` | **Genererad** testdata (samma som prototypen) + testarna + testmiljöns inställningar. Ändra aldrig för hand. För lokal Postgres och RLS-testerna (2,9 MB – för stor för MCP) |
| `bootstrap-staging.sql` | **Genererad** startdata för en ny testmiljö (ca 18 kB): organisationer, avtal, avtalsområden, prislistor, helgdagar, de sju testarna och `app_settings`. Idempotent |
| `../scripts/db/columns.ts` | Facit för kolumnerna (kontrolleras mot `src/data/schema.ts` vid kompilering och mot databasen i testet) |
| `../scripts/db/seed-sql.ts`, `generate-seed.ts`, `generate-bootstrap.ts` | Bygger `seed.sql` och `bootstrap-staging.sql` |
| `../src/data/supabase/seed-rows.ts` | Testarna, deterministiska `auth_user_id`, tabellordningen – gemensamt för SQL-filerna och inläsningen i appen |
| `../src/server/staging/load.ts` | "Läs in testdata på nytt": `reset_test_data` + hela testdatat i batchar via PostgREST (service role) |

Generera seeden efter ändringar i testdatat eller i `schema.ts`:

```bash
npx tsx scripts/db/generate-seed.ts
npx tsx scripts/db/generate-bootstrap.ts
npx vitest run src/data/supabase/rls-parity.test.ts src/server/staging/load.test.ts
```

## Så läggs databasen upp i ett Supabase-projekt

### 1. Migrationerna (staging och produktion)

Migrationerna är 0001–0021. I testprojektet (`blxupsebzzhmjitaywev`) har samordnaren applicerat 0001–0016 (i 0016 görs `drop index` för hand); **0017 appliceras av samordnaren** i samma veva som koden med "Lämna synpunkt" går live, 0018 med rapporter steg 1 och **0019–0020 med rapporter steg 2** (0020 före eller samtidigt som koden – den lägger in `progression.clearFromLevel`/`anyFromLevel` i avtalet, som koden läser). **0021 appliceras av samordnaren samtidigt som koden för rapporter steg 4** (rapportbyggaren läser och skriver `saved_reports`). (Ny databas: före 0016, kontrollera att `select invite_id, count(*) from public.pulse_responses group by invite_id having count(*) > 1;` ger noll rader.)

**0013 måste gå live samtidigt som koden.** Efter 0013 läser SupabaseRepo `cases` via vyn `cases_public`, och inloggade får bara läsa kolumnen `id` direkt i tabellen. En äldre version av appen kan då inte läsa ärenden, och den här versionen fungerar inte utan 0013. Driftsätt koden i samma veva som 0013 (ordningen: `docs/DRIFT.md`, "Så startar du testmiljön"). I produktion körs alla migrationer precis före den första driftsättningen.

Kör filerna i nummerordning, en i taget. Tre sätt – välj ett:

- **Supabase CLI:** `supabase link --project-ref <ref>` och sedan `supabase db push`. CLI:t läser `supabase/migrations/` och sparar vilka som körts.
- **MCP (Supabase-kopplingen):** `apply_migration` med namnet utan `.sql` (t.ex. `0001_grund`) och filens innehåll, i ordning 0001 → 0017.
- **SQL-editorn:** klistra in och kör varje fil i ordning.

Kontrollera efteråt i en **ny** anslutning: `show timezone;` ska ge `Europe/Stockholm`. (Inställningen gäller nya anslutningar – starta om projektet eller vänta tills anslutningspoolen förnyats innan appen skriver tider.)

### 2. Testmiljön (staging): startdata och testdata

**Rekommenderat (fungerar via MCP):**

1. Kör `bootstrap-staging.sql` (18 kB) – med MCP `execute_sql`, i SQL-editorn eller med `psql`. Den lägger in organisationer, avtal,
   avtalsområden, prislistor, helgdagar, de sju testarna (admin i båda avtalen, `is_tester` – se "Testarna" nedan) och `app_settings`
   (`environment = staging`, testklockan). Den tömmer ingenting och kan köras igen. Den stoppar sig själv om
   `app_settings.environment` är något annat än `staging`, eller om databasen har ärenden men saknar miljörad.
2. Testaren loggar in i appen och väljer **Underbiträden och integrationer (`/admin/integrationer`) → Läs in testdata på nytt** (`POST /api/staging/seed`). Servern anropar
   `mm.reset_test_data()` och läser in hela prototypens testdata med service role (ca 13 000 rader i ett 60-tal anrop, 10–30 sekunder).
   Personnumren krypteras med testmiljöns nycklar (`MM_PNR_KEY`, `MM_PNR_HMAC_KEY`), så att "Visa" och dubblettkontrollen fungerar.
   Samma knapp nollställer allt som testats, när som helst.

`mm.reset_test_data()` tömmer allt i `public` utom `audit_log` (append-only), `app_settings`, `tester_sessions`, `login_attempts`,
testarnas synpunkter (`feedback`, `feedback_replies` – sedan 0017), testarnas profiler och medlemskap och de avtal och organisationer
de pekar på (de skrivs över av inläsningen). Testklockan sätts om till testtiden. Utanför testmiljön gör funktionen ingenting och
kastar fel (42501).

**Alternativ: hela seeden med psql.** Seeden är 2,9 MB – kör den med `psql` mot projektets **session pooler** (fungerar med IPv4), inte i SQL-editorn. Kopiera anslutningssträngen under Connect → Session pooler i Supabase:

```bash
psql "postgresql://postgres.<ref>:<lösenord>@aws-0-eu-north-1.pooler.supabase.com:5432/postgres" -v ON_ERROR_STOP=1 -f supabase/seed.sql
```

(Med CLI går även `supabase db push --include-seed`.)

Seeden:
- tömmer först alla appens tabeller (`truncate … cascade`, aldrig `auth.*` och aldrig testarnas synpunkter) – den kan köras om,
- stoppar sig själv om `app_settings.environment` finns och inte är `staging`, eller om databasen redan har ärenden utan inställningen,
- har testdatats ersättning för personnummer (`test:…`) – "Visa" och dubblettkontrollen fungerar då bara i minnesläget; använd "Läs in testdata på nytt" i testmiljön,
- lägger in de sju testarna (se "Testarna" nedan) som admin i båda avtalen med `is_tester = true`,
- sätter `app_settings`: `environment = staging`, `clock_demo_epoch = 2027-02-01T09:12`, `clock_real_epoch = now()` – **testklockan startar om på 1 februari 2027 kl. 09.12 varje gång seeden körs**,
- kopplar testarnas profiler till deras konton i `auth.users` via e-postadressen om kontona redan finns (så att inloggningen överlever en omseedning).

### Testarna (beslut 2026-10-01)

| Namn | Adress | Profil |
|---|---|---|
| Karim Khalil | `karim.khalil@miljonbemanning.se` | `tester-karim` |
| Ali Khalil | `ali.khalil@miljonbemanning.se` | `tester-ali` |
| Sara Salah | `sara.salah@miljonbemanning.se` | `tester-sara` |
| Adam Abdalla | `adam.abdalla@miljonbemanning.se` | `tester-adam` |
| Shafik Muwanga | `shafik.muwanga@miljonbemanning.se` | `tester-shafik` |
| Moda Habib | `moda.habib@miljonbemanning.se` | `tester-moda` |
| Yacine Laghmari | `yacine.laghmari@miljonbemanning.se` | `tester-yacine` |

Listan finns i `TESTERS` (`src/data/supabase/seed-rows.ts`). En ny testare kommer in när `bootstrap-staging.sql` körs igen (eller
när testdatat läses in på nytt) **och** adressen finns i `MM_EMAIL_ALLOWLIST` i Vercel. Värdet för alla sju (hela adresser – aldrig
`@miljonbemanning.se`, testdatat har påhittade adresser på den domänen):

`karim.khalil@miljonbemanning.se,ali.khalil@miljonbemanning.se,sara.salah@miljonbemanning.se,adam.abdalla@miljonbemanning.se,shafik.muwanga@miljonbemanning.se,moda.habib@miljonbemanning.se,yacine.laghmari@miljonbemanning.se`

Inloggningskoden skickas bara till en adress i listan som också har en aktiv profil med roll (`docs/DRIFT.md` avsnitt 11).

### 3. Produktion

- Kör bara migrationerna. **Kör aldrig `seed.sql` eller `bootstrap-staging.sql`.**
- Lägg in miljön en gång: `insert into public.app_settings (key, value) values ('environment', 'production');` Då är testarfunktionen avstängd (även synpunkterna – ingen kan läsa eller skriva i `feedback`), `mm.reset_test_data()` gör ingenting och seeden och startdatat vägrar köra. Inga klockepoker = riktig tid.

### 4. Inställningar i Supabase

- **Data API:** exponera bara schemat `public` (standard). Schemat `mm` ska inte exponeras – policyerna anropar funktionerna där direkt.
- **Auth:** stäng självregistrering. Servern skapar kontot (service role) när en inbjuden profil loggar in första gången och sätter `profiles.auth_user_id` (se `docs/DRIFT.md`).
- **Storage:** bucketarna `inbound-emails`, `reports` och `ljud` (0015) skapas privata av migrationerna. Inga policyer på `storage.objects` – bara servern (service role) läser och skriver; ljudet laddas upp av webbläsaren med en signerad adress som servern skapar.
- Advisors kan varna för att några rena hjälpfunktioner saknar fast `search_path` (`mm.member_in`, `mm.case_access_level`, `mm.unit_covers`, `mm.customer_scope`, `mm.customer_safe_config`, rollistorna). Det är avsiktligt: de läser inga tabeller och måste kunna bakas in i frågan av planeraren (en `set search_path` stoppar det och gör RLS långsamt). Alla funktioner som läser tabeller är `security definer` med `set search_path = public, mm` och schemakvalificerade tabellnamn. "RLS enabled, no policy" för `app_settings` och `login_attempts` är också avsiktligt (bara service role).

## Namn och typer

Tabellnamnen = nycklarna i `Tables` (`src/data/schema.ts`). Kolumnnamn = fältnamnet med versaler omskrivna till `_` + gemen (`caseNumber` → `case_number`, `personnummerLast4` → `personnummer_last4`, `goal1` → `goal1`). Reserverade ord skrivs med citattecken i SQL: `outbound_messages."to"`, `kpi_snapshots."window"` (PostgREST hanterar det själv).

| TypeScript | Postgres |
|---|---|
| `LocalDate` | `date` |
| `LocalDateTime` | `timestamptz` (tolkas och visas som Europe/Stockholm) |
| belopp i öre (`…Ore`) | `bigint` |
| andelar, momssats, antal (`value`, `vatRate`, `quantity`) | `numeric` |
| övriga tal | `integer` |
| strängar, nycklar, `MonthKey`, `WeekKey`, statusar | `text` |
| `string[]` | `text[]` (datumlistor `date[]`) |
| objekt, records, listor av objekt, `unknown` | `jsonb` |

Nullbara fält är nullbara kolumner; valfria fält (`x?:`) är nullbara kolumner. Primärnycklar är `text` (seedens id:n behålls, nya id:n `${prefix}-${crypto.randomUUID()}`). Inga `default now()` för affärstider.

Extra kolumner som bara finns i databasen (`EXTRA_COLUMNS` i `scripts/db/columns.ts`):

| Kolumn | Varför |
|---|---|
| `profiles.auth_user_id uuid unique` | Kopplingen till `auth.users`. Seedens påhittade profiler får deterministiska värden (uuid v5 av profil-id, `authUserIdFor()`), utan konto i `auth.users` – ingen kan logga in som dem. Ingen främmande nyckel mot `auth.users` av det skälet. |
| `profiles.is_tester boolean` | Testare i testmiljön. |

`outbound_messages.status_reason`, `outbound_messages.provider_message_id` och `jobs.started_at` finns sedan 2026-09-30 i `schema.ts`
(`OutboundMessage.statusReason`/`providerMessageId`, `Job.startedAt`, valfria fält) och i `COLUMNS`. `OUTBOUND_STATUSES` är
`queued`, `sent`, `failed`, `suppressed`, `manual`.

`profiles.email` lagras alltid med gemener (triggern `profiles_protect_columns` gör om) och är unik när den inte är tom.

## Behörighet (RLS)

### Aktören

| Funktion | Motsvarar | Regel |
|---|---|---|
| `mm.current_profile_id()` | `Actor.userId` | Testpersonen i `tester_sessions` om testmiljö + testare, annars den aktiva profilen med `auth_user_id = auth.uid()` |
| `mm.current_role()` | `Actor.role` | Testpersonens valda roll, annars rollen i användarens medlemskap (flera roller: medlemskapet med lägst id – `actorFor` tar det första) |
| `mm.my_contract_ids()` | `Actor.contractIds` | Avtalen där profilen har rollen |
| `mm.current_unit()` | `Actor.customerUnit` | Medlemskapets enhet, annars profilens |
| `mm.case_access(case_id)` | `caseAccess` | `full` · `team` · `restricted` · `billing` · `customer` · `none` – exakt port av `src/core/access.ts` |
| `public.current_actor()` | – | Allt ovan som JSON: `{ userId, role, contractIds, customerUnit, authProfileId, isTester, environment, impersonating }`. **Servern ska bygga `Actor` från detta anrop** så att hanterarnas rollkontroll och RLS alltid ser samma aktör. |

Inaktiva profiler (`active = false`) har ingen aktör alls – de ser ingenting.

### Testare i testmiljön

En testare väljer testperson genom att skriva en rad i `tester_sessions (auth_user_id, profile_id, role)` – själv via RLS eller via servern med service role. Den gäller bara när `app_settings.environment = 'staging'`, profilen har `is_tester = true` och personen faktiskt har rollen (i `memberships`), eller `profile_id = 'deltagare'` med rollen `deltagare` (pulslänkens deltagare har ingen profil). Annars agerar testaren som sig själv. I produktion gör raden ingenting och testaren kan inte skriva den. `is_tester` och `auth_user_id` kan bara ändras av servern (service role) – triggern `profiles_protect_columns` stoppar alla andra, även admin.

### Policyerna

En policy per tabell och operation, **samma regler som `src/data/policy.ts`** – kommentaren ovanför varje policy anger regeln. Gemensamt:

- **Läsning** (`select … using`): läsregeln.
- **Ny rad** (`insert … with check`): skrivregeln med raden som ny (policy.ts `exists` = falskt).
- **Ändring** (`update … using … with check`): läsregeln på den befintliga raden (MemoryRepo kräver läsrätt) och skrivregeln på den nya raden (`exists` = sant).
- **Borttagning:** bara `case_team` (coachbyte – den enda tabell hanterarna tar bort rader i). Alla andra tabeller nekar borttagning för `authenticated`, fast policy.ts `remove` skulle tillåta den som får skriva. Neka som standard; lägg till en policy den dag en hanterare behöver ta bort.
- Tabeller där policy.ts säger `write: never` har ingen skrivpolicy och ingen skrivrättighet (`case_counters`, `kpi_snapshots`, `deadlines`, `audit_log`, `outbound_messages`, `user_notifications`, `demo_tags`). `alerts` kan bara ändras (kvitteras), inte skapas.
- Rättigheter: `anon` har ingenting (inte ens på nya tabeller – standardrättigheterna i `public` tas bort i 0001). `authenticated` får bara de operationer som har policyer. `service_role` går förbi RLS (`ctx.system`: löpnummer, revisionslogg, utskick, notiser till andra, bakgrundsjobb).
- Prestanda: åtkomsten till alla ärenden räknas en gång per fråga (`case_id in (select mm.case_ids('{full,team}'))`, `(select mm.current_role())`), inte per rad.

### Beslut: avtalets interna mål (`contracts_public`)

RLS döljer rader, inte kolumner. `contracts.config` innehåller interna mål (`kpis[].internalTarget`, t.ex. 35 %) och interna notisregler (`kpis[].notify`). Kommunen får enligt policy.ts läsa avtalsraden – men inte de interna delarna. Lösning:

- Tabellen `contracts` läses direkt bara av MB-roller i sina avtal (och admin). Kommunen får inga rader ur tabellen.
- Vyn **`contracts_public`** ger exakt raderna i policy.ts (MB och kommunen i sina avtal). Kommunen får `config` utan `internalTarget` och `notify` i `kpis`; MB får hela `config`. Den rensade konfigurationen klarar fortfarande `requireOperational()` (testat), och `src/core/customer-summary.ts` tar redan bort det interna målet ur kommunens vy – så hanterarna beter sig likadant.
- **SupabaseRepo läser tabellen `contracts` via `contracts_public`** (`get`, `list`, `first`, `count`); skrivningar (bara admin) går till `contracts`.

Varför inte neka kommunen och läsa via `ctx.system`: då skulle hanterare som `contractOf()` och beställningen i `src/features/*` behöva ändras.

### Beslut: ärendets detaljer (`cases_public`, 0013)

- RLS döljer rader, inte kolumner. `cases_select` släpper igenom skyddade ärenden som `restricted` (samordnare, chef, admin, kommunens chef) och alla ärenden som `billing` (ekonomen). Vyn **`cases_public`** ger samma rader, men för `restricted` och `billing` är `background_info` och `location` tomma, `meeting_day`, `meeting_time` och `pause_reason` null och `first_meeting_at` bara datumet (klockslaget döljs; "första mötet är bokat" behövs för flaggor och listor).
- **SupabaseRepo läser `cases` via `cases_public`**; skrivningar går till tabellen. Inloggade får bara läsa kolumnen `id` direkt i tabellen, så en ändring returnerar bara `id` och raden läses sedan via vyn.
- Minnesläget döljer inga kolumner – hanterarna visar bara ärendenummer och status i skyddade ärenden.

### Beslut: kvittenser (0014)

- Triggern `reports_protect_columns`: kommunens roller får bara kvittera en levererad rapport (`opened_at`, `opened_by`), en gång och i eget namn.
- Triggern `messages_protect_columns`: bara läskvittot (`read_by`, `read_at`) – bara sig själv i `read_by`, ingen tas bort, `read_at` en gång. Kommunens chef ändrar inga meddelanden. Samma regler i `src/data/policy.ts`.

### Kända kolumnfrågor (att lösa med vyer senare)

- Ekonomen läser beställarens kontaktuppgifter i ärendet (`referrer_*` – kommunens handläggare, inte deltagaren).
- Ekonomen läser `activities.note` (tom i testdatat). Kommunen läser inga tillfällen sedan 0044.
- MB-roller som får ändra en rapport får ändra alla dess kolumner (de godkänner och rättar rapporter i ärenden de har full åtkomst till).

### Övriga beslut

- **Främmande nycklar** bara där värdet alltid är en befintlig rad: ärende, avtal, person, organisation, fakturautkast, aktivitet, pulslänk, arbetsgivare, samt `memberships.user_id`, `case_team.user_id`, `cases.lead_coach_id`, `cases.referrer_id`, `case_seen`. Inga nycklar på användar-id som kan vara `system` (`changed_by`, `created_by`, `from_id`, `actor_id` …) eller på valfria korslänkar (`ai_run_id`, `source_email_id`, `check_in_id` …).
- **Unika:** `cases.case_number`, `contract_areas (contract_id, code)`, `case_counters (contract_id, year)`, `memberships (user_id, contract_id, role)`, `profiles.email` (icke tom), `profiles.auth_user_id`, `pulse_invites.token_hash`, `pulse_responses.invite_id` (0016 – ett svar per länk; `puls.submit` svarar "Länken är redan använd" när databasen stoppar ett andra svar), `invoice_drafts.fortnox_idempotency_key`, `holidays.date`.
- **Inga avtalsvärden i databasen** (CLAUDE.md punkt 4): format på beställarreferens och inköpsordernummer valideras i appen mot `contracts.config`.
- **Pulslänken:** deltagaren har ingen inloggning (rollen `anon`, inga rättigheter). Hanteraren `puls.submit` kontrollerar först token (hash, giltighet, oanvänd, inte skyddat ärende) och skriver sedan svaret, att länken är använd, uppgiften till samordnaren och revisionsloggen med service role (`ctx.system` – systemsteg, motsvarar en `security definer`-funktion). Policyn `pulse_responses_insert` används bara när en testare agerar som deltagaren. Lågt betyg till chefen räknas fram ur `pulse_responses` med chefens egen behörighet.
- **Revisionsloggen** är append-only: triggern `audit_log_append_only` stoppar `update` och `delete` för alla roller, även service role. `insert` bara för service role. Bara seeden tömmer den (`truncate`, som `postgres`).
- **Bakgrundsjobb:** `mm.claim_jobs(n, p_now, p_max_attempts = 5, p_stale_after = '10 minutes')` – och samma funktion som `public.claim_jobs` för `.rpc("claim_jobs", { n })` – hämtar köade jobb vars `run_after` passerats (och jobb som fastnat i `running`), med `FOR UPDATE SKIP LOCKED`, sätter `running`, ökar `attempts` och sätter `started_at`. Tiden är `p_now` eller `mm.app_now()` (testtid i testmiljön, riktig tid i produktion) – jobb får `run_after` från `ctx.now()`, som är testtid i testmiljön. Bara service role får anropa. Appen skickar `p_stale_after = '5 minutes'` (rutterna har `maxDuration` 60 s) och `p_max_attempts` = 6: ett jobb vars **sista** försök avbröts mitt i hämtas då också, och appen ger upp det (`failed`) i stället för att köra det igen – inget jobb blir kvar i `running` (`src/server/jobs/runner.ts`).
- **Löpnummer:** `public.next_case_number(contract_id, year)` (service role) räknar upp `case_counters` med radlås. Hanterarna använder i dag `ctx.system` + `case_counters`; `cases.case_number` är unik så att en krock ger fel i stället för dubbletter.
- **Tidszon:** `alter database … set timezone to 'Europe/Stockholm'` i 0001 och `set timezone` överst i `seed.sql`. Seeden skriver tider som `'2027-02-01T09:12'` (Stockholmstid). Testet visar att alla tider läses tillbaka som samma lokala tid, både vintertid (+01) och sommartid (+02).
- `holidays` fylls av seeden (2026–2027). Hanterarna räknar helgdagar i `src/core/holidays.ts` och läser inte tabellen.

## Till SupabaseRepo (serverdelen)

- Läs `contracts` via vyn `contracts_public`.
- Bygg `Actor` från `rpc("current_actor")` med användarens session.
- Skriv utan `RETURNING` (`Prefer: return=minimal`, alltså ingen `.select()` efter `insert`/`update`). En ny rad är inte alltid läsbar direkt (en ny person syns först när ärendet finns, en coach som lämnar över ett ärende ser det inte längre). Med `.select()` blir det då fel. `insert` returnerar indataraden, precis som MemoryRepo.
- `update`: använd `{ count: "exact" }`. 0 rader betyder att raden inte finns eller inte är synlig (MemoryRepo kastar då `PolicyError`). Fel med kod `42501` (behörighet saknas eller raden bryter mot en policy) är också `PolicyError`.
- Tider kommer tillbaka som `'2027-02-01T09:12:00+01:00'` → `toStockholmLocal()`.

## Tester (`src/data/supabase/rls-parity.test.ts`)

PGlite med en minimal Supabase-stubbe (`src/data/supabase/pglite.ts`: rollerna, `auth.users`, `auth.uid()` från `request.jwt.claims`, Supabases standardrättigheter), alla migrationer och `seed.sql`, plus extra rader för tabeller som testdatat lämnar tomma (flaggor, deadlines, bonus, fakturarader, AI-beslut, skyddade ärenden). Testet visar:

- `seed.sql` är genererad från nuvarande testdata; kolumnerna (namn, typ, nullbarhet) är exakt `scripts/db/columns.ts`; varje tabell har RLS; `anon` har inga rättigheter.
- **Läsning:** för varje testperson i `listPersonas()` (alla roller, alla användare, deltagaren och testarna) och varje tabell är antalet synliga rader lika med `MemoryRepo` + `POLICIES`. Id-mängderna för `cases`, `reports`, `messages` och `check_ins` är lika, och `current_actor()` är samma aktör som `actorFor()`. `mm.case_access` är lika med `caseAccess` för varje ärende.
- **Skrivning:** för varje testperson och tabell, ändring av rader den får och inte får läsa, och en ny rad: databasen tillåter exakt det som policy.ts tillåter.
- Särskilda fall: kommunen kan inte ändra ärenden den inte beställt – inte heller Kommunens enhetschef, som läser alla ärenden i avtalet (0054). Ingen av kommunens roller tar över en annans beställning, byter deltagare, ändrar andra kolumner än beställarens kontaktuppgifter i sin egen eller beställer för en person som redan har ett ärende (0054). Kommunen kan skapa meddelanden bara i egna ärenden och i eget namn. Ingen kan ändra revisionsloggen, inte ens service role. Testaren kan agera som testperson bara i testmiljön. Inloggningskolumnerna skyddas. `claim_jobs`, `next_case_number` och testklockan fungerar. Röstinspelningens tabeller (0015) och ett svar per pulslänk (0016). Synpunkterna (0017): bara testare i testmiljön, oavsett testperson (policy.ts ser testaren som `Actor.testerId`), i eget namn, bara status ändras, inget tas bort, ingenting i produktion. Kommunens handläggare läser 0 rader ur `activities`, `attendance` och `check_ins` – också i egna ärenden – medan Miljonbemanning och ekonomen läser samma rader som förut (facit ur `caseAccess`, inte policy.ts), de levererade veckorapporterna läses som förut och 0044 tål att köras igen (0044). Kommundelen (0046): samordnaren, avtalsansvarig och coachen ändrar `home_district` i alla lägen, kommunens handläggare bara i received och acknowledged, ekonomen och övriga nekas (42501, samma svar som `caseDistrictGuard`), ett oförändrat värde stoppas aldrig, formatet stoppar också service role, `cases_public` visar null för ekonomen och 0046 tål att köras igen.
- `src/server/staging/load.test.ts`: synpunkterna, testarnas profiler och val av testperson finns kvar när testdatat läses in på nytt.

Testet tar ca 45 sekunder.
