# Drift – skarp drift sedan 2026-10-08 (och hur en testmiljö sätts upp)

*Version 2026-10-08. Miljön på www.miljonmatch.se är produktion sedan 2026-10-08 (avsnittet "Skarp drift" nedan). Avsnitten om testmiljön längre ned beskriver hur den sattes upp och hur en ny testmiljö (test.miljonmatch.se) sätts upp senare – de rörs inte i den här versionen.*

## Skarp drift sedan 2026-10-08

**Beslut (Karim 2026-10-08):** samma Supabase-projekt (`blxupsebzzhmjitaywev`, eu-north-1) och samma Vercel-projekt blir skarp drift – inget nytt projekt. Testdatat är borttaget, kollegorna är vanliga användare och riktiga deltagare registreras som ärenden. En ny testmiljö på `test.miljonmatch.se` sätts upp senare (`docs/MILJOER.md`).

### Vad som gäller nu

- **Miljön är produktion:** `app_settings.environment = production` (`scratchpad/skarp-drift.sql`, körd av Karim). Då finns ingen testarfunktion: inget "Agera som", inget "Läs in testdata", ingen "Lämna synpunkt", ingen testmärkning i mejlen, riktig tid (`MM_CLOCK=real`). Testkoden ligger kvar i repot men är avstängd och tas bort i en senare omgång tillsammans med den nya testmiljön.
- **Tomt är normalt:** appen fungerar utan ett enda ärende – Min vecka för alla roller, listorna, ledningsvyn, fakturakörningen, rapporterna och portalen visar tomma tillstånd i klarspråk. Samma läge går att köra lokalt med `MM_BACKEND=memory MM_SEED=empty npm run dev` (bara avtalet, konfigurationen och de sju kollegorna, riktig tid) och prövas av e2e-projektet `tom` (`tests/e2e/tom.spec.ts`).
- **AI är av** tills Google Cloud är kopplat (`MM_AI_PROVIDER` tom = av i produktion, avsnitt 10). Inspelning, diktering ("Tala in"), AI-förslag och AI-utkast visar "Tal till text är inte kopplat ännu – skriv själv så länge." Inspelningslänkar kan inte skickas. Ingen simulerad text visas någonsin i produktion. Integrationskortet AI på `/admin/integrationer` säger "Inte kopplad".
- **Prislistan** har exempelpriser (`exampleOnly`) tills Karim lämnar de riktiga.
- **Mejl:** `MM_EMAIL_ALLOWLIST=@miljonbemanning.se` så länge bara kollegorna är inne – inget mejl lämnar bolaget. Kodmejl och notiser går bara till adresser på den domänen.

### Vercel → Settings → Environment Variables (Production), sedan Deployments → Redeploy

| Variabel | Värde |
|---|---|
| `MM_CLOCK` | `real` |
| `MM_EMAIL_ALLOWLIST` | `@miljonbemanning.se` – ingen adress utanför domänen får mejl, inte ens kodmejl. När Botkyrka ska börja: `@miljonbemanning.se,@botkyrka.se`, eller tom lista (då stoppas inte längre något mejl) |
| `MM_EMAIL_REDIRECT_TO` | *(tom)* |
| `MM_EMAIL_REPLY_TO` | `avrop@miljonbemanning.se` |
| `MM_AI_PROVIDER` | *(tom)* = AI av. `vertex` när Google Cloud är kopplat (avsnitt 10) |
| `MM_STAFF_EMAIL_DOMAINS` | `miljonbemanning.se` (standard) – domänen kollegornas adresser måste ha i "Lägg till kollega" och vid inloggning |
| `MM_SMS_PROVIDER`, `ELKS_API_USERNAME`, `ELKS_API_PASSWORD`, `MM_CALL_FROM`, `MM_CALL_AUDIO_URL` | *(tomma)* = inga SMS eller samtal till deltagare tills biträdesavtalet med 46elks finns och Botkyrka godkänt underbiträdet (avsnitt 13) |

Ta bort Supabase-variablerna för *Preview*, så att förhandsversioner av kod aldrig når den skarpa databasen (de kör då i minnesläget med påhittade data).

### Migration 0027 (rollväxling) – körs av Karim

`supabase/migrations/0027_rollval.sql` i *SQL Editor* (hela filen, en gång – den tål att köras igen): tabellen `role_choices` (den valda rollen för den som har flera), `mm.current_role()` följer valet, och administratören får ta bort medlemskap ("Ändra roller"). Kontroll: `select * from public.role_choices;` fungerar och `select public.current_actor();` svarar som inloggad. Utan 0027 fungerar allt som förut, utom rollväljaren (kommandot `session.vaxlaRoll` ger då ett fel i sidopanelen) och "Ändra roller" när en roll ska tas bort.

### Migration 0030 (gruppaktiviteter och automatisk närvaro) – körs FÖRE koden

`supabase/migrations/0030_gruppaktiviteter.sql` i *SQL Editor* (hela filen – den tål att köras igen, t.ex. om en körning avbröts): tabellen `group_activities`, `activities.group_activity_id` med en unik nyckel per deltagare och gruppaktivitet, borttagning av tillfällen utan närvaro (`activities_delete`) och `attendance.source` (`manual`/`auto`).

**Driftordning:** 0030 ska vara applicerad **innan** koden med gruppaktiviteterna (spår A, coachmötet 2026-10-09) driftsätts. Koden skriver `attendance.source` vid varje närvaroregistrering och `activities.group_activity_id` vid varje nytt tillfälle (Starta insatsen, Lägg till tillfälle, Ny praktik, ändrad veckoplan). Utan kolumnerna avvisar databasen skrivningen, och då slutar närvaroregistreringen och tillfällena att fungera.

Kontroll efteråt (som inloggad eller i SQL Editor): `select source from public.attendance limit 1;` och `select group_activity_id from public.activities limit 1;` fungerar, `select count(*) from public.group_activities;` svarar 0, och `select indexname from pg_indexes where indexname = 'activities_group_activity_case_key';` ger en rad.

### Migration 0033 (gruppmål) – körs FÖRE koden från spår G

`supabase/migrations/0033_gruppmal.sql` i *SQL Editor* (hela filen – den tål att köras igen): kolumnerna `group_activities.goal` (gruppmålet, valfritt, 1–300 tecken) och `group_activities.goal_version` (räknas upp när målet ändras – triggern `group_activities_goal_version`) och tabellen `group_goal_results` (coachens val per deltagare för målets version och deltagarens tillfälle: Klarade inte, eller Klarade efter att ha ändrat tillbaka – ingen rad betyder Klarade automatiskt) med RLS, en unik nyckel per deltagare och gruppaktivitet och triggern `group_goal_results_check`. Kräver 0030.

**Driftordning:** 0033 ska vara applicerad **innan** koden från spår G driftsätts. Koden läser och skriver `group_activities.goal` när en gruppaktivitet skapas, visas eller ändras – utan kolumnen slutar gruppaktiviteterna att fungera.

Kontroll efteråt: `select goal, goal_version from public.group_activities limit 1;` fungerar, `select count(*) from public.group_goal_results;` svarar 0 och `select indexname from pg_indexes where indexname = 'group_goal_results_activity_case_key';` ger en rad.

### Migration 0035 (yrkesområden som grupper, nivåer och återkommande aktiviteter) – körs FÖRE koden

`supabase/migrations/0035_yrkesomraden_nivaer.sql` i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting): Karims beslut 2026-10-22 (SPEC §7.19 och §7.20).

- **Fria grupper:** alla aktiva grupper (`groupings.kind = 'group'`) arkiveras och alla aktiva medlemskap i grupper avslutas – av `system`, med tiden när migrationen kördes. Inget raderas. Triggrarna `groupings_no_free_groups` och `grouping_members_no_free_groups` nekar därefter nya aktiva grupper och nya eller återupplivade aktiva medlemskap i grupper, också för servern (felkod 23514).
- **Återkommande aktiviteter:** tabellen `group_activity_series` (veckodagar, tid, längd, målgrupp, första och sista dag) med RLS som `group_activities`.
- **Målgruppen:** `group_activities.audience` (`manual`/`level`/`area`, befintliga får `manual`), `audience_level_id`, `audience_area_code`, `series_id` (unikt med `starts_at`) och `notify`; `activities.invite_source` (`manual`/`audience`, befintliga får `manual` – `audience` skrivs bara av servern).

- **Befintliga objekt som ersätts eller skrivs om:** policyn `group_activities_insert` (släpps och skapas igen – 0030:s villkor plus `series_id is null`), funktionen `mm.protect_group_activity_columns()` (`create or replace` – 0030:s version plus kontrollen av `series_id`), och raderna i `groupings` och `grouping_members` (arkiveringen ovan). Inget släpps utan att skapas igen, och ingen tabell, kolumn, vy eller index tas bort.
- **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). `alter table` på `activities`, `group_activities`, `groupings` och `grouping_members` tar starka lås som hålls tills körningen är klar. Får en sats inte sitt lås inom 5 sekunder (någon läser tabellen just då, t.ex. jobben eller en lång rapport) avbryts körningen med felkod **55P03** och inget ändras – kör då filen igen. Kör 0035 och 0036 som två separata körningar, gärna utanför arbetstid.

Kräver 0030, 0031 och 0033. Migrationen körs som postgres, så triggrarna från 0031 släpper igenom arkiveringen (bevisat i `src/data/supabase/migration-0035.test.ts`).

**Driftordning:** 0035 ska vara applicerad **innan** koden med yrkesområden och nivåaktiviteter driftsätts. Koden läser och skriver de nya kolumnerna när en gruppaktivitet skapas eller visas och när ett tillfälle läggs till – utan dem slutar gruppaktiviteterna, Grupper och nivåer och kartläggningens godkännande att fungera. Jobbet `report_schedule` skapar sedan nivåaktiviteternas tillfällen 14 dagar framåt.

Kontroll efteråt: `select audience, series_id, notify from public.group_activities limit 1;` och `select invite_source from public.activities limit 1;` fungerar, `select count(*) from public.group_activity_series;` svarar 0, `select count(*) from public.groupings where kind = 'group' and archived_at is null;` och `select count(*) from public.grouping_members where kind = 'group' and removed_at is null;` svarar 0, och `select count(*) from pg_policies where policyname = 'group_activities_insert' and with_check like '%series_id IS NULL%';` svarar 1.

### Migration 0036 (byt yrkesområde och automatisk månadsbedömning) – körs efter 0035 och FÖRE koden

`supabase/migrations/0036_byt_yrkesomrade.sql` i *SQL Editor* (hela filen – den tål att köras igen):

- **Nytt:** tabellen `case_area_changes` (byten av yrkesområde med månaden fakturan räknas från, yrkesspåret före och efter, motiveringen som anteckning i `case_notes`) med RLS (läses av Miljonbemanning i avtalet också ekonomen, skapas av coach, samordnare och avtalsansvarig, ändras och raderas aldrig), bytets nummer i ärendet (`seq`, unikt per ärende), en motivering per byte (unik `note_id`), triggern `case_area_changes_check` (för inloggade: bytet utgår från det förra bytets nya yrkesområde, är inte äldre än det förra, registreras med aktuell tid och har en ny egen anteckning som motivering) och triggern `case_area_changes_apply` med funktionen `mm.apply_case_area_change` (bytet ändrar ärendets yrkesområde, yrkesspår och alternativ i samma transaktion – nekas om ärendet hunnit ändras). Kolumnen `monthly_assessments.prefill` (jsonb, standard `{}`).
- **Befintliga objekt som får något nytt:** triggern `case_notes_area_change_lock` på `public.case_notes` (en motivering ändras och tas aldrig bort av inloggade) och triggern `cases_area_guard` på `public.cases` (bara när `primary_area_code`, `secondary_area_code` eller `status` ändras: i ett bekräftat, pågående, pausat eller avslutat ärende ändrar ingen inloggad yrkesområdet direkt, kommunen ändrar aldrig yrkesområdena när beställningen tagits emot, kommunen ändrar aldrig ärendets status, och ett bekräftat, pågående, pausat eller avslutat ärende blir aldrig en väntande eller avböjd beställning igen – så att spärren inte kan kringgås genom att statusen först flyttas tillbaka). Båda är `before update` och ändrar inga rader. Inga befintliga rader ändras, och inga rättigheter på befintliga tabeller ändras.
- **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Triggrarna och `alter table` tar starka lås på `cases`, `case_notes` och `monthly_assessments`. Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** och inget ändras – kör då filen igen, gärna utanför arbetstid och som en egen körning efter 0035.

**Driftordning:** 0035 och 0036 appliceras i nummerordning och båda **innan** koden med yrkesområden, nivåaktiviteter och den automatiska månadsbedömningen driftsätts (de hör till samma kodversion). 0036 förutsätter inget från 0035. Fakturaunderlaget, rapporterna, flaggorna och ledningsvyn läser `case_area_changes`, och månadsbedömningen skriver `prefill` – utan tabellen och kolumnen slutar de att fungera.

Kontroll efteråt (i SQL Editor):

- `select count(*) from public.case_area_changes;` svarar 0 och `select prefill from public.monthly_assessments limit 1;` ger `{}`.
- `select tgname from pg_trigger where tgname in ('case_area_changes_check', 'case_area_changes_apply', 'case_notes_area_change_lock', 'cases_area_guard') order by tgname;` ger fyra rader.
- `select has_column_privilege('authenticated', 'public.cases', 'primary_area_code', 'select');` och `select has_column_privilege('authenticated', 'public.cases', 'person_id', 'select');` svarar båda `false` (inloggade läser ärendet bara via `cases_public`, som förut).
- `select indexname from pg_indexes where indexname in ('case_area_changes_case_seq_key', 'case_area_changes_note_id_key');` ger två rader.

### Migration 0037 (filer på deltagarkortet) – körs FÖRE koden

`supabase/migrations/0037_deltagarfiler.sql` i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting): Karims beslut 2026-10-29 (SPEC §7.18). Deltagarens CV, personliga brev, betyg och intyg sparas på deltagarkortet – bara Miljonbemanning ser dem, aldrig kommunen. Samma tabell (`case_attachments`), samma privata bucket `bilagor` och samma filtyper, storlek och filsignaturkontroll som bilagorna till beställningen.

- **Nytt:** kolumnerna `case_attachments.kind` (`order` = bilaga till beställningen, `participant` = fil på deltagarkortet; `not null default 'order'`) och `case_attachments.category` (`cv`, `personligt_brev`, `betyg_intyg` eller `ovrigt`; null för beställningens bilagor), och kontrollerna `case_attachments_kind_check`, `case_attachments_category_check` och `case_attachments_participant_shape` (en deltagarfil har alltid en typ och ett ärende, en bilaga till beställningen aldrig en typ – gäller också service role).
- **Befintliga objekt som ersätts:** policyn `case_attachments_select` (0024) släpps och skapas igen i samma körning – samma villkor som förut plus `kind = 'order'` för kommunens handläggare och för den egna uppladdningen utan ärende. Samordnare, avtalsansvarig och coach med full åtkomst läser båda slagen; ekonom, chef, admin och deltagare läser fortfarande ingen. Befintliga rader ändras inte: de blir `kind = 'order'` genom standardvärdet (ingen omskrivning av tabellen) och får `category = null`. Inga rättigheter, ingen bucket och inget annat objekt ändras, och inget tas bort.
- **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). `alter table` tar ett starkt lås på `case_attachments` (en liten tabell som deltagarkortet och avropsinkorgen läser). Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** och inget ändras – kör då filen igen.

**Driftordning:** 0037 ska vara applicerad **innan** koden med filer på deltagarkortet driftsätts. Koden skriver `kind` och `category` vid varje ny uppladdning (också kommunens bilagor till beställningen) och filtrerar på `kind` i varje lista – utan kolumnerna slutar bilagorna att fungera. Kräver 0024 och 0028. Jobbet `attachments_retention` raderar från den här versionen också uppladdningar i ett ärende som aldrig blev klara (status `pending`) efter 24 timmar – uppladdade filer i ett ärende rörs aldrig.

Kontroll efteråt (i SQL Editor):

- `select kind, category, count(*) from public.case_attachments group by kind, category;` ger bara `order` med `category` null (inga deltagarfiler än).
- `select conname from pg_constraint where conname in ('case_attachments_kind_check', 'case_attachments_category_check', 'case_attachments_participant_shape') order by conname;` ger tre rader.
- `select count(*) from pg_policies where policyname = 'case_attachments_select' and qual like '%kind = ''order''%';` svarar 1.
- Som kommunens handläggare (eller i appen): en fil på deltagarkortet syns aldrig i portalen; som samordnare syns den i kortet **Filer** på deltagarkortets Översikt.

### Migration 0038 (ändra startdatum) – körs FÖRE koden

`supabase/migrations/0038_andra_startdatum.sql` i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting): Karims beslut 2026-10-29 (SPEC §7.4). Körs efter 0037 – kör migrationerna i nummerordning.

- **Nytt:** tabellen `case_start_changes` (ändrat startdatum: gammalt och nytt datum, vem och när, motiveringen som en låst anteckning i `case_notes`, ändringens nummer i ärendet `seq` – unikt per ärende – och en motivering per ändring, unik `note_id`) med RLS (läses av Miljonbemanning i avtalet utom ekonomen, skapas av coach, samordnare och avtalsansvarig med full åtkomst i eget namn, ändras och raderas aldrig). Triggern `case_start_changes_check` (avtalet, anteckningen och nästa nummer – för alla; för inloggade dessutom aktuell tid och en ny egen anteckning som motivering) och triggern `case_start_changes_apply` med funktionen `mm.apply_case_start_change` (security definer): ändringen ändrar ärendets `start_date` (och `phase_since` när den var startdatumet eller hamnar före det nya) i samma transaktion – och nekas (23514) om ärendet inte längre har det gamla startdatumet, inte pågår eller är pausat, det nya datumet ligger före första mötets dag eller efter planerat slut, en månad som ändringen rör är fakturerad eller godkänd (`mm.start_change_locked_month` – torsdagsregeln, utan uppehållsveckor; bara servern får köra den), ett tillfälle före det nya datumet har manuell närvaro, en mötesrapport hållen före det nya datumet är godkänd, eller en månad som med det nya datumet får för få inskrivna dagar för en månadsrapport (avtalets `reportSchedule.monthly.minEnrolledDays`) redan har en granskad, godkänd eller lämnad månadsrapport eller en godkänd månadsbedömning (`mm.start_change_report_month`; bara servern får köra den). Funktionen `mm.is_start_change_note` och triggern `case_notes_start_change_lock` låser motiveringen.
- **Befintliga objekt som ersätts:** inga. **Befintliga tabeller som får något nytt:** `public.cases` får triggern `cases_start_date_guard` (`before insert or update of start_date, status`: startdatumet i en startad insats – pågår, pausad eller avslutad – ändrar ingen inloggad direkt, bara Ändra startdatum; före start sätts det när insatsen startar och bara av coach, samordnare och avtalsansvarig, också i ett bekräftat ärende som redan har ett startdatum; ekonomen och kommunen, som annars får ändra vissa kolumner i ärendet, kan inte sätta det; ett nytt ärende skapas aldrig med startdatum av en inloggad, inte heller kommunens beställning; och en startad insats blir aldrig ostartad igen – inget flöde i appen gör det) och `public.case_notes` får triggern `case_notes_start_change_lock` (`before update`). Båda ändrar inga rader. Inga befintliga funktioner, policyer, triggrar, rättigheter eller rader ändras, och inget tas bort.
- **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). De nya triggrarna tar starka lås på `cases` och `case_notes`. Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** och inget ändras – kör då filen igen, gärna utanför arbetstid och som en egen körning.

**Driftordning:** 0038 ska vara applicerad **innan** koden med Ändra startdatum driftsätts. Koden läser `case_start_changes` när deltagarkortet, tidslinjen, månadsbedömningen och AI-underlaget visas och skriver tabellen när startdatumet ändras – och rapportjobbet (`report_schedule`) läser den varje körning för att göra klart ändringar som inte blev klara – utan tabellen slutar deltagarkortet att fungera och rapportjobbet sparar ett fel. 0038 förutsätter 0036 (samma mönster) men inget från 0037. Koden från före 0038 påverkas inte av migrationen: Starta insatsen sätter startdatumet som förut (coach, samordnare och avtalsansvarig – från tomt eller, i ett bekräftat ärende, från beställningens datum), och kommunens beställning skapas utan startdatum. Uppgifterna att rätta rapporter (`tasks.kind = 'report_correction'`) kräver ingen migration (kolumnen är text utan check).

Kontroll efteråt (i SQL Editor):

- `select count(*) from public.case_start_changes;` svarar 0.
- `select tgname from pg_trigger where tgname in ('case_start_changes_check', 'case_start_changes_apply', 'case_notes_start_change_lock', 'cases_start_date_guard') order by tgname;` ger fyra rader.
- `select count(*) from pg_policies where tablename = 'case_start_changes';` svarar 2 (select och insert).
- `select indexname from pg_indexes where indexname in ('case_start_changes_case_seq_key', 'case_start_changes_note_id_key');` ger två rader.
- `select has_function_privilege('authenticated', 'mm.start_change_locked_month(text, text, date, date, text[])', 'execute');` svarar `false` (bara servern läser faktureringen).
- `select has_function_privilege('authenticated', 'mm.start_change_report_month(text, text, date, date, date)', 'execute');` svarar `false` (bara servern läser alla rapporter).
- `select pg_get_triggerdef(oid) from pg_trigger where tgname = 'cases_start_date_guard';` innehåller `BEFORE INSERT OR UPDATE OF start_date, status`.
- Prova i appen: Ändra startdatum på ett pågående ärende vars månad inte är fakturerad (ett tillfälle före det nya datumet utan närvaro försvinner), och på ett ärende som startade i en fakturerad månad (meddelandet "… är redan fakturerad. Ekonomen behöver kreditera fakturan …"). Starta insatsen i ett bekräftat ärende med ett annat datum än första mötets – det ska gå.
- Efter körningar: `select count(*) from public.audit_log where action = 'case.start_date_changed' and details ->> 'failed' = 'true';` – en rad här betyder att en ändring avbröts; rapportjobbet gör klart den inom en halvtimme (en ny loggrad för samma `changeId` utan `failed`). Kontrollera med `select details ->> 'changeId', count(*) from public.audit_log where action = 'case.start_date_changed' group by 1 having bool_and(coalesce(details ->> 'failed', 'false') = 'true');` – ska vara tom.

### Migration 0039 och prislistan (bonusstegen) – 0039 FÖRE koden, prislistan EFTER koden

Karims beslut 2026-11-04 (SPEC §7.17): incitamentsmodellen med bonussteg 1–5. Tre steg, i den här ordningen:

