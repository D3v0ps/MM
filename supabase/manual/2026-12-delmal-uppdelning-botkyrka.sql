-- Delmålen delas upp i Botkyrkaavtalet (Karims beslut 2026-12-09, SPEC beslutet 2026-12-09 och beslutet 2026-11-11 om delmål).
--
-- "Dela upp teknisk kompetens, vi ska ha lite AI användning som delkompetens, det ska va fler alternativ det ska brytas ner
-- ytterligare. men inte bara teknisk kompetens." På frågan "… Ska de nya delmålen räknas mot punkterna i Progression och resultat?
-- Om ett kryss räcker skickas steg 2 till kommunen och faktureras automatiskt så fort ett av dem kryssas." svarade han: "Räknas, ett
-- kryss räcker".
--
-- FÖRST – VAD ÄNDRAS?
--   - 44 nya delmål, pg-c-bot-29 … pg-c-bot-72, läggs in i katalogen (public.progress_goals) i avtalet med avtalsnummer 332026110.
--     Samma nummer, id, områden, namn och punkter som SPLIT_PROGRESS_GOALS_2026_12_09 i src/core/progress-goals.ts. Numren börjar
--     på 29: pg-c-bot-28 ("Sökt en utbildning", Beredskap) lades in för hand i produktionen 2026-12-01 och finns inte i testdatat
--     (kontrollerat i produktionen 2026-12-09).
--   - Punkterna (Karims beslut 2026-12-09, "Ja, namn och punkter" och "Nej, bara 36–41", SPEC §13 fråga 55): sex räknas mot
--     Genomförd teknisk kompetensutveckling (teknisk_kompetens, steg 2): 36–41, AI-delmålen om CV, personligt brev, jobbsökning,
--     intervju, att kontrollera ett AI-svar och vilka uppgifter som inte ska skrivas in. 50 räknas mot Genomförd branschintroduktion
--     (steg 1) och 63 mot Aktivt deltagande i arbetsgivarnära aktivitet (steg 1). Övriga – också 29–35 och 42 – räknas inte mot
--     någon punkt.
--   - EN UPPNÅDD AV 36–41 RÄCKER FÖR STEG 2 ("ett kryss räcker"): bonus.stepItemMin ändras inte (teknisk_kompetens saknas där, så
--     N = 1). Med bonus.autoSubmit skickas steg 2 till kommunen och faktureras när en coach markerar ett av dem uppnått – en gång
--     per ärende. Också ett kryss på startdagen skickar och fakturerar steg 2 samma dag, när delmålen vid start räknar samma
--     CV-arbete till steg 1 (Karims beslut 2026-12-09, "Ja, det är OK"). Underlaget för teknisk kompetens är som förut kursintyg
--     eller coachens dokumentation.
--   - Befintliga delmål ändras aldrig och står kvar aktiva – också pg-c-bot-28. Inga lägen (case_progress_goals), inga delmål på
--     tillfällen (activity_progress_goals, progress_goal_ids) och ingen avtalskonfiguration ändras. Kommunen ser aldrig delmålen.
--
-- KÖRS EN GÅNG FÖR HAND i produktionen efter att koden är mergad och driftsatt – aldrig automatiskt. Karim sa ja till namnen OCH
-- till punkterna 2026-12-09 (36–41 → teknisk_kompetens, 50 → branschintroduktion, 63 → arbetsgivarnara, alla andra ingen punkt).
-- Ingen migration: filen lägger in data i ett befintligt avtal, inte schemat.
--
-- Ordning (docs/DRIFT.md, "Delmålen delas upp"):
--   1. Migration 0048 (teknisk kompetens i steg 2) och filen för teknisk kompetens (pg-c-bot-27 räknas mot teknisk_kompetens) är
--      redan körda i produktionen (kontrollerat i produktionen 2026-12-09). Filen prövar ändå 0048 och vägrar utan den.
--   2. Koden med den här ändringen är driftsatt (den äldre koden visar inte loggradens text).
--   3. Läsfrågorna i docs/DRIFT.md: id:na pg-c-bot-29 … 72 är lediga och inga namn krockar.
--   4. Den här filen – en gång, efter steg 1–3 (Karims ja till namnen och punkterna kom 2026-12-09).
--
-- Vad filen gör, i en transaktion:
--   - Vägrar (ingenting ändras) om 0048 saknas, om det inte finns exakt ett avtal med avtalsnummer 332026110, om avtalets id inte
--     är c-bot (id-serien pg-c-bot-NN hör till det avtalet), om något av de nya områdena inte finns bland avtalets
--     progressionsområden, om något av id:na pg-c-bot-29 … 72 redan finns (i vilket avtal som helst – triggern i 0043 skyddar inte
--     en körning i SQL Editor) eller om ett av de nya namnen redan finns i samma område (utan skillnad på stora och små bokstäver
--     och blanksteg). Då stoppar körningen med ett fel: ändra ingenting för hand, fråga Karim.
--   - Lägger in alla 44 – eller inget. Ordningen: sist i sitt område, i listans ordning (områdets högsta ordning + 10, + 20 …).
--     active = true, created_by = 'system', created_at = körningens tid, updated_by och updated_at tomma.
--   - Skriver en rad i revisionsloggen (progress_goal.catalog_extended) – bara antalet och beslutets datum, aldrig namnen.
-- En andra körning vägrar (id:na finns redan) och ändrar ingenting.
--
-- Kontroll efteråt (mönstret ^pg-c-bot-(29|[3-6][0-9]|7[0-2])$ är exakt 29 … 72 – aldrig produktionens pg-c-bot-28):
--   select id, area_key, sort_order, label, active, step_items from public.progress_goals
--    where id ~ '^pg-c-bot-(29|[3-6][0-9]|7[0-2])$' order by area_key, sort_order;                            -- 44 rader
--   select id, step_items from public.progress_goals where step_items <> '{}' and id ~ '^pg-c-bot-(29|[3-6][0-9]|7[0-2])$' order by id;
--     -- 36–41 {teknisk_kompetens}, 50 {branschintroduktion}, 63 {arbetsgivarnara} – 8 rader
--   select action, details from public.audit_log where id like 'log-delmal-2026-12-09-%';               -- en rad, {"count": 44, …}
--
-- Återställning – tar aldrig bort något: inaktivera de nya delmålen i en egen transaktion, med en rad i revisionsloggen per delmål.
-- Det som redan är uppnått står kvar och räknas fortfarande mot punkterna; skickade och fakturerade steg ändras aldrig.
-- pg-c-bot-28 och de andra befintliga delmålen rörs inte.
--   with upd as (
--     update public.progress_goals set active = false, updated_by = 'system', updated_at = now()
--      where id ~ '^pg-c-bot-(29|[3-6][0-9]|7[0-2])$' and active returning id, contract_id
--   )
--   insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
--   select 'log-delmal-2026-12-09-aterstall-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
--          'progress_goal.deactivated', 'progress_goal', upd.id, upd.contract_id, jsonb_build_object('decision', '2026-12-09') from upd;
begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- De nya delmålen: nummer, område, namn och punkterna i steg 1–2 (samma som SPLIT_PROGRESS_GOALS_2026_12_09).
create temporary table delmal_2026_12_09 (n integer primary key, area_key text not null, label text not null, step_items text[] not null) on commit drop;
insert into delmal_2026_12_09 (n, area_key, label, step_items) values
  (29, 'digital_sjalvstandighet', 'Loggar in med BankID eller annan e-legitimation', '{}'),
  (30, 'digital_sjalvstandighet', 'Sparar, hittar och bifogar en fil', '{}'),
  (31, 'digital_sjalvstandighet', 'Skriver och sparar ett dokument i ett ordbehandlingsprogram', '{}'),
  (32, 'digital_sjalvstandighet', 'Deltar i ett videomöte med ljud och bild', '{}'),
  (33, 'digital_sjalvstandighet', 'Fyller i ett digitalt ansökningsformulär', '{}'),
  (34, 'digital_sjalvstandighet', 'Bevakar jobbannonser med en sparad sökning', '{}'),
  (35, 'digital_sjalvstandighet', 'AI: Förklarar vad en AI-tjänst kan och inte kan göra', '{}'),
  (36, 'digital_sjalvstandighet', 'AI: Förbättrar sitt CV med hjälp av AI', '{teknisk_kompetens}'),
  (37, 'digital_sjalvstandighet', 'AI: Skriver eller förbättrar ett personligt brev med hjälp av AI', '{teknisk_kompetens}'),
  (38, 'digital_sjalvstandighet', 'AI: Söker och jämför jobb med hjälp av AI', '{teknisk_kompetens}'),
  (39, 'digital_sjalvstandighet', 'AI: Förbereder en intervju med AI', '{teknisk_kompetens}'),
  (40, 'digital_sjalvstandighet', 'AI: Kontrollerar ett AI-svar mot en annan källa', '{teknisk_kompetens}'),
  (41, 'digital_sjalvstandighet', 'AI: Vet vilka uppgifter som inte ska skrivas in i en AI-tjänst', '{teknisk_kompetens}'),
  (42, 'digital_sjalvstandighet', 'AI: Låter AI förklara eller översätta en text', '{}'),
  (43, 'narvaro_rutiner', 'Kommer i tid en hel vecka', '{}'),
  (44, 'narvaro_rutiner', 'Planerar sin resa till aktiviteten själv', '{}'),
  (45, 'narvaro_rutiner', 'Meddelar sen ankomst innan tillfället börjar', '{}'),
  (46, 'narvaro_rutiner', 'Använder kalender eller mobil för att komma ihåg tider', '{}'),
  (47, 'yrkesfardigheter', 'Använder arbetskläder och skyddsutrustning rätt', '{}'),
  (48, 'yrkesfardigheter', 'Följer säkerhetsreglerna i yrkesmomentet', '{}'),
  (49, 'yrkesfardigheter', 'Använder yrkets vanligaste verktyg eller maskiner rätt', '{}'),
  (50, 'yrkesfardigheter', 'Gjort ett studiebesök på en arbetsplats i yrket', '{branschintroduktion}'),
  (51, 'arbetskapacitet', 'Klarar två tillfällen i veckan', '{}'),
  (52, 'arbetskapacitet', 'Klarar fyra timmar i följd', '{}'),
  (53, 'arbetskapacitet', 'Klarar en hel arbetsdag på praktik eller i yrkesmoment', '{}'),
  (54, 'sjalvstandighet', 'Tar själv kontakt med coachen vid frågor', '{}'),
  (55, 'sjalvstandighet', 'Gör klart en uppgift mellan två möten', '{}'),
  (56, 'sjalvstandighet', 'Hittar själv information om ett yrke eller en utbildning', '{}'),
  (57, 'instruktioner', 'Ställer en fråga när en instruktion är otydlig', '{}'),
  (58, 'instruktioner', 'Återberättar en instruktion med egna ord', '{}'),
  (59, 'instruktioner', 'Följer en instruktion med bilder eller symboler', '{}'),
  (60, 'arbetsgivarkontakter', 'Har en lista med arbetsgivare att kontakta', '{}'),
  (61, 'arbetsgivarkontakter', 'Ringt en arbetsgivare om ett jobb', '{}'),
  (62, 'arbetsgivarkontakter', 'Skickat en spontanansökan', '{}'),
  (63, 'arbetsgivarkontakter', 'Deltagit i en rekryteringsträff eller jobbmässa', '{arbetsgivarnara}'),
  (64, 'arbetsgivarkontakter', 'Har en digital jobbprofil', '{}'),
  (65, 'beredskap', 'Har valt två eller tre yrken att söka', '{}'),
  (66, 'beredskap', 'Har referenser klara', '{}'),
  (67, 'beredskap', 'Sökt fem jobb under en månad', '{}'),
  (68, 'beredskap', 'Har en plan för resor till praktik eller arbete', '{}'),
  (69, 'sprak_kommunikation', 'Förstår och använder yrkets vanligaste ord', '{}'),
  (70, 'sprak_kommunikation', 'Läser och förstår en jobbannons', '{}'),
  (71, 'sprak_kommunikation', 'Genomför ett kort telefonsamtal på svenska', '{}'),
  (72, 'sprak_kommunikation', 'Berättar om sina erfarenheter på svenska', '{}');