1. **`supabase/migrations/0039_bonus.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Körs efter 0038 – kör migrationerna i nummerordning.
   - **Nytt:** tabellen `bonus_claim_decisions` (kommunens beslut – append-only, ett per anspråk, `via` portal eller mejl) med RLS (läses av Miljonbemanning i avtalet utom ekonomen och av kommunens handläggare i egna ärenden; skapas av handläggaren i portalen i eget namn eller av samordnare och avtalsansvarig när beslutet kom med mejl; ändras och raderas aldrig – service role får bara läsa och skapa, som i revisionsloggen), triggrarna `bonus_claim_decisions_check` och `bonus_claim_decisions_apply` (beslutet ändrar anspråket i samma transaktion, funktionen `mm.apply_bonus_decision`), och i `bonus_claims` kolumnerna för bonussteg, läge, källa, händelse, steg 3-anspråket, resultatdatum, verifiering, checklista, det frysta underlaget och vem och när (`contract_id` fylls i från ärendet). Kontrollerna (bland annat `bonus_claims_no_amount`: beloppet är alltid tomt) läggs till som `not valid`. Det partiella unika indexet `bonus_claims_case_step_active_key` (ett anspråk som räknas per ärende och bonussteg) och triggrarna `bonus_claims_check` och `bonus_claims_guard`. `invoice_lines.bonus_claim_id` med triggern `invoice_lines_bonus_check` och `invoice_drafts_bonus_key` (en bonusfaktura per avtal, månad och grupp).
   - **Befintliga objekt som ersätts:** policyerna `bonus_claims_select`, `bonus_claims_insert` och `bonus_claims_update` (släpps och skapas igen – kommunen läser bara skickade och beslutade anspråk, ekonomens ändring från 0026 finns inte längre eftersom raden inte har belopp), funktionen `mm.customer_safe_config` (`create or replace` – tar också bort `bonus.capOre` ur kommunens version av avtalet), rättigheten att läsa `bonus_claims` direkt (inloggade läser bara id, ärende, avtal, steg och läge i tabellen – resten via den nya vyn `bonus_claims_public`, där ekonomen inte ser underlaget, kommentaren, checklistan, verifieringens typ eller motiveringen), och det unika indexet `invoice_lines_draft_case_key`, som ersätts av `invoice_lines_draft_case_periodic_key` (samma regel för periodiska rader) och `invoice_lines_draft_bonus_claim_key` (det nya skapas före det gamla tas bort). Inga rader raderas.
   - **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). `alter table` och de nya indexen tar starka lås på `bonus_claims`, `invoice_lines` och `invoice_drafts`. Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** – kör då filen igen, gärna utanför arbetstid.
2. **Koden med bonusstegen** driftsätts. Före prislistan är bonus fortfarande av i avtalet (det gamla avsnittet `bonus` utan modellen), så inget syns ännu.
3. **`supabase/manual/2026-11-bonus-botkyrka.sql`** – körs en gång för hand i produktionen efter Karims ja, aldrig automatiskt. Lägger in de fem prisraderna (BOT-BONUS-1 … 5, enhet `bonus_step`, 25 % moms, giltiga 2026-09-10 – 2027-09-09) och avsnittet `bonus` i Botkyrkas avtalskonfiguration (samma värden som `BOTKYRKA_CONFIG`), och skriver en rad i revisionsloggen per ändring – utan belopp. Tål att köras igen, också efter delmålsfilen (tröskeln `bonus.stepItemMin` står kvar; granskningen 2026-11-16) och efter aktivitetsfilen (`bonus.stepItemActivities` står kvar, Karims beslut 2026-12-02); stoppar om 0039 inte är applicerad. Prövas i `src/data/supabase/manual-bonus.test.ts`. Lägg också upp artiklarna BOT-BONUS-1 … BOT-BONUS-5 (moms 25 %) i Fortnox innan den första bonusfakturan skapas där – Fortnox är inte kopplat, så ekonomen skapar bonusfakturan för hand ur Excel-underlaget och markerar den som manuellt fakturerad.

**Driftordning:** 0039 **före** koden – koden läser och skriver de nya kolumnerna och `bonus_claim_decisions`, och ekonomens fakturor läser `invoice_lines.bonus_claim_id`; utan dem slutar Fakturering och deltagarkortets kort Bonus att fungera. Prislistan och konfigurationen **efter** koden – den äldre koden känner inte enheten `bonus_step`. Från nästa körning av `report_schedule` (högst tio minuter) skapas förslagen från regeln: **också för alla historiska resultat som uppfyller reglerna** (arbete eller studier med verifiering, praktik under insatsen, närvaro och bedömningar) – coachen granskar och skickar, eller återtar det som inte ska skickas. Inget skickas till kommunen utan att en människa trycker Skicka.

Kontroll efteråt (i SQL Editor):

- `select count(*) from public.bonus_claim_decisions;` svarar 0 och `select count(*) from public.bonus_claims where amount_ore is not null;` svarar 0.
- `select tgname from pg_trigger where tgname in ('bonus_claims_check', 'bonus_claims_guard', 'bonus_claim_decisions_check', 'bonus_claim_decisions_apply', 'bonus_claim_decisions_append_only', 'invoice_lines_bonus_check') order by tgname;` ger sex rader.
- `select indexname from pg_indexes where indexname in ('bonus_claims_case_step_active_key', 'bonus_claim_decisions_claim_id_key', 'invoice_lines_draft_case_periodic_key', 'invoice_lines_draft_bonus_claim_key', 'invoice_drafts_bonus_key') order by indexname;` ger fem rader, och `invoice_lines_draft_case_key` finns inte längre.
- `select count(*) from pg_policies where tablename = 'bonus_claim_decisions';` svarar 2 (select och insert).
- `select string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants where table_schema = 'public' and table_name = 'bonus_claim_decisions' and grantee = 'service_role';` svarar `INSERT,SELECT`, och `select oid::regprocedure from pg_proc where proname = 'apply_bonus_decision';` ger en rad: `mm.apply_bonus_decision(text,boolean)`.
- `select count(*) from public.bonus_claims_public;` fungerar (vyn finns), och `select has_column_privilege('authenticated', 'public.bonus_claims', 'snapshot', 'select');` svarar `false` (underlaget läses bara via vyn).
- Efter prislistan: `select code, price_ore from public.price_items where unit = 'bonus_step' order by code;` ger fem rader, `select config -> 'bonus' ->> 'enabled' from public.contracts where contract_number = '332026110';` svarar `true`, och som kommunens handläggare har `select config -> 'bonus' from public.contracts_public;` ingen `capOre`.
- Prova i appen: deltagarkortets Händelser har kortet **Bonus** med fem bonussteg; Min vecka visar "Bonus att granska" när jobbet har kört; ekonomens prislista har bonusstegen och taket.

### Migration 0040 (deltagaren kom inte till första mötet) – körs FÖRE koden

`supabase/migrations/0040_uteblivet_forsta_mote.sql` i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting): Karims beslut 2026-11-09 (SPEC §7.4). Körs efter 0039 – kör migrationerna i nummerordning.

- **Nytt:** tabellen `first_meeting_no_shows` (deltagaren kom inte till första mötet: ärendet, avtalet, mötet `meeting_at`, slaget `kind` uteblev eller giltig, orsaken `reason` – krävs vid giltig frånvaro, högst 300 tecken – och vem och när; unik på ärende och möte) med RLS: läses av Miljonbemanning med åtkomst full eller team till ärendet – aldrig kommunen och aldrig ekonomen; skapas av den som arbetar i ärendet (`mm.work_on`), i avtalet och i eget namn. Inloggade läser och skapar – ändrar och raderar aldrig. Service role läser, skapar och raderar (gallring) men ändrar aldrig, och ingen har `truncate`. Triggern `first_meeting_no_shows_check` (för alla roller, också service role: ett bekräftat ärende utan startdatum, i ärendets avtal, ärendets första möte och mötets tid har varit – för inloggade dessutom den som arbetar i ärendet, annars ett och samma nekande `42501` utan uppgifter om ärendet, i eget namn och med aktuell tid) med hjälpfunktionen `mm.first_meeting_no_show_problem` (security definer, svarar bara med en kod), och triggern `first_meeting_no_shows_append_only` (ändring för alla roller, radering för inloggade).
- **Nytt på `cases`:** triggern `cases_start_date_no_show_guard` (before insert or update of start_date, funktionen `mm.guard_case_start_after_no_show`, security definer) – ett startdatum sätts inte så länge ärendets första möte (`first_meeting_at`) är registrerat som ett möte som deltagaren inte kom till, för alla roller, också service role och Ändra startdatum. Efter ett nytt första möte gäller den vanliga regeln. Den ändrar inga rader och körs efter `cases_start_date_guard` (0038).
- **Befintliga objekt som ersätts:** inga. Inga befintliga tabeller, rader, funktioner, policyer eller rättigheter ändras – `cases` får bara den nya triggern.
- **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Den nya triggern tar ett kort, starkt lås på `cases` (het tabell), i övrigt skapas bara den nya tabellen (med främmande nycklar till `cases`, `contracts` och `profiles`). Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** och inget ändras – kör då filen igen, gärna utanför arbetstid.

**Driftordning:** 0040 ska vara applicerad **innan** koden med "Deltagaren kom inte" driftsätts. Koden läser `first_meeting_no_shows` varje gång deltagarkortet, ärendelistan, tidslinjen, coachens och samordnarens Min vecka, inkorgen, ledningens nyckeltal och beställarrapporten (med svarstider) visas – utan tabellen slutar de att fungera. Koden från före 0040 påverkas inte av migrationen. 0040 förutsätter inget från 0036–0039 utom hjälpfunktionerna från 0002, 0003 och 0019 (`mm.work_on`, `mm.case_ids`, `mm.member_in`, `mm.app_now`).

Kontroll efteråt (i SQL Editor):

- `select count(*) from public.first_meeting_no_shows;` svarar 0.
- `select tgname from pg_trigger where tgname in ('first_meeting_no_shows_check', 'first_meeting_no_shows_append_only', 'cases_start_date_no_show_guard') order by tgname;` ger tre rader.
- `select count(*) from pg_policies where tablename = 'first_meeting_no_shows';` svarar 2 (select och insert).
- `select indexname from pg_indexes where indexname = 'first_meeting_no_shows_case_meeting_key';` ger en rad.
- `select grantee, string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants where table_schema = 'public' and table_name = 'first_meeting_no_shows' group by grantee;` ger `INSERT,SELECT` för `authenticated` och `DELETE,INSERT,SELECT` för `service_role` (och ingenting för `anon`).
- Prova i appen: ett bekräftat ärende vars första möte har varit visar **Deltagaren kom inte** bredvid Starta insatsen. Registrera uteblev – rutan "Kom inte till första mötet …" visas med **Boka nytt första möte**, Starta insatsen försvinner, ingen närvaro och inget tillfälle skapas, och som kommunens handläggare syns ingenting av det i portalen.

### Migration 0041 och intagsansvarig – 0041 FÖRE koden, vem som är intagsansvarig EFTER koden

Karims beslut 2026-11-09 (SPEC §4 och §7.4): avtalets intagsansvarige tar emot nya beställningar utan samordnarens OK, och samordnarna får en notis i appen. Tre steg, i den här ordningen:

1. **`supabase/migrations/0041_intagsansvarig.sql`** i *SQL Editor* (hela filen på en gång – den tål att köras igen, och en andra körning ändrar ingenting). Körs efter 0040 – kör migrationerna i nummerordning. **Filen körs som en transaktion:** SQL Editor och Supabase CLI gör det; med psql alltid `psql -1 -f` – aldrig `psql -f` utan `-1` och aldrig sats för sats (mellan den nya kolumnen och den ombyggda `mm.visible_contracts()` svarar varje läsning av avtalet annars med fel).
   - **Nytt:** kolumnen `contracts.intake_coach_id` (text, nullbar, främmande nyckel till `profiles` med `on delete set null`, index `contracts_intake_coach_id_idx`) – tom i alla avtal efter migrationen, och tom = samordnaren tar emot, som förut. Triggern `contracts_intake_coach_check` (funktionen `mm.check_contract_intake_coach`, security definer – för alla roller, också service role): personen har rollen coach i avtalet när kolumnen sätts eller byts (felkod `23514`). Funktionen `mm.is_intake_coach(contract_id)` (den inloggade agerar som coach och är avtalets intagsansvarige – svarar bara ja eller nej).
   - **Nytt på `cases`:** triggern `cases_accept_guard` (before update of status, confirmed_at, contract_id, funktionen `mm.guard_case_accept`) – för inloggade: en beställning som väntar på svar (`received`, `acknowledged`) blir bekräftad, pågående eller pausad bara av samordnaren, avtalsansvarig eller avtalets intagsansvarige (i ärendets avtal före ändringen), och avböjd bara av samordnaren eller avtalsansvarig (felkod `42501`). En beställning som aldrig togs emot (avböjd, eller avslutad utan `confirmed_at`) blir aldrig bekräftad, pågående eller pausad i efterhand, och `confirmed_at` ändras bara i ändringen som tar emot beställningen. Ärendets avtal (`contract_id`) ändras aldrig av en inloggad – annars kunde ärendet flyttas till ett avtal där man är intagsansvarig och tas emot där. Ingen hanterare gör sådana ändringar. Före 0041 stoppade bara appens rollkontroll en coach. Service role rörs inte. Triggern ändrar inga rader.
   - **Ny rättighet på `cases`:** `grant select (status) on public.cases to authenticated`. Inloggade fick bara läsa `cases.id` direkt i tabellen (0013). Koden tar emot en beställning och startar en insats med ett villkor på statusen (`update … where id = … and status in (…)`), och Postgres kräver läsrätt på kolumnerna i villkoret. Statusen visas redan omaskerad i vyn `cases_public` för samma rader (policyn `cases_select` är oförändrad) – ingen ser något nytt.
   - **Befintliga objekt som ersätts:** funktionen `mm.visible_contracts()` (`create or replace` – samma rader som förut, kolumnerna i tabellens ordning med den nya sist; kommunens roller får `null` i `intake_coach_id`) och vyn `public.contracts_public` (`create or replace` – samma kolumner som förut plus den nya sist; rättigheterna sätts om till samma som förut: `select` för `authenticated` och `service_role`, ingenting för `anon`). Funktionen returnerar tabellens radtyp och vyn har en fast kolumnlista, så båda måste byggas om när tabellen får en kolumn – **kör därför hela filen på en gång** (samma fallgrop som i 0025). Inga rader, policyer eller andra rättigheter ändras, och inget raderas.
   - **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Den nya kolumnen och de två triggrarna tar korta, starka lås på `contracts` och `cases` (het tabell), och den främmande nyckeln ett kort lås på `profiles`. Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** – kör då hela filen igen, gärna utanför arbetstid.
2. **Koden med intagsansvarig** driftsätts. Så länge avtalet saknar intagsansvarig är allt som förut: bara samordnaren och avtalsansvarig tar emot, och ingen ny notis går till någon coach. Notisen "Ny deltagare mottagen" till de andra samordnarna börjar gälla direkt.
3. **`supabase/manual/2026-11-intagsansvarig-botkyrka.sql`** – körs en gång för hand i produktionen efter Karims ja, aldrig automatiskt. Filen i repot har en platshållare överst (raden **FYLL I HÄR**, `ERSÄTT_MED_PROFILENS_ID`): byt ut den mot coachens id i `public.profiles` **i kopian du kör** – skriv aldrig ett riktigt id eller namn i filen i repot. Filen sätter `intake_coach_id` i avtalet med avtalsnummer 332026110 och skriver en rad i revisionsloggen (`contract.intake_coach_changed`, bara id:n). Den vägrar – och ändrar ingenting – om 0041 saknas, om id:t inte är ifyllt, om profilen inte finns, är spärrad eller inte har rollen coach i avtalet. Tål att köras igen. Prövas i `src/data/supabase/manual-intagsansvarig.test.ts`. **Alternativ utan SQL:** systemadministratören väljer personen i appen på avtalssidan (`/admin/avtal`, Avtalsfakta → **Intagsansvarig – tar emot nya deltagare**) – samma resultat och samma loggrad. Därefter byts personen alltid i appen, till exempel vid semester.

**Driftordning:** 0041 **före** koden – **annars går det inte att acceptera ett avrop eller starta en insats, för någon roll**: koden skriver ärendet med ett villkor på statusen, och utan läsrätten på `cases.status` nekar databasen ändringen (felkod `42501`, i appen "behörighet saknas"). Det gäller både Ta emot/Acceptera och Starta insatsen (också den vanliga starten, inte bara när deltagaren kom tidigare). Koden skriver dessutom `contracts.intake_coach_id` (avtalssidan) och förutsätter triggrarna. Koden från före 0041 påverkas inte av migrationen (kolumnen är tom och bara samordnaren och avtalsansvarig tar emot där). Vem som är intagsansvarig sätts **efter** koden – den äldre koden visar varken raden på Min vecka eller knappen Ta emot. 0041 förutsätter hjälpfunktionerna från 0002 (`mm.current_role`, `mm.current_profile_id`, `mm.is_kom`, `mm.is_mb`, `mm.member_in`, `mm.my_contract_ids`) och `mm.customer_safe_config` (senast 0039).

**Beställningar som redan väntar** när personen väljs i appen ger den nya personen en notis per beställning (och den förra personens notiser märks som lästa). Sätts personen med den manuella filen (steg 3) skrivs inga notiser – beställningarna står ändå som rader på den intagsansvariges Min vecka, och samordnaren ser dem i avropsinkorgen som förut.

Kontroll efteråt (i SQL Editor):

- `select count(*) from public.contracts where intake_coach_id is not null;` svarar 0 direkt efter migrationen (1 efter steg 3).
- `select tgname from pg_trigger where tgname in ('contracts_intake_coach_check', 'cases_accept_guard') order by tgname;` ger två rader, och `select pg_get_triggerdef(oid) from pg_trigger where tgname = 'cases_accept_guard';` innehåller `BEFORE UPDATE OF status, confirmed_at, contract_id`.
- `select has_column_privilege('authenticated', 'public.cases', 'status', 'select'), has_column_privilege('authenticated', 'public.cases', 'lead_coach_id', 'select');` svarar `true` och `false` (bara id och status läses direkt i tabellen).
- `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'contracts_public' order by ordinal_position desc limit 1;` svarar `intake_coach_id`, och `select count(*) from public.contracts_public;` fungerar.
- `select string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants where table_schema = 'public' and table_name = 'contracts_public' and grantee = 'authenticated';` svarar `SELECT`, och samma fråga för `anon` ger ingen rad.
- `select has_function_privilege('anon', 'mm.is_intake_coach(text)', 'execute');` svarar `false`.
- Efter steg 3: `select id, contract_number, intake_coach_id from public.contracts where contract_number = '332026110';` visar personen, och `select details from public.audit_log where action = 'contract.intake_coach_changed' order by occurred_at desc limit 1;` har bara `from`, `to` och `source`.
- Prova i appen: som systemadministratör visar avtalssidan fältet **Intagsansvarig – tar emot nya deltagare**. Som den intagsansvarige: en ny beställning ger notisen "Ny beställning att ta emot – BOT-…" och en rad på Min vecka med **Ta emot**; efter Ta emot ser en samordnare notisen "Ny deltagare mottagen – BOT-…". Som en annan coach syns varken raden eller knappen. Som kommunens handläggare syns ingenting om vem som är intagsansvarig.

### Migration 0042 (SMS att skicka och seriens tid) – körs FÖRE koden

`supabase/migrations/0042_sms_for_hand.sql` i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting): Karims beslut 2026-11-11 (SPEC beslutet 2026-11-11 punkt 8, §9). Körs efter 0041 – kör migrationerna i nummerordning.

- **Nytt på `outbound_messages`:** kolumnen `sent_by` (text, får vara tom) – vem som markerade ett SMS som skickat för hand på coachens Min vecka (status `sent_manually`, en ny status – kolumnen `status` är text utan check sedan 0006). Tom för allt som servern skickar. Ingen främmande nyckel, inget standardvärde (ingen omskrivning av tabellen), ett kort lås (`lock_timeout` 5 sekunder – kör filen igen om den avbryts med 55P03).
- **Behörigheten är oförändrad** (0006): systemadministratören och samordnaren läser utskicksloggen, ingen inloggad skriver – raden skrivs av servern.
- **Nytt på `group_activities`** (granskningen 2026-11-11, SPEC beslutet 2026-11-11 punkt 4): kolumnen `series_slot` (timestamptz, får vara tom) – seriens tid för ett tillfälle i en återkommande aktivitet, den tid jobbet skapade det på. Ändras aldrig, inte heller när tillfället får ny tid. Check `group_activities_series_slot_series` (bara med en serie) och unikt index `group_activities_series_slot_key` på (`series_id`, `series_slot`) där båda finns – jobbet kan inte skapa ett andra tillfälle på seriens tid. Befintliga tillfällen fylls i: seriens tid ur en tidigare flytt i revisionsloggen (`group_activity_series.occurrence_moved`), annars tillfällets tid. Kolumnskyddet (`mm.protect_group_activity_columns`) nekar inloggade att ändra kolumnen. Korta lås (`lock_timeout` 5 sekunder).

**Driftordning:** 0042 **före** koden – koden skriver `sent_by` när en coach trycker **Markera som skickat** och `series_slot` när jobbet skapar ett tillfälle i en serie; utan kolumnerna misslyckas markeringen (felet syns för coachen, ingenting sparas) och jobbets steg för tillfällena (felorsaken sparas, nästa körning försöker igen). Övriga delar av appen påverkas inte. Koden från före 0042 påverkas inte av migrationen.

Kontroll efteråt (i SQL Editor):

- `select data_type, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'outbound_messages' and column_name = 'sent_by';` ger `text`, `YES`.
- `select count(*) from public.group_activities where series_id is not null and series_slot is null;` ger 0, och `select indexname from pg_indexes where indexname = 'group_activities_series_slot_key';` ger en rad.
- Prova i appen: som coach visar Min vecka **Veckans tider att skicka** (från fredag) och **SMS att skicka**. **Markera som skickat** tar bort raden; i utskicksloggen (`/admin/mallar`) står SMS:et med statusen "Skickat för hand" – utan nummer.

### Migration 0043 och startlistan (delmål) – 0043 FÖRE koden, startlistan EFTER koden

Karims beslut 2026-11-11 (SPEC beslutet 2026-11-11 om delmål, §7.7 och §7.17): delmål per progressionsområde, deltagarens läge (Tränar, Uppnått) och punkterna i steg 1–2 ur de uppnådda delmålen. Tre steg, i den här ordningen:

1. **`supabase/migrations/0043_delmal.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Körs efter 0042 – kör migrationerna i nummerordning.
   - **Nytt:** tabellen `progress_goals` (katalogen per avtal: område, namn, ordning, aktiv, `step_items`) med RLS – läses av Miljonbemanning i avtalet utom ekonomen, skapas och ändras av avtalsansvarig och systemadministratören i eget namn. Ingen rättighet att ta bort, inte ens för service role: ett delmål inaktiveras. Triggern `progress_goals_check` (`mm.check_progress_goal`, området finns i avtalets `progression.areas`; id, avtal, område och skapare ändras aldrig).
   - **Nytt:** samma namn bara en gång i ett område (unikt index `progress_goals_label_key` på avtal, område och namnet utan skillnad på stora och små bokstäver).
   - **Nytt:** tabellen `case_progress_goals` (läget per ärende och delmål, unikt index `case_progress_goals_case_goal_key`) med RLS – läses med full åtkomst eller teamåtkomst till ärendet, skrivs och tas bort av den som arbetar i ärendet. Triggern `case_progress_goals_check` (`mm.check_case_progress_goal`): raden hör till ärendets avtal, delmålet till samma avtal, ett nytt läge gäller ett aktivt delmål och underlaget hör till ärendet; för inloggade dessutom att id:t inte ändras och att dagen för Uppnått ligger mellan startdatumet och i dag. Inloggade skriver bara i eget namn med källan `manual`; Tränar automatiskt (`source = 'auto'`) skrivs av servern.
   - **Nytt:** tabellen `activity_progress_goals` (delmålen på deltagarens egna tillfällen: id = tillfällets id med `on delete cascade`, ärendet, `goal_ids`) med RLS – läses med full åtkomst eller teamåtkomst till ärendet (aldrig kommunen eller ekonomen, som läser tillfällena), skapas och ändras av den som arbetar i ärendet i eget namn; ingen delete för inloggade. Triggern `activity_progress_goals_check` (`mm.check_activity_progress_goals`): tillfället hör till ärendet och är inte en rad i en gruppaktivitet, delmålen finns i avtalet och de som läggs till är aktiva, högst 20. **`public.activities` får inga nya kolumner.**
   - **Nytt på `group_activities` och `group_activity_series`:** kolumnen `progress_goal_ids` (text[], inte tom, standardvärdet `'{}'` – ingen omskrivning av tabellen), kontrollerna `*_progress_goal_ids_check` (högst 20) och triggrarna `*_progress_goal_tags` (delmålen finns i avtalet och de som läggs till är aktiva). Läs- och skrivreglerna för tabellerna är oförändrade.
   - Triggrarna prövar inte en inloggad som inte får skriva raden – policyn nekar då med 42501 utan att säga något om katalogen.
   - **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Kolumnerna och kontrollerna tar ett starkt lås (AccessExclusiveLock) på `group_activities` och `group_activity_series`, och den nya tabellens främmande nycklar ett lås på `activities` och `cases` – låsen hålls tills filen är klar (en transaktion). Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** – kör då filen igen, gärna utanför arbetstid.
2. **Koden med delmålen** driftsätts. Före startlistan är katalogen tom: kortet Delmål syns inte och Tränar delmål finns inte i formulären. **Obs:** steg 1 i Progression och resultat föreslås nu bara när de fyra punkterna är uppfyllda av uppnådda delmål – tills startlistan är inlagd och delmål har markerats uppnått föreslås inget nytt steg 1. Redan skickade anspråk påverkas inte.
3. **`supabase/manual/2026-11-delmal-botkyrka.sql`** – körs en gång för hand i produktionen efter Karims ja, aldrig automatiskt. Lägger in startlistan (25 delmål, id `pg-<avtalets id>-01 … 25`, samma som `DEFAULT_PROGRESS_GOALS` i `src/core/progress-goals.ts`) i avtalet med avtalsnummer 332026110 och sätter `bonus.stepItemMin` till `{"ansokningshandlingar": 2}` i avtalskonfigurationen (samma som `BOTKYRKA_CONFIG`). Skriver en rad i revisionsloggen för startlistan och en för konfigurationen – bara id:n och antal, inga namn. Ett delmål som redan finns rörs inte (inte heller om det har bytt namn eller inaktiverats i appen). Tål att köras igen; stoppar om 0043 inte är applicerad. Prövas i `src/data/supabase/manual-delmal.test.ts`.

**Driftordning:** 0043 **före** koden – koden läser och skriver `progress_goals`, `case_progress_goals`, `activity_progress_goals` och `progress_goal_ids`; utan dem slutar deltagarkortets fliken Händelser, aktivitetsformulären och närvaron att fungera. Startlistan **efter** koden. Koden från före 0043 påverkas inte av migrationen (kolumnerna har standardvärdet och tabellerna är tomma).

Kontroll efteråt (i SQL Editor):

- `select count(*) from pg_policies where tablename in ('progress_goals', 'case_progress_goals', 'activity_progress_goals');` svarar 10 (select, insert och update på katalogen; select, insert, update och delete på lägena; select, insert och update på de egna tillfällenas delmål).
- `select tgname from pg_trigger where tgname in ('progress_goals_check', 'case_progress_goals_check', 'activity_progress_goals_check', 'group_activities_progress_goal_tags', 'group_activity_series_progress_goal_tags') order by tgname;` ger fem rader.
- `select string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants where table_schema = 'public' and table_name = 'progress_goals' and grantee = 'service_role';` svarar `INSERT,SELECT,UPDATE` (ingen `DELETE`).
- `select count(*) from public.activity_progress_goals;` svarar 0 före startlistan, och `select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'activities' and column_name = 'progress_goal_ids';` svarar 0.
- Efter startlistan: `select count(*) from public.progress_goals where contract_id = (select id from public.contracts where contract_number = '332026110');` svarar 25, och `select config -> 'bonus' -> 'stepItemMin' from public.contracts where contract_number = '332026110';` svarar `{"ansokningshandlingar": 2}`.
- Prova i appen: som avtalsansvarig visar **Avtalet → Delmål** de 25 delmålen per område; som coach har Ny aktivitet **Tränar delmål**, och deltagarkortets Händelser har kortet **Delmål**. Som kommunens handläggare syns inget av det.

### Migration 0044 (kommunen utan närvaro och möten) – koden FÖRE eller samtidigt, 0044 EFTER

Karims beslut 2026-11-25 (SPEC beslutet 2026-11-25 om kommunen, §4 och §7.0): Botkyrkas handläggare ska inte se deltagarnas närvaro och möten. Portalens deltagarsida visar ingen närvaro längre, och databasen låser kommunen ute från tillfällena och närvaron. **Inte applicerad än** – appliceras av samordnaren efter Karims ja.

1. **Koden** (deltagarens sida i portalen utan kortet Närvaro; `kommun.deltagare` läser varken tillfällen, närvaro eller mötesrapporter) driftsätts först. Den fungerar både före och efter 0044.
2. **`supabase/migrations/0044_kommun_utan_narvaro.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Körs efter 0043 – kör migrationerna i nummerordning. **Filen körs som en transaktion** (SQL Editor och CLI gör det; med psql alltid `psql -1 -f`): policyn byts i samma steg som den tas bort.
   - **Ändras:** policyerna `activities_select` och `attendance_select` och using-villkoret i `activities_update` och `attendance_update` – från `mm.case_ids('{full,team,billing,customer}')` till `mm.case_ids('{full,team,billing}')`. Kommunens handläggare läser inga tillfällen och ingen närvaro längre, inte heller i egna ärenden; Miljonbemanning och ekonomen (fakturering) läser exakt som förut. Ändringarnas with check är oförändrad (`mm.work_on(case_id)`, för närvaron också `source = 'manual'` från 0030).
   - **Oförändrat:** `check_ins` (mötesrapporterna läste kommunen aldrig), `reports` (veckorapporterna, månadsrapporterna och slutrapporterna levereras till handläggaren som förut – de byggs i ett systemsteg), insert- och delete-policyerna, rättigheterna och alla rader.
   - **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Att byta en policy tar ett starkt lås på `activities` och `attendance` (heta tabeller – närvaron registreras hela dagen) tills filen är klar. Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** – kör då filen igen, gärna utanför arbetstid.

**Driftordning:** koden **före** (eller samtidigt med) 0044 – koden från före beslutet läser närvaron på deltagarens sida med handläggarens behörighet och skulle efter 0044 visa "Det har inte varit några tillfällen den senaste månaden" i stället för närvarograden. Ingenting annat i portalen läser tillfällena eller närvaron med handläggarens behörighet. Migrationen förutsätter `mm.case_ids` och `mm.work_on` (båda från 0003).

Kontroll efteråt (i SQL Editor):

- `select policyname, qual from pg_policies where tablename in ('activities', 'attendance') and policyname in ('activities_select', 'activities_update', 'attendance_select', 'attendance_update') order by policyname;` ger fyra rader, alla med `{full,team,billing}` och ingen med `customer`.
- `select count(*) from pg_policies where tablename in ('activities', 'attendance', 'check_ins');` svarar 10 (som före 0044).
- Prova i appen: som kommunens handläggare visar deltagarens sida i portalen inget kort Närvaro, och **Rapporter och meddelanden** öppnar veckorapporterna om närvaro – sedan Karims beslut 2026-12-02 med bara närvarograden per deltagare (avsnittet nedan). Som coach och ekonom är Närvaro, Min vecka och fakturaunderlaget oförändrade.

### Kommunens avtalsansvarig (Karims beslut 2026-11-27) – ingen migration, koden FÖRE värdet

Kommunens kontaktperson för avtalet står i avtalskonfigurationen: `contracts.config.customerContact` = `{"name": "…", "phone": "+46…", "email": "…"}` (jsonb – ingen migration, ingen ny kolumn, inga nya rättigheter; bara systemadministratören ändrar avtalet, policyn `contracts_update` från 0002). Alla tre fälten krävs och inga andra: namnet 1–80 tecken utan mellanslag först eller sist, telefonnumret som svenskt E.164-nummer (`+46` och numret utan inledande nolla, till exempel `+46701234567` för 070-123 45 67) och en hel e-postadress (högst 254 tecken). Kommunen kan läsa avsnittet i sitt avtal (vyn `contracts_public` – personen är kommunens egen); ingen sida i portalen visar det.

**Driftordning: koden före värdet.** Den äldre koden godtar inga okända avsnitt i avtalskonfigurationen (zod-schemat är strikt överst) och prövar konfigurationen på ett ställe: självregistreringen i portalen (`selfRegistrationContracts` i `src/core/self-registration.ts`). Står `customerContact` i avtalet medan den äldre koden körs kan **inga nya handläggare på kommundomänen skapa konto** – allt annat fungerar som förut. Samma sak med den nya koden om värdet har fel form (numret skrivet som 070-…, ett extra fält, ett tomt namn): lägg därför helst in kontaktpersonen i appen.

1. **Koden med kommunens avtalsansvarig** driftsätts.
2. **Värdet läggs in** – i appen eller med SQL, aldrig i repot:
   - **I appen (rekommenderas):** systemadministratören öppnar `/admin/avtal`, Avtalsfakta → **Kommunens avtalsansvarig** → **Ändra**, fyller i Namn, Telefon och E-post och trycker Spara. Numret får skrivas som 070-123 45 67 – det sparas som `+46…`. Tre tomma fält tar bort kontaktpersonen. Revisionsloggen får `contract.customer_contact_changed` med bara fältnamnen (`fields`).
   - **Med SQL** (i *SQL Editor*, en gång – fyll i värdena **i kopian du kör**, skriv dem aldrig i repot eller i en commit):

     ```sql
     begin;
     update public.contracts
        set config = jsonb_set(config, '{customerContact}', jsonb_build_object('name', 'NAMN', 'phone', '+46NUMMER', 'email', 'E-POST'))
      where contract_number = '332026110';
     insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
     select 'log-kommunkontakt-' || gen_random_uuid()::text, now(), 'system', 'contract.customer_contact_changed', 'contract', id, id, '{"fields": ["name", "phone", "email"], "source": "manual"}'::jsonb
       from public.contracts where contract_number = '332026110';
     commit;
     ```

Kontroll efteråt (i SQL Editor) – alla fyra ska svara `true`, annars är självregistreringen stängd tills värdet rättats:

```sql
select (c ->> 'phone') ~ '^\+46[1-9][0-9]{6,8}$' as phone_ok,
       (select array_agg(k order by k) from jsonb_object_keys(c) k) = array['email', 'name', 'phone'] as keys_ok,
       length(c ->> 'name') between 1 and 80 and (c ->> 'name') = btrim(c ->> 'name') as name_ok,
       length(c ->> 'email') <= 254 and (c ->> 'email') ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' as email_ok
  from (select config -> 'customerContact' as c from public.contracts where contract_number = '332026110') x;
```

- Ta bort med SQL: `update public.contracts set config = config - 'customerContact' where contract_number = '332026110';`
- Prova i appen: avtalssidan visar namnet, numret som 070-123 45 67 och adressen som text (inga länkar), och **Revisionslogg** visar "Ändrade kommunens avtalsansvarig" med "Fält: namn, telefon, e-post" – aldrig värdena.

### Migration 0045 och regeln för ogiltig frånvaro över 20 % – 0045 FÖRE koden, regeln EFTER koden

Karims beslut 2026-11-25 (SPEC beslutet 2026-11-25 om ogiltig frånvaro, §6.1, §6.2, §7.6, §7.7, §7.11 e och §7.12): över 20 % ogiltig frånvaro i en kalendermånad ger en avvikelse, Övrig avvikelse i månadsbedömningen och beställarrapportens avvikelser per typ. **Inte applicerad än** – appliceras av samordnaren efter Karims ja. Tre steg, i den här ordningen:

1. **`supabase/migrations/0045_avvikelsetyp.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Körs efter 0044 – kör migrationerna i nummerordning (0046 och 0047 är reserverade för statistiken och uteblivet första möte).
   - **Nytt:** kolumnen `deviations.kind` (text, inte null, standard `'other'` – ingen omskrivning av tabellen) och kontrollen `deviations_kind_check` (`absence`, `red_status`, `other`). Rader med en avstämning (`check_in_id`) får `red_status`.
   - **Oförändrat:** policyerna (RLS) för `deviations`, rättigheterna och alla andra tabeller. Inga rader raderas. Kod från före migrationen skriver utan `kind` och får `other`.
   - **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Kontrollen läser tabellen under ett starkt lås tills filen är klar – avvikelserna är få. Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** – kör då filen igen.
2. **Koden** driftsätts. Utan regeln i avtalet (steg 3) skapas inga automatiska avvikelser; Övrig avvikelse, Fyll i åtgärd och beställarrapportens rad Övriga avvikelser fungerar direkt. En beställarrapport som lämnas mellan steg 2 och steg 3 (till exempel novembers) behöver inte vänta: gränsen i ögonblicksbilden är konfigurationen vid leveransen, så när regeln slås på i steg 3 ser rapporten inte ut att ha ändrats (ingen Rätta).
3. **`supabase/manual/2026-11-franvaro-avvikelse-botkyrka.sql`** – körs en gång för hand i produktionen efter Karims ja, aldrig automatiskt. Sätter `attendance.invalidAbsenceDeviation` till `{"percentAbove": 20, "minSessions": 5}` i avtalet med avtalsnummer 332026110 (samma som `BOTKYRKA_CONFIG`) och skriver en rad i revisionsloggen (`contract.config_updated` – bara nyckeln och beslutets datum). Vägrar om 0045 saknas, om det inte finns exakt ett avtal med numret eller om avtalet saknar avsnittet `attendance`. Tål att köras igen. Prövas i `src/data/supabase/manual-franvaro-avvikelse.test.ts`. Från nästa närvaroregistrering (och jobbet 18:00, som kontrollerar innevarande och föregående månad) skapas avvikelserna – också för månader som redan är över gränsen.

**Driftordning:** 0045 **före** koden – koden skriver `deviations.kind`. Regeln **efter** koden: den äldre koden har ett strikt zod-schema för avsnittet `attendance` och godtar inte nyckeln – står den i avtalet medan den äldre koden körs kan avtalskonfigurationen inte läsas där den prövas, bland annat **självregistreringen** (inga nya handläggare kan skapa konto).

**Återställning:** ta bort nyckeln **först**, sedan den äldre koden. 0045 kan ligga kvar (den äldre koden skriver utan `kind`). Medan den nya koden körs utan nyckeln räknas de automatiska avvikelserna med i beställarrapportens och APT-sammanställningens Övriga avvikelser (raderna blir summan), och lämnade beställarrapporter ser inte ut att ha ändrats:

```sql
update public.contracts set config = config #- '{attendance,invalidAbsenceDeviation}' where contract_number = '332026110';
```

Kontroll efteråt (i SQL Editor):

- `select kind, count(*) from public.deviations group by kind order by kind;` – `red_status` för avvikelserna från mötesrapporter, `other` för resten (före regeln ingen `absence`).
- `select conname from pg_constraint where conname = 'deviations_kind_check';` ger en rad, och `select count(*) from pg_policies where tablename = 'deviations';` svarar 3 (som före 0045).
- Efter regeln: `select config -> 'attendance' -> 'invalidAbsenceDeviation' from public.contracts where contract_number = '332026110';` svarar `{"minSessions": 5, "percentAbove": 20}`.
- Prova i appen: som coach visar deltagarkortet (Mer → Avvikelser) en automatisk avvikelse med märket Automatiskt, raden "Ogiltig frånvaro: … av … registrerade tillfällen" och Fyll i åtgärd; Min vecka → Följ upp har Avvikelse att åtgärda. Som kommunens handläggare står avvikelsen i månadsrapportens avsnitt 6 utan antal.

### Puls & kvalitetsmätning – decemberutskicket (Karims beslut 2026-11-25) – ingen migration, koden FÖRE SQL:en

Decemberutskicket ska vara på plats **senast fredag 11 december**; mejlen går **måndag 14 december kl. 09.00** (påminnelse måndag 21 december 09.00, länken gäller till och med söndag 3 januari). Jobbet `pulse_campaign` läggs av jobbkörningen (cron varje minut) och skickar bara vardagar 08–20 som inte är helgdagar – en missad körning tas igen vid nästa tillåtna. Ingen migration: kolumnerna `pulse_invites.channel` och `occasion` är text, och svaren (jsonb) sparar skalan.

**Driftordning:**

0. **Frågorna är godkända** (Karims beslut 2026-12-04, SPEC §7.10 punkt 2): fråga 1–5 som de står, och fråga 6 är bara "Vill du skriva något?" – inget om personnummer; ett personnummer i den fria texten sparas som "[borttaget]". Ändras en fråga efter måndag 14 december går decembersvaren inte att jämföra med senare svar.
1. **Koden** med Puls & kvalitetsmätningen driftsätts.
2. **SQL:en** `supabase/manual/2026-12-puls-kvalitet-botkyrka.sql` körs en gång i *SQL Editor* (senast 11 december). Den sätter skalan 1–6 (nöjd 4–6), utskicket `2026-12` och etiketten "Nöjdhet (andel 4–6)", vägrar om ett annat utskick överlappar 14 december – 3 januari och tål att köras igen. **Inte före koden:** den äldre koden validerar avsnittet `pulse` strikt, och med de nya nycklarna slutar bland annat självregistreringen att fungera.
3. **Karim tar bort `MM_EMAIL_ALLOWLIST`** i Vercel (produktion) före måndag 14 december och **driftsätter igen** (*Deployments → Redeploy*) – en ändrad miljövariabel gäller bara nya driftsättningar. **Det öppnar ALLA mejl**, inte bara Puls & kvalitetsmätningen: deltagarnas kallelser och inbjudningar till deras egna adresser, och kommunens notiser till alla adresser på kommunens domän. Mejl som spärrlistan redan har stoppat i utskicket läggs i kön igen av nästa körning (var tionde minut) – ingen behöver göra något. **Tas spärrlistan bort sent flyttas påminnelsen:** den går en vecka efter det första mejlet (tidigast måndag 21 december 09.00), och den som får sitt första mejl efter onsdag 23 december får ingen påminnelse alls (24 december och 31 december–1 januari är helgdagar, länken gäller till söndag 3 januari). Ta därför bort den senast fredag 11 december.
4. **Kontrollera `MM_APP_URL`** (`https://www.miljonmatch.se`). Utan den skickas ingenting – jobbet misslyckas med orsaken "MM_APP_URL saknas – länken i Puls & kvalitetsmätningen kan inte skickas".

**Ny miljövariabel (valfri):** `MM_EMAIL_PARTICIPANT_REPLY_TO` – svarsadress för mejl till deltagare. Saknas den har deltagarens mejl ingen svarsadress (aldrig `avrop@`); foten säger "Det går inte att svara på det."

**Länkens token** räknas fram ur `MM_PNR_HMAC_KEY` (en egen undernyckel, `PnrCrypto.linkToken`) – bara SHA-256 sparas. **Byts `MM_PNR_HMAC_KEY` slutar alla länkar som är ute att fungera** (deltagaren ser "Länken fungerar inte."). Byt inte nyckeln medan ett utskick pågår.

Kontroll efteråt (i SQL Editor):

```sql
-- Avtalet har skalan och utskicket
select config->'pulse'->'scaleMax' as max, config->'pulse'->'satisfiedFrom' as nojd, config->'pulse'->'campaigns' as utskick
  from public.contracts where contract_number = '332026110';
-- Ett misslyckat utskicksjobb (orsaken står i last_error – inga personuppgifter)
select id, status, attempts, last_error, finished_at from public.jobs
 where kind = 'pulse_campaign' and status = 'failed' order by created_at desc limit 5;
-- Mejlen per läge (efter 09.00 den 14 december)
select template, status, status_reason, count(*) from public.outbound_messages
 where template in ('puls_kampanj', 'puls_paminnelse') group by 1, 2, 3 order by 1, 2;
```

Strax efter 09.00 den 14 december ska jobbet finnas – annars lades det aldrig (ett fel när jobbet läggs syns bara i Vercels loggar, "jobb: Puls & kvalitetsmätningen kunde inte läggas"):

```sql
select id, status, attempts, last_error from public.jobs where kind = 'pulse_campaign' and created_at >= '2026-12-14 08:00+01' order by created_at;
```

Samma siffror finns i appen: **Puls & kvalitetsmätning** i Min vardag (samordnare, avtalsansvarig och chef).

**Provkörning i testmiljön (valfri, före 11 december):** lägg ett utskick i testmiljöns avtal med en dag **efter** testklockans start (golvet stoppar allt före den), till exempel `{"key": "prov", "sendOn": "<en vardag efter testklockan>", "validThrough": "<samma dag + 6>"}` i `pulse.campaigns`, ställ testklockan på den dagen 09.00 och kör jobben. Testmiljöns spärrlista gäller – mejlen till testdatats adresser stoppas och läggs i kön igen; med `MM_EMAIL_REDIRECT_TO` går de till testaren. Ta bort utskicket efteråt.

**Återställning:** ta bort nycklarna **innan** koden rullas tillbaka – den äldre koden stoppar annars avtalet (bland annat självregistreringen):

```sql
update public.contracts set config = config #- '{pulse,scaleMax}' #- '{pulse,satisfiedFrom}' #- '{pulse,campaigns}'
 where contract_number = '332026110';
```

Etiketten "Nöjdhet (andel 4–6)" kan stå kvar (den äldre koden godtar den). Länkar och svar som redan finns ligger kvar – men **den äldre koden läser svaren på den nya enkäten som om de var den äldre**: fråga 3 (nytta av aktiviteterna) som stödet från coachen, så ett svar 1–2 där ger chefen en falsk flagga om lågt betyg på stödet, och nöjdheten räknas som andelen 4 eller högre utan skalans gräns. Rulla därför bara tillbaka koden om det är nödvändigt, och kvittera i så fall de flaggorna med en kommentar.

### Statistik – kommundel och födelseår (Karims beslut 2026-11-25) – 0046 FÖRE koden, de manuella filerna EFTER koden

Karims beslut 2026-11-25 (SPEC beslutet 2026-11-25 om statistik, §6.1, §6.2, §7.2 och §7.11 e och l): kön, ålder, kommundel och anvisande enhet i den interna månadsrapporten, kön, ålder och anvisande enhet i beställarrapporten (avsnitt 2 – kommundelen borttagen, Karims beslut 2026-12-02), och kommundel i beställningen. Fyra steg, i den här ordningen:

1. **`supabase/migrations/0046_kommundel.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Körs i nummerordning efter 0045. **Filen körs som en transaktion** (SQL Editor gör det; med psql alltid `-1`).
   - **Nytt:** kolumnen `cases.home_district` (text, får vara tom – inga rader ändras) med kontrollen `cases_home_district_format` (`^[a-z][a-z0-9_]{0,39}$`). Kommundelarna står i avtalskonfigurationen, inte i databasen.
   - **Nytt:** triggern `cases_district_guard` (före ändring av `home_district`, bara inloggade): samordnaren, avtalsansvarig och coachen ändrar när som helst; kommunens handläggare bara medan beställningen väntar på svar (received, acknowledged); alla andra nekas med 42501, också ekonomen.
   - **Ombyggt:** `mm.visible_cases()` och vyn `cases_public` med kolumnen sist (samma kolumner som förut, från 0025). Kommundelen är null för ekonomen och för den som bara ser ett skyddat ärende som ärende.
   - **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Kolumnen, triggern och vyn tar ett starkt lås på `cases` tills filen är klar. Väntar en sats längre än 5 sekunder avbryts körningen (55P03) – kör då filen igen, gärna utanför arbetstid.
2. **Koden med statistiken** driftsätts. Den skriver `home_district` när en beställning skapas och läser den via `cases_public` – därför 0046 först. Före steg 3 har avtalet inga kommundelar: formulären frågar inte efter kommundel och rapporterna har bara tabellerna Kön och Anvisande enhet.
3. **`supabase/manual/2026-11-kommundelar-botkyrka.sql`** – körs en gång för hand, **först när Karim eller Botkyrka har bekräftat listan** (SPEC §13 fråga 39: vilka kommundelar och uppdelningen i norra och södra Botkyrka). Ändras listan: uppdatera `BOTKYRKA_CONFIG`, den här filen, SPEC §6.2, testdatat (generera om `supabase/seed.sql` och `bootstrap-staging.sql`), testerna som listar eller räknar kommundelarna (`config.test`, `statistics.test`, `kommundel.test`, `parse.test`, `parse.mall.test`, `import.test`, `manad/model.test`, `manual-kommundelar.test`, `kommun.spec`, `statistik.spec`) och antalet i kontrollen nedan – i samma ändring. Sätter `districts` (norra och södra Botkyrka och Utanför Botkyrka med tio kommundelar) och `statistics.ageGroups` i avtalet 332026110, behåller `onRequestMaxPerYear` och `free` och skriver en rad i revisionsloggen (`contract.config_updated`, bara avsnitten och antal). Stoppar om 0046 saknas. Tål att köras igen. Prövas i `src/data/supabase/manual-kommundelar.test.ts`.
4. **`supabase/manual/2026-11-fodelsear.sql`** – körs en gång för hand. Lägger jobbet `job-birth_year_backfill-2026-11` i kön (och lägger tillbaka misslyckade jobb av slaget). **Cron tar jobbet inom en minut.** Jobbet dekrypterar personnumren på servern och sparar bara året (`persons.birth_year`), 100 personer per körning med ett fortsättningsjobb tills alla är klara; ett år som redan finns skrivs aldrig över. Revisionsloggen får en rad per 50 ifyllda personer (`person.birth_year_backfilled`, id:n och antal); varje körning med nummer som inte gick att läsa har antalet i `skipped` (fylldes inget i blir det en rad utan id:n). Saknas `MM_PNR_KEY` eller är den fel misslyckas jobbet direkt utan nya försök (`last_error` = "Nyckeln för personnummer saknas eller är fel") – rätta nyckeln och kör filen igen, den lägger tillbaka misslyckade jobb. Prövas i `src/server/jobs/birth-year-db.test.ts`.

**Driftordning:** 0046 → koden → kommundelarna → födelseåren. Koden före 0046 rör inte kolumnen; koden efter 0046 kräver den. Födelseåren (steg 4) kräver bara 0046 och koden – de väntar inte på att listan med kommundelar bekräftas, så steg 4 kan köras direkt efter koden och steg 3 när listan är bekräftad.

Kontroll efteråt (i SQL Editor):

- `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'cases_public' order by ordinal_position desc limit 1;` svarar `home_district`.
- `select tgname from pg_trigger where tgname = 'cases_district_guard';` ger en rad, och `select conname from pg_constraint where conname = 'cases_home_district_format';` ger en rad.
- `select jsonb_array_length(config->'districts'->'items'), jsonb_array_length(config->'statistics'->'ageGroups'), config->'statistics'->'onRequestMaxPerYear' from public.contracts where contract_number = '332026110';` svarar 10, 6 och 2.
- Efter några minuter: `select status, count(*) from public.jobs where kind = 'birth_year_backfill' group by status;` bara `done` (ett `failed` med nyckelfelet: rätta `MM_PNR_KEY` och kör filen igen), och `select count(*) from public.persons where birth_year is null and personnummer_enc <> '';` svarar lika mycket som summan av `skipped` i loggen: `select coalesce(sum((details->>'skipped')::int), 0) from public.audit_log where action = 'person.birth_year_backfilled';` (nummer som inte gick att läsa; har jobben körts flera gånger räknas samma nummer en gång per körning).
- Prova i appen: som kommunens handläggare har Beställ ny insats listan **Kommundel**; som coach visar deltagarkortet **Kommundel** under Visa alla uppgifter → Deltagaren med **Ändra**; beställarrapporten har avsnitt **2. Statistik** (Kön, Ålder och Anvisande enhet – ingen Kommundel) och den interna månadsrapporten avsnittet **Statistik** med Kommundel och ett diagram per område.

**Efter driftsättningen:** coacherna fyller i kommundelen för de pågående ärendena på deltagarkortet (de är beställda före beslutet och står som Uppgift saknas i statistiken tills dess). Kommunen anger den i nya beställningar.

**Före nästa beställarrapport:** statistiken fryses när rapporten levereras, och den ingår inte i kontrollen av ändrade uppgifter efter leveransen (födelseåret har ingen historik). Godkänn därför inte nästa beställarrapport förrän alla jobb för födelseåren är klara: `select status, count(*) from public.jobs where kind = 'birth_year_backfill' group by status;` svarar bara `done`. Annars väntar godkännandet. Kommundelen står inte i beställarrapporten (Karims beslut 2026-12-02) och behöver inte vara ifylld före godkännandet – fyll ändå i den för den interna månadsrapporten: `select count(*) from public.cases where status in ('confirmed', 'active', 'paused') and home_district is null;` (när steg 3 är kört). En beställarrapport som redan har levererats med Uppgift saknas rättas med **Rätta** på rapporten (en ny version från dagens uppgifter).

**Återställning:** ta först bort nycklarna ur avtalet – den äldre koden validerar avtalet strikt och tar inte emot `districts` eller `statistics.ageGroups`:

```sql
begin;
update public.contracts set config = (config - 'districts') #- '{statistics,ageGroups}' where contract_number = '332026110';
commit;
```

Sedan den äldre koden. Kolumnen `home_district`, triggern och födelseåren kan ligga kvar (den äldre koden läser dem inte); ska 0046 tas bort helt: `drop trigger if exists cases_district_guard on public.cases;`, `drop function if exists mm.guard_case_district();`, bygg om `mm.visible_cases()` och `cases_public` enligt 0025 och `alter table public.cases drop column if exists home_district;` – i en transaktion.

### Fakturera från planerat startdatum och uteblivet första möte (Karims beslut 2026-11-25 och 2026-11-27) – 0047 FÖRE koden, den manuella filen EFTER koden

SPEC §6.2, §7.4 och §7.15. Två kontroller före allt annat, sedan tre steg i exakt den här ordningen.

**Kontroller före driftsättningen (granskningen 2026-11-30, bara läsning i SQL Editor – svaren är antal, inga personuppgifter):**

- **Grind – orderbekräftelser utan mottagare:** `select count(*) from public.cases c join public.reports r on r.case_id = c.id and r.kind = 'order_confirmation' and r.delivered_at is not null and not r.superseded where c.referrer_id is not null and cardinality(r.delivered_to) = 0;` Ska vara **0**. Raderna är handläggare som beställde med mejl innan de hade konto och sedan skapade ett: de kan inte läsa sin orderbekräftelse, och efter en ombokning efter en registrering skulle portalen visa det flyttade mötet. Den nya koden gör handläggaren till mottagare när kontot skapas (`linkCasesToProfile`) men rättar inte konton som redan finns. **Över 0: stoppa** och ta upp med Karim – en manuell fil som lägger till beställaren som mottagare behövs då (skrivs och testas som de andra i `supabase/manual/`).
- **Upplysning – bekräftade ärenden utan planerat startdatum:** `select count(*) from public.cases where confirmed_at is not null and start_date is null and planned_start is null;` Accept sätter `planned_start` sedan länge, så svaret bör vara 0. Är det över 0 räknas veckorna före starten från första mötets dag (`plannedStartOf`) – samma dag som orderbekräftelsen, eftersom varje ombokning innan dess gav en ny version. Bokas ett nytt möte efter en registrering sätter koden `planned_start` till den dagen i samma ändring. Inget att köra; tala om antalet för Karim.

1. **Migration 0047** – `supabase/migrations/0047_giltig_franvaro_fore_motet.sql` i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Bara funktionen `mm.check_first_meeting_no_show()` (triggern `first_meeting_no_shows_check` från 0040) skrivs om med `create or replace`: giltig frånvaro tillåts före mötets tid, uteblev kräver som förut att mötet har varit. Reglerna blir vidare – koden från före 0047 fungerar som förut med den. Inga tabeller, rader, policyer eller rättigheter ändras. Filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist); `create or replace function` tar inget lås på tabellerna. Körs efter 0044 – 0045 och 0046 hör till andra grenar och kan köras före eller efter, kör migrationerna i nummerordning när de finns.
2. **Koden** med `billing.billFromPlannedStart`, Boka nytt första möte efter en registrering och Deltagaren kan inte komma driftsätts. Utan 0047 nekar databasen giltig frånvaro före mötets tid (23514 – "Första mötet har inte varit än").
3. **Den manuella filen** `supabase/manual/2026-11-fakturera-fran-planerad-start-botkyrka.sql` i *SQL Editor*, en gång efter Karims ja. Den sätter bara `billing.billFromPlannedStart = true` i avtalet 332026110 (en transaktion, vägrar om avtalet inte finns exakt en gång, tål att köras igen, en rad `contract.config_updated` i revisionsloggen med bara id:n och nyckeln). **Aldrig före koden:** den äldre koden validerar avtalskonfigurationen strikt och känner inte nyckeln – avtalet kan då inte läsas och appen stannar för Botkyrka.

**Påslaget gäller bakåt:** veckor före starten i bekräftade beställningar – från planerat startdatum, också i avslutade ärenden som aldrig startade – kommer med på underlaget direkt. En månad som redan har en skapad faktura får veckorna på en tilläggsfaktura för samma månad, och varje sådan vecka har kontrollen Ingen närvaro som ekonomen godkänner innan den faktureras. Kontrollera Ekonomi → månadernas körningar efteråt, och stäm av med ekonomen innan tilläggsfakturorna skapas.

Kontroll efteråt (i SQL Editor):

- `select prosrc like '%new.kind = ''uteblev''%' from pg_proc where proname = 'check_first_meeting_no_show';` svarar `true`.
- `select config->'billing'->'billFromPlannedStart' from public.contracts where contract_number = '332026110';` svarar `true`.
- `select action, entity_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at desc limit 1;` visar `billing.billFromPlannedStart`.
- Samma två kontroller som före driftsättningen svarar som då (grinden 0).
- Prova i appen: avtalssidan visar **Före starten – Faktureras från planerat startdatum i orderbekräftelsen**. Ett bekräftat ärende som inte har startat och vars planerade startdatum har varit står i ekonomens körning med märket **Ej startad** och kontrollen Ingen närvaro. Före ett bokat första möte heter knappen på deltagarkortet **Deltagaren kan inte komma** (bara giltig frånvaro), och Boka nytt första möte efter en registrering skickar ingenting till kommunen – portalen visar mötet ur orderbekräftelsen.

**Återställning:**

- Faktureringen: kör samma sats med `false` – `update public.contracts set config = jsonb_set(config, '{billing,billFromPlannedStart}', 'false'::jsonb) where contract_number = '332026110';` (och en rad `contract.config_updated` i revisionsloggen som i filen). Underlaget räknas då från startdatumet som förut. Veckor före starten som redan står på en skapad faktura ligger kvar där med kontrollen "Inte längre debiterbar" och krediteras.
- Koden: driftsätt den förra versionen **efter** att nyckeln har tagits bort helt (`update public.contracts set config = config #- '{billing,billFromPlannedStart}' where contract_number = '332026110';`) – den äldre koden godtar inte nyckeln, inte heller med `false`.
- 0047: behövs inte återställas – den äldre koden fungerar med den. Ska den ändå tillbaka, kör funktionen `mm.check_first_meeting_no_show()` ur 0040 igen (bara den `create or replace function`-satsen).

### Teknisk kompetens i steg 2 (Karims beslut 2026-12-01) – 0048 FÖRE koden, den manuella filen EFTER koden

SPEC beslutet 2026-12-01 och §7.17: punkten **Genomförd teknisk kompetensutveckling** (`teknisk_kompetens`) i steg 2, och delmålet `pg-c-bot-27` (Genomfört teknisk kompetensutveckling, Digital självständighet) räknas mot den. **Inte applicerad än** – appliceras efter Karims ja. Ordning: **0048 → koden → den manuella filen**.

**Koden väntar på SPEC §13 fråga 40.** Från det att koden driftsätts räknar regeltexten för steg 2 upp den nya punkten i varje underlag om steg 2 som skickas till kommunen – också när steget nåddes med praktik och innan den manuella filen körts. Driftsätt därför koden först när Karim har svarat att Botkyrka godtar punkten och vilket underlag som verifierar den, och när meningen "Underlag: …" i regeltexten för steg 2 (`bonusRuleText` i `src/features/bonus/underlag.ts`) är kompletterad med det underlaget. Vercel driftsätter det som slås ihop med main, så grenen slås inte ihop med main före dess. 0048 kan appliceras före – den ändrar inget som kommunen ser.

1. **`supabase/migrations/0048_teknisk_kompetens.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Körs efter 0047 – kör migrationerna i nummerordning. Den rör inget av det som 0045–0047 ändrar och kan köras före eller efter deras manuella filer.
   - **Ändras:** bara kontrollen `progress_goals_step_items_check` (från 0043) skapas om, med `teknisk_kompetens` tillagd. Den blir bara vidare: alla rader som finns uppfyller den, och koden från före 0048 fungerar som förut med den.
   - **Oförändrat:** tabellen, raderna, policyerna, rättigheterna, triggrarna och indexen.
   - **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Kontrollen läser katalogen (ett tjugotal rader) under ett starkt lås tills filen är klar. Får satsen inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** – kör då filen igen.
   - **Varför före koden:** den nya koden erbjuder punkten i katalogen (Avtalet → Delmål). Utan 0048 nekar databasen den (23514) när avtalsansvarig väljer den.
2. **Koden** med punkten driftsätts – först när §13 fråga 40 är besvarad och meningen "Underlag: …" för steg 2 är kompletterad (ovan). Punkten syns direkt sist i steg 2 på kortet Progression och resultat som **Inte uppfyllt** – utan delmål att kryssa i tills den manuella filen är körd – och i katalogens Räknas mot.
   - **Regeltexten ändras med koden:** från den här driftsättningen har varje underlag om steg 2 som skickas den nya punkten i regeltexten ("Stark progression: … eller genomförd teknisk kompetensutveckling."), oavsett om den manuella filen är körd. Listan över uppfyllda punkter i underlaget visar punkten bara när den är uppfylld. Underlag som redan skickats är frysta och behåller sin regeltext – också vid en återställning av koden.
3. **`supabase/manual/2026-12-teknisk-kompetens-botkyrka.sql`** – körs en gång för hand i produktionen efter Karims ja, aldrig automatiskt. En transaktion. Vägrar (ingenting ändras) om 0048 saknas, om det inte finns exakt ett avtal med avtalsnummer 332026110, om delmålet `pg-c-bot-27` inte finns i det avtalet eller om delmålet redan räknas mot andra punkter än `teknisk_kompetens` (någon har valt punkter i appen, till exempel en punkt i steg 1). Sätter `step_items = {teknisk_kompetens}` på delmålet **bara om det i dag saknar punkter**, med `updated_by = 'system'`; är punkten redan satt ändras ingenting. Skriver en rad `progress_goal.updated` i revisionsloggen med `{"fields": ["stepItems"], "stepItems": ["teknisk_kompetens"], "decision": "2026-12-01"}` – aldrig delmålets namn. Tål att köras igen. Prövas i `src/data/supabase/manual-teknisk-kompetens.test.ts`.
   - **Stoppar filen med "Delmålet pg-c-bot-27 räknas redan mot andra punkter"** – ändra inte raden för hand och kör inte om filen. Fråga Karim vilka punkter delmålet ska räknas mot; avtalsansvarig ändrar dem sedan på Avtalet → Delmål.
   - **Varför efter koden:** den äldre koden känner bara de tidigare punkterna. Den visar nyckeln i stället för texten i katalogen, räknar aldrig punkten mot steg 2, och ändras delmålet i katalogen kan punkten försvinna (hanteraren behåller bara kända punkter) eller ändringen nekas.

**Obs – 0043 får inte köras ensam igen efter 0048:** 0043 skapar kontrollen på punkterna utan `teknisk_kompetens`. Används punkten (efter den manuella filen) stoppas 0043 med **23514** och ändrar ingenting; används den inte än blir kontrollen smalare tills 0048 körs igen. Kör alltid migrationerna i nummerordning (0043 … 0048).

Kontroll efteråt (i SQL Editor):

- `select pg_get_constraintdef(oid) like '%teknisk_kompetens%' from pg_constraint where conname = 'progress_goals_step_items_check';` svarar `true`, och `select count(*) from pg_constraint where conname = 'progress_goals_step_items_check';` svarar 1.
- Efter den manuella filen: `select step_items, updated_by from public.progress_goals where id = 'pg-c-bot-27';` svarar `{teknisk_kompetens}` och `system` – är `step_items` något annat än `{teknisk_kompetens}`, stoppa och fråga Karim – och `select action, details from public.audit_log where id like 'log-teknisk-kompetens-2026-12-01-%';` ger en rad.
- Prova i appen: som avtalsansvarig visar **Avtalet → Delmål** delmålet Genomfört teknisk kompetensutveckling med märket **Steg 2 · Genomförd teknisk kompetensutveckling**, och Lägg till delmål har rutan sist under steg 2. Som coach visar deltagarkortets **Progression och resultat** punkten sist i steg 2; ett klick öppnar dialogen med delmålet. Som kommunens handläggare står punkten i regeltexten i varje underlag om steg 2 som skickats efter driftsättningen, och bland de uppfyllda punkterna bara när den är uppfylld – aldrig delmålet.

**Återställning:**

- Den manuella filen: sätt tillbaka punkterna **först**, i en egen transaktion – `update public.progress_goals set step_items = '{}', updated_by = 'system', updated_at = now() where id = 'pg-c-bot-27' and step_items = array['teknisk_kompetens']::text[];` (och en rad `progress_goal.updated` i revisionsloggen som i filen). Förslag till steg 2 som redan skapats står kvar och granskas som vanligt.
- Koden: driftsätt den förra versionen **efter** att inget delmål räknas mot punkten längre: `select id from public.progress_goals where 'teknisk_kompetens' = any (step_items);` ska inte ge några rader. Den äldre koden visar annars nyckeln i stället för texten och tar bort punkten när delmålet ändras.
- 0048: behöver inte återställas – den äldre koden fungerar med den.

### Veckorapporten visar kommunen bara närvarograden (Karims beslut 2026-12-02) – ingen migration, bara koden

SPEC beslutet 2026-12-02 och §7.6: kommunens roller får veckorapporten om närvaro med bara närvarograden i procent per deltagare och vecka (`customerWeeklyModel` i `rapporter.dokument`). Ingen migration och ingen SQL – databasen, behörigheterna och ögonblicksbilderna i `reports.snapshot` är oförändrade. Gäller direkt efter driftsättningen, också för veckorapporter som redan är levererade.

- Prova i appen: som kommunens handläggare öppnar **Rapporter och meddelanden** en veckorapport om närvaro med tabellen **Deltagare · Närvarograd** – procent per deltagare, och "–" för en deltagare utan registrerade tillfällen under veckan – utan tillfällen, tider, orsaker, antal eller risk, också i PDF:en. Som samordnare visar samma rapport under **Rapporter** tillfällena per deltagare och samma sammanfattningstabell som förut.
- Återställning: driftsätt den förra versionen av koden. Inget i databasen behöver ändras.
- Kvar i databasen (SPEC §13 fråga 41): beslutet gäller bara i appen. Kommunens behörighet till `reports` är oförändrad, och `reports.snapshot` har hela veckorapporten – varje tillfälle med tid, närvaro och frånvaroorsak – som månads- och slutrapportens ögonblicksbild har närvaron per vecka och månad sedan 2026-11-25. Handläggaren som fick rapporten kan läsa den med sin egen inloggning direkt mot databasens API. Förslaget till spärr (en vy som `bonus_claims_public`, 0039) står i SPEC under beslutet 2026-12-02 punkt 6 och byggs först efter Karims OK.

### Månadsbedömningen fylls i från AI-utkasten och AI-utkasten på nytt för en månad (Karims beslut 2026-12-02, samordnarens beslut 2026-12-03) – ingen migration, koden FÖRE den manuella filen

SPEC beslutet 2026-12-02 (månadsbedömningen automatiskt), §7.7 och §8: AI-utkastets observation **och dess kontrollerade nivåförslag 1–3** skrivs in i månadsbedömningen automatiskt (märkt "Ifyllt automatiskt från AI-utkastet – kontrollera", källorna internt under området), och den godkända kartläggningen är underlag. Beslutet är taget: Karim svarade "Ja, text och nivå", och CLAUDE.md punkt 5 lyder "AI fyller i – människan godkänner" (PR #57). **Samordnarens beslut 2026-12-03 efter granskningen (punkt 4 i SPEC-beslutet, öppet för Karim – §13 fråga 46): koden skriver aldrig om en mening.** När utkastet skrivs tas bara parenteser som är rena hänvisningar ("(9 nov)", "(18 nov: "…")") och meningar som bara är en källuppgift bort – bara när varje datum i dem pekar bakåt (månaden som bedöms, månaden före eller en källas dag), så att planens nästa möte aldrig tas bort; ett utkast som ändå hänvisar till underlaget ("Enligt anteckningen …", "Vid mötet den 24 november …", "Coachen noterade …") fylls inte i utan står kvar som förslag, märkt **Inte ifyllt automatiskt – kontrollera**, och loggas (`assessment.ai_needs_review`, bara id:n och nycklar). Lagrad text – i en månadsbedömning, en godkänd bedömning, kommunens rapport och frysningen vid leveransen – visas och sparas exakt som den står; rapportkoden är som före beslutet. Godkännandet kräver radens version (ny AI-text efter genomgången kräver en ny genomgång). Ingen migration: källorna, märkningen och `needsReview` ligger i `monthly_assessments.areas` och `monthly_assessments.prefill` (jsonb, 0005 och 0036), och jobbslaget `redraft_monthly` är bara en ny rad i `jobs`.

**Före driftsättningen** (i SQL Editor, bara läsning – spara svaren, de jämförs efteråt):

- **`supabase/manual/2026-12-ai-text-kallhanvisningar-kontroll.sql`** (hela filen; den ändrar ingenting). Svaret är en rad per fält och status med antal och radernas id – aldrig text – för det kommunen ser och kommer att se: observationen i varje område (nivå 0 och nivå 1–3 för sig), sammanfattningen, planens planerade aktiviteter och de levererade månads- och slutrapporternas ögonblicksbilder (`levererad rapport`). Ingenting av det ändras av den nya koden: det som står kvar når kommunen som det står.
  - Rader med status `draft`: coachen ändrar texten i månadsbedömningen innan hen godkänner (och efter steg 2–4 nedan, som tar bort det som AI fyllt i och coachen inte rört när det nya utkastet hänvisar till underlaget).
  - Rader med status `approved`: en godkänd bedömning ändras inte – varken av koden eller i appen. Leverera inte månadsrapporten för en sådan rad innan Karim har svarat på SPEC §13 fråga 46.
  - Rader med `levererad rapport`: kommunen har redan fått texten. En rättelse görs bara med Rätta och bara efter Karims svar.
  - Regeln kan räkna en vanlig mening (t.ex. planens "Vid mötet den 9 december ska …"); läs raderna i appen och räkna bara det som är en hänvisning.
- **Grind:** `select kind, count(*) from public.reports where kind in ('monthly', 'final') and delivered_at is not null and (snapshot is null or snapshot ->> 'reportId' is distinct from id) group by kind;` – levererade månads- och slutrapporter utan ögonblicksbild. Den nya koden bygger och fryser dem exakt som de levererades (rapportkoden är som före beslutet). Antalet sparas: efter driftsättningen ska det bara minska (de fryses när de öppnas).

**Produktionen efter driftsättningen** – produktionen har 16 utkast för 2026-11 som skrevs 2026-12-01 med den gamla instruktionen (`ai_runs` `ai-auto-<ärende>-2026-11`), och kan ha gamla utkast i fler månader. Så görs de om, i den här ordningen (steg 1–4, sedan kontrollen):

1. **Koden** driftsätts (jobbet `redraft_monthly` finns i `src/server/jobs/registry.ts` – ett jobb av ett okänt slag misslyckas).
2. **`supabase/manual/2026-12-ai-utkast-pa-nytt-november.sql`** i *SQL Editor* (hela filen – den tål att köras igen). Den lägger exakt det här i kön, i en transaktion, och en rad `job.run_manual` i revisionsloggen:

   ```sql
   insert into public.jobs (id, kind, payload, status, attempts, run_after, last_error, created_at, created_by, finished_at)
   values ('job-redraft_monthly-2026-11-r1', 'redraft_monthly', '{"month":"2026-11","run":"r1"}'::jsonb, 'queued', 0, now(), null, now(), null, null)
   on conflict (id) do nothing;
   ```

   **Cron tar jobbet inom en minut.** Det lägger ett nytt AI-utkast (`draft_monthly`, id `job-draft_monthly-redo-<ärende>-2026-11-r1`, körningen `ai-redo-<ärende>-2026-11-r1`) för varje månadsbedömning i november som inte är godkänd och där deltagaren har samtycke till AI, en minut isär. De gamla körningarna ligger kvar. Varje utkast ersätter AI-utkasten i bedömningen och skriver in den nya texten där observationen fortfarande är den automatiska, tom eller exakt förra AI-utkastets text, och **nivåförslaget 1–3 med kontrollerat citat i nivån** där både nivån och observationen fortfarande är AI:s (nivån automatisk 0 eller ett tidigare ifyllt förslag). Ett nytt utkast som hänvisar till underlaget fylls inte i: förra utkastets ifyllda text, nivå, sammanfattning och plan som coachen inte rört blir den automatiska texten, nivå 0 och texten ur godkända uppgifter igen, och förslaget står kvar märkt "kontrollera". Coachens egen text, coachens val, texten under en nivå som coachen valt (också 0) eller godtagit, samlad status och godkända bedömningar rörs aldrig. Varje ändring ger raden en ny version – ett öppet formulär kryssar ur "Jag har gått igenom bedömningen".
   - Bara några ärenden: lägg `"caseIds": ["case-…", "case-…"]` i payload.
   - En gång till (t.ex. efter en ny instruktion): byt etiketten `r1` mot `r2` i jobbets id, i payload och i loggradens id. Samma etikett lägger aldrig två utkast för samma ärende.
   - En annan månad: byt `2026-11` i jobbets id och payload (`"month":"2026-12"`).
3. **Varje annan månad med AI-utkast från före driftsättningen.** Lista månaderna (byt tiden mot driftsättningens):

   ```sql
   select ma.month, count(*) as bedomningar
     from public.monthly_assessments ma
    where ma.status <> 'approved'
      and exists (select 1 from public.ai_runs r
                   where r.case_id = ma.case_id and r.kind = 'monthly_draft' and r.input_ref = ma.month
                     and r.status = 'succeeded' and r.created_at < '2026-12-03 06:00+01')
    group by ma.month order by ma.month;
   ```

   Lägg ett jobb per månad utom 2026-11 (steg 2) med samma fil: byt `2026-11` mot månaden på alla ställen (jobbets id, `"month"` i payload och loggradens id), t.ex. `job-redraft_monthly-2026-10-r1` med `"month":"2026-10"`. Kör filen en gång per månad. Godkända bedömningar rörs inte.
4. **Vänta tills alla jobb är klara** (en minut per bedömning, ungefär 20 minuter för november) innan kontrollen.

Kontroll efteråt (i SQL Editor, för varje månad som fick ett jobb – här 2026-11):

- `select id, status, attempts, last_error from public.jobs where kind = 'redraft_monthly' order by id;` svarar `done` för varje månad.
- `select status, count(*) from public.jobs where id like 'job-draft_monthly-redo-%-2026-11-r1' group by status;` svarar bara `done` (16 eller färre – godkända bedömningar och deltagare utan samtycke hoppas över; antalet står i `details` på raden `assessment.ai_redraft`).
- `select status, count(*) from public.ai_runs where id like 'ai-redo-%-2026-11-r1' group by status;` svarar bara `succeeded`. En körning som misslyckats (t.ex. Vertex svarade inte) görs om med en ny etikett (`r2`).
- `select count(*) from public.audit_log where action = 'assessment.ai_applied' and details->>'month' = '2026-11';` – en rad per bedömning där något skrevs in (områdenas nycklar och antal, aldrig text). `select count(*), sum((details->>'count')::int) from public.audit_log where action = 'assessment.ai_needs_review' and details->>'month' = '2026-11';` – utkast som inte fylldes i för att de hänvisar till underlaget (bedömningar och antal utkast). `assessment.ai_apply_conflict` betyder att coachen sparade samtidigt tre gånger i rad – då skrevs ingenting in i den bedömningen; kör om med en ny etikett.
- **Det kommunen ser:** **`supabase/manual/2026-12-ai-text-kallhanvisningar-kontroll.sql`** en gång till (bara läsning) – observationerna, sammanfattningarna, planerna och de levererade rapporternas ögonblicksbilder. Jämför med svaret före driftsättningen:
  - `observation (nivå 0)`, `sammanfattning` och `planerade aktiviteter` med status `draft` för månaderna som fick ett jobb ska ha blivit färre eller lika många: det som AI fyllt i och coachen inte rört har ersatts med ett nytt utkast utan hänvisning, eller tagits bort när det nya utkastet hänvisar till underlaget. Ingenting nytt med en hänvisning har fyllts i. Det som står kvar är text som coachen har tagit eller valt – coachen ändrar det före godkännandet.
  - Rader med status `approved` och `levererad rapport` ska vara exakt desamma som före driftsättningen (koden ändrar dem aldrig). Ökar de: en coach har godkänt text med en hänvisning efter driftsättningen – läs raden i appen.
- `select count(*) from public.monthly_assessments where status = 'approved' and decided_at > '2026-12-03 06:00+01' and prefill -> 'areas' is not null;` – godkända efter driftsättningen med AI-ifyllda uppgifter kvar (märkta). Bara ett antal: coachen har gått igenom dem (godkännandet kräver det och radens version).
- Grinden från före driftsättningen en gång till: antalet levererade månads- och slutrapporter utan ögonblicksbild är detsamma eller mindre. De byggs och fryses exakt som de levererades; ingenting behöver göras.
- Prova i appen: som coach visar **Månadsbedömning november 2026** för en deltagare med samtycke de ifyllda observationerna och nivåerna med märkningen **Ifyllt automatiskt från AI-utkastet – kontrollera**, citatet och källan vid nivån och **Källor** under området. Ett utkast som hänvisar till underlaget står i rutan **AI-utkast** med märket **Inte ifyllt automatiskt – kontrollera** och texten exakt som AI skrev den. Som handläggare visar en månadsrapport för november den godkända texten exakt som den godkändes, utan källor. En rapport som levererades före driftsättningen visas som den levererades och är inte märkt "Underlaget har ändrats efter leveransen".

**Återställning – i den här ordningen:**

1. **`supabase/manual/2026-12-ai-ifyllt-aterstall.sql`** i *SQL Editor* (hela filen, tål att köras igen) – **FÖRE** den förra koden. Den förra koden känner inte till märkningen `prefill.areas`: den visar en nivå som AI fyllt i som "Ditt val (AI-förslag godtaget)" och AI:s observation som vanlig text, och coachens första sparning tar bort märkningen för gott – efter en ny driftsättning skulle de räknas som godtagna av coachen. Filen gör det som AI fyllt i och coachen inte rört automatiskt igen i bedömningar som inte är godkända (nivå 0 automatiskt; observationen "Ingen förändring noterad denna månad." utan källor, utom under en nivå som coachen valt – också 0 – eller godtagit själv, samma regel som koden), tar bort märkningen, räknar upp versionen och loggar bedömningarnas id:n (`job.run_manual`, `ai-ifyllt-aterstall`). Godkända bedömningar, coachens val och text, godtagna förslag, samlad status, sammanfattningen och planen rörs inte.
   - Kontroll: `select count(*) from public.monthly_assessments where status <> 'approved' and prefill ? 'areas';` svarar 0.
2. **Den förra versionen av koden** driftsätts. Källorna (`observationSources`) och märkningen `needsReview` ligger kvar i jsonb men läses inte av den äldre koden.
3. **Kontrollen en gång till** direkt efter driftsättningen: AI-utkast som låg i kön under den nya koden kan ha fyllt i något mellan steg 1 och 2. Svarar `select count(*) from public.monthly_assessments where status <> 'approved' and prefill ? 'areas';` något annat än 0: kör filen i steg 1 igen.

### Månadsbedömningen godkänns automatiskt (Karims beslut 2026-12-03) – ingen migration: koden, AI-utkasten för november och kontrollen FÖRE den manuella filen

SPEC beslutsblocket 2026-12-03 och §7.7: Karim svarade "Ja, godkänn automatiskt varje månad" och valde "3:e arbetsdagen". Rapportjobbet godkänner från den 3:e arbetsdagen efter månadsskiftet varje månadsbedömning för förra månaden som fortfarande är ett utkast och klarar kontrollen (samlad status finns, inget område saknar observation, ingen AI-text utan samtycke, inga källhänvisningar, inget märkt "kontrollera", ingen AI-nivå utan sitt citat i månadens mötesrapporter och anteckningar, inga personnummer och inga känsliga ord i texten till kommunen) – exakt coachens godkännande, `decided_by = 'system'`, planen för månaden godkänd, månadsrapporten granskad, inget levereras. Resten blir en uppgift till huvudcoachen på Min vecka. Regeln står i avtalet (`progression.autoApprove`). Ingen migration (`decided_by` är text, uppgiften är en rad i `tasks` med kind `assessment_held`).

**Bara det som stått orört en timme godkänns (granskningen 2026-12-03).** Den första körningen som ser en version av bedömningen klara kontrollen godkänner den inte – den skriver revisionsloggens rad `assessment.auto_approve_seen` (id:n och versionen). En senare körning godkänner först när samma version har stått orörd i minst en timme sedan dess (`AUTO_APPROVE_STABLE_MINUTES`). Varje sparning – också coachens autosparning medan hen skriver – ger en ny version och börjar om väntan, så en halvskriven text godkänns inte mitt i. Det automatiska godkännandet kommer alltså tidigast en timme efter den första körningen.

**En godkänd bedömning går inte att ändra – inte heller en som godkändes automatiskt.** Därför den här ordningen, och aldrig nyckeln först:

1. **Koden** driftsätts. Utan nyckeln i avtalet godkänns ingenting automatiskt – allt är som förut.
2. **AI-utkasten för november på nytt** – `supabase/manual/2026-12-ai-utkast-pa-nytt-november.sql` och steg 2–4 i avsnittet "Månadsbedömningen fylls i från AI-utkasten …" ovan. **Vänta tills alla jobb är klara:** `select kind, status, count(*) from public.jobs where kind in ('draft_monthly', 'redraft_monthly') and status in ('queued', 'running') group by 1, 2;` svarar inga rader. Den manuella filen i steg 4 vägrar annars.
3. **Kontrollfilen** `supabase/manual/2026-12-ai-text-kallhanvisningar-kontroll.sql` (bara läsning) och kontrollerna efter den. Läs raderna med status `draft` i appen och ändra det som är en hänvisning – det som klarar kontrollen godkänns i steg 5 utan att någon läser det igen. Det som kontrollen stoppar (bland annat varje hänvisning som `hasSourceRefs` hittar) godkänns inte automatiskt.
4. **`supabase/manual/2026-12-automatiskt-godkannande-botkyrka.sql`** – först nu, en gång för hand i *SQL Editor*, aldrig automatiskt. **Kör den utanför arbetstid** (efter kl. 18 eller före kl. 07): en coach som har en novemberbedömning öppen och skriver i den ska inte få den godkänd under sig. Väntan på en timme (ovan) skyddar den som skriver, men inte den som lämnar en halvskriven text – efter arbetstid är inga bedömningar öppna. En transaktion. Vägrar (ingenting ändras) om det inte finns exakt ett avtal med avtalsnummer 332026110, om avtalet saknar progressionsavsnittet, om nyckeln redan har en annan dag eller om `draft_monthly`- eller `redraft_monthly`-jobb ligger i kön eller pågår. Sätter `progression.autoApprove = {"workingDay": 3}` **bara om nyckeln saknas** och skriver en rad `contract.config_updated` i revisionsloggen med `{"section": "progression.autoApprove", "items": 1, "workingDay": 3, "decision": "2026-12-03"}`. Tål att köras igen. Prövas i `src/data/supabase/manual-automatiskt-godkannande.test.ts`.
   - **Varför efter koden:** progressionsavsnittet valideras strikt. Den äldre koden underkänner hela avtalskonfigurationen med den nya nyckeln – avtalet slutar fungera tills nyckeln tas bort.
5. **Jobbet godkänner det som klarar kontrollen.** Den 3 december 2026 är redan den 3:e arbetsdagen i december (tisdag 1, onsdag 2, torsdag 3): rapportjobbet (var tionde minut) skriver vid första körningen upp varje månadsbedömning för november som fortfarande är ett utkast och klarar kontrollen, och godkänner den en timme senare om den inte har ändrats; huvudcoacherna får en uppgift för resten direkt. Bara november (månaden att bedöma nu) – äldre utkast rörs aldrig. Pågår ett AI-utkast för ett ärende väntar regeln till nästa körning.

Kontroll efteråt (bara antal och id:n):

- `select config->'progression'->'autoApprove' from public.contracts where contract_number = '332026110';` svarar `{"workingDay": 3}`, och `select action, details from public.audit_log where id like 'log-automatiskt-godkannande-%';` ger en rad.
- Efter högst tio minuter: `select count(distinct entity_id) from public.audit_log where action = 'assessment.auto_approve_seen' and details->>'month' = '2026-11';` – bedömningarna som klarar kontrollen och väntar på sin timme.
- Efter en timme och tio minuter: `select status, decided_by = 'system' as automatiskt, count(*) from public.monthly_assessments where month = '2026-11' group by 1, 2;` – godkända automatiskt, godkända av coachen och utkast.
- `select details->'reasons' as orsaker, count(*) from public.audit_log where action = 'assessment.auto_approve_held' and details->>'month' = '2026-11' group by 1;` – varför utkasten står kvar (koderna `overall_status`, `incomplete`, `ai_without_consent`, `source_refs`, `needs_review`, `evidence`, `pnr`, `sensitive`). Lika många öppna uppgifter: `select to_id, count(*) from public.tasks where kind = 'assessment_held' and status = 'open' group by 1;`.
- `select r.status, count(*) from public.reports r join public.monthly_assessments ma on ma.case_id = r.case_id and ma.month = r.month where r.kind = 'monthly' and r.month = '2026-11' and ma.decided_by = 'system' group by 1;` – rapporterna för de automatiskt godkända är granskade (`reviewed`), ingen är levererad av regeln.
- Prova i appen: som coach visar **Månadsbedömning november 2026** för ett automatiskt godkänt ärende **Godkänd automatiskt** och datumet, och Min vecka visar **Månadsbedömningen för november 2026 väntar på dig** med orsaken för ett stoppat. Kommunens rapport visar huvudcoachen och ingenting om hur bedömningen godkändes.

**Återställning:** ta bort nyckeln **först**, i en egen transaktion – `update public.contracts set config = config #- '{progression,autoApprove}' where contract_number = '332026110';` – sedan kan koden återställas. Regeln stängs av direkt. Det som redan godkänts automatiskt står kvar som godkänt, och de öppna uppgifterna står kvar tills coachen godkänner.