do $$
declare
  v_contract text;
  v_taken text;
  v_clash text;
  v_area text;
begin
  -- 0048 först (bara om ett nytt delmål räknas mot teknisk_kompetens): kontrollen på punkterna tar emot punkten.
  if exists (select 1 from delmal_2026_12_09 where 'teknisk_kompetens' = any (step_items)) and not exists (
    select 1 from pg_constraint k
     where k.conrelid = to_regclass('public.progress_goals') and k.conname = 'progress_goals_step_items_check'
       and pg_get_constraintdef(k.oid) like '%''teknisk_kompetens''%'
  ) then
    raise exception 'Migration 0048 (teknisk kompetens i steg 2) är inte applicerad – kör den först.';
  end if;
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  select id into v_contract from public.contracts where contract_number = '332026110';
  if v_contract <> 'c-bot' then
    raise exception 'Avtalet med avtalsnummer 332026110 har inte id c-bot – id:na pg-c-bot-29 … 72 hör inte till det. Ingenting ändras.';
  end if;
  select string_agg(d.area_key, ', ' order by d.area_key) into v_area
    from (select distinct area_key from delmal_2026_12_09) d
   where not exists (
     select 1 from public.contracts c
      cross join lateral jsonb_array_elements_text(coalesce(c.config -> 'progression' -> 'areas', '[]'::jsonb)) a (key)
      where c.id = v_contract and a.key = d.area_key
   );
  if v_area is not null then
    raise exception 'Områdena % finns inte bland avtalets progressionsområden – ingenting ändras. Fråga Karim.', v_area;
  end if;
  -- Inga av id:na finns – i något avtal. Är filen redan körd stoppar den här.
  select string_agg(p.id, ', ' order by p.id) into v_taken
    from public.progress_goals p join delmal_2026_12_09 d on p.id = 'pg-c-bot-' || lpad(d.n::text, 2, '0');
  if v_taken is not null then
    raise exception 'Delmålen % finns redan – ingenting ändras. Är filen redan körd? Se kontrollen i filen, annars fråga Karim.', v_taken;
  end if;
  -- Inga namnkrockar i området (samma jämförelse som appen: utan skillnad på stora och små bokstäver och blanksteg).
  select string_agg(p.id, ', ' order by p.id) into v_clash
    from public.progress_goals p join delmal_2026_12_09 d
      on p.contract_id = v_contract and p.area_key = d.area_key
     and lower(regexp_replace(btrim(p.label), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(d.label), '\s+', ' ', 'g'));
  if v_clash is not null then
    raise exception 'Delmålen % har samma namn som ett av de nya i samma område – ingenting ändras. Fråga Karim.', v_clash;
  end if;
end
$$;

-- Delmålen sist i sitt område, i listans ordning, och en rad i revisionsloggen med bara antalet.
with c as (
  select id from public.contracts where contract_number = '332026110'
), last as (
  select p.area_key, max(p.sort_order) as sort_order from public.progress_goals p join c on p.contract_id = c.id group by p.area_key
), ins as (
  insert into public.progress_goals (id, contract_id, area_key, label, sort_order, active, step_items, created_by, created_at, updated_by, updated_at)
  select 'pg-' || c.id || '-' || lpad(d.n::text, 2, '0'), c.id, d.area_key, d.label,
         coalesce(l.sort_order, 0) + 10 * row_number() over (partition by d.area_key order by d.n), true, d.step_items, 'system', now(), null, null
    from c cross join delmal_2026_12_09 d left join last l on l.area_key = d.area_key
  returning id, contract_id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-delmal-2026-12-09-' || ins.contract_id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'progress_goal.catalog_extended', 'contract', ins.contract_id, ins.contract_id,
       jsonb_build_object('count', count(*), 'decision', '2026-12-09')
  from ins
 group by ins.contract_id
on conflict (id) do nothing;

commit;