### Månadsrapportens innehåll (Karims beslut 2026-12-02) – ingen migration: koden, sedan den manuella filen

SPEC beslutet 2026-12-02 (månadsrapporten): planen för nästa månad har bara Mål 1, Mål 2 och Planerade aktiviteter (i månadsrapporten och i coachens formulär i månadsbedömningen), avsnitt 3 Genomförda aktiviteter har bara kryssen – ingen "Dokumentation:" – i månads- och slutrapporten, och avsnitt 4 Progression visar bara områdena från avtalets gräns `progression.reportFromLevel` ("Bara nivå 3"), annars raden "Inget uppnått delmål denna månad.". Kommunens svar i `rapporter.dokument` har inte dokumentationen och bara raderna som visas. Ingen migration – kolumnerna `monthly_plans.planned_employer_contact`, `planned_adaptation` och `next_customer_meeting` ligger kvar vilande. En levererad rapport visas från sin ögonblicksbild (`reports.snapshot`) och ändras inte. Ordning: **kontrollen före → koden → `supabase/manual/2026-12-manadsrapport-progression-botkyrka.sql`**. **Inte applicerad än.**

- **Före driftsättningen:** en levererad månads- eller slutrapport som saknar ögonblicksbild byggs med den nya koden och fryses så första gången den öppnas. Kontrollera i SQL-redigeraren (läser bara):
  ```sql
  select id, kind, month, delivered_at from public.reports
  where kind in ('monthly', 'final') and delivered_at is not null and snapshot is null;
  ```
  Ger frågan rader: öppna varje rapport i appen som samordnare, med den version som är i drift nu – rapporten fryses när den öppnas – och kör frågan igen. Driftsätt först när den ger 0 rader.
1. **Koden** driftsätts. Planen och avsnitt 3 gäller direkt för alla avtal. Avsnitt 4 ändras inte förrän avtalet har nyckeln: produktionens Botkyrkaavtal saknar den och visar alla områden som förut tills steg 2. **Kör steg 2 direkt efter koden, innan någon månadsrapport levereras:** en rapport som levereras emellan fryses utan gränsen och visar alla områden för gott – också för kommunen. Hittas en sådan (levererad efter driftsättningen och före filen) rättas den med **Rätta** efter steg 2.
2. **`supabase/manual/2026-12-manadsrapport-progression-botkyrka.sql`** i *SQL Editor* (hela filen, en transaktion – den tål att köras igen). Sätter `progression.reportFromLevel = 3` i avtalet 332026110 när nyckeln saknas, med en rad `contract.config_updated` i revisionsloggen (bara id:n och nyckeln). Vägrar när avtalet inte finns exakt en gång, saknar progressionsavsnittet eller redan har en annan gräns – ändra då inget för hand, fråga Karim. Inga rapporter, bedömningar eller ögonblicksbilder ändras: utkast, granskade och godkända månadsrapporter visar bara nivå 3 direkt, levererade visas som de frystes. **Aldrig före koden:** den äldre koden validerar avsnittet `progression` strikt och känner inte nyckeln – avtalet kan då inte läsas och appen stannar för Botkyrka. Filen kan inte se om koden är driftsatt.
- Kontroll efteråt: `select config->'progression'->'reportFromLevel' from public.contracts where contract_number = '332026110';` svarar `3`, och `select action, entity_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at desc limit 1;` visar `progression.reportFromLevel`.
- Prova i appen: en ny eller ej levererad månadsrapport har tre rader i avsnitt 7 (Mål 1, Mål 2, Planerade aktiviteter), ingen "Dokumentation:" i avsnitt 3 och, efter steg 2, bara områdena på nivå 3 i avsnitt 4 (annars "Inget uppnått delmål denna månad."), också i PDF:en och i kommunportalen. En slutrapport har ingen "Dokumentation:". Månadsbedömningens plan har tre fält. Avtalssidan visar **Månadsrapporten visar – Områden på nivå 3**. En rapport som levererades före driftsättningen ser ut som förut.
- Kvar i databasen (SPEC §13 fråga 41): kommunens svar i appen har inte dokumentationen och bara områdena som visas, men `reports.snapshot` har hela modellen – dokumentationen och alla områden – och kommunens behörighet till `reports` är oförändrad. Förslaget till spärr står i SPEC under beslutet om veckorapporten punkt 6 och byggs först efter Karims OK.
- Återställning: ta bort nyckeln ur avtalet **först** (`update public.contracts set config = config #- '{progression,reportFromLevel}' where contract_number = '332026110';`) – annars validerar avtalet inte i den äldre koden – och driftsätt sedan den förra versionen av koden. Rapporter som frystes med den nya koden visas då med dokumentationen och alla områden (den förra koden läser inte `docTextHidden` och `progression.shown`) och fortfarande med tre rader i planen, och för Miljonbemanning står "Underlaget har ändrats efter leveransen" på dem (den förra koden bygger planen med sex rader). Rätta inga rapporter för det. Bara nyckeln tillbaka till alla områden (koden kvar): samma `update` – nya och ej levererade rapporter visar då alla områden, levererade visas som de frystes.

### Kommunens enhetschef och kommunens vy (Karims beslut 2026-12-02) – 0054 FÖRE koden, rollen EFTER koden

SPEC §4, beslutet 2026-12-02: rollen **Kommunens enhetschef** (`kommun_enhetschef`) läser allt som handläggaren läser för alla beställningar i avtalet och skriver bara i sina egna. **Kommunens vy** (systemadministratören och avtalsansvarig ser portalen som en kommunanvändare, bara läsning) behöver ingen ändring i databasen. Inga nya miljövariabler. Ordning: **0054 → koden → Karims svar på §13 fråga 41 → rollen**.

1. **`supabase/migrations/0054_kommunens_enhetschef.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Kör migrationerna i nummerordning (0054 efter 0049 och 0050). 0054 rör inte det som 0049 och 0050 skriver om (`mm.area_change_effective_month`, `mm.check_case_area_change` och `mm.customer_safe_config`). Skriver en senare migration om någon av funktionerna, triggrarna eller policyerna under **Ändras** ska den utgå från 0054:s version.
   - **Ändras:** `mm.customer_roles()` (nu handläggare och enhetschef), `mm.case_access_level`, `mm.case_write_check`, `mm.person_write`, triggrarna `mm.guard_case_area` och `mm.guard_case_district`, den nya triggern `cases_customer_guard` (`mm.guard_case_customer`) och policyerna `cases_update`, `reports_select`, `reports_update`, `messages_insert`, `messages_update`, `case_seen_insert`, `case_seen_update`, `case_attachments_select`, `bonus_claim_decisions_insert`, `memberships_insert`, `memberships_update` och `memberships_delete`.
   - **Oförändrat:** tabellerna, kolumnerna, raderna, rättigheterna och indexen. Ingen har rollen förrän systemadministratören ger den.
   - **Stramare för handläggaren (bara direkt mot databasens API):** kommunens båda roller ändrar bara en beställning där de redan är beställare och bara beställarens kontaktuppgifter i den (kommundelen och yrkesområdena som förut, via sina egna spärrar) – aldrig beställare, deltagare, avtal, status, coach, resultat, avslutsorsak eller ordervärde – och en ny beställning gäller alltid en ny person. Appen skriver aldrig något annat för kommunen, så inget i appen ändras. Ett försök ger felkod 42501.
   - **Ny gräns för avtalsansvarig:** avtalsansvarig bjuder in, ändrar och tar bort bara handläggare. Enhetschefen ger och tar systemadministratören.
   - **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** – kör då filen igen.
   - **Varför före koden:** koden erbjuder "Gör till enhetschef". Utan 0054 nekar databasen rollen (`memberships_role_check`), och enhetschefen skulle inte läsa andra handläggares beställningar.
2. **Koden** driftsätts. Kommunens vy finns direkt i menyn för systemadministratören (Administratör) och avtalsansvarig (Avtalet).
3. **Rollen – först efter Karims svar på SPEC §13 fråga 41.** Med rollen läser enhetschefen ögonblicksbilden (`reports.snapshot`) av **varje levererad vecko-, månads- och slutrapport i avtalet** direkt mot databasens API (`/rest/v1/reports?select=snapshot` med hennes inloggning) – för veckorapporten varje tillfälle med tid, närvaro och frånvaroorsak för varje deltagare, också i veckorapporter till andra handläggare – inte bara närvarograden som portalen visar. Ge inte rollen förrän ett av två finns: (a) spärren i databasen (förslaget under Karims beslut 2026-12-02 punkt 6 i SPEC, en vy som döljer ögonblicksbilden för kommunen) är byggd och applicerad, eller (b) Karim har uttryckligen godtagit att ögonblicksbilderna läses som i dag (skriv svaret i §13). Kommunens vy (steg 2) påverkas inte av frågan och kan användas direkt.
   - **Sedan:** personen ska ha ett konto först (självregistrering med kommunens adress, eller inbjudan under Kommunanvändare). Systemadministratören öppnar **Användare och roller**, kommunens flik, och trycker på **Gör till enhetschef** på personens rad (`admin.setCustomerRole`, loggen `customer_user.role_changed` med bara id:n). Ingen SQL.

Kontroll efteråt (i SQL Editor):

- `select mm.customer_roles();` svarar `{kommun_handlaggare,kommun_enhetschef}`.
- `select count(*) from public.memberships where role = 'kommun_enhetschef';` svarar 0 innan rollen getts och 1 efteråt.
- Efter att vyn öppnats: `select action, actor_id, details from public.audit_log where action = 'portal.view_as' order by occurred_at desc limit 5;` – bara id:n i `details`.
- Prova i appen: som systemadministratör öppnar **Kommunens vy** listan med kommunens användare; **Öppna** visar portalen med raden **Kommunens vy: <namn>** och Avsluta, utan Beställ ny insats, meddelandefält och Logga ut. Som enhetschef står **Visa** överst på startsidan, Deltagare och Rapporter och meddelanden, och en annan handläggares beställning går att läsa men inte skriva i.

**Återställning:**

- Rollen: **först** "Gör till handläggare" på personens rad (eller `update public.memberships set role = 'kommun_handlaggare' where role = 'kommun_enhetschef';` i en egen transaktion), så att ingen har rollen när äldre kod körs.
- Koden: driftsätt den förra versionen efter att `select count(*) from public.memberships where role = 'kommun_enhetschef';` svarar 0. Kommunens vy försvinner med koden – inget finns kvar i databasen utom raderna `portal.view_as` i revisionsloggen.
- 0054: behöver inte återställas – med bara handläggare ger den samma behörighet som före 0054.

### Byte av yrkesområde från bytesmånaden (Karims beslut 2026-12-02) – 0049 och koden direkt efter varandra, den manuella filen EFTER koden

SPEC beslutet 2026-12-02 och §7.15: ett byte av yrkesområde gäller fakturan och kommunens rapporter från bytesmånaden, också de byten som redan är gjorda. Regeln står i avtalet (`billing.areaChangeFrom`, standard bytesmånaden när nyckeln saknas). Produktionens Botkyrkaavtal har inte nyckeln: mellan 0049 och den manuella filen (steg 3) får det bytesmånaden av standarden – i appen och i databasen – och efter filen står regeln i avtalet (CLAUDE.md punkt 4). **Inte applicerad än.**

**Kontroll före (bara läsning i SQL Editor – svaren är id:n, månader och antal, inga personuppgifter):**

- `select x.id, x.case_id, x.seq, x.effective_month, to_char(x.changed_at at time zone 'Europe/Stockholm', 'YYYY-MM-DD HH24:MI') as changed from public.case_area_changes x order by x.changed_at;` – spara svaret. I dag åtta byten: fem gjorda i november med `2026-12`, tre i december med `2027-01`.

Frågorna nedan hittar det som räknas på ett annat yrkesområde efter omräkningen: månaderna från bytesmånaden till månaden före den gamla `effective_month`. Kör dem **före** 0049 (efteråt har bytena den nya månaden – den gamla står i revisionsloggen, `previousEffectiveMonth`).

- Fakturor: `select d.id, d.month, d.status from public.invoice_drafts d where d.kind = 'periodic' and exists (select 1 from public.case_area_changes x where x.contract_id = d.contract_id and d.month >= to_char(x.changed_at at time zone 'Europe/Stockholm', 'YYYY-MM') and d.month < x.effective_month) order by d.month, d.id;` – ingen rad med status `fortnox_created`, `booked`, `sent`, `paid`, `manual` eller `returned` (en skapad faktura). Finns en sådan rad: **stoppa** och ta upp med Karim och ekonomen – fakturan ändras inte av omräkningen, och månaden står då på det gamla yrkesområdet tills den krediteras. En rad med `approved` (godkänd, inte skapad) räknas om med det nya yrkesområdet – ekonomen går igenom den igen efteråt. `draft` behöver inget.
- Levererade rapporter: `select r.id, r.kind, coalesce(r.month, to_char(r.period_end, 'YYYY-MM')) as month, r.status from public.reports r join public.case_area_changes x on x.case_id = r.case_id where r.kind in ('monthly', 'final') and r.delivered_at is not null and not r.superseded and coalesce(r.month, to_char(r.period_end, 'YYYY-MM')) >= to_char(x.changed_at at time zone 'Europe/Stockholm', 'YYYY-MM') and coalesce(r.month, to_char(r.period_end, 'YYYY-MM')) < x.effective_month order by r.id;` och `select r.id, r.month, r.status from public.reports r where r.kind = 'customer_summary' and r.delivered_at is not null and not r.superseded and exists (select 1 from public.case_area_changes x where x.contract_id = r.contract_id and r.month >= to_char(x.changed_at at time zone 'Europe/Stockholm', 'YYYY-MM') and r.month < x.effective_month) order by r.id;` – levererade rapporter är frysta (`reports.snapshot`, också resultatfilens fakta) med yrkesområdet som gällde när de levererades och ändras inte av omräkningen. Varje rad rättas efteråt med **Rätta** (en ny version med det nya yrkesområdet).
- Rapporter som är granskade eller godkända men inte levererade, och beställarrapportens sparade sammanfattning: `select r.id, r.kind, coalesce(r.month, to_char(r.period_end, 'YYYY-MM')) as month, r.status, r.summary is not null as has_summary from public.reports r where r.delivered_at is null and not r.superseded and (r.status in ('reviewed', 'approved') or (r.kind = 'customer_summary' and r.summary is not null)) and exists (select 1 from public.case_area_changes x where (x.case_id = r.case_id or (r.kind = 'customer_summary' and x.contract_id = r.contract_id)) and coalesce(r.month, to_char(r.period_end, 'YYYY-MM')) >= to_char(x.changed_at at time zone 'Europe/Stockholm', 'YYYY-MM') and coalesce(r.month, to_char(r.period_end, 'YYYY-MM')) < x.effective_month) order by r.id;` – innehållet räknas när rapporten visas och får det nya yrkesområdet, men den som granskade, godkände eller skrev sammanfattningen såg det gamla. Den som godkänner rapporten går igenom den igen; står antal per yrkesområde i beställarrapportens sammanfattning skrivs den om. Utkast (`draft`) utan sparad text behöver inget.

1. **Migration 0049** – `supabase/migrations/0049_yrkesomrade_bytesmanaden.sql` i *SQL Editor* (hela filen – den tål att köras igen). Funktionen `mm.area_change_effective_month` (avtalets regel, samma som appen) är ny, kontrollen `mm.check_case_area_change` skrivs om (månaden enligt avtalets regel; att det nya yrkesområdet är aktivt prövas när bytet skapas, inte när det räknas om), och alla byten räknas om – en rad `case.area_change_recomputed` i revisionsloggen per ändrat byte (ärendets och bytets id, månaden före och efter och beslutet). Inga tabeller, policyer eller rättigheter ändras: inloggade kan fortfarande inte ändra eller ta bort ett byte. Filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist); omräkningen låser bara de rader som ändras.
2. **Koden** med `billing.areaChangeFrom` driftsätts **direkt efter**. Mellan 0049 och koden nekas ett nytt byte – den äldre koden skriver månaden efter och kontrollen kräver bytesmånaden – och coachen får "Yrkesområdet har ändrats under tiden … inget har sparats". Fakturaunderlaget och rapporterna läser den sparade månaden och följer omräkningen redan efter 0049. Driftsätts koden först nekar den gamla kontrollen nya byten på samma sätt tills 0049 har körts.
3. **Den manuella filen** `supabase/manual/2026-12-yrkesomrade-bytesmanaden-botkyrka.sql` i *SQL Editor*, efter koden. Den sätter bara `billing.areaChangeFrom = "change_month"` i avtalet 332026110 när nyckeln saknas (en transaktion, vägrar utan 0049, om avtalet inte finns exakt en gång eller om nyckeln redan har ett annat värde, tål att köras igen, en rad `contract.config_updated` i revisionsloggen med bara id:n och nyckeln). Ingen omräkning: värdet är standarden, så bytena har redan rätt månad efter 0049. **Aldrig före koden:** den äldre koden validerar avtalskonfigurationen strikt och känner inte nyckeln – avtalet kan då inte läsas och appen stannar för Botkyrka.

Kontroll efteråt (i SQL Editor):

- Samma fråga som före: varje byte har `effective_month` = månaden i `changed` (bytesmånaden). De åtta bytena: fem med `2026-11`, tre med `2026-12`.
- `select count(*) from public.audit_log where action = 'case.area_change_recomputed';` svarar 8, och `select details from public.audit_log where action = 'case.area_change_recomputed' limit 1;` har bara `caseId`, `changeId`, `seq`, `previousEffectiveMonth`, `effectiveMonth` och `decision`.
- `select mm.area_change_effective_month(id, '2026-12-01 00:30+01') from public.contracts where contract_number = '332026110';` svarar `2026-12`.
- Efter steg 3: `select config->'billing'->'areaChangeFrom' from public.contracts where contract_number = '332026110';` svarar `"change_month"`, och `select action, entity_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at desc limit 1;` visar `billing.areaChangeFrom`. Bytenas `effective_month` är desamma som efter 0049.
- Prova i appen: Byt yrkesområde på ett deltagarkort säger i bekräftelsen "Fakturan räknas på det nya yrkesområdet från och med" innevarande månad. Bytena under raden, ekonomens ärendevy och Historik visar bytesmånaden; avtalssidan visar **Byte av yrkesområde – Det nya yrkesområdet faktureras från bytesmånaden**. Ekonomens underlag för november visar de fem deltagarna på det nya yrkesområdet.
- Rätta de levererade rapporterna från kontrollen före, om det fanns några.

**Obs – 0036 får inte köras igen efter 0049:** 0036 skriver kontrollen `mm.check_case_area_change` med månaden efter bytet. Körs den igen nekas varje nytt byte (23514). Har det hänt: kör 0049 igen.

**Ändras regeln senare** (nyckeln `billing.areaChangeFrom` sätts till `next_month` i ett avtal): kör 0049 igen direkt efter ändringen – den räknar om avtalets byten efter den nya regeln och loggar varje ändrat byte. Samma kontroller av skapade fakturor och levererade rapporter gäller.

**Återställning:** sätt nyckeln `billing.areaChangeFrom` till `"next_month"` i avtalet (`update public.contracts set config = jsonb_set(config, '{billing,areaChangeFrom}', '"next_month"'::jsonb) where contract_number = '332026110';`) och kör 0049 igen – bytena får månaden efter som före beslutet. Den förra versionen av koden godtar inte nyckeln – och efter steg 3 har avtalet den alltid: driftsätts den förra versionen måste nyckeln tas bort först (`update public.contracts set config = config #- '{billing,areaChangeFrom}' where contract_number = '332026110';`), annars kan avtalet inte läsas och appen stannar för Botkyrka. Kontrollen ur 0036 läggs då också tillbaka (funktionen `mm.check_case_area_change` ur 0036, bara den `create or replace function`-satsen) – annars ger standarden bytesmånaden i databasen.

### Delmålen vid start (Karims beslut 2026-12-02) – koden och 0050 FÖRE den manuella filen

SPEC beslutet 2026-12-02 (delmålen vid start): avtalets delmål vid start (`contracts.config` → `progression.goalsAchievedAtStart`) blir Uppnått med källan `auto` och startdatumet när insatsen startar, och följer en ändring av startdatumet. Ett avbrutet steg görs klart av rapportjobbet (markeringen `case_progress_goal.start_pending`). **Inte applicerad än.** Ordning: **koden och 0050 (valfri ordning) → Karims svar på SPEC §13 fråga 42 → `supabase/manual/2026-12-delmal-vid-start-botkyrka.sql`**. Tills filen har körts är regeln avstängd i produktionen – koden gör ingenting nytt utan nyckeln i avtalet.

1. **Koden** driftsätts. Utan nyckeln i avtalet händer ingenting nytt – `goalsAchievedAtStart` saknas betyder inga delmål vid start.
2. **`supabase/migrations/0050_delmal_vid_start.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Körs efter 0048 och efter 0049 (byte av yrkesområde från bytesmånaden, en annan gren) – kör migrationerna i nummerordning. Bara funktionen `mm.customer_safe_config` skrivs om med `create or replace`: kommunens version av avtalet (vyn `contracts_public`) får inte `progression.goalsAchievedAtStart` – delmålen är interna. Allt annat i kommunens version är som efter 0039. Inga tabeller, rader, policyer eller rättigheter ändras, och `create or replace function` tar inget lås på tabellerna. Den äldre koden fungerar som förut med 0050. Prövas i `src/data/supabase/migration-0050.test.ts` och `rls-parity.test.ts`.
   - **Obs:** 0050 skriver om hela `mm.customer_safe_config`. Skriver en senare migration om funktionen ska den ha med alla delar (0026, 0039 och 0050) – `rls-parity.test.ts` jämför vyn med `customerSafeConfig` i koden.
3. **Karims svar på SPEC §13 fråga 42** (ska den interna månadsrapporten räkna delmålen vid start?) – före filen. Filen är densamma oavsett svaret: den fyller i med källan `auto` (regelns rad – systemet, inte en människa; en rad med källan `manual` ska alltid ha en människa som `set_by`). Svaret avgör bara två saker:
   - **Ska de räknas som de 18 som coacherna kryssade i** (BOT-26-0019 och BOT-26-0026 saknar `pg-c-bot-26`): låt coachen kryssa i dem i appen **före** filen (källan `manual`, med datum) – filen hoppar då över dem. Annars räknas de två inte i månadsrapporten (den räknar bara Uppnått som en människa satt, §7.11 l), men de räknas mot punkterna i Progression och resultat.
   - **Ska månadsrapporten räkna alla delmål vid start**: ändra koden först (filtret i `src/features/rapporter/manad/model.ts`, §7.11 l och testet i `model.test.ts`) och driftsätt – sedan filen.
4. **`supabase/manual/2026-12-delmal-vid-start-botkyrka.sql`** i *SQL Editor* (hela filen, en transaktion – den tål att köras igen, och en andra körning ändrar ingenting). **Filen kan inte se om koden är driftsatt:** avsnittet `progression` är strikt i den äldre koden – med den nya nyckeln validerar avtalet inte längre, och **ingenting i avtalet går att hantera** (ärenden, rapporter, fakturering). Kör den aldrig före steg 1.
   - **Vägrar** (ingenting ändras) utan 0050, utan exakt ett avtal med avtalsnummer 332026110, utan avsnittet `progression`, när avtalet redan har en annan lista, när något av `pg-c-bot-26`, `pg-c-bot-20` och `pg-c-bot-21` saknas eller är inaktiverat, och när delmålen inte räknas mot punkterna (`pg-c-bot-26` mot `individuell_plan`, `pg-c-bot-20` och `pg-c-bot-21` mot `ansokningshandlingar`). Stoppar den: ändra inget för hand – fråga Karim.
   - **Avtalet:** sätter `progression.goalsAchievedAtStart = ["pg-c-bot-26", "pg-c-bot-20", "pg-c-bot-21"]` (bara om nyckeln saknas) med en rad `contract.config_updated`.
   - **Ärenden som har startat** (pågående och pausade, startdatum i dag eller tidigare, Stockholmstid) och som inte redan har `case_progress_goal.start_done`: varje delmål som saknar Uppnått fylls i som regeln gör det – källan `auto`, `set_by = 'system'`, dagen = ärendets `start_date`, id `cpg-<ärendets id>-<delmålets id>`. Tränar blir Uppnått; Uppnått (av en människa eller automatiskt) rörs aldrig; ett delmål som en coach medvetet ångrat (`case_progress_goal.undone`) fylls aldrig i. Urvalet är läget, inte fasta ärendenummer – också ett ärende som startade efter driftsättningen men före filen kommer med. En rad `case_progress_goal.achieved` per delmål och en rad `case_progress_goal.start_done` per ärende (som koden, med `backfill: true`) – start_done gör att en senare ändring av startdatumet aldrig sätter avtalets delmål igen. Läget 2026-12-02: 20 startade ärenden; `pg-c-bot-20` och `pg-c-bot-21` är uppnådda i alla 20, `pg-c-bot-26` i 18 – väntat: `pg-c-bot-26` fylls i för BOT-26-0019 och BOT-26-0026 (om inte coachen kryssat i dem enligt steg 3).
   - **Ärenden vars startdatum inte har kommit** (startade med ett startdatum efter i dag, före filen): en rad `case_progress_goal.start_deferred` – samma som koden skriver. Rapportjobbet sätter delmålen med startdatumet när dagen kommer. Utan raden skulle de aldrig få delmålen (koden skriver ingen markering när avtalet saknar nyckeln).
   - **Först – vad ändras?** Frågan överst i filen (ändrar ingenting) listar ärendena och delmålen som fylls i.
   - **Progression och resultat:** ett ifyllt delmål kan göra punkten Genomförd individuell plan uppfylld. Rapportjobbet prövar förslagen inom tio minuter – är de andra villkoren för steg 1 uppfyllda (närvaron, två godkända månadsbedömningar och alla fyra punkter) blir det ett **förslag** som coachen granskar. Inget skickas eller faktureras.
   - **Kontroll efteråt:** frågorna sist i filhuvudet – avtalet har de tre id:na, varje startat ärende har de tre delmålen som `achieved` (`manual` där coachen satte dem, annars `auto` med startdatumet) utom ett delmål som en coach medvetet ångrat, och revisionsloggen har raderna `log-delmal-vid-start-2026-12-02-%`. Prövas i `src/data/supabase/manual-delmal-vid-start.test.ts` (också att koden förstår raderna).

- Prova i appen: starta en insats (testmiljön) – fliken **Delmål** visar individuell plan, CV och personligt brev som **Uppnått <startdatum> (automatiskt)**, och punkterna individuell plan och förbättrade ansökningshandlingar under Progression och resultat har sina delmål – de blir uppfyllda när aktiviteten är ikryssad i en godkänd mötesrapport (aktiviteter före progressionsersättning, när `bonus.stepItemActivities` finns i avtalet). Som kommunens handläggare syns inga delmål.
- **Återställning:** ta bort nyckeln ur avtalet **först** (`update public.contracts set config = config #- '{progression,goalsAchievedAtStart}' where contract_number = '332026110';` med en rad `contract.config_updated`) – annars validerar avtalet inte i den äldre koden – och driftsätt sedan den förra versionen av koden. Raderna som redan satts står kvar som Uppnått (automatiskt) och ändras av coachen som vanligt; den äldre koden visar dem som Uppnått. 0050 behöver inte återställas.

### Mötet: Annat hinder och Avbryt (Karims beslut 2026-12-02) – 0055 FÖRE koden

SPEC beslutsblocket 2026-12-02 (mötet) och §7.5: fältet **Annat hinder** i mötesrapporten (`check_ins.other_obstacle`) och **Avbryt → Ta bort utkastet** under mötesrapporten och kartläggningen. **Inte applicerad än** – appliceras efter Karims ja. Ordning: **0055 → koden**. Migrationsnumren 0049–0054 används av andra grenar – kör alltid migrationerna i nummerordning.

1. **`supabase/migrations/0055_motet_annat_hinder_avbryt.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting).
   - **Ändras:** kolumnen `check_ins.other_obstacle` (text, null i alla befintliga rader) och kontrollen `check_ins_other_obstacle_check` (null, eller 1–200 tecken utan mellanslag först och sist och bara när `obstacles` har `Annat`). Rättigheten `delete` på `check_ins` och `intake_assessments` för `authenticated` och policyerna `check_ins_delete` och `intake_assessments_delete` – bara `status = 'draft'` och `mm.work_on(case_id)`. Rättigheten `delete` på `deviations` och policyn `deviations_delete` (granskningen 2026-12-02) – bara en avvikelse med `check_in_id` vars mötesrapport inte är godkänd med röd samlad status, som kommunen inte har fått någon uppgift om, och `mm.work_on(case_id)`.
   - **Oförändrat:** raderna, policyerna för select, insert och update, triggrarna och indexen. Ekonomen och kommunen läser fortfarande inga mötesrapporter eller avvikelser.
   - **Lås:** `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Får en sats inte sitt lås inom 5 sekunder avbryts körningen med **55P03** – kör filen igen.
   - **Varför före koden:** den nya koden skriver kolumnen vid varje sparning av en mötesrapport (PostgREST nekar en okänd kolumn), tar bort utkast med Avbryt och tar bort ett utkasts avvikelse när utkastet blir grönt eller gult (utan policyerna nekas borttagningen – och sparningen av mötesrapporten misslyckas).
2. **Koden** driftsätts.

Kontroll efteråt (i SQL Editor):

- `select count(*) from information_schema.columns where table_name = 'check_ins' and column_name = 'other_obstacle';` svarar 1, och `select count(*) from public.check_ins where other_obstacle is not null;` svarar 0 direkt efter migrationen.
- `select policyname, cmd, qual from pg_policies where policyname in ('check_ins_delete', 'intake_assessments_delete');` ger två rader med `status = 'draft'` och `work_on`, och `select qual from pg_policies where policyname = 'deviations_delete';` en rad med `check_in_id IS NOT NULL`, `'red'`, `tasks` och `work_on`.
- Prova i appen som coach: välj Annat under Hinder i en mötesrapport – fältet Annat hinder visas; skriv något, vänta på "Utkast sparat", tryck **Avbryt** och **Ta bort utkastet** – sidan går tillbaka och utkastet finns inte i fliken Möten.

**Återställning:** koden först (den förra versionen läser inte kolumnen). Kolumnen och policyerna kan ligga kvar – den äldre koden fungerar med dem. Ska de bort: `alter table public.check_ins drop constraint if exists check_ins_other_obstacle_check; alter table public.check_ins drop column if exists other_obstacle; drop policy if exists check_ins_delete on public.check_ins; drop policy if exists intake_assessments_delete on public.intake_assessments; drop policy if exists deviations_delete on public.deviations; revoke delete on public.check_ins, public.intake_assessments, public.deviations from authenticated;` – texten i Annat hinder försvinner då.

### Aktiviteter före progressionsersättning (Karims beslut 2026-12-02) – ERSATT, kör inte

SPEC beslutsblocket 2026-12-02 är upphävt av Karims beslut 2026-12-03 (G2, svaret på SPEC §13 fråga 43: "Nej, delmålet räcker"). Inget steg kräver längre en ikryssad aktivitet. **`supabase/manual/2026-12-aktiviteter-progression-botkyrka.sql` vägrar alltid och ändrar ingenting** (prövas i `src/data/supabase/manual-aktiviteter-progression.test.ts`). Har den redan körts i produktionen tar `2026-12-incitamentsmodellen-faktura-botkyrka.sql` bort kopplingen `bonus.stepItemActivities` (avsnittet nedan). Aktivitetstyperna Branschkännedom och Teknisk kompetensutveckling i mötesrapporten är kod och behöver ingen fil.

### Incitamentsmodellen i faktureringen (Karims beslut 2026-12-03) – 0056 FÖRE koden, fakturorna från Fortnox och avtalskonfigurationen EFTER koden

SPEC beslutsblocken 2026-12-03 ("incitamentsmodellen i faktureringen" och "progressionen skickas automatiskt, fakturans rader per artikel"), §7.15 och §7.17:

- bonusstegen 1–5 står på **samma månadsfaktura** som deltagarveckorna och faktureras **när anspråket skickas** till kommunen; ett fakturerat steg som kommunen avslår eller Miljonbemanning återtar krediteras på nästa faktura. Steg 1 kräver en godkänd kartläggning och minst en godkänd månadsbedömning;
- **systemet skickar** stegen till kommunen när regeln tillåter dem (`bonus.autoSubmit`, G) – coachen har ingen knapp Skicka – och **delmålet räcker** (G2): ingen aktivitet i mötesrapporten krävs;
- allt som lämnar appen har **en rad per artikel** ("Deltagarveckor nov 2026 – avtalsområde B", "Progression") och en **specifikation per ärendenummer** som bilaga (H, H2); upparbetat och återstående står inte längre på fakturan;
- en faktura som skapats för hand i Fortnox **registreras** i appen med det som stod på den (I), så att appen aldrig fakturerar de veckorna eller stegen igen.

**Inte applicerad än.** Ordning: **0056 → koden → fakturorna för oktober och november (när Karim gett fakturanumren och Er referens) → avtalskonfigurationen → kontrollerna**.

1. **`supabase/migrations/0056_incitamentsmodellen_faktura.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting). Körs efter 0055 – kör migrationerna i nummerordning.
   - **Ändras:** funktionen `mm.check_invoice_line_kind` och triggern `invoice_lines_bonus_check` (från 0039) skapas om. En bonusrad får stå på månadens (periodiska) faktura eller en bonusfaktura: en debitering (antal över 0) för ett skickat eller godkänt anspråk – eller, bara på en faktura som registrerats från Fortnox, ett förslag –, en kreditering (antal under 0) för ett avslaget eller återtaget anspråk som är debiterat på en skapad faktura i avtalet, aldrig antal 0. Triggern körs nu också när `quantity` ändras. En rad utan anspråk står som förut bara på en periodisk faktura.
   - **Nytt:** kolumnen `invoice_drafts.registered_externally` (boolean, standard `false`) märker en faktura som registrerats från Fortnox. Kontrollen `invoice_drafts_registered_externally_check` (bara periodiska fakturor) och triggern `invoice_drafts_registered_externally_guard` (märkningen ändras aldrig efter att raden skapats, felkod 42501).
   - **Oförändrat:** policyerna och rättigheterna – `invoice_drafts` och `invoice_lines` läses och skrivs som förut bara av ekonomen (åtkomsten billing), och `bonus_claims` har aldrig belopp. Befintliga rader får `registered_externally = false`.
   - **Lås:** filen sätter `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Triggern byts och kolumnen läggs till med korta lås på `invoice_lines` och `invoice_drafts`. Får en sats inte sitt lås inom 5 sekunder avbryts körningen med felkod **55P03** – kör då filen igen.
   - **Varför före koden:** den nya koden läser och skriver kolumnen och skriver bonusrader på månadens faktura. Den äldre koden läser inte kolumnen och skriver bara rader som 0056 också tillåter.
2. **Koden** driftsätts. Direkt: fakturakörningen, förhandsvisningen och Excel-exporten har raderna per artikel och specifikationen (bladet **Specifikation**, knappen **Specifikation (PDF)** – bara ekonomen, loggat som `export.billing`), och ekonomen har knappen **Registrera faktura från Fortnox**. **Registrera, skapa eller markera inget för oktober eller november 2026 i appen** (Registrera faktura från Fortnox, Skicka till Fortnox, Markera som manuellt fakturerad) – Karims två fakturor registreras av filen i steg 3, med alla ärenden, veckor och steg. Har någon redan gjort det vägrar filen (samma fakturanummer med andra rader, eller en annan faktura i månaden): fråga Karim. Var det en registrering med knappen tar återställningen i filens huvud bort den, och sedan körs filen; en faktura som skapats eller markerats som manuellt fakturerad i appen tar återställningen inte bort – den reder Karim och ekonomen ut först. Tills avtalskonfigurationen (steg 4) har körts fakturerar produktionen progressionen som förut (egen bonusfaktura när kommunen godkänt, två månadsbedömningar i steg 1) och coachen skickar stegen själv. Aktiviteterna Branschkännedom och Teknisk kompetensutveckling syns sist under Genomförda aktiviteter; äldre mötesrapporter behåller sina värden.
3. **`supabase/manual/2026-12-manuella-fakturor-okt-nov-botkyrka.sql` – oktobers och novembers fakturor, som Karim skapade för hand i Fortnox (I)** – körs en gång för hand i produktionen när Karim har gett de två fakturanumren, aldrig automatiskt. En transaktion.
   1. **Kontrollera först mot Karims fakturor i Fortnox:** oktober BOT-26-0007 och BOT-26-0008 v. 44 – 2 veckor, 2 646 kr exkl. moms; november 26 ärenden och 66 veckor, 95 358 kr exkl. moms, och Progression steg 2 för BOT-26-0008, 0010, 0014, 0016, 0018, 0022 och 0024 – 7 × 3 000 kr. Skiljer sig något: kör inte filen, fråga Karim.
   2. **Fyll i tre värden – bara i kopian du kör, aldrig i repot eller i en commit** (raderna **FYLL I HÄR** i filen): `v_no_okt` och `v_no_nov`, fakturanumren i Fortnox (bara siffror), och `v_er_referens`, Er referens som den står på fakturorna – Botkyrkas kontaktperson med för- och efternamn (H3, "Lämna beställar referensen tom, vi ska skriva Magdalena i referens än så länge"). Filen vägrar så länge något av dem inte är ifyllt.
   3. Kör hela filen i *SQL Editor*. Den registrerar varje månad som en faktura med statusen Manuellt fakturerad, fakturanumret och Er referens (`registered_externally = true`), raderna med appens id:n (veckorna per ärende och de sju stegen, uppslagna på ärende och steg) och en rad `billing.registered_external` i revisionsloggen – id:n och antal, aldrig referensen. Ekonomen ser referensen med läget **Saknas** (ingen beställarreferens på 8–10 siffror).
   - **Vägrar (ingenting ändras)** när appens regel säger något annat än fakturan: avtalsområdet som gäller månaden (byten av yrkesområde räknas), att veckan hör till månaden (torsdagsregeln), uppehåll, insatsens datum, en vecka som redan står på en skapad faktura, priset i prislistan för veckan (samma pris hela månaden, inget exempelpris), att anspråket för steg 2 finns exakt en gång och inte är fakturerat, stegets pris, och summorna ovan. Vägrar också när månaden redan har en skapad, krediterad eller registrerad faktura i appen. Felet säger vad – fråga Karim; ändra inte filen för att få den att gå igenom.
   - **Ett underlag i appen för månaden** (ekonomen har fyllt i en referens eller en anteckning, eller godkänt fakturan) står kvar: fakturan registreras som nästa tillägg ("Tilläggsfaktura 2"), och underlaget räknas om utan veckorna och stegen. Skapa aldrig underlaget i Fortnox efteråt utan att jämföra – har månaden inga andra veckor är det tomt.
   - **Sist listar filen veckorna som appen fakturerar i oktober och november men som inte står på någon faktura** – ärendenummer och vecka, som filens sista resultat (tabellen **Ärende, Vecka, Månad** under SQL Editor) och som NOTICE. Samma regel som fakturakörningen: varje ISO-vecka med minst en inskriven dag från startdatumet, veckorna från planerat startdatum före starten (Ej startad), utan uppehåll, i månaden där torsdagen infaller. Till exempel en vecka efter ett avslutsdatum som saknas i appen, ett ärende som inte står på Karims lista eller en vecka Ej startad. Filen vägrar inte för dem (då registreras ingenting) – **spara listan och ta den till Karim**. Visar SQL Editor varken tabellen eller meddelandena syns samma veckor som ekonom under **Fakturering → oktober 2026** och **november 2026**. Veckorna står kvar i månadens fakturakörning som ett underlag eller en tilläggsfaktura: skapa eller godkänn inget för oktober eller november förrän Karim har sagt vad som gäller (lägg in ett avslutsdatum som saknas, eller fakturera veckorna). Inga rader: allt som appen fakturerar i månaderna står på en faktura.
   - **Tål att köras igen:** en månad som redan är registrerad med samma fakturanummer och **exakt filens rader** (ärendena och veckorna, stegen per ärende, antal och belopp) hoppas över – ingenting ändras, ingen ny loggrad. Samma fakturanummer men andra rader (till exempel registrerad i appen med bara några ärenden): filen vägrar och säger hur många rader, veckor och steg som är registrerade. Fråga Karim, kör återställningen i filens huvud (den tar bort de registrerade fakturorna för oktober och november med raderna – bara sådana som registrerats från Fortnox, inte en faktura som skapats eller markerats som manuellt fakturerad i appen) och sedan filen igen.
   - **Varför före avtalskonfigurationen:** med `autoSubmit` skickar jobbet de sju stegen 2 till kommunen, och de faktureras på decembers faktura om de inte redan är registrerade. Filen tar också emot skickade anspråk, men vägrar när ett steg redan står på en skapad faktura – då är steget fakturerat två gånger i Fortnox och måste krediteras där.
   - **Senare månader:** samma sak görs i appen – **Fakturering → månaden → Registrera faktura från Fortnox** (fakturanumret, Er referens, ärendena och stegen som står på fakturan).
   - Prövas i `src/data/supabase/manual-manuella-fakturor.test.ts` (påhittade nummer och en påhittad referens).
4. **`supabase/manual/2026-12-incitamentsmodellen-faktura-botkyrka.sql` – avtalskonfigurationen** – körs en gång för hand efter steg 3, aldrig automatiskt. En transaktion. Sätter i avtalet 332026110: `bonus.invoiceOn = "submitted"`, `bonus.separateInvoice = false`, `bonus.step1Evidence = {"intakeApproved": true, "minApprovedMonthly": 1}` och `bonus.autoSubmit = true`, och tar bort `bonus.stepItemActivities` och `bonus.eventActivities` (G2) – oavsett värde. Skriver en rad `contract.config_updated` i revisionsloggen med `{"section": "bonus", "keys": ["invoiceOn", "separateInvoice", "step1Evidence", "autoSubmit"], "removed": ["stepItemActivities", "eventActivities"], "decision": "2026-12-03"}` – inga belopp och inga personuppgifter. Tål att köras igen. Prövas i `src/data/supabase/manual-incitamentsmodellen-faktura.test.ts`.
   - **Vägrar (ingenting ändras)** om 0056 saknas, om det inte finns exakt ett avtal med avtalsnumret, om bonus inte är påslagen (`2026-11-bonus-botkyrka.sql` först), om `invoiceOn`, `step1Evidence` eller `autoSubmit` redan har andra värden ("Fråga Karim" – ändra inte konfigurationen för hand) eller om en bonusfaktura är **godkänd men inte skapad** – skapa den eller markera den som manuellt fakturerad på **Fakturering → Bonusfakturor** först.
   - **Varför efter koden:** bonusavsnittet valideras strikt (zod). Den äldre koden underkänner hela avtalskonfigurationen med `autoSubmit` – avtalet slutar fungera.
   - **Bonusfilen** (`2026-11-bonus-botkyrka.sql`) kan köras igen efteråt – den behåller faktureringens nycklar och `autoSubmit`.
   - **Följder:** nästa körning av jobbet `report_schedule` (varje morgon) skickar alla förslag som har allt – kommunens handläggare får ett mejl per steg med bara ärendenumret och länken. Lista dem innan filen körs: `select b.id, b.case_id, b.step from public.bonus_claims b join public.contracts k on k.id = b.contract_id where k.contract_number = '332026110' and b.status = 'suggested' order by b.case_id, b.step;`. Ett förslag som saknar något (en händelse utan verifiering, steg 4 utan ny verifiering) står kvar med **Det här saknas** tills coachen fyllt i det. Anspråk som skickas står på månadens faktura för den månad de skickades – en månad som redan är fakturerad får en tilläggsfaktura. Ett fakturerat anspråk som avslås eller återtas krediteras på nästa faktura. Inga anspråk, fakturor eller fakturarader ändras av filen.
5. **Kontrollerna efteråt** (i SQL Editor – bara id:n):
   - Efter 0056: `select count(*) from information_schema.columns where table_name = 'invoice_drafts' and column_name = 'registered_externally';` svarar 1, och `select pg_get_triggerdef(oid) like '%quantity%' from pg_trigger where tgname = 'invoice_lines_bonus_check';` svarar `true`.
   - Efter fakturorna: `select id, month, status, manual_invoice_no from public.invoice_drafts where registered_externally and month in ('2026-10', '2026-11') order by month;` ger två rader med `manual` och Karims fakturanummer, och `select d.month, count(*) filter (where l.bonus_claim_id is null) as veckorader, sum(l.quantity) filter (where l.bonus_claim_id is null) as veckor, count(*) filter (where l.bonus_claim_id is not null) as steg, sum(l.quantity * l.unit_price_ore) as ore from public.invoice_lines l join public.invoice_drafts d on d.id = l.invoice_draft_id where d.registered_externally group by d.month order by d.month;` svarar 2026-10: 2, 2, 0, 264600 och 2026-11: 26, 66, 7, 11635800.
   - Efter avtalskonfigurationen: `select config->'bonus'->>'invoiceOn', config->'bonus'->>'separateInvoice', config->'bonus'->'step1Evidence', config->'bonus'->>'autoSubmit', config->'bonus' ? 'stepItemActivities', config->'bonus' ? 'eventActivities' from public.contracts where contract_number = '332026110';` svarar `submitted`, `false`, `{"intakeApproved": true, "minApprovedMonthly": 1}`, `true`, `false`, `false`.
   - **Inget steg fakturerat två gånger** (svarar inga rader): `select l.bonus_claim_id, sum(l.quantity) from public.invoice_lines l join public.invoice_drafts d on d.id = l.invoice_draft_id where l.bonus_claim_id is not null and d.status in ('fortnox_created', 'booked', 'sent', 'paid', 'manual', 'returned') group by l.bonus_claim_id having sum(l.quantity) > 1;`
   - **Ingen vecka fakturerad två gånger** (svarar inga rader): `select l.case_id, w.week, count(*) from public.invoice_lines l join public.invoice_drafts d on d.id = l.invoice_draft_id cross join lateral unnest(l.iso_weeks) as w(week) where l.bonus_claim_id is null and l.quantity > 0 and d.status in ('fortnox_created', 'booked', 'sent', 'paid', 'manual', 'returned') group by l.case_id, w.week having count(*) > 1;`
   - **Inget fakturerat steg står kvar som förslag** (efter jobbets första morgon svarar den inga rader): `select b.id, b.case_id, b.step, l.invoice_draft_id from public.bonus_claims b join public.invoice_lines l on l.bonus_claim_id = b.id and l.quantity > 0 join public.invoice_drafts d on d.id = l.invoice_draft_id where b.status = 'suggested' and d.status in ('fortnox_created', 'booked', 'sent', 'paid', 'manual', 'returned') order by b.case_id, b.step;` Ett steg här är fakturerat (registrerat på en faktura från Fortnox) men inte skickat till kommunen – kommunen ser det inte och kan varken godkänna eller avslå det. Jobbet skickar det inte när något saknas: en händelse utan verifiering, ett datum utanför insatsen eller ett delmål som coachen tagit bort. Följ upp varje id med coachen så att det som saknas fylls i (då skickar jobbet steget nästa morgon), eller återta steget (**Återta anspråket** på stegets sida under Progression och resultat – samordnare, avtalsansvarig och coacher) – då krediteras det på nästa faktura. Direkt efter steg 3 står de sju stegen 2 från novembers faktura här; det är väntat tills avtalskonfigurationen (steg 4) har körts och jobbet gått en morgon.
   - Kör de tre sista igen efter jobbets första morgon och efter decembers faktura.
   - Prova i appen: som ekonom visar fakturakörningen för oktober och november **Manuellt fakturerad** med numret och Er referens · Saknas, och förhandsvisningen för en månad med steg raderna per artikel och specifikationen. Som coach finns ingen knapp Skicka; ett skickat steg visar **Skickad till kommunen automatiskt** med datumet. Som kommunens handläggare har beslutet inga belopp.
6. **Fortnox-bilagan – verifiera innan Fortnox kopplas skarpt:** porten skickar raderna per artikel och bifogar specifikationen (`attachFile`, `src/features/_shared/fortnox-port.ts`). Minnesläget har en simulerad port; anropet för bilagan är inte prövat mot Fortnox. Skapa en testfaktura i Fortnox testmiljö och kontrollera att PDF:en kopplas till fakturan och följer med Peppol-fakturan till Botkyrka (e-handel@botkyrka.se). Tills det är verifierat: skapa fakturan för hand i Fortnox med raderna ur Excel-exporten, bifoga **Specifikation (PDF)** och markera fakturan som manuellt fakturerad i appen.

**Återställning:**

- Avtalskonfigurationen: sätt tillbaka den **först**, i en egen transaktion – satsen står i filens huvud (tar bort `invoiceOn`, `step1Evidence` och `autoSubmit` och sätter `separateInvoice` till `true`). Steg som redan skickats automatiskt står kvar som skickade; bonusrader som redan är frysta på skapade fakturor står kvar; en kreditering som ännu inte är fakturerad följer inte med (ekonomen krediterar den för hand i Fortnox).
- Fakturorna från Fortnox: bara innan något annat har fakturerats för månaderna – satsen står i filens huvud (tar bort de registrerade fakturorna och deras rader).
- Koden: driftsätt den förra versionen **efter** konfigurationen. Mötesrapporter med Branschkännedom eller Teknisk kompetensutveckling ikryssade står kvar och visas som de är.
- 0056: behöver inte återställas – den äldre koden läser inte kolumnen och skriver bara rader som 0056 tillåter.

### Beställarrapporten godkänns av avtalsansvarig (granskningen 2026-12-03) – 0057 och koden i valfri ordning

SPEC §7.11 e: beställarrapporten godkänns bara av avtalsansvarig och registreras som lämnad till kommunen bara när den är godkänd, och det som lämnas är det avtalsansvarig godkände. Felet fanns före granskningen: `rapporter.saveFinal` kunde göra en beställarrapport granskad och `rapporter.reportDeliver` lämnade en granskad – och satte då den som lämnade som godkännare (`approved_by` = samordnaren, `approved_at` = leveransen). Samordnaren kunde alltså registrera en beställarrapport som lämnad utan avtalsansvarigs godkännande. Direkt mot databasens API kunde samordnaren dessutom godkänna den själv, byta innehållet bakom avtalsansvarigs godkännande (en egen ögonblicksbild, en annan månad eller ett annat avtal före leveransen) och skriva över eller tömma ögonblicksbilden i en lämnad rapport – också genom att byta rapportens id, så att appen inte längre kände igen ögonblicksbilden (`snapshot.reportId`) och frysningen skrev över den; `rapporter.correctionNote` tömde ögonblicksbilden i en lämnad rapport. Koden rättar kommandona; 0057 stänger samma lucka i databasen. **Inte applicerad än** – appliceras efter Karims ja. Migrationsnumren 0051–0053 och 0056 används av andra grenar – kör alltid migrationerna i nummerordning.

1. **`supabase/migrations/0057_bestallarrapport_godkannande.sql`** i *SQL Editor* (hela filen – den tål att köras igen, och en andra körning ändrar ingenting).
   - **Ändras:** funktionen `mm.guard_customer_summary()` och triggern `reports_customer_summary_guard` (före insert och update på `reports`, bara inloggade – service role, alltså frysningen och de andra systemstegen, påverkas inte). För en beställarrapport: en ny rad är ett utkast utan godkännande, leverans och ögonblicksbild; slaget ändras aldrig till eller från beställarrapport; id, avtal, ärende, månad, period, version och föregående version (`id`, `contract_id`, `case_id`, `month`, `period_start`, `period_end`, `version`, `previous_id`) ändras aldrig; ögonblicksbilden (`snapshot`) får bara tömmas och aldrig i en lämnad rapport; en lämnad rapport förblir lämnad; status approved, `approved_by` och `approved_at` bara av avtalsansvarig i eget namn och aldrig i en lämnad rapport; status delivered och `delivered_at` bara från approved; `summary` och `summary_ai_used` bara av avtalsansvarig.
   - **Oförändrat:** tabeller, kolumner, rader, policyer och rättigheter. Det appen gör går som förut: avtalsansvarig skriver sammanfattningen och godkänner, samordnaren och avtalsansvarig lämnar en godkänd rapport, rättar (rättelsens orsak skrivs på det nya utkastet), ersätter versioner och kvalitetsgranskar. Andra rapporttyper rörs inte.
   - **Lås:** `lock_timeout = '5s'` och `statement_timeout = '60s'` överst (återställs sist). Får satsen inte sitt lås inom 5 sekunder avbryts körningen med **55P03** – kör filen igen.
   - **Valfri ordning:** triggern stoppar bara det som appen inte ska kunna göra, också med koden från före ändringen (där stoppas samordnarens felaktiga steg med ett fel i stället för att gå igenom).
2. **Koden** driftsätts (före eller efter 1).

Kontroll efteråt (i SQL Editor):

- `select count(*) from pg_trigger where tgname = 'reports_customer_summary_guard';` svarar 1.
- Lämnade beställarrapporter vars godkännare inte är avtalsansvarig i avtalet – ska vara tom:

  ```sql
  select r.id, r.approved_by, r.approved_at, r.delivered_at from public.reports r where r.kind = 'customer_summary' and r.status in ('delivered','opened') and (r.approved_by is null or r.approved_at = r.delivered_at or not exists (select 1 from public.memberships m where m.user_id = r.approved_by and m.contract_id = r.contract_id and m.role = 'avtalsansvarig'))
  ```

  En rapport som lämnats genom felet har samordnaren som godkännare och godkännandet samma minut som leveransen – därför letar frågan inte bara efter `approved_by is null`. Raden kan också komma med om avtalsansvarig själv godkände och lämnade rapporten samma minut; jämför då med revisionsloggen: `select entity_id, actor_id, occurred_at from public.audit_log where action = 'report.approved' and entity = 'report' and entity_id in (…id:n från frågan…);` – en rapport utan raden `report.approved` godkändes aldrig av någon. Finns rader: lista id:n för Karim (ändra inget för hand).
- Prova i appen som samordnare: en beställarrapport som avtalsansvarig inte godkänt har ingen knapp för att lämna den; som avtalsansvarig: Godkänn, sedan kan samordnaren registrera att den är lämnad.

**Återställning:** `drop trigger if exists reports_customer_summary_guard on public.reports; drop function if exists mm.guard_customer_summary();` – appen fungerar med och utan triggern.

### Uppnådda delmål i anteckningen (Karims beslut 2026-12-09) – ingen migration, bara koden

SPEC beslutsblocket 2026-12-09: **Skriv anteckning** på deltagarkortet har valet **Uppnådda delmål**. Samma kommando sparar anteckningen och markerar delmålen med samma kärna och behörighet som Markera uppnått – anteckningen som underlag, anteckningens dag som datum – och Progression och resultat prövas och skickas som i dag (`bonus.autoSubmit`). Ingen migration, ingen konfiguration och ingen SQL: databasen tar redan emot en anteckning som underlag (`case_progress_goals.evidence_kind = 'case_note'`, 0043). Ingen AI.

- Prova i testmiljön (påhittade testdata), aldrig i produktionen – ett delmål som räknas mot steg 1–2 skickar progressionen till kommunen. Som coach: ett pågående ärende → **Skriv anteckning** → **Välj delmål** under **Uppnådda delmål** → kryssa i ett delmål och spara. Fliken **Delmål** visar delmålet som Uppnått med "Anteckning <datum>" som underlag. Ett datum före insatsens start med valda delmål stoppas i dialogen med felet vid **Datum**.
- Återställning: driftsätt den förra versionen av koden. Delmål som redan markerats från en anteckning står kvar som vanliga uppnådda delmål med anteckningen som underlag.

### Delmålen delas upp (Karims beslut 2026-12-09) – ingen migration: koden FÖRE den manuella filen

SPEC beslutet 2026-12-09: 44 nya delmål, `pg-c-bot-29 … 72`, i Botkyrkaavtalets katalog – också AI-användning som delkompetens i Digital självständighet (namnen börjar med "AI:"). Numren börjar på 29: `pg-c-bot-28` ("Sökt en utbildning", Beredskap, ordning 50) lades in för hand i produktionen 2026-12-01 och finns inte i testdatat (kontrollerat i produktionen 2026-12-09). Punkterna (Karims beslut 2026-12-09, "Ja, namn och punkter" och "Nej, bara 36–41"): 36–41 räknas mot **Genomförd teknisk kompetensutveckling** (steg 2), 50 mot **Genomförd branschintroduktion** och 63 mot **Aktivt deltagande i arbetsgivarnära aktivitet** (steg 1); övriga – också 29–35 och 42 – mot ingen punkt. "Räknas, ett kryss räcker": `bonus.stepItemMin` ändras inte. Befintliga delmål, lägen, tillfällen och avtalskonfigurationen rörs inte. **Inte applicerad än.** Karim sa ja till namnen och punkterna 2026-12-09 (SPEC §13 fråga 55) – filen körs en gång för hand efter att koden är mergad och driftsatt, aldrig automatiskt. Ordning: **koden → läsfrågorna → den manuella filen → märk om tillfällena**.

**Pengarna:** med `bonus.autoSubmit` (fakturafilen, "Incitamentsmodellen i faktureringen") skickas steg 2 till kommunen och faktureras så snart en coach markerar ett av 36–41 uppnått – en gång per ärende. 50 och 63 räknas mot sina punkter i steg 1. Ett kryss i ett av 36–41 på startdagen skickar och fakturerar steg 2 samma dag, också när delmålen vid start räknar samma CV-arbete till steg 1 (Karims beslut 2026-12-09, "Ja, det är OK"). Karims ja 2026-12-09 gäller namnen och de här punkterna: 36–41 → `teknisk_kompetens`, 50 → `branschintroduktion`, 63 → `arbetsgivarnara`, alla andra ingen punkt.

1. **Migration 0048 och filen för teknisk kompetens är redan körda** i produktionen (kontrollerat i produktionen 2026-12-09: 0048 med version `20261202085941`, och `pg-c-bot-27` räknas mot `teknisk_kompetens`). Inget att göra – filen prövar ändå 0048 och vägrar utan den.
2. **Koden** med den här ändringen är driftsatt. Den äldre koden visar loggraden som kod. Koden ändrar ingenting i produktionen förrän filen körts – den lägger bara till texten för loggraden.
3. **Läsfrågorna** i *SQL Editor* (bara läsning, inga personuppgifter – bara id:n, områden, namn i katalogen och antal):
   - Id:na är lediga – ska vara tom: `select id from public.progress_goals where id ~ '^pg-c-bot-(29|[3-6][0-9]|7[0-2])$';` (mönstret är exakt 29 … 72 – aldrig `pg-c-bot-28`).
   - Katalogen i dag: `select id, area_key, sort_order, label, active, step_items from public.progress_goals where contract_id = (select id from public.contracts where contract_number = '332026110') order by area_key, sort_order;` – 2026-12-09 var det `pg-c-bot-01 … 28`, alla aktiva, Beredskap med ordning 10–50. Jämför namnen med listan i `SPLIT_PROGRESS_GOALS_2026_12_09` (`src/core/progress-goals.ts`). Har ett delmål lagts till i appen med samma namn i samma område vägrar filen; fråga Karim.
   - Avtalets id: `select id from public.contracts where contract_number = '332026110';` svarar `c-bot`.
4. **`supabase/manual/2026-12-delmal-uppdelning-botkyrka.sql`** – körs en gång för hand i produktionen efter steg 1–3, när koden är mergad och driftsatt – aldrig automatiskt (Karims ja till namnen och punkterna kom 2026-12-09). En transaktion med `lock_timeout = '5s'` och `statement_timeout = '60s'`. Vägrar (ingenting ändras) utan 0048, utan exakt ett avtal med avtalsnummer 332026110, när avtalets id inte är `c-bot`, när ett av områdena saknas bland avtalets progressionsområden, när något av id:na `pg-c-bot-29 … 72` redan finns (i vilket avtal som helst) och när ett av namnen redan finns i samma område (utan skillnad på stora och små bokstäver och blanksteg). Lägger annars in alla 44 – sist i sitt område i listans ordning (områdets högsta ordning + 10, + 20 …; i Beredskap 60–90 efter `pg-c-bot-28`), aktiva, `created_by = 'system'` – och skriver en rad `progress_goal.catalog_extended` i revisionsloggen med `{"count": 44, "decision": "2026-12-09"}` – aldrig namnen. **En andra körning vägrar** ("Delmålen … finns redan") och ändrar ingenting. Prövas i `src/data/supabase/manual-delmal-uppdelning.test.ts` – också på en katalog som produktionens 2026-12-09.
   - **Stoppar filen** – ändra ingenting för hand och kör inte om den. Felet säger vilket id eller namn som krockar; fråga Karim.
   - **Får satsen inte sitt lås inom 5 sekunder** avbryts körningen med **55P03** – kör filen igen.
5. **Märk om tillfällena:** de nya delmålen får Tränar först när avtalsansvarig, samordnaren eller coacherna valt dem under **Tränar delmål** på återkommande aktiviteter, gruppaktiviteter och deltagarens egna tillfällen. Högst 20 per tillfälle – väljs fler säger appen "Välj högst 20 delmål." och sparar ingenting.

Kontroll efteråt (i SQL Editor):

- `select count(*) from public.progress_goals where id ~ '^pg-c-bot-(29|[3-6][0-9]|7[0-2])$' and active;` svarar 44.
- `select id, step_items from public.progress_goals where step_items <> '{}' and id ~ '^pg-c-bot-(29|[3-6][0-9]|7[0-2])$' order by id;` ger åtta rader: 36–41 `{teknisk_kompetens}`, 50 `{branschintroduktion}`, 63 `{arbetsgivarnara}`.
- `select id, label, sort_order, active, step_items from public.progress_goals where id = 'pg-c-bot-28';` – oförändrad: "Sökt en utbildning", 50, aktiv, `{}`.
- `select action, details from public.audit_log where id like 'log-delmal-2026-12-09-%';` ger en rad med `{"count": 44, "decision": "2026-12-09"}`.
- Prova i appen: som avtalsansvarig visar **Avtalet → Delmål** de nya delmålen sist i varje område, AI-delmålen efter varandra i Digital självständighet. Som coach öppnar **Progression och resultat → Genomförd teknisk kompetensutveckling** en dialog med sju delmål: 27 och 36–41 (27 räknas redan mot punkten – kontrollerat i produktionen 2026-12-09). Kommunen ser ingen skillnad.

**Återställning** (tar aldrig bort något): inaktivera de nya delmålen i en egen transaktion med SQL:en under "Återställning" i den manuella filens kommentar (en rad `progress_goal.deactivated` per delmål; mönstret träffar bara 29 … 72, aldrig `pg-c-bot-28`). Det som redan är uppnått står kvar och räknas fortfarande mot punkterna (SPEC beslutet 2026-11-11); skickade och fakturerade steg ändras aldrig. Koden behöver inte återställas.

### Kontaktlistan och SMS via Telavox (Karims beslut 2026-12-09) – ingen migration: koden, sedan biträdesavtal, godkännande och test-SMS, sist den manuella filen

SPEC beslutsblocket 2026-12-09, §3.1, §6.2, §9 och §13 fråga 54: **Hämta kontaktlista** på Ärenden ger samordnare, avtalsansvarig och coach deltagarnas e-post och telefonnummer – som mottagare att kopiera till fältet Dold kopia eller som Excel-fil. Varje uttag loggas (`export.participant_contacts`, `export.participant_contacts_copied`), och filen sparas aldrig på servern. Kolumnen och mottagarna **SMS via Telavox** (`0701234567@sms.telavox.se`) finns bara när avtalet har `participantContacts.telavoxSms = true`. Ingen migration – inga tabeller, kolumner eller policyer ändras. **Inte applicerad än.** Ordning:

1. **Koden** driftsätts. Kontaktlistan finns då med e-post och telefonnummer, men utan SMS via Telavox (produktionens avtal har inte nyckeln).
2. **Telavox som underbiträde** (avsnitt 13, "SMS via Telavox"): biträdesavtal med Telavox, och Botkyrkas skriftliga godkännande i PUB-avtalets förteckning. `/admin/integrationer` visar redan Telavox under *Underbiträden* med status *Vald* – väntar på kommunens godkännande.
3. **Test-SMS:** skicka ett mejl från din Outlook till ditt eget mobilnummer i nationell form, `07XXXXXXXX@sms.telavox.se`, med en kort text. Kommer SMS:et fram? Kontrollera också vad Telavox säger om flera mottagare och Dold kopia, hur lång texten får vara och var och hur länge Telavox sparar uppgifterna. Vill Telavox ha numret på ett annat sätt (`46…` eller `+46…`): kör inte steg 4 – formatet byts i `telavoxSmsAddress` (`src/core/phone.ts`) och driftsätts först.
4. **`supabase/manual/2026-12-kontaktlista-telavox-botkyrka.sql`** – en gång för hand i *SQL Editor*, aldrig automatiskt, och aldrig före steg 1. En transaktion. Vägrar (ingenting ändras) om det inte finns exakt ett avtal med avtalsnummer 332026110 eller om avtalet redan har `participantContacts` med ett annat värde. Sätter `participantContacts = {"telavoxSms": true}` **bara om nyckeln saknas** och skriver en rad `contract.config_updated` i revisionsloggen med `{"section": "participantContacts.telavoxSms", "items": 1, "decision": "2026-12-09"}`. Tål att köras igen. Prövas i `src/data/supabase/manual-kontaktlista-telavox.test.ts`.
   - **Varför efter koden:** avtalskonfigurationen valideras strikt. Den äldre koden underkänner hela avtalet med den nya nyckeln – avtalet slutar fungera tills nyckeln tas bort.
   - Kommunen ser nyckeln i `contracts_public` – medvetet, kommunen godkänner Telavox. Ingen migration.

Kontroll efteråt (bara nyckeln och id:n):

- `select config->'participantContacts' from public.contracts where contract_number = '332026110';` svarar `{"telavoxSms": true}`, och `select action, details from public.audit_log where id like 'log-kontaktlista-telavox-%';` ger en rad.
- Prova i appen som coach: **Ärenden → Hämta kontaktlista**. Excel-filen har kolumnen **SMS via Telavox** sist, och **Kopiera mottagare för** har valet **SMS via Telavox**. Skicka inget till deltagarna från provet.
- Uttagen: `select action, actor_id, details->'rows' as rader, occurred_at from public.audit_log where action like 'export.participant_contacts%' order by occurred_at desc limit 20;` – bara koder, antal och id:n.

**Återställning:** ta bort nyckeln **först**, i en egen transaktion – `update public.contracts set config = config - 'participantContacts' where contract_number = '332026110';` – sedan kan koden återställas. Kolumnen och mottagarna SMS via Telavox försvinner direkt. Filer som redan är hämtade ligger kvar hos den som hämtade dem.

### Så läggs kollegor till (ingen SQL)

1. Logga in som systemadministratör (Karim eller Ali) → **Användare och roller** (`/admin/anvandare`) → **Lägg till kollega**.
2. Namn, e-postadress på jobbet (domänen i `MM_STAFF_EMAIL_DOMAINS` – inte en privat adress), en eller flera roller (systemadministratör, avtalsansvarig, samordnare, huvudcoach, chef och controller, ekonom – rollen handledare är vilande sedan 2026-10-09 och kan inte väljas), titel valfritt.
3. Kollegan får ett mejl utan personuppgifter med knappen "Logga in i Miljonmatch" och loggar in med e-post och engångskod (`/logga-in`). Rollerna ändras när som helst med **Ändra roller**; **Spärra** stänger inloggningen (aktivera igen med **Aktivera**). Den egna adminrollen kan inte tas bort och man kan inte spärra sig själv.
4. Den som har flera roller väljer roll i sidopanelen under sitt namn (**Roll**). Valet sparas (`role_choices`) och gäller tills det ändras. Revisionsloggen får `staff_user.added`, `staff_user.roles_changed`, `staff_user.blocked`, `staff_user.reactivated` och `role.switched` – bara id:n och roller.
5. **Avtalsansvarig** för Botkyrkaavtalet är Ali (`contracts.contract_manager_id`). Systemadministratören kan byta på avtalssidan (`/admin/avtal`, Avtalsfakta → Avtalsansvarig → Ändra) bland kollegor som har rollen avtalsansvarig.
6. **Intagsansvarig** (Karims beslut 2026-11-09, `contracts.intake_coach_id`): coachen som tar emot avtalets nya beställningar. Systemadministratören väljer och byter på avtalssidan (`/admin/avtal`, Avtalsfakta → Intagsansvarig – tar emot nya deltagare) bland kollegor som har rollen coach, eller väljer "Ingen (samordnaren tar emot)". Byt person vid semester. Tas rollen coach bort från personen eller spärras hen töms fältet automatiskt. Revisionsloggen får `contract.intake_coach_changed` – bara id:n.

De sju första kontona (Karim, Ali, Sara, Adam, Shafik, Moda, Yacine) finns redan – alla är systemadministratörer tills rollerna ändras i appen; Ali är också avtalsansvarig.

### Så släpps Botkyrka in

1. Botkyrkas handläggare skapar sina konton själva med en adress på `@botkyrka.se` (`contracts.config.selfRegistration`, `/portal/logga-in`) – eller bjuds in under Användare och roller → Bjud in kommunanvändare. Kodmejlet når dem inte förrän domänen finns i `MM_EMAIL_ALLOWLIST`: sätt `@miljonbemanning.se,@botkyrka.se` i Vercel (eller töm listan – då stoppas inte längre något mejl) och driftsätt igen. Kallelsen med e-post till deltagarnas egna adresser går först när listan är tom (avsnitt 13) – tills dess räknas e-posten inte som kanal och samordnaren får en uppgift i Min vecka att ringa deltagaren.
2. **Innan riktiga personuppgifter:** personuppgiftsbiträdesavtal (DPA) med underbiträdena – Supabase, Vercel, Resend (och Google Cloud när AI kopplas, Microsoft för avrop@, 46elks när SMS och utringning kopplas – avsnitt 13) – ska vara tecknade och stå i PUB-avtalets förteckning (SPEC §3.1, `/admin/integrationer`). Bara administratörer i Resend (kodmejlen syns där, avsnitt 4.1).
3. Kontrollera att MFA och minst två administratörer finns i Vercel, Supabase och Resend, och att bucketarna `ljud` och `bilagor` är privata.

## Översikt

```
Webbläsaren ──► Vercel (Next.js, funktioner i Stockholm, arn1) ──► Supabase (Postgres + inloggning, Stockholm, eu-north-1)
                        │
                        └──► Resend (e-post, EU): appens notiser OCH inloggningskoden. Appen tar fram koden hos Supabase Auth
                             (generateLink) och skickar mejlet själv – Supabase Auth skickar inga mejl (beslut 2026-10-02)

Appens adress:  https://www.miljonmatch.se (testmiljön just nu – miljonmatch.se skickas vidare dit). När produktionen
                startar: produktionen på miljonmatch.se, testmiljön på test.miljonmatch.se (SPEC §11, beslut 2026-10-01).
                DNS för miljonmatch.se hos one.com (A-post och www-CNAME mot Vercel).
E-post från:    notis@miljonmatch.se ("Miljonmatch") via Resend (EU). DNS för miljonmatch.se hos one.com (beslut 2026-10-01).
                Svarsadress i produktion: avrop@miljonbemanning.se (MM_EMAIL_REPLY_TO).
```

- Webbläsaren pratar **bara** med Vercel. Supabase-nycklarna och nycklarna för personnummer finns bara på servern.
- Inloggning: e-post + sexsiffrig kod (SPEC §4). Koden gäller 10 minuter och får prövas 5 gånger. Man loggas ut efter 60 minuter utan aktivitet och alltid efter 12 timmar. Microsoft-inloggning för personalen kommer senare.
- Testmiljön kör på **testtid**: klockan börjar på måndag 1 februari 2027 kl. 09.12 när testdatat läses in och går sedan i vanlig takt.
- I testmiljön får **bara** adresserna i `MM_EMAIL_ALLOWLIST` (testarna) mejl – även inloggningskoder. Testdatat innehåller adresser på riktiga domäner (t.ex. botkyrka.se) som aldrig får få mejl. Med `MM_EMAIL_REDIRECT_TO` går testpersonernas mejl i stället till en testare, märkta med vem de skulle ha gått till.
- Testarna (sju personer på Miljonbemanning, avsnitt 11) loggar in som sig själva och väljer sedan vilken testperson de agerar som i raden överst ("Agera som"). Där finns också **Lämna synpunkt** och **Alla synpunkter**. Det fungerar bara i testmiljön.

## Läget 2026-10-01

| Del | Status |
|---|---|
| Supabase-projekt för testmiljön | Klart: `miljonmatch`, ref **`blxupsebzzhmjitaywev`**, eu-north-1 (Stockholm), `https://blxupsebzzhmjitaywev.supabase.co` |
| Migrationer 0001–0017 | 0001–0016 applicerade i testprojektet av samordnaren (i 0016 görs `drop index` för hand). **0017 (synpunkter i testmiljön) appliceras av samordnaren samtidigt som koden med "Lämna synpunkt" går live** (steg 1 nedan) |
| Migrationer 0023–0026 (beslut 2026-10-07) | **Skrivna, inte applicerade.** De appliceras tillsammans, i nummerordning, när båda omgångarna med synpunkterna från 2026-10-06 är sammanfogade – och i samma veva som koden (avsnitt 1.4) |
| Migration 0030 (coachmötet 2026-10-09) | **Skriven, inte applicerad.** Gruppaktiviteter och automatisk närvaro. Appliceras i SQL Editor **före** koden från spår A (se "Migration 0030" ovan) – koden skriver de nya kolumnerna vid varje närvaroregistrering och varje nytt tillfälle |
| Migration 0033 (spår G, coachmötet 2026-10-09) | **Skriven, inte applicerad.** Gruppmål (`group_activities.goal`, `group_goal_results`). Appliceras i SQL Editor efter 0030–0032 och **före** koden från spår G (se "Migration 0033" ovan) |
| Migration 0035 (Karims beslut 2026-10-22) | **Skriven, inte applicerad.** Yrkesområden som grupper (fria grupper arkiveras), målgrupp och återkommande aktiviteter (`group_activity_series`). Appliceras i SQL Editor efter 0030–0033 (det finns ingen 0034) och **före** koden (se "Migration 0035" ovan) |
| Migration 0036 (spår B, Karims beslut 2026-10-22) | **Skriven, inte applicerad.** Byt yrkesområde (`case_area_changes`) och automatisk månadsbedömning (`monthly_assessments.prefill`). Appliceras i SQL Editor efter 0035 och **före** koden (se "Migration 0036" ovan) |
| Migration 0037 (Karims beslut 2026-10-29) | **Skriven, inte applicerad.** Filer på deltagarkortet: `case_attachments.kind` och `category` och policyn `case_attachments_select` (kommunen läser aldrig deltagarfilerna). Appliceras i SQL Editor efter 0036 och **före** koden (se "Migration 0037" ovan) |
| Migration 0038 (Karims beslut 2026-10-29) | **Skriven, inte applicerad.** Ändra startdatum (`case_start_changes`, triggrarna `case_start_changes_check`, `case_start_changes_apply`, `case_notes_start_change_lock` och `cases_start_date_guard`, funktionerna `mm.apply_case_start_change`, `mm.start_change_locked_month` och `mm.start_change_report_month`). Appliceras i SQL Editor efter 0037 och **före** koden (se "Migration 0038" ovan) |
| Migration 0039 och prislistan för bonus (Karims beslut 2026-11-04) | **Skriven, inte applicerad.** Bonussteg 1–5 (`bonus_claims` utbyggd, `bonus_claim_decisions`, triggrarna `bonus_claims_check`, `bonus_claims_guard`, `bonus_claim_decisions_check`, `bonus_claim_decisions_apply` och `invoice_lines_bonus_check`, `invoice_lines.bonus_claim_id`, `mm.customer_safe_config` utan taket). 0039 appliceras i SQL Editor efter 0038 och **före** koden; `supabase/manual/2026-11-bonus-botkyrka.sql` (prislistan och konfigurationen) körs av Karim **efter** koden (se "Migration 0039 och prislistan" ovan) |
| Migration 0040 (Karims beslut 2026-11-09) | **Skriven, inte applicerad.** Deltagaren kom inte till första mötet (`first_meeting_no_shows`, triggrarna `first_meeting_no_shows_check` och `first_meeting_no_shows_append_only`, funktionen `mm.first_meeting_no_show_problem`, och triggern `cases_start_date_no_show_guard` på `cases`). Appliceras i SQL Editor efter 0039 och **före** koden (se "Migration 0040" ovan) |
| Migration 0042 (Karims beslut 2026-11-11) | **Skriven, inte applicerad.** SMS att skicka: kolumnen `outbound_messages.sent_by` (vem som markerade ett SMS som skickat för hand, status `sent_manually`). Seriens tid: `group_activities.series_slot` med unikt index (granskningen 2026-11-11). Appliceras i SQL Editor efter 0041 och **före** koden (se "Migration 0042" ovan) |
| Migration 0043 och startlistan för delmål (Karims beslut 2026-11-11) | **Skriven, inte applicerad.** Delmål för progressionerna (`progress_goals`, `case_progress_goals`, `activity_progress_goals`, kolumnen `progress_goal_ids` på `group_activities` och `group_activity_series`, triggrarna `progress_goals_check`, `case_progress_goals_check`, `activity_progress_goals_check` och `*_progress_goal_tags`). 0043 appliceras i SQL Editor efter 0042 och **före** koden; `supabase/manual/2026-11-delmal-botkyrka.sql` (startlistan och tröskeln `bonus.stepItemMin`) körs av Karim **efter** koden (se "Migration 0043 och startlistan" ovan) |
| Migration 0044 (Karims beslut 2026-11-25) | **Skriven, inte applicerad.** Kommunen läser inte deltagarnas tillfällen och närvaro: policyerna `activities_select`, `activities_update`, `attendance_select` och `attendance_update` utan åtkomsten `customer` (mötesrapporterna läste kommunen redan inte). Appliceras i SQL Editor efter 0043 och **efter** (eller samtidigt med) koden utan kortet Närvaro i portalen (se "Migration 0044" ovan) |
| Kommunens avtalsansvarig (Karims beslut 2026-11-27) | **Ingen migration.** `contracts.config.customerContact` (namn, telefon som `+46…`, e-post). Koden **före** värdet – den äldre koden stänger självregistreringen när avsnittet finns. Värdet läggs in i appen (`/admin/avtal`) eller med SQL (se "Kommunens avtalsansvarig" ovan) |
| Migration 0046 och statistiken (Karims beslut 2026-11-25) | **Skriven, inte applicerad.** Kommundel i ärendet (`cases.home_district`, triggern `cases_district_guard`, `mm.visible_cases()` och `cases_public` ombyggda med kolumnen sist). 0046 **före** koden; `supabase/manual/2026-11-kommundelar-botkyrka.sql` och `supabase/manual/2026-11-fodelsear.sql` **efter** koden (se "Statistik – kommundel och födelseår" ovan) |
| Migration 0041 och intagsansvarig (Karims beslut 2026-11-09) | **Skriven, inte applicerad.** Intagsansvarig tar emot nya beställningar (`contracts.intake_coach_id`, triggrarna `contracts_intake_coach_check` och `cases_accept_guard`, funktionen `mm.is_intake_coach`, `mm.visible_contracts()` och vyn `contracts_public` ombyggda med den nya kolumnen sist, och läsrätten på `cases.status` för inloggade). 0041 appliceras i SQL Editor efter 0040, som en transaktion, och **före** koden – utan den går det inte att acceptera avrop eller starta insatser; `supabase/manual/2026-11-intagsansvarig-botkyrka.sql` (vem som är intagsansvarig i Botkyrkaavtalet) körs av Karim **efter** koden – eller så väljs personen i appen (se "Migration 0041 och intagsansvarig" ovan) |
| Migration 0028 (beslut 4c, 2026-10-08) | **Skriven, inte applicerad.** `case_attachments.uploaded_by` får vara `system` (bilagor ur inlästa mejl). Appliceras i SQL Editor tillsammans med 0027 före koden med mejlinläsningen (avsnitt 12) |
| Startdata och testdata | Inte inlästa. Startdatat (`supabase/bootstrap-staging.sql`) körs av samordnaren, resten läser testaren in i appen |
| Supabase Auth | Inställt: självregistrering av, e-postkod med 6 siffror som gäller 10 minuter. **Supabase Auth skickar inga mejl längre** – appen tar fram koden och skickar den via Resend (beslut 2026-10-02, avsnitt 2.1). SMTP-inställningen ligger kvar som reserv. **Kontrollera URL:erna** (avsnitt 2.2): *Site URL* `https://www.miljonmatch.se` |
| Resend | Domänen **`miljonmatch.se`** verifierad i EU (beslut 2026-10-01), DNS-posterna hos one.com. Avsändare `notis@miljonmatch.se`. Resend skickar inte längre från `miljonbemanning.se` (avsnitt 4.2) |
| Vercel | Projektet `miljonmatch` (avsnitt 3). Bolaget behöver **Pro** (Hobby får inte användas kommersiellt) – koden driftsätts ändå på båda nivåerna (`maxDuration` högst 60 sekunder) |
| Domän `miljonmatch.se` | Pekar mot Vercel. `miljonmatch.se` skickas vidare till `www.miljonmatch.se`, som är appens adress (`MM_APP_URL`, avsnitt 3.4) |
| AI (Gemini via Vertex AI, EU) | Inte uppsatt – testmiljön kör den simulerade leverantören tills kontot finns (avsnitt 10). Bucketen `ljud` skapas av migration 0015 |

## Vem gör vad

| Steg | Vem | Varför |
|---|---|---|
| Konton hos Vercel, Resend (och Supabase-projektet i bolagets organisation) | Du | Kontona ska ägas av Miljonbemanning AB, med MFA och minst två administratörer |
| DNS-poster för miljonmatch.se hos one.com (Vercel och Resend) | Du | Kräver inloggning hos one.com |
| Nycklar (Supabase secret key, Resend-nyckel, nycklar för personnummer och jobb) in i Vercel | Du | Hemliga nycklar ska aldrig skrivas i chatten eller i repot |
| Migrationer och startdata i databasen | Samordnaren (Claude via Supabase-kopplingen) eller du | Kan göras med MCP, Supabase CLI eller SQL-editorn |
| Testdatat | Testaren i appen (`/admin/integrationer` → "Läs in testdata på nytt") | Filen med hela testdatat är för stor för MCP och SQL-editorn |
| Google Cloud-projekt, tjänstekonto och nyckel för AI (Vertex AI) | Du | Kontot ska ägas av Miljonbemanning AB; nyckeln är hemlig (avsnitt 10) |

---

## Så startar du testmiljön – exakt ordning

1. **Migrationerna 0001–0017** – samordnaren: 0001–0016 är redan applicerade i testprojektet; **0017_synpunkter** appliceras i samma veva som koden med "Lämna synpunkt" går live (MCP `apply_migration` med namnet utan `.sql`, `0017_synpunkter` – eller `npx supabase db push`, eller SQL-editorn). Kontroll: MCP `list_migrations` visar 0001–0017, och `select count(*) from public.feedback;` fungerar. (Ny testmiljö: 0001–0017 i nummerordning. Före 0016: `select invite_id, count(*) from public.pulse_responses group by invite_id having count(*) > 1;` ska ge noll rader.)
   **0013 måste gå live samtidigt som koden.** Efter 0013 läser appen ärenden via vyn `cases_public`, och inloggade kan bara läsa kolumnen `id` direkt i `cases`. En version av appen från före 0013 kan då inte läsa ärenden, och den här versionen fungerar inte utan 0013. Driftsätt därför koden (steg 4) i samma veva som 0013 – aldrig en äldre version mot databasen.
2. **Vercel-import** – du: *Add New → Project → Import* GitHub-repot `miljonmatch` i bolagets team (Pro). Avsnitt 3.1.
3. **Miljövariabler** – du: lägg in alla variabler i tabellen i avsnitt 5 (för *Production* och *Preview*). Skapa de hemliga nycklarna enligt tabellen.
4. **Deploy** – du: *Deployments → Redeploy* (eller första driftsättningen efter importen). Kontrollera att funktionerna körs i **arn1**.
5. **URL:erna i Supabase Auth** – du: *Site URL* = `https://www.miljonmatch.se` (adressen som inte skickas vidare) och *Redirect URLs* enligt avsnitt 2.2. Sätt `MM_APP_URL` till samma adress (`https://www.miljonmatch.se`) och driftsätt igen om du ändrade den.
6. **Startdata** – samordnaren: kör `supabase/bootstrap-staging.sql` (ca 18 kB) med MCP `execute_sql` (eller SQL-editorn). Den lägger in organisationer, avtal, avtalsområden, prislistor, helgdagar, de sju testarna (admin, testare – avsnitt 11) och `app_settings` (`environment = staging`, testklockan). Den kan köras igen (även i en testmiljö som redan används – den tömmer ingenting och behåller inloggningarna) och stoppar sig själv utanför testmiljön.
7. **Kontroll** – samordnaren: `select * from app_settings;` ska visa `environment = staging` och två rader `clock_…`; `show timezone;` ska ge `Europe/Stockholm`; `select id, email, is_tester from profiles where is_tester;` ska visa de sju testarna.
8. **Första inloggningen** – testaren: öppna `https://<adressen>/logga-in`, skriv `karim.khalil@miljonbemanning.se` → *Skicka kod* → skriv koden från mejlet → *Logga in*.
9. **Testdatat** – testaren (som sig själv, rollen admin): gå till **Underbiträden och integrationer** (`/admin/integrationer`) → **Läs in testdata på nytt** → bekräfta. Det tar 10–30 sekunder. Sidan laddas om, testklockan står på måndag 1 februari 2027 kl. 09.12 och alla testpersoner finns i "Agera som".
10. **Domänen** – du: `miljonmatch.se` och `www.miljonmatch.se` i Vercel (avsnitt 3.4). Ändras vilken adress som skickas vidare: ändra `MM_APP_URL` och *Site URL* till den som inte skickas vidare.

Knappen **Läs in testdata på nytt** kan användas när som helst för att börja om. Allt som testats nollställs för alla testare; revisionsloggen, testarnas inloggning och synpunkterna finns kvar. Knappen syns bara för testare i testmiljön.

---

## 1. Supabase – databasen

Projektet finns redan (se `docs/MILJOER.md`): ref `blxupsebzzhmjitaywev`, region **eu-north-1 (Stockholm)**. Kontrollera regionen under *Project Settings → General*.

1. **Migrationerna** ligger i `supabase/migrations/` (0001–0017). I testprojektet har samordnaren applicerat 0001–0016; 0017 (synpunkter) appliceras när koden med "Lämna synpunkt" går live. **0013 måste gå live samtidigt som koden** (se steg 1 i "exakt ordning" ovan). Kör dem i ordning: MCP `apply_migration`, eller
   ```
   npx supabase login
   npx supabase link --project-ref blxupsebzzhmjitaywev
   npx supabase db push
   ```
   eller klistra in filerna en i taget i *SQL Editor*. Mer om migrationerna och besluten: `supabase/README.md`.
2. **Startdatat:** `supabase/bootstrap-staging.sql` (genereras med `npx tsx scripts/db/generate-bootstrap.ts`). Se "exakt ordning" ovan.
3. **Testdatat:** läses in av testaren i appen (`POST /api/staging/seed`). Servern tömmer först appens tabeller med `mm.reset_test_data()` – som bara fungerar när `app_settings.environment = 'staging'` och bara för service role – och läser sedan in hela prototypens testdata (ca 13 000 rader) i batchar. Testpersonernas påhittade personnummer krypteras med testmiljöns nycklar. Revisionsloggen får raden `staging.seed`.
   *Alternativ för lokal Postgres:* `supabase/seed.sql` (2,9 MB, `npx tsx scripts/db/generate-seed.ts`) med `psql`. Den har testdatats ersättning för personnummer, så "Visa personnummer" fungerar inte med den i supabase-läget.
4. **Tidszon:** `show timezone;` ska ge `Europe/Stockholm`. (Migrationen sätter den. Står det något annat: `alter database postgres set timezone to 'Europe/Stockholm';` och starta om projektet under *Project Settings → General → Restart project*.)
5. **Data API:** bara schemat `public` exponerat (standard). **Max rows** minst 1000 (standard) – appen hämtar listor i sidor om 1000 rader.

### 1.1 Nycklar
*Project Settings → API Keys*:
- **Publishable key** (`sb_publishable_…`) → `SUPABASE_PUBLISHABLE_KEY` i Vercel. Testmiljöns publika nyckel står i `docs/MILJOER.md`.
- **Secret key** (`sb_secret_…`) → `SUPABASE_SECRET_KEY` i Vercel. Hemlig – bara i Vercel, aldrig i repot, chatten eller med prefixet `NEXT_PUBLIC_`.

### 1.2 Bakgrundsjobb
Schemaläggningen av `/api/jobs/run` (pg_cron + pg_net i Supabase, varje minut) beskrivs i `docs/UTSKICK.md`. Nyckeln `MM_JOBS_SECRET` (minst 16 tecken) läggs både i Vercel och i Supabase Vault.
Samma körning tar röstinspelningens jobb (transkribering, översättning, månadens AI-utkast) och lägger själv gallringen av ljud och råtranskript en gång i timmen (`docs/AI.md`).

### 1.3 Ljudfilerna (Storage)
Migration 0015 skapar bucketen **`ljud`**: privat, högst 25 MB per fil, bara ljud. Kontrollera under *Storage* att den finns och **inte** är publik. Inga policyer på `storage.objects` – bara servern (service role) läser och raderar, och webbläsaren laddar upp med en signerad adress som gäller en gång. Ljudet raderas direkt efter transkriberingen, senast efter 24 timmar.

### 1.4 Bilagor, självregistrering och kommunens roller (migration 0023–0026, beslut 2026-10-07)
- **Driftordning:** 0023–0026 appliceras **tillsammans och i nummerordning** efter att båda omgångarna (A: kommunens portal, B: fakturering) är sammanfogade – 0023 (fakturan per avtal och månad) byggs sist men har lägst nummer. Driftsätt koden i samma veva: koden läser de nya kolumnerna i `cases_public` (0025) och tabellen `case_attachments` (0024), och 0026 gör kommunens chefer till handläggare. Kontroll efteråt: `select role, count(*) from memberships group by role;` (ingen `kommun_chef`), `select count(*) from case_attachments;` fungerar, och `select order_period_months, prior_assessment from cases_public limit 1;` fungerar som inloggad.
- **Bucketen `bilagor`** (0024): privat, högst 10 MB per fil, bara PDF, Word och bild. Kontrollera under *Storage* att den finns och **inte** är publik. Inga policyer på `storage.objects` – bara servern läser, kontrollerar och raderar; webbläsaren laddar upp med en signerad adress. Sökvägen är `<avtal>/<id>.<ändelse>` – aldrig filnamnet. Samma bucket har filerna på deltagarkortet (0037, Karims beslut 2026-10-29). "Läs in testdata på nytt" tömmer bucketen i testmiljön och lägger sedan en liten påhittad PDF för var och en av testdatats deltagarfiler, så att de går att hämta (`src/server/staging/placeholders.ts`).
- **Jobben** `attachments_retention` och `auth_cleanup` läggs själv en gång i timmen av `/api/jobs/run` (samma cron som övriga jobb, avsnitt 1.2): städningen av bilagor (uppladdningar som aldrig kopplades efter 24 timmar, uppladdningar i ett ärende som aldrig blev klara efter 24 timmar (0037), och filer i bucketen utan levande bilaga, eftersom en signerad uppladdningsadress gäller i två timmar och kan användas igen efter "Ta bort"; bilagor och deltagarfiler i ett ärende gallras aldrig automatiskt – Miljonbemanning tar bort bilagorna för hand tidigast när ärendet är avslutat, beslut 5 2026-10-08, och deltagarfilerna när som helst, Karims beslut 2026-10-29) och borttagning av Auth-användare som skapades för en ny adress men där koden aldrig prövades (efter 24 timmar). Kontroll: `select kind, status, last_error from jobs where kind in ('attachments_retention','auth_cleanup') order by created_at desc limit 5;`.
- **Fakturan per avtal och månad** (0023, omgång B): migrationen gör om de gamla fakturorna per ärende till fakturor per avtal och månad som den gamla modellen räknade: varje ärende med debiterbara veckor fick sin egen fakturas status, annars körningens standardstatus, annars underlag. Varje skapad status i månaden blir en faktura (`inv-<avtal>-<månad>-avtal` för körningens standardstatus eller den högsta statusen, sedan `-avtal-tillagg-2` …) med en rad per ärende (utan veckor – täcker ärendets alla veckor i månaden). De gamla Fortnox- och fakturanumren sparas i radens anmärkning (`invoice_lines.note`). Ofakturerade ärenden får ingen rad och räknas som ofakturerade (varningen för preskription finns kvar). Krediteringarna kopplas till fakturan som har ärendets rad, och de gamla fakturorna tas bort. I testmiljön: **läs in testdatat på nytt** efter migrationen (seed.sql har fakturorna i den nya formen, med decembers tilläggsfaktura). Kontroll efteråt: `select month, grouping_key, status, buyer_reference from invoice_drafts order by month;` (en rad per månad och grupp) och `select count(*) from invoice_lines;`. Botkyrka ska godkänna samlingsfakturan skriftligt innan den används skarpt (SPEC §13 fråga 5) – annars ställs avtalet om till `invoicePer: "case_and_month"` i konfigurationen.
- **Självregistrering:** inställningen i Supabase Auth ("Allow new users to sign up") ska **fortsatt vara av** – appen skapar Auth-användaren själv med service role för en adress på avtalets kommundomän (`contracts.config.selfRegistration`, bara när synligheten är "own", inga plusadresser). Taket räknas på unika adresser i `login_attempts` (kind `self_registration`, hashat): högst 20 nya adresser per timme i hela appen och högst 3 per IP. I testmiljön gäller `MM_EMAIL_ALLOWLIST` som förut: en ny adress utanför listan får ingen kod och inget konto.

---

## 2. Supabase – inloggning (Authentication)

Redan inställt i testmiljön 2026-09-30. Tabellen är facit – kontrollera den, och gör likadant i produktion.

### 2.1 Inställningar

**Appen skickar inloggningskoden själv (beslut 2026-10-02).** Servern ber Supabase Auth ta fram koden med
`auth.admin.generateLink({ type: "magiclink", email })` (service role). Då skickar Supabase **inget** mejl – svaret innehåller
den sexsiffriga koden (`properties.email_otp`), som appen skickar direkt via Resend (`RESEND_API_KEY`, avsändare
`MM_EMAIL_FROM`) i MB:s profil, utan länk. Koden prövas som tidigare med `verifyOtp({ email, token, type: "email" })`.
Länken i svaret (`action_link`) används aldrig. Koden sparas aldrig i appens databas, jobbkö, loggar eller revisionslogg – utskicksloggen
(`outbound_messages`) får en rad med mallen `inloggningskod` och texten "Inloggningskod skickad (••••••)" (`docs/UTSKICK.md`). Koden
finns bara i mottagarens brevlåda och i Resends sändlogg (avsnitt 4.1). Därför behövs **inga e-postmallar i Supabase**,
och mejlet kan inte längre komma med Supabases engelska standardmall eller en länk som e-postskydd förbrukar.

| Var | Inställning | Värde |
|---|---|---|
| *Sign In / Providers → User Signups* | Allow new users to sign up | **Av** (ingen självregistrering – servern skapar konton för inbjudna profiler) |
| *Sign In / Providers → Email* | Enable Email provider | På |
| | Confirm email | På (kontona skapas redan bekräftade) |
| | Email OTP Length | **6** (appen tar bara emot sex siffror – med en annan längd skickas ingen kod, och utskicksloggen visar orsaken) |
| | Email OTP Expiration | **600** sekunder (10 minuter – samma som `CODE_VALID_MINUTES` i `src/server/auth/email.ts`, som texterna läser) |
| *Emails → Templates* | Magic link, Confirm signup | **Behövs inte längre** – Supabase skickar inga mejl. Reserv om någon återgår till Supabases utskick: hela filen `supabase/templates/otp.html` (genererad från appens kodmejl, ser likadan ut) i både *Magic link* och *Confirm signup*, ämne `Din inloggningskod till Miljonmatch` |
| *Emails → SMTP Settings* | Enable custom SMTP | Får ligga kvar **som reserv** (`smtp.resend.com` / `465`, användare `resend`, avsändare `notis@miljonmatch.se` / `Miljonmatch`). Används inte av appen |
| *Rate Limits* | Rate limit for sending emails | Påverkar inte inloggningen längre: Supabase skickar inga mejl, och `generateLink` har ingen egen spärr (Supabase begränsar bara prövningen av koden). **Appens spärrar är de enda för kodmejlen:** 5 koder per adress och 20 per IP på 15 minuter (`LIMITS`) och ett tak för hela appen på 30 kodmejl per timme (`CODE_MAILS_PER_HOUR` i `src/server/auth/rate-limit.ts` – samma som Supabase-standarden förut). Över taket skickas ingen kod, och utskicksloggen får en rad `suppressed` |

Supabase Auths egna gränser för sessioner behövs inte – appen loggar ut efter 60 minuters inaktivitet och 12 timmar (`src/proxy.ts`).

Med Supabase CLI (lokalt) kan reservmallen läggas in i `supabase/config.toml`:
```toml
[auth.email.template.magic_link]
subject = "Din inloggningskod till Miljonmatch"
content_path = "./supabase/templates/otp.html"
```

### 2.2 URL:er (*Authentication → URL Configuration*)

| Inställning | Testmiljön | Produktion (senare) |
|---|---|---|
| Site URL | `https://www.miljonmatch.se` – den adress som **inte** skickas vidare (just nu skickas `miljonmatch.se` till `www`). Samma som `MM_APP_URL` | Produktionens adress som inte skickas vidare (SPEC §11: `miljonmatch.se` när produktionen startar) |
| Redirect URLs | `https://www.miljonmatch.se/**`, `https://miljonmatch.se/**`, förhandsadresserna `https://*-ai-projekts-projects.vercel.app/**`, `http://localhost:3000/**` | Produktionens båda adresser (med och utan `www`) med `/**` – inga förhandsadresser |

Inloggningen använder kod, inte länk, och appen skickar koden själv – så URL:erna används bara av Supabase för säkerhetskontroller (och i länken som `generateLink` också skapar men som appen aldrig använder). De ska ändå stämma.

---

## 3. Vercel (appen)

### 3.1 Projektet
1. Bolagets team i Vercel. **Vercels gratisnivå (Hobby) får inte användas kommersiellt** – bolaget behöver **Pro**. Koden fungerar ändå på båda nivåerna: alla rutter har `maxDuration` högst 60 sekunder (en högre gräns stoppar hela driftsättningen på Hobby). Långa inspelningar (över cirka 10 minuter) kan behöva Pro med `maxDuration` 300 för `/api/rpc` och `/api/jobs/run` – se avsnitt 10, "Tidsgränser".
2. *Add New → Project → Import* GitHub-repot `miljonmatch`. Ramverket känns igen som Next.js; bygg- och startkommandon ändras inte. Bygget kräver inga hemligheter.
3. Region: `vercel.json` innehåller `"regions": ["arn1"]`. Grenar som börjar med `claude/` eller `worktree-` byggs inte som förhandsversioner (`git.deploymentEnabled`, 2026-12-02): de räknades mot Vercels gräns för driftsättningar per dygn och stoppade produktionens driftsättning. Grenarna prövas med `npm run check`, demo:build och E2E före sammanslagning; main driftsätts som vanligt. Kontrollera efter första driftsättningen under *Settings → Functions* att regionen är **Stockholm (arn1)** – aldrig iad1 (USA).
4. Slå **inte** på Vercel Analytics eller Speed Insights (inga analysverktyg med personuppgifter, CLAUDE.md).

### 3.2 Miljövariabler
*Settings → Environment Variables*. Så länge det bara finns en testmiljö: sätt dem för *Production* och *Preview*. Hela listan med exempel och var värdena finns står i **avsnitt 5**. Efter ändrade variabler: *Deployments → … → Redeploy*.

### 3.3 Första testet
1. Öppna `https://<adressen>/logga-in`. Överst står "Testmiljö – påhittade testdata · testdatum måndag 1 februari 2027".
2. Logga in med `karim.khalil@miljonbemanning.se` och koden från mejlet.
3. Läs in testdatat (`/admin/integrationer` → **Läs in testdata på nytt**), om det inte redan är gjort.
4. Välj testperson i "Agera som" (t.ex. Sara Lindqvist – samordnare, Maria Ekdahl – kommunens handläggare). Sidan laddas om som den personen.
5. Kommunens portal: `/portal/logga-in`. I testmiljön loggar testarna in som sig själva och väljer en kommunperson i "Agera som".

### 3.4 Domänen: `miljonmatch.se` (beslut 2026-10-01, SPEC §11)
DNS för **miljonmatch.se** ligger hos **one.com** (A-post och `www`-CNAME mot Vercel). Den gamla webbsidan ersätts av appen. Rör inte domänens namnservrar.
1. Vercel: *Settings → Domains*: `miljonmatch.se` och `www.miljonmatch.se`. Just nu skickas `miljonmatch.se` vidare till **`www.miljonmatch.se`** – det är appens adress.
2. Vänta tills Vercel visar *Valid Configuration* för båda (certifikaten skapas automatiskt).
3. `MM_APP_URL` i Vercel = `https://www.miljonmatch.se` och *Site URL* i Supabase Auth = samma adress – alltid den adress som **inte** skickas vidare. Båda adresserna och förhandsadresserna (`https://*-ai-projekts-projects.vercel.app/**`) finns bland *Redirect URLs* (avsnitt 2.2). Driftsätt igen efter ändrade variabler.
4. Kontroll: länken i ett testmejl (t.ex. "Logga in i portalen") ska gå till `https://www.miljonmatch.se/portal`, och deltagarens inspelningslänk till `https://www.miljonmatch.se/rost/…`.

När produktionen startar tar den över `miljonmatch.se` i sitt eget Vercel-projekt, och testmiljön flyttar till `test.miljonmatch.se` (CNAME `test` hos one.com) – då ändras `MM_APP_URL` och *Site URL* i båda miljöerna.

---

## 4. Resend (e-post)

### 4.1 Konto
Bolagets funktionsadress, MFA och en andra administratör (*Settings → Team*). **Teckna Resends personuppgiftsbiträdesavtal (DPA) före produktion** – Resend hanterar mottagarnas e-postadresser.

**Bara administratörer i Resend.** Resend sparar varje skickat mejl (HTML och ren text) och visar det under *Emails* – även inloggningskoderna, i klartext, så länge Resend sparar mejlen. Den som kan öppna Resends instrumentpanel kan alltså se en giltig kod (den gäller 10 minuter) till någon annans konto. Ge därför bara administratörer åtkomst till Resend-kontot (*Settings → Team*), med MFA, och öppna inte de senaste kodmejlen i onödan vid felsökning – utskicksloggen i appen (avsnitt 9) räcker oftast.

### 4.2 Domän och DNS (beslut 2026-10-01)
- Domänen i Resend är **`miljonmatch.se`**. Avsändaren är **`notis@miljonmatch.se`** med visningsnamnet **Miljonmatch** (`MM_EMAIL_FROM=Miljonmatch <notis@miljonmatch.se>`).
- **Regionen är EU: Irland (`eu-west-1`)** – uppgiften i Karims beslut 2026-10-02 om underbiträdeslistan (SPEC §3.1 och §11). Regionen syns inte i DNS-posterna utan i Resend under *Domains → miljonmatch.se*, och den går inte att ändra i efterhand. Obs: SPF-posten som CNAME:n pekar på godkände 2026-10-01 också sändservrarna `mta1.forge.rmta.net` och `mta2.forge.rmta.net`, som ligger i AWS-regionen us-east-1 (USA). SPF-posten säger bara vilka servrar som får skicka i domänens namn. Visar Resend en annan region än `eu-west-1`, eller visar det sig att utskicken går via USA: säg till innan fler utskick görs.
- DNS för miljonmatch.se ligger hos **one.com** (samma ställe som posterna för Vercel). Resends poster, så som de ser ut i DNS (kontrollerat 2026-10-01):
  - **CNAME `send` → `send.forge.rmta.net`**. SPF (`v=spf1 … ~all`) och MX för studsar (`feedback.forge.rmta.net`) följer med CNAME:n – de ligger hos Resend och uppdateras där.
  - **TXT `resend._domainkey`** – DKIM-nyckeln (`p=MIGf…`).
  - Null-MX på huvuddomänen (`MX 0 .`) – miljonmatch.se tar inte emot e-post.
  - **Lägg aldrig till MX- eller TXT-poster på `send`.** Ett namn med en CNAME får inte ha andra poster: one.com avvisar ändringen, eller så ersätts CNAME:n – då slutar domänen vara verifierad i Resend och inga inloggningskoder kommer fram.
  - Ändra inte domänens övriga poster (A och `www` mot Vercel).
- Varför miljonmatch.se: DNS för miljonbemanning.se styrs av Terraform (Google Cloud DNS), och Resends poster där skulle försvinna vid nästa `terraform apply` om de inte fanns i Terraform-koden. Med miljonmatch.se finns den risken inte. Resends poster i miljonbemanning.se-zonen behövs inte längre av appen (de kan tas bort, eller läggas in i Terraform om domänen ska användas för annat).
- *Domains → miljonmatch.se → Configuration*: stäng av **Click tracking** och **Open tracking** (spårning skriver om länkar och lägger in en pixel – ett analysverktyg, CLAUDE.md).
- **Nästa steg – DMARC** (saknas 2026-10-01): lägg in en DMARC-post hos one.com, `_dmarc.miljonmatch.se` TXT `v=DMARC1; p=none; rua=mailto:<adress som du väljer>` (t.ex. en funktionsadress på Miljonbemanning). Börja med `p=none` (bara rapporter) och skärp till `quarantine` när rapporterna visar att bara Resend skickar i domänens namn.
- miljonmatch.se tar inte emot e-post (null-MX på huvuddomänen). Svar till `notis@miljonmatch.se` kommer alltså inte fram – därför sätts `MM_EMAIL_REPLY_TO=avrop@miljonbemanning.se` i produktion. I testmiljön kan den också sättas till en testares adress om ni vill se svar.

### 4.3 API-nycklar
*API Keys → Create API key*, två nycklar med **Sending access** och bara domänen **`miljonmatch.se`**:
1. `miljonmatch-app` → `RESEND_API_KEY` i Vercel. **Både appens notiser och inloggningskoderna skickas med den** (beslut 2026-10-02) – saknas den, eller saknar den sändrätt för miljonmatch.se, kommer inga koder fram och ingen kan logga in.
2. `supabase-smtp` → lösenordet under *SMTP Settings* i Supabase (avsnitt 2.1). Behövs bara som reserv om någon återgår till att låta Supabase Auth skicka koden – den används inte av appen.

Har ni nycklar som bara har sändrätt för miljonbemanning.se: skapa nya för miljonmatch.se, byt dem i Supabase och Vercel och ta sedan bort de gamla.

Avsändaren `notis@miljonmatch.se` behöver ingen brevlåda för att skicka. Svar går till `MM_EMAIL_REPLY_TO` – i produktion `avrop@miljonbemanning.se`, så att svar på ordererkännandet hamnar i avropsflödet.

---

## 5. Alla miljövariabler (Vercel)

Inga hemligheter i tabellen – exempelvärdena är påhittade eller publika. **Hemliga** värden sätts bara i Vercel (aldrig med prefixet `NEXT_PUBLIC_`, aldrig i repot eller chatten). Samma lista med förklaringar finns i `.env.example`.

| Namn | Hemlig | Förklaring | Exempel (testmiljön) | Var värdet finns |
|---|---|---|---|---|
| `MM_BACKEND` | | Körläge: `memory` (påhittade testdata i minnet – lokalt och e2e) eller `supabase` (testmiljön och produktion) | `supabase` | Fast värde |
| `MM_CLOCK` | | Tomt = testtid när `app_settings` har testklockans epoker. `real` = riktig tid | produktion `real` · testmiljön *(tomt)* | Fast värde |
| `MM_APP_URL` | | Appens adress utan `/` på slutet – den som **inte** skickas vidare. Länkarna i mejlen och deltagarens inspelningslänk (`/rost/…`) | `https://www.miljonmatch.se` | Vercel → *Domains* |
| `SUPABASE_URL` | | Supabase-projektets adress (`NEXT_PUBLIC_SUPABASE_URL` från Vercels Supabase-integration fungerar också) | `https://blxupsebzzhmjitaywev.supabase.co` | Supabase → *Project Settings → API* · `docs/MILJOER.md` |
| `SUPABASE_PUBLISHABLE_KEY` | | Publik nyckel, används bara på servern (`SUPABASE_ANON_KEY` fungerar också) | `sb_publishable_…` | Supabase → *Project Settings → API Keys* · `docs/MILJOER.md` |
| `SUPABASE_SECRET_KEY` | **ja** | Service role – bara systemsteg på servern: revisionslogg, inloggningens uppslag, utskick, bakgrundsjobb, inläsning av testdata (`SUPABASE_SERVICE_ROLE_KEY` fungerar också) | `sb_secret_…` | Supabase → *Project Settings → API Keys* |
| `MM_LOGIN_HASH_SECRET` | **ja** | Nyckel för att hasha e-post och IP i `login_attempts` | *(32 slumpbyte)* | Skapa: `openssl rand -base64 32` |
| `MM_SESSION_SECRET` | **ja** | Valfri. Nyckel för att signera sessionskakan `mm_last_seen` (60 minuters inaktivitet). Tom = samma nyckel som `MM_LOGIN_HASH_SECRET`. Byts nyckeln loggas alla ut en gång | *(32 slumpbyte)* | Skapa: `openssl rand -base64 32` |
| `MM_PNR_KEY` | **ja** | Kryptering av personnummer, AES-256-GCM: exakt 32 byte som base64 | *(32 slumpbyte)* | Skapa: `openssl rand -base64 32` |
| `MM_PNR_HMAC_KEY` | **ja** | Sökhash för personnummer (dubblettkontrollen), HMAC-SHA256: minst 32 byte som base64, **en annan nyckel** än `MM_PNR_KEY` | *(32 slumpbyte)* | Skapa: `openssl rand -base64 32` |
| `MM_STAFF_EMAIL_DOMAINS` | | Tillåtna domäner för Miljonbemannings personal – vid inloggning och i "Lägg till kollega" (kommunernas domäner står i databasen) | `miljonbemanning.se` (standard) | Fast värde |
| `MM_EMAIL_ALLOWLIST` | | Adresser eller `@domäner` som får mejl och inloggningskoder, kommatecken emellan. **Produktion:** `@miljonbemanning.se` tills Botkyrka släpps in, sedan `@miljonbemanning.se,@botkyrka.se` eller tom (alla). **Testmiljön:** hela adresser, aldrig `@miljonbemanning.se` – testdatat har påhittade adresser på den domänen; tom = ingen får mejl | `karim.khalil@miljonbemanning.se,ali.khalil@miljonbemanning.se,sara.salah@miljonbemanning.se,adam.abdalla@miljonbemanning.se,shafik.muwanga@miljonbemanning.se,moda.habib@miljonbemanning.se,yacine.laghmari@miljonbemanning.se` | Testarnas adresser (avsnitt 11) |
| `MM_EMAIL_REDIRECT_TO` | | **Bara testmiljön:** testarens adress som får mejlen till testpersoner, med raden "Testmiljö – det här mejlet skulle ha gått till …" (roll och organisation). Måste finnas i `MM_EMAIL_ALLOWLIST`. Gäller aldrig inloggningskoder – koden går bara till den som loggar in. Ignoreras i produktion – lämna tom där | `karim.khalil@miljonbemanning.se` | En testares adress |
| `RESEND_API_KEY` | **ja** | Resends API-nyckel (bara sändrätt) för appens mejl **och inloggningskoderna** (appen skickar koden själv, avsnitt 2.1). Saknas den kan ingen logga in | `re_…` | Resend → *API Keys* (`miljonmatch-app`) |
| `MM_EMAIL_FROM` | | Avsändare för notiserna och inloggningskoderna. Domänen måste vara verifierad i Resend | `Miljonmatch <notis@miljonmatch.se>` | Fast värde (beslut 2026-10-01) |
| `MM_EMAIL_PARTICIPANT_REPLY_TO` | | Valfri. Svarsadress för mejl till deltagare (Puls & kvalitetsmätningen, kallelsen). Tom = ingen svarsadress – deltagarens mejl får aldrig `avrop@` (Karims beslut 2026-11-25) | *(tom)* | – |
| `MM_EMAIL_REPLY_TO` | | Svarsadress för notiserna – foten säger då vart svar går. Produktion: `avrop@miljonbemanning.se` (svar på ordererkännandet hamnar i avropsflödet). Tom i testmiljön. Kodmejlet har aldrig någon svarsadress | *(tomt)* · produktion `avrop@miljonbemanning.se` | Fast värde |
| `MM_JOBS_SECRET` | **ja** | Nyckel för `/api/jobs/run` (`Authorization: Bearer …`), **minst 16 tecken**. Samma värde i Supabase Vault (`docs/UTSKICK.md`) | *(32 slumpbyte)* | Skapa: `openssl rand -base64 32` |
| `MM_AI_PROVIDER` | | AI-stödet (avsnitt 10): `vertex` (Gemini via Vertex AI, EU), `simulated` (påhittade svar – bara testmiljön) eller `off`. Tomt = `simulated` i testmiljön och `off` i produktion. Produktion kör aldrig `simulated` | *(tomt)* · när kontot finns `vertex` | Fast värde |
| `MM_AI_MODEL` | | Gemini-modellen i Vertex AI (en Flash-modell). Kontrolleras inte mot nätet – stavas exakt som i Vertex AI | *(modellens id)* | Google Cloud → *Vertex AI → Model Garden* |
| `GOOGLE_VERTEX_PROJECT` | | Google Cloud-projektets id (annars `project_id` ur nyckeln) | `miljonmatch-ai-test` | Google Cloud → projektväljaren |
| `GOOGLE_VERTEX_LOCATION` | | Valfri. Får bara vara `eu` (EU multi-region). Allt annat stoppas | `eu` | Fast värde |
| `GOOGLE_SERVICE_ACCOUNT_KEY` | **ja** | Tjänstekontots JSON-nyckel som base64 (rollen *Vertex AI User*) | *(base64)* | Avsnitt 10, steg 4 |
| `MM_AI_PRICES` | | Prislista för kostnaden i `ai_runs`, i öre per miljon token: `{"audioIn":…,"textIn":…,"output":…}`. Tom = kostnad 0 | *(från Googles prislista)* | Avsnitt 10, steg 6 |
| `MM_AI_THINKING` | | Valfri resonemangsnivå: `minimal`, `low`, `medium`, `high`. Tom = lägsta rimliga (`docs/AI.md`) | *(tomt)* | Fast värde |
| `MS_GRAPH_TENANT_ID` | | Mejlinläsningen från avrop@ (avsnitt 12): katalog-id (tenant) i Microsoft Entra | *(GUID)* | Entra → *Appregistreringar → appen → Översikt* |
| `MS_GRAPH_CLIENT_ID` | | Appregistreringens klient-id (applikations-id) | *(GUID)* | Samma sida |
| `MS_GRAPH_CLIENT_SECRET` | **ja** | Klienthemligheten. Byt den innan den går ut | *(hemlighet)* | Entra → *Certifikat och hemligheter* |
| `MM_INBOX_MAILBOX` | | Brevlådan som läses. Appen får bara nå den (ApplicationAccessPolicy) | `avrop@miljonbemanning.se` | Fast värde |
| `MM_INBOX_DONE_FOLDER` | | Mappen dit inlästa mejl flyttas (skapas om den saknas). Tom = `Inläst` | `Inläst` | Fast värde |
| `MM_SMS_PROVIDER` | | SMS till deltagare (avsnitt 13): `46elks`. Tom = inga SMS (stoppas med orsaken "SMS-leverantör inte vald") | *(tomt)* · när avtalet finns `46elks` | Fast värde |
| `ELKS_API_USERNAME` | | 46elks API-användarnamn (börjar med `u`) – för SMS och utringning | `u…` | 46elks → *Dashboard → Account* |
| `ELKS_API_PASSWORD` | **ja** | 46elks API-lösenord | *(hemligt)* | 46elks → *Dashboard → Account* |
| `MM_SMS_FROM` | | Avsändarnamnet i SMS:et: 3–11 bokstäver eller siffror, börjar med en bokstav. Tom = `Miljonbem` | `Miljonbem` | Fast värde |
| `MM_CALL_FROM` | | Numret som ringer vid utringning – ett nummer med röst hos 46elks | `+46766…` | 46elks → *Numbers* |
| `MM_CALL_AUDIO_URL` | | Inspelningen som spelas upp (https, nås utan inloggning) – `public/ljud/README.md` | `https://www.miljonmatch.se/ljud/kallelse.mp3` | Appens adress + `/ljud/kallelse.mp3` |
| `MM_SMS_ALLOWLIST` | | Telefonnummer som får SMS och samtal, kommatecken emellan (`070-…` eller `+46…`). Tom i produktion = alla. Testmiljön: testarnas nummer; tom = inga. I produktion kan listan användas för ett första prov med eget nummer | *(tomt)* | Testarnas nummer |
| `MM_SMS_REDIRECT_TO` | | **Bara testmiljön:** testarens nummer som får SMS och samtal till testpersoner (måste stå i `MM_SMS_ALLOWLIST`). Ignoreras i produktion | *(tomt)* | En testares nummer |

Saknas någon av de fyra första Graph-variablerna gör jobbet ingenting, och `/admin/integrationer` visar "Inte kopplad – så här kopplar du". SMS och utringning (46elks) kopplas enligt avsnitt 13 – utan variablerna stoppas SMS och samtal med orsak och kallelsen går med e-post (eller blir en uppgift till samordnaren). Kommer senare: Microsoft Entra-inloggning och Fortnox (tills dess saknas `ctx.fortnox` i supabase-läget: ekonomen ser "Fortnox är inte kopplat ännu" i fakturakörningen och på kortet Fortnox-synk, knapparna "Skapa i Fortnox" och "Hämta status" finns inte, och fakturan skapas i Fortnox för hand och markeras som manuellt fakturerad – den simulerade porten finns bara i minnesläget). AI-leverantören (Vertex AI) kopplas in enligt avsnitt 10 när kontot i Google Cloud finns – tills dess kör testmiljön den simulerade.

### 5.1 Nycklarna för personnummer (`MM_PNR_KEY`, `MM_PNR_HMAC_KEY`)
- Personnummer krypteras i appen (AES-256-GCM) innan de sparas och söks via en HMAC-hash av de tio sista siffrorna (CLAUDE.md punkt 2). Nycklarna finns bara på servern (`src/server/crypto.ts`, `import "server-only"`) och når aldrig webbläsaren.
- Skapa två **olika** nycklar: `openssl rand -base64 32` två gånger.
- Testmiljön och produktion har **egna** nycklar. Testdatat krypteras med testmiljöns nycklar när det läses in.
- **Nycklarna kan inte bytas utan omkryptering.** Med en ny `MM_PNR_KEY` går inga sparade personnummer att läsa, och med en ny `MM_PNR_HMAC_KEY` hittar dubblettkontrollen inga gamla personer. Byte kräver ett skript som dekrypterar med den gamla nyckeln, krypterar med den nya och räknar om alla hashar. I testmiljön räcker det att läsa in testdatat på nytt efter bytet.
- Saknas nycklarna fungerar appen, men allt som rör personnummer (beställning, "Visa", dubblettkontrollen) ger fel, och "Läs in testdata på nytt" stoppas innan något töms.
- **`MM_PNR_HMAC_KEY` ger också engångslänkarnas token** i Puls & kvalitetsmätningen (en egen undernyckel, `linkToken` i `src/server/crypto.ts`). Byts nyckeln slutar alla länkar som är ute att fungera.

---

## 6. Så fungerar det i koden

| Del | Fil |
|---|---|
| Körläge (minnet eller Supabase), Ctx, klocka | `src/server/runtime.ts`, `src/server/live.ts`, `src/server/ctx.ts`, `src/server/clock.ts` |
| Datalagret mot Postgres (RLS) | `src/data/supabase/repo.ts` – samma `Repo` som minnesläget; hanterarna ändras inte |
| Aktören (roll, avtal) | databasens `public.current_actor()` – samma funktioner som RLS använder |
| Personnummer (`ctx.crypto`) | `src/server/crypto.ts` (servern) · `src/data/seed/pnr.ts` (`TEST_PNR_CRYPTO`, minnesläget) |
| Inloggning med kod | `src/app/api/auth/{code,verify,logout}`, `src/server/auth/*` – kodmejlet: `src/server/auth/code-mail.ts` (generateLink + Resend), layouten `src/server/notify/render.ts` |
| Session, testarens val | `src/app/api/session`, `src/app/api/session/impersonate`, `src/app/_shell/client-root.tsx` |
| Kollegor, roller, spärr (beslut 2026-10-08) | `src/features/admin/handlers-users.ts` (`admin.inviteStaff`, `admin.setStaffRoles`, `admin.setStaffActive`), skärmen `src/features/admin/screens/anvandare.tsx`, domänerna `src/core/staff.ts` |
| Rollväxling (beslut 2026-10-08) | `supabase/migrations/0027_rollval.sql` (`role_choices`, `mm.current_role()`), `src/features/session/handlers.ts` (`session.vaxlaRoll`), `src/data/actors.ts` (`defaultRoleFor`), rollväljaren i `src/shell/layouts.tsx` |
| Tomt testdata och riktig tid lokalt | `MM_SEED=empty` – `src/data/seed/empty.ts`, `src/data/seed/colleagues.ts`, `realClock` i `src/data/memory-runtime.ts`; e2e-projektet `tom` |
| Läs in testdata på nytt | `src/app/api/staging/seed/route.ts`, `src/server/staging/load.ts`, `supabase/migrations/0010_testdata.sql` (och 0017, som behåller synpunkterna), knappen `src/features/session/screens/test-data-reset.tsx` |
| Synpunkter (bara testmiljön) | `src/features/synpunkter/*` (kommandona `feedback.*`, knapparna i `panel.tsx`), `supabase/migrations/0017_synpunkter.sql` |
| Utskick och jobb | `src/server/notify/*`, `src/server/jobs/*`, `docs/UTSKICK.md` |
| Meddelanden till deltagare, SMS och utringning (beslut 2026-10-09) | `src/features/_shared/participant-notify.ts` (`notifyParticipant`: kanalvalet och uppgiften till samordnaren), `src/features/_shared/messaging-port.ts` (`ctx.messaging`), `src/server/notify/elks.ts` (46elks), `src/server/notify/config.ts` (`phoneEnv`), `src/core/phone.ts` (E.164) – avsnitt 13 |
| AI och röstinspelning | `src/server/ai/*` (Vertex AI EU eller simulerad), `src/server/audio/*` (bucketen `ljud`), `src/features/_shared/voice-upload.ts` och `voice-jobs.ts`, `POST /api/audio/upload-url` – `docs/AI.md` |
| Bilagor och självregistrering | `src/server/attachments/*` (bucketen `bilagor`), `src/features/_shared/attachment-port.ts`, `src/server/jobs/attachments.ts`, `src/server/auth/service.ts` (självregistreringen), `src/core/self-registration.ts` |
| Inaktivitet och maxtid, förnyelse av sessionen | `src/proxy.ts` (kakorna `mm_last_seen`, `mm_login_at`) |
| E2E i minnesläget | `POST /api/dev-session/reset` (bara minnesläget) nollställer testdatat före varje test |

- Svaret på "Skicka kod" är alltid detsamma, så att ingen kan pröva fram vilka adresser som finns. Koden skickas bara till en aktiv profil med roll och tillåten domän (kommunens domäner i `organizations.email_domains`, personalens i `MM_STAFF_EMAIL_DOMAINS`) – och i testmiljön bara till `MM_EMAIL_ALLOWLIST`.
- Hastighetsbegränsning per adress och IP i `login_attempts`, med hashade värden. Adresser, koder och IP-nummer loggas aldrig.
- Supabase-sessionen ligger i httpOnly-kakor. Inloggning, utloggning, byte av testperson och inläsning av testdata laddar om sidan, så att inga gamla data ligger kvar.
- Lokalt och i e2e körs appen i minnesläget (`MM_BACKEND=memory`, välj testperson i verktygsfältet).

---

## 7. Produktion (planen från 2026-10-02 – genomförd 2026-10-08 i samma projekt, se "Skarp drift" överst)

*Historik: planen var ett eget projekt. Beslutet 2026-10-08 blev att samma projekt blir produktion; det som står här gäller i stället för den nya testmiljön som sätts upp senare (eget projekt, egna nycklar, `environment = staging`).*

- Nytt Supabase-projekt i **eu-north-1** och ett **eget Vercel-projekt**, så att förhandsversioner (Preview) aldrig kan peka mot produktionsdatabasen.
- Samma migrationer (0001–0017, i nummerordning), **ingen seed och inget startdata**. Kör dem precis före den första driftsättningen – 0013 och koden hör ihop (steg 1 i "exakt ordning"). `app_settings` får `environment = production` och inga klockrader (`supabase/README.md`). Då gör `mm.reset_test_data()` ingenting, testarfunktionen är avstängd och knapparna för testdata och synpunkter syns inte (tabellerna för synpunkter finns men ingen kan läsa eller skriva i dem).
- `MM_CLOCK=real`, `MM_EMAIL_ALLOWLIST` tom, `MM_EMAIL_REDIRECT_TO` tom, `MM_EMAIL_REPLY_TO=avrop@miljonbemanning.se`, egna nycklar för personnummer, jobb och inloggning.
- Domän `miljonmatch.se` (SPEC §11 – testmiljön flyttar då till `test.miljonmatch.se`). *Site URL* och `MM_APP_URL` = den adress som inte skickas vidare; båda adresserna bland *Redirect URLs*, inga förhandsadresser.
- DPA med Resend (och övriga underbiträden) innan riktiga personuppgifter. Bara administratörer i Resend-kontot (kodmejlen syns där, avsnitt 4.1).
- Taket för kodmejl är 100 per timme för hela appen (höjt från 30 den 2026-10-12) (`CODE_MAILS_PER_HOUR`, avsnitt 2.1). Räcker det inte när fler användare loggar in samtidigt (t.ex. på måndagsmorgonen): höj värdet i koden och driftsätt igen.
- AI: ett **eget Google Cloud-projekt** för produktion med eget tjänstekonto och egen nyckel (avsnitt 10). `MM_AI_PROVIDER=vertex` – utan den är AI avstängd i produktion (den simulerade körs aldrig där).

## 8. Säkerhetskontroll

- [ ] Hemliga nycklar finns bara i Vercel (och SMTP-lösenordet i Supabase, jobbnyckeln i Supabase Vault) – aldrig i repot, chatten eller loggar.
- [ ] Inga variabler med hemligheter har prefixet `NEXT_PUBLIC_`.
- [ ] Funktionerna körs i arn1 (Stockholm), databasen i eu-north-1.
- [ ] Vercel Pro (inte Hobby) – kommersiell användning kräver Pro. `maxDuration` högst 60 sekunder tills ni bestämt annat (avsnitt 10, "Tidsgränser").
- [ ] Självregistrering är avstängd i Supabase Auth. Kodmejlet kommer från appen (`notis@miljonmatch.se`, svensk text i MB:s profil) och visar bara koden – ingen länk.
- [ ] Testmiljön har bara påhittade testdata och `MM_EMAIL_ALLOWLIST` är satt.
- [ ] Click och open tracking är avstängda i Resend.
- [ ] Bara administratörer (med MFA) har åtkomst till Resend-kontot – kodmejlen syns i klartext under *Emails* (avsnitt 4.1).
- [ ] Resends DNS-poster för miljonmatch.se finns hos one.com, nycklarna har bara sändrätt för miljonmatch.se och DMARC-posten är inlagd (avsnitt 4.2).
- [ ] MFA och minst två administratörer i Vercel, Supabase och Resend.
- [ ] AI: bara `MM_AI_PROVIDER=vertex` med `aiplatform.eu.rep.googleapis.com` (location `eu`) – ingen Gemini API-nyckel (AI Studio) någonstans. Tjänstekontot har bara rollen *Vertex AI User*. Googles personuppgiftsbiträdesvillkor (CDPA) är godkända och Vertex AI:s cachning av indata avstängd (avsnitt 10).
- [ ] Bucketen `ljud` är privat.

## 9. Felsökning

| Problem | Kontrollera |
|---|---|
| "Inloggningen kunde inte hämtas" | Miljövariablerna i Vercel, att migrationerna är körda (`select public.current_actor();`) och Vercels loggar (bara felkoder, inga personuppgifter) |
| Ingen kod kommer | Att adressen finns i `MM_EMAIL_ALLOWLIST` (testmiljön) och som aktiv profil med roll (`bootstrap-staging.sql` körd? avsnitt 11). Utskicksloggen: `select created_at, status, status_reason from outbound_messages where template = 'inloggningskod' order by created_at desc limit 5;` – `failed` visar orsaken (t.ex. "E-post är inte konfigurerad", "Resend svarade 403 (validation_error)", "Supabase Auth gav ingen kod (…)"), `suppressed` att taket för hela appen var nått (30 kodmejl per timme, avsnitt 2.1), `queued` att utskicket avbröts innan det var klart. **Ingen rad** betyder något av detta: spärren stoppade adressen (inte i `MM_EMAIL_ALLOWLIST`, ingen aktiv profil med roll, fel domän), kontot i Supabase Auth kunde inte skapas, utskicksloggen gick inte att skriva, något annat fel före utskicket – eller hastighetsspärren ("Du har försökt för många gånger" på inloggningssidan, raden nedan), som inte heller ger någon rad. Vercels logg (bara steg och felkod): `inloggning skapa-konto …` (kontot kunde inte skapas), `inloggning utskickslogg …`, `inloggning skicka-kod …` (`tak` = taket, `resend` = Resend avvisade, `resend-saknas`), `inloggning skapa-kod …` (Supabase Auth gav ingen kod). `RESEND_API_KEY` och `MM_EMAIL_FROM` i Vercel; *Emails* i Resend (bara administratörer – mejlen där visar koden, avsnitt 4.1); skräpposten |
| "Lämna synpunkt" syns inte | Bara testare (`profiles.is_tester`) i testmiljön ser knappen, i raden "Testmiljö" överst. Migration 0017 körd? (`select count(*) from public.feedback;`) |
| Mejlet innehåller en länk eller är på engelska | Det kommer från Supabase Auth, inte från appen – den driftsatta versionen är äldre än 2026-10-02 (då skickade Supabase koden). Appens kodmejl är på svenska, i MB:s profil och utan länk. Driftsätt den nya versionen (avsnitt 2.1) |
| "Du har försökt för många gånger" | Vänta 15 minuter (5 koder per adress, 20 per IP) eller be om en ny kod efter 5 felaktiga försök. Spärren skriver ingen rad i utskicksloggen |
| "Läs in testdata på nytt" syns inte | Knappen finns på `/admin/integrationer`, som bara rollen admin når – välj dig själv i "Agera som". Bara testare (`profiles.is_tester`) i testmiljön (`app_settings.environment = staging`) ser den |
| "Nycklarna för personnummer saknas" | `MM_PNR_KEY` och `MM_PNR_HMAC_KEY` i Vercel (avsnitt 5.1), driftsätt igen |
| Inläsningen avbröts | Kör den igen – den börjar alltid med att tömma. Vercels loggar visar tabell och felkod (`testdata-fel`) |
| Fel tid i appen | `show timezone;` och raderna `clock_…` i `app_settings`. `MM_CLOCK=real` ger riktig tid |
| Utloggad oväntat | 60 minuter utan aktivitet eller 12 timmar sedan inloggningen – så ska det vara |
| "AI-stödet är inte tillgängligt just nu" / inspelning går inte att starta | `MM_AI_PROVIDER` och övriga AI-variabler (avsnitt 10). Vercels logg visar `ai: AI-stödet är avstängt – …` med orsaken (utan hemligheter). I produktion är AI av tills `MM_AI_PROVIDER=vertex` |
| Transkriberingen blir aldrig klar | `jobs` (`select kind, status, attempts, started_at, last_error from jobs order by created_at desc limit 20;`). 403/404 från Vertex AI: fel projekt, modell eller roll. "AI-tjänsten svarar inte": tillfälligt – jobbet försöks igen upp till fem gånger. Ett jobb som står i `running` tas upp igen efter fem minuter. "Jobbet avbröts innan det blev klart (serverns tidsgräns)": inspelningen hann inte transkriberas inom 60 sekunder fem gånger – se "Tidsgränser" i avsnitt 10 |
| Rollväljaren syns inte | Bara den som har fler än en roll (medlemskap) ser den, under sitt namn i sidopanelen. Migration 0027 körd? (`select count(*) from public.role_choices;`) |
| "Tal till text är inte kopplat ännu" | Så ska det vara i produktion tills `MM_AI_PROVIDER=vertex` och Google Cloud finns (avsnitt 10). Ingen simulerad AI i produktion |
| Kollegan får ingen kod | Adressen måste finnas som aktiv profil med roll (Användare och roller), ha domänen i `MM_STAFF_EMAIL_DOMAINS` och – med en satt `MM_EMAIL_ALLOWLIST` – matcha listan (`@miljonbemanning.se`), annars skickas inte koden |

---

## 10. AI och röstinspelning – Google Cloud Vertex AI

Beslut 2026-09-30 (`docs/PLAN-ROST.md`): **Gemini Flash via Vertex AI, EU multi-region-endpoint** (`aiplatform.eu.rep.googleapis.com`, location `eu`). Tills kontot finns kör testmiljön den simulerade leverantören – hela flödet (inspelning, uppladdning, samtycke, radering) går att testa, men transkripten är påhittade. Hur flödena, raderingen och loggningen fungerar: `docs/AI.md`.

**Använd aldrig AI Studio eller en Gemini API-nyckel** (nycklar som börjar med `AIza`, adressen `generativelanguage.googleapis.com`) och aldrig den globala endpointen – de saknar garanti för var datan behandlas. Appen vägrar andra adresser än EU-endpointen.

1. **Google Cloud-projekt** – [console.cloud.google.com](https://console.cloud.google.com): *Välj projekt → Nytt projekt* i bolagets organisation, t.ex. `miljonmatch-ai-test` (produktion får ett eget, t.ex. `miljonmatch-ai`). Koppla bolagets faktureringskonto. Projektets **id** → `GOOGLE_VERTEX_PROJECT`.
2. **Aktivera Vertex AI API** – *APIs & Services → Library* → sök "Vertex AI API" → *Enable*.
3. **Tjänstekonto** – *IAM & Admin → Service Accounts → Create service account*, t.ex. `miljonmatch-ai`. Ge det **bara** rollen **Vertex AI User** (`roles/aiplatform.user`). Inga andra roller.
4. **Nyckel** – tjänstekontot → *Keys → Add key → Create new key → JSON*. Filen laddas ner. Gör om den till base64 på en rad:
   ```
   base64 -w0 nyckel.json      # Linux
   base64 -i nyckel.json       # macOS
   ```
   Lägg in resultatet i Vercel som **`GOOGLE_SERVICE_ACCOUNT_KEY`** (hemlig). **Radera filen** från datorn efteråt. Nyckeln skrivs aldrig i chatten eller i repot. (Stoppar organisationens policy `iam.disableServiceAccountKeyCreation` nycklar: gör ett undantag för projektet.)
5. **Personuppgiftsbiträdesvillkor** – Googles *Cloud Data Processing Addendum* (CDPA): granska och godkänn under *IAM & Admin → Privacy & Security* och fyll i kontaktuppgifterna (dataskyddsombud). Google och dess underbiträden ska in i underbiträdeslistan i PUB-avtalet med Botkyrka innan riktiga personuppgifter. Vertex AI tränar inte på kunddata.
6. **Modell och prislista** – välj Gemini Flash-modellens id i *Vertex AI → Model Garden* (samma stavning som där) → **`MM_AI_MODEL`**. Kostnaden i `ai_runs` räknas från **`MM_AI_PRICES`** i öre per miljon token enligt Googles prislista för EU-endpointen (inklusive EU-påslaget), till exempel `{"audioIn":1100,"textIn":330,"output":2750}` – kontrollera de aktuella priserna.
7. **Ingen lagring hos Google** – stäng av Vertex AI:s cachning av indata för projektet (Googles dokumentation "Vertex AI and zero data retention": `cacheConfig` med `disableCache: true`, görs av en administratör med `gcloud`/API) och kontrollera villkoren för missbruksövervakning i samma dokumentation.
8. **Budget** – *Billing → Budgets & alerts*: en månadsbudget (t.ex. 1 000 kr) med larm till bolagets funktionsadress. SPEC §8.6: cirka 1,70 kr per 30-minuterssamtal.
9. **Vercel** – sätt `MM_AI_PROVIDER=vertex`, `MM_AI_MODEL`, `GOOGLE_VERTEX_PROJECT`, `GOOGLE_SERVICE_ACCOUNT_KEY` och `MM_AI_PRICES` (avsnitt 5) och driftsätt igen.
10. **Kontroll** – spela in en kort testavstämning i testmiljön (agera som coachen Amira, ärendet BOT-26-0143 som har samtycke). Efter en stund: `select provider, model, status, audio_seconds, cost_ore, input_deleted_at from ai_runs order by created_at desc limit 1;` ska visa `vertex_eu`, status `succeeded` och en tid i `input_deleted_at` (ljudet raderat). `select status from audio_uploads order by created_at desc limit 1;` ska visa `deleted`. Vercels logg ska inte visa `ai: AI-stödet är avstängt`.

**Tidsgränser:** alla rutter har `maxDuration` **högst 60 sekunder** (`/api/rpc`, `/api/jobs/run`, `/api/staging/seed`) – teamet kan vara på Vercels Hobby-nivå, där en högre gräns stoppar hela driftsättningen. Transkriberingen körs direkt efter svaret (after(), inom `/api/rpc`:s 60 sekunder) och annars av `/api/jobs/run` (cron varje minut). Jobb som hämtats men inte hunnit börja när körningens tid (20 sekunder) är slut läggs tillbaka i kön utan att försöket räknas. Avbryts ett jobb vid tidsgränsen står det kvar i `running` och tas upp igen efter **fem minuter** (`STALE_MINUTES` i `src/server/jobs/runner.ts`); avbryts även femte försöket ges jobbet upp (`failed`, "Jobbet avbröts innan det blev klart …", coachen ser "Inspelningen är för lång för att transkriberas" och fyller i själv) – inget jobb blir hängande. Korta inspelningar (kommunen och deltagaren, högst 5 minuter) och de flesta avstämningar klarar sig inom 60 sekunder. **Långa inspelningar (över cirka 10 minuter) kan behöva Vercel Pro med `maxDuration` 300** för `/api/rpc` och `/api/jobs/run` – höj då också `STALE_MINUTES` till minst 10. Längsta inspelning styrs av avtalet (`ai.maxMinutes`, Botkyrka: coachen 60, kommunen och deltagaren 5 minuter). Ljud över cirka 15 MB (ungefär en timme i 32 kbit/s) transkriberas inte.


## 11. Testarna och synpunkter (beslut 2026-10-01 – historik, gäller testmiljön)

*Sedan 2026-10-08 är de sju kollegorna vanliga användare i produktion (`is_tester = false`, titel Systemadministratör) och nya kollegor läggs till i appen ("Skarp drift" överst). Testarfunktionen nedan används igen när testmiljön test.miljonmatch.se finns.*

Karim bjuder in kollegor på Miljonbemanning att testa testmiljön och ge synpunkter på processen och plattformen. **Testmiljön är inte färdig** – säg det när ni bjuder in, och be dem använda **Lämna synpunkt**.

### 11.1 Testarna

| Namn | Adress | Profil |
|---|---|---|
| Karim Khalil | `karim.khalil@miljonbemanning.se` | `tester-karim` |
| Ali Khalil | `ali.khalil@miljonbemanning.se` | `tester-ali` |
| Sara Salah | `sara.salah@miljonbemanning.se` | `tester-sara` |
| Adam Abdalla | `adam.abdalla@miljonbemanning.se` | `tester-adam` |
| Shafik Muwanga | `shafik.muwanga@miljonbemanning.se` | `tester-shafik` |
| Moda Habib | `moda.habib@miljonbemanning.se` | `tester-moda` |
| Yacine Laghmari | `yacine.laghmari@miljonbemanning.se` | `tester-yacine` |

Alla är systemadministratörer i Botkyrkaavtalet (det enda avtalet i testdatat) och testare (`is_tester = true`, `TESTERS` i `src/data/supabase/seed-rows.ts`). De loggar in som sig själva och väljer testperson i "Agera som".

**Testare utan priser (beslut 2026-10-02):** bara Karim och Ali (`FULL_ACCESS_TESTERS` i `src/api/tester-access.ts`) ser allt. Alla andra testare – också de som läggs till senare – ser inga priser, belopp i kronor, fakturaunderlag, viten i kronor, bonusunderlag eller Miljonbemannings interna mål, vilken testperson de än agerar som. Avtalssidan (`/admin/avtal`, alla flikar) och Ekonomi är stängda ("Den här sidan visas inte för testare."), rollen ekonom finns inte i "Agera som", och på andra sidor står "Visas inte för testare" där beloppet annars står. Internt mål betyder alla Miljonbemannings egna mål: resultatgraden (35 %), SLA-nyckeltalen, dokumentationstiden och pulsmätningens svarsfrekvens. På `/admin/integrationer` ser de bakgrundsjobben och integrationskorten, men inte underbiträdena, regionlåsningen, "Så ser kommunen det" eller leverantörernas namn och regioner i korten. I revisionsloggen ser de att någon arbetat med faktureringen, men inte detaljerna. Avtalsmålet (32 %) visas för alla. Spärren ligger i Next-servern (frågorna nekas eller saknar fälten) – inte i databasen: med sin egen inloggning direkt mot Supabase (PostgREST) har en testare testpersonens rättigheter enligt RLS. Ska en testare se allt: lägg till profilens id i `FULL_ACCESS_TESTERS`.

**Så här kommer de in (du och samordnaren):**
1. **Vercel → Settings → Environment Variables → `MM_EMAIL_ALLOWLIST`** (Production och Preview) – byt värdet till exakt (hela adresser, kommatecken emellan, inga mellanslag):
   `karim.khalil@miljonbemanning.se,ali.khalil@miljonbemanning.se,sara.salah@miljonbemanning.se,adam.abdalla@miljonbemanning.se,shafik.muwanga@miljonbemanning.se,moda.habib@miljonbemanning.se,yacine.laghmari@miljonbemanning.se`
   Använd **inte** `@miljonbemanning.se`: testdatat har påhittade adresser på den domänen (t.ex. `sara.lindqvist@miljonbemanning.se`), och de skulle då kunna få mejl och inloggningskoder.
2. **Vercel → `MM_EMAIL_FROM`** = `Miljonmatch <notis@miljonmatch.se>` och **`RESEND_API_KEY`** med sändrätt för miljonmatch.se (avsnitt 4) – appen skickar både notiserna och inloggningskoderna med dem (beslut 2026-10-02). SMTP-inställningen i Supabase används inte längre (reserv, avsnitt 2.1).
3. **Driftsätt igen** (*Deployments → Redeploy*) – variablerna läses när appen startar.
4. **Profilerna:** samordnaren kör `supabase/bootstrap-staging.sql` igen (idempotent – tömmer ingenting, behåller inloggningarna) – eller en testare väljer **Läs in testdata på nytt** (lägger också till testare som saknas, men nollställer allt som testats).
5. Kontroll: `select id, email, is_tester from public.profiles where is_tester order by id;` ska visa sju rader. Be en av kollegorna logga in på `https://www.miljonmatch.se/logga-in`.

**Så kontrolleras det i koden** (`src/server/auth/service.ts`, `eligibleForCode`, testat i `src/server/auth/eligible.test.ts`): en inloggningskod skickas bara när (1) adressen finns i `MM_EMAIL_ALLOWLIST` – i testmiljön får ingen kod om listan är tom – och (2) det finns en **aktiv profil** med den adressen, (3) med minst en roll och (4) på en tillåten domän (personalens `MM_STAFF_EMAIL_DOMAINS`, kommunens i databasen). Svaret på "Skicka kod" är alltid detsamma. Appens egna mejl går i testmiljön också bara till adresserna i listan (`src/server/notify`).

### 11.2 Lämna synpunkt

- I raden **Testmiljö** överst: **Lämna synpunkt** öppnar en dialog (Gäller: den här sidan eller hela Miljonmatch · Typ · Hur viktigt? · Vad tycker du?). Synpunkten sparas med rollen testaren agerar som och sidan (bara sökväg och id:n – aldrig namn, personnummer eller fritext; engångslänkarnas token maskeras). Bekräftelse: "Tack! Synpunkten är sparad."
- **Alla synpunkter** visar allas synpunkter, nyast först (filtrera på status och typ, svara, ändra status med **Spara status**) och **Ladda ner (CSV)** (semikolon, UTF-8, skydd mot formler – öppnas i Excel). I filen står hela namnet på den som skrev, **Tid** (riktig tid, sätts av databasen) och **Testdatum** (testklockan). **Gå till sidan** syns när testpersonen du agerar som får öppna sidan – annars står det vilken roll synpunkten lämnades som (byt i "Agera som").
- Bara testare i testmiljön: servern (`ctx.actor.testerId`, samma regel som "Agera som") och RLS (`mm.auth_is_tester()`) kontrollerar det. I produktion finns funktionen inte. Inga mejl om synpunkter. Revisionsloggen får `feedback.created`, `feedback.replied` och `feedback.status_changed` (bara id:n).
- **Synpunkterna finns kvar** när testdatat läses in på nytt (0017 ändrar `mm.reset_test_data()`), och seeden rör dem inte.
- Tiden på en synpunkt är testklockans (testtid, t.ex. 1 februari 2027), som allt annat i testmiljön.
- Prototypen (artefakten) har kvar sin egen feedback i claude.ai med samma fält och texter.

---

## 12. Mejlinläsning från avrop@ – Microsoft Graph (beslut 4c, 2026-10-08)

Appen läser brevlådan **avrop@miljonbemanning.se** varannan minut (jobbet `inbox_import`, `docs/UTSKICK.md`): olästa mejl i Inkorgen hämtas, tolkas, blir rader i avropsinkorgen (och ärenden med ordererkännande när avropet går att tolka) och flyttas till mappen **Inläst**, där de ligger kvar som reserv. Ingenting raderas i brevlådan. Tills brevlådan är kopplad säger kortet *avrop@-brevlådan* på `/admin/integrationer` "Inte kopplad – så här kopplar du", och samordnaren registrerar mejlavrop för hand (*Avropsinkorg → Registrera beställning*).

**Så kopplar du (en gång, ca 20 minuter). Du behöver vara global administratör i Miljonbemannings Microsoft 365.**

1. **Appregistrering.** [entra.microsoft.com](https://entra.microsoft.com) → *Identitet → Program → Appregistreringar → Ny registrering*. Namn `Miljonmatch avrop-inläsning`, *Endast konton i den här organisationskatalogen*, ingen omdirigerings-URI. Anteckna **Program-id (klient)** och **Katalog-id (klientorganisation)** från översikten.
2. **Behörighet.** *API-behörigheter → Lägg till en behörighet → Microsoft Graph → Programbehörigheter* → `Mail.ReadWrite` (appen läser och flyttar mejl – ingen delegerad behörighet, ingen användare loggar in). Klicka sedan **Bevilja administratörsmedgivande för Miljonbemanning**. Ta bort `User.Read` om den lades till automatiskt.
3. **Begränsa till brevlådan avrop@** (annars når appen alla brevlådor i tenanten). I Exchange Online PowerShell (`Install-Module ExchangeOnlineManagement`, `Connect-ExchangeOnline`):
   ```powershell
   New-DistributionGroup -Name "Miljonmatch avrop-inlasning" -Type Security -PrimarySmtpAddress miljonmatch-avrop@miljonbemanning.se
   Add-DistributionGroupMember -Identity "Miljonmatch avrop-inlasning" -Member avrop@miljonbemanning.se
   New-ApplicationAccessPolicy -AppId <Program-id> -PolicyScopeGroupId miljonmatch-avrop@miljonbemanning.se -AccessRight RestrictAccess -Description "Miljonmatch far bara lasa avrop@"
   Test-ApplicationAccessPolicy -Identity avrop@miljonbemanning.se -AppId <Program-id>   # AccessCheckResult: Granted
   Test-ApplicationAccessPolicy -Identity karim.khalil@miljonbemanning.se -AppId <Program-id>   # Denied
   ```
   Policyn slår igenom inom ungefär en halvtimme. (Är avrop@ en delad brevlåda fungerar samma kommandon.)
4. **Hemlighet.** *Certifikat och hemligheter → Ny klienthemlighet* (giltig högst 24 månader – lägg in ett datum i kalendern för bytet). Kopiera **värdet** direkt; det visas bara en gång.
5. **Vercel.** *Settings → Environment Variables* (Production): `MS_GRAPH_TENANT_ID`, `MS_GRAPH_CLIENT_ID`, `MS_GRAPH_CLIENT_SECRET` (hemlig), `MM_INBOX_MAILBOX=avrop@miljonbemanning.se`, `MM_INBOX_DONE_FOLDER=Inläst` (avsnitt 5). Hemligheten skrivs aldrig i repot, chatten eller ett mejl. *Redeploy*.
6. **Kontroll.** Inom två minuter visar kortet *avrop@-brevlådan* **Kopplad** med "Senast läst". Skicka ett testmejl till avrop@ från en adress på botkyrka.se (eller från en kollega – då blir det "Övrigt"): det ska flyttas till Inläst och synas i avropsinkorgen. `select kind, status, last_error from jobs where kind = 'inbox_import' order by created_at desc limit 5;` ska visa `done`.

**Dataskydd.** Mejlen ligger kvar i Microsoft 365 (Miljonbemannings EU-tenant); appen läser dem från Vercels funktioner i Stockholm (arn1) och sparar text, tolkade uppgifter och bilagor i Supabase (eu-north-1). Microsoft är redan underbiträde (inloggning och brevlådan); behörigheten är begränsad till en brevlåda. Inga adresser, ämnesrader eller mejltexter hamnar i loggar, felorsaker eller i jobbtabellen – bara steg och HTTP-status.

**Felsökning**

| Kortet eller jobbet säger | Kontrollera |
|---|---|
| Inte kopplad | Någon av de fyra variablerna saknas i Vercel (Production), eller driftsättningen gjordes före ändringen |
| `inloggningen svarade 401/400` | Fel klient-id, hemlighet eller katalog-id; hemligheten har gått ut |
| `listningen svarade 403` | Administratörsmedgivandet saknas, eller ApplicationAccessPolicy nekar (kör `Test-ApplicationAccessPolicy`) |
| `listningen svarade 404` | `MM_INBOX_MAILBOX` stavad fel, eller brevlådan är inte en Exchange-brevlåda |
| `svarade 429` / `5xx` / `kunde inte nås` | Tillfälligt – jobbet försöker igen (1, 5, 15, 60 minuter) |
| Mejl ligger kvar olästa i Inkorgen | Jobbkörningen står still (pg_cron, `docs/UTSKICK.md`) eller flytten misslyckas (`moveErrors` i kortet) – raderna finns redan, bara flytten görs om |
| Ett avrop blev "att registrera för hand" | Mallens etiketter saknades eller personnumret hade fel format – samordnaren klickar *Registrera beställningen* i inkorgen |

## 13. SMS och utringning till deltagare – 46elks (beslut 2026-10-09)

Kallelsen till första mötet och inbjudan till en aktivitet går till deltagaren med **e-post** (om adressen finns), **SMS** (om SMS är kopplat och telefonnumret finns) och **utringning** med en kort inspelning (dessutom, om den är kopplad och telefonnumret finns). Deltagarens valda kontaktväg går först. En kanal räknas bara när utskicket når fram: e-post som `MM_EMAIL_ALLOWLIST` stoppar och nummer som inte går att tolka räknas inte (de sparas i utskicksloggen med orsak). Finns ingen kanal får samordnaren en uppgift i Min vecka: "Ring deltagaren och kalla till första mötet – ärende BOT-…, tid, plats. Kallelsen kunde inte skickas: …" (aldrig namnet, adressen eller numret). Stoppas eller misslyckas utskicket först när det skickas (t.ex. 46elks avvisar numret) och inget annat SMS eller mejl i samma utskick gick, skapar jobbet samma uppgift. Bokas mötet om och kallelsen går ut med någon kanal stängs en öppen uppgift med den gamla tiden. Den som bokar ser "Kallelsen skickas med e-post." – utskicket ligger i kön tills jobbet har skickat det. Koden: `src/features/_shared/participant-notify.ts` (`notifyParticipant`), `src/server/notify/elks.ts` (46elks), `src/server/notify/config.ts` (variablerna).

Texten innehåller bara tid, plats och Miljonbemannings telefonnummer – aldrig namn, personnummer, ärendenummer eller vad insatsen gäller. Inspelningen säger bara att det finns en inbjudan och att tid och plats står i SMS:et eller mejlet (`public/ljud/README.md`). Samtalet ringer därför först när SMS:et eller mejlet har gått iväg; gick inget av dem stoppas samtalet ("Inget SMS eller mejl gick iväg – samtalet ringdes inte").

**Tills variablerna finns** är SMS och utringning avstängda: utskicken sparas i utskicksloggen som *Stoppat* med orsaken "SMS-leverantör inte vald" eller "Utringning inte kopplad", och korten **SMS (46elks)** och **Utringning (46elks)** på `/admin/integrationer` säger *Inte kopplad* och vilka variabler som saknas (bara namnen). Kallelsen går då med e-post när adressen finns, annars får samordnaren uppgiften.

**Innan riktiga deltagare får SMS eller samtal**

1. **Personuppgiftsbiträdesavtal** med 46elks AB (svenskt bolag, data i EU) ska vara tecknat.
2. **Botkyrka ska godkänna underbiträdet** – 46elks står i PUB-avtalets förteckning (`/admin/integrationer`, *Underbiträden*: "46elks (SMS och utringning)", status *Vald*). 46elks får telefonnumret och texten (tid, plats, telefonnummer) – inga namn eller personnummer.
3. Kontrollera hur länge 46elks sparar sin logg över SMS och samtal, och skriv in det i förteckningen.

**Så kopplar du (ca 15 minuter)**

1. **Konto.** Skapa ett företagskonto på [46elks.se](https://46elks.se) för Miljonbemanning och fyll på krediter. Slå på tvåstegsinloggning och lägg till minst två administratörer.
2. **API-uppgifter.** I 46elks *Dashboard → Account* finns **API username** (börjar med `u`) och **API password**. Lösenordet är hemligt: bara i Vercel, aldrig i repot, chatten eller ett mejl.
3. **Avsändare för SMS.** `MM_SMS_FROM` = avsändarnamnet som visas i telefonen, 3–11 bokstäver eller siffror som börjar med en bokstav (standard `Miljonbem`). Deltagaren kan inte svara på ett avsändarnamn – texten säger därför "Frågor? Ring 08-…".
4. **Nummer för utringning.** Köp ett svenskt nummer med röst hos 46elks (*Numbers*) och skriv det som `MM_CALL_FROM` (`+46…`).
5. **Inspelningen.** Spela in meddelandet (`public/ljud/README.md`), lägg filen som `public/ljud/kallelse.mp3`, driftsätt, och kontrollera att `https://www.miljonmatch.se/ljud/kallelse.mp3` spelas upp utan inloggning (`/ljud/` är öppen i `src/proxy.ts`). Sätt `MM_CALL_AUDIO_URL` till adressen (måste börja med `https://`).
6. **Vercel.** *Settings → Environment Variables* (Production): `MM_SMS_PROVIDER=46elks`, `ELKS_API_USERNAME`, `ELKS_API_PASSWORD` (hemlig), `MM_SMS_FROM`, `MM_CALL_FROM`, `MM_CALL_AUDIO_URL`. Vill du först prova med ditt eget nummer: `MM_SMS_ALLOWLIST=+4670…` (då får bara numren i listan SMS och samtal, också i produktion). *Redeploy*.
7. **Kontroll.** Korten **SMS (46elks)** och **Utringning (46elks)** visar *Kopplad*. Boka ett första möte i ett ärende där ditt eget nummer står (med `MM_SMS_ALLOWLIST` satt): SMS:et kommer, samtalet spelar inspelningen, och utskicksloggen (`/admin/mallar` → *Utskickslogg*) visar *Skickat*. 46elks id sparas i `outbound_messages.provider_message_id`. Töm sedan `MM_SMS_ALLOWLIST` när deltagarna ska få SMS.

SMS kopplas med `MM_SMS_PROVIDER`, `ELKS_API_USERNAME` och `ELKS_API_PASSWORD`. Utringningen kräver dessutom `MM_CALL_FROM` och `MM_CALL_AUDIO_URL` – saknas någon av dem görs inga samtal, men SMS:en går.

**E-post till deltagare.** Kallelsens mejl går till deltagarens egen adress, som ofta är privat. `MM_EMAIL_ALLOWLIST` gäller också dem: med `@miljonbemanning.se,@botkyrka.se` stoppas kallelsens mejl till en privat adress ("Testmiljön: mottagaren finns inte i MM_EMAIL_ALLOWLIST"). Kanalvalet vet det redan när mötet bokas (`ctx.messaging.emailReaches`, samma regel som utskicket): e-posten räknas inte som kanal, och utan kopplat SMS får samordnaren en uppgift att ringa deltagaren – bekräftelsen i avropsinkorgen visar uppgiften. Deltagarna får kallelsen med e-post först när listan är tom.

**Testmiljön.** Samma regler som för e-posten (`docs/UTSKICK.md`): i testmiljön får bara numren i `MM_SMS_ALLOWLIST` SMS och samtal. Med `MM_SMS_REDIRECT_TO` (ett nummer som också står i listan, bara när `app_settings.environment = 'staging'`) går SMS och samtal till testpersoner i stället till testaren; SMS:et börjar med "[Testmiljö] Skulle ha gått till deltagaren i ärende …". Ignoreras i produktion.

**Säkerhet i koden.** Numret slås upp via ärendet precis innan utskicket skickas – utskicksloggen har bara "deltagare (SMS)". Numret normaliseras till `+46…`; ett nummer som inte går att tolka ger *Kunde inte skickas* med orsaken "Telefonnumret har fel format" (aldrig numret). 46elks felsvar tvättas från nummer, adresser och meddelandets text. 46elks har ingen nyckel mot dubbletter: utskicket markeras innan anropet, och ett försök som avbröts mitt i skickas aldrig igen automatiskt (hellre ett SMS för lite än samma SMS två gånger). Vilande spärr: skyddade personuppgifter får inga SMS, samtal eller mejl.

**SMS via Telavox (kontaktlistan, Karims beslut 2026-12-09)**

Kontaktlistan på Ärenden kan ge mottagarna för SMS via Telavox: ett mejl från Miljonbemannings Outlook till `0701234567@sms.telavox.se` blir ett SMS till numret. Det är ett annat underbiträde än 46elks, och utskicket går helt utanför appen – inte genom `src/server/notify`, så spärrlistan (`MM_SMS_ALLOWLIST`), utskicksloggen och `sent_manually` gäller inte. Telavox får deltagarens telefonnummer och texten, och mejlet ligger kvar i avsändarens mapp Skickat i Microsoft 365.

1. **Personuppgiftsbiträdesavtal** med Telavox ska vara tecknat.
2. **Botkyrka ska godkänna underbiträdet** – Telavox står i förteckningen (`/admin/integrationer`, *Underbiträden*: "Telavox (SMS via e-post)", status *Vald*). Ta med att mejlet ligger kvar i Microsoft 365 – förteckningen säger i dag om Microsoft "bara brevlådan avrop@" (SPEC §13 fråga 54).
3. **Test-SMS** till ditt eget nummer (avsnittet "Kontaktlistan och SMS via Telavox" överst) – först därefter slås nyckeln på med den manuella filen.

Texten följer samma regel som meddelandena till deltagaren: bara tid, plats och Miljonbemannings telefonnummer – aldrig namn, personnummer, ärendenummer eller vad insatsen gäller – och mottagarna står alltid under Dold kopia. Kallelsen, inbjudan, ändrad och inställd aktivitet och veckans tider skickas fortfarande från SMS att skicka, aldrig via kontaktlistan. Testmiljön och prototypen har aldrig kolumnen, valet eller mottagarna SMS via Telavox, och revisionsloggen nämner inte Telavox: testdatats avtal har inte nyckeln, och testdatats telefonnummer är slumpade och kan tillhöra riktiga personer.

**Felsökning**

| Utskicksloggen säger | Kontrollera |
|---|---|
| Stoppat – SMS-leverantör inte vald / Utringning inte kopplad | Variablerna saknas eller har fel format i Vercel (Production) – kortet på `/admin/integrationer` säger vilka. Driftsätt igen efter ändringen |
| Kunde inte skickas – 46elks nekade inloggningen (401) | Fel `ELKS_API_USERNAME` eller `ELKS_API_PASSWORD` |
| Kunde inte skickas – 46elks svarade 402 | Slut på krediter – fyll på i 46elks. Utskicket försöker igen (1, 5, 15, 60 minuter) |
| Kunde inte skickas – 46elks svarade 400 (…) | 46elks avvisade numret eller avsändaren (`MM_SMS_FROM`, `MM_CALL_FROM`) |
| Kunde inte skickas – Telefonnumret har fel format | Deltagarens nummer går inte att tolka (t.ex. utan nolla först) – samordnaren har fått en uppgift att ringa; be handläggaren om rätt nummer. Portalen och registreringen godkänner bara nummer som går att skicka till |
| Stoppat – Inget SMS eller mejl gick iväg – samtalet ringdes inte | SMS:et och mejlet i samma utskick stoppades eller misslyckades – samordnaren har fått en uppgift att ringa |
| Stoppat – Mottagaren saknar telefonnummer | Deltagaren har inget nummer |
| Stoppat – Testmiljön: numret finns inte i MM_SMS_ALLOWLIST | Spärrlistan är satt (testmiljön, eller ett prov i produktion) |
| Kunde inte skickas – 46elks svarade inte i tid / Osäkert om utskicket gick iväg | Anropet kan ha kommit fram. Titta i 46elks logg innan du skickar igen eller ringer |
| Samtalet tystnar direkt | `MM_CALL_AUDIO_URL` går inte att nå utan inloggning, eller filen är inte MP3/WAV |
