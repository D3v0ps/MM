-- Teknisk kompetens i steg 2 i Botkyrkaavtalet (Karims beslut 2026-12-01, SPEC §7.17 och beslutet 2026-11-11 om delmål).
--
-- "Teknisk kompetens ska vara i steg två inte ett." Delmålet pg-c-bot-27 ("Genomfört teknisk kompetensutveckling", Digital
-- självständighet) lades till i katalogen 2026-12-01 utan punkter (step_items {}). Det ska räknas mot den nya punkten i steg 2,
-- teknisk_kompetens ("Genomförd teknisk kompetensutveckling", STEP2_ITEMS i src/data/schema.ts).
--
-- KÖRS EN GÅNG FÖR HAND i produktionen efter Karims ja – aldrig automatiskt. Ingen migration: filen ändrar ett delmål i ett
-- befintligt avtal (data), inte schemat.
--
-- Ordning (docs/DRIFT.md, "Teknisk kompetens i steg 2"):
--   1. Migration 0048 (supabase/migrations/0048_teknisk_kompetens.sql) är applicerad – annars nekar databasen punkten.
--   2. Koden med punkten är driftsatt – först när SPEC §13 fråga 40 är besvarad (Botkyrka godtar punkten, och underlaget som
--      verifierar den står i regeltexten för steg 2), eftersom regeltexten i varje underlag om steg 2 som skickas räknar upp
--      punkten från den driftsättningen. Den äldre koden känner inte punkten: ändras delmålet i katalogen (Avtalet → Delmål) tas
--      punkten bort utan att någon märker det, och punkten räknas inte mot steg 2.
--   3. Den här filen.
--
-- Vad filen gör, i en transaktion:
--   - Vägrar (ingenting ändras) om 0048 saknas (kontrollen progress_goals_step_items_check tar inte emot teknisk_kompetens), om det
--     inte finns exakt ett avtal med avtalsnummer 332026110, om delmålet pg-c-bot-27 inte finns i det avtalet eller om delmålet
--     redan räknas mot andra punkter än teknisk_kompetens (någon har valt punkter i appen – till exempel en punkt i steg 1). Då
--     stoppar körningen med ett fel: ändra inte raden för hand, fråga Karim.
--   - Sätter step_items = {teknisk_kompetens} på delmålet – bara om det i dag är tomt ({}). Är punkten redan satt
--     ({teknisk_kompetens}) ändras ingenting. Namnet, området, ordningen och aktiv rörs aldrig.
--   - Skriver en rad i revisionsloggen (progress_goal.updated, samma som Ändra i katalogen) – bara fälten, punkten och beslutets
--     datum, aldrig delmålets namn. Loggradens id har körningens tid, så att varje verklig ändring loggas.
-- Filen tål att köras igen: en andra körning ändrar ingenting och skriver ingen ny rad i revisionsloggen.
--
-- Ärenden där delmålet redan är uppnått under insatsen får punkten uppfylld direkt. Förslaget om steg 2 skapas av reglerna vid nästa
-- körning av jobbet (report_schedule), eller direkt när ett delmål som räknas mot en punkt markeras uppnått – en människa granskar
-- och skickar alltid.
--
-- Återställning (före en återställning av koden – docs/DRIFT.md): sätt tillbaka punkterna först, i en egen transaktion:
--   update public.progress_goals set step_items = '{}', updated_by = 'system', updated_at = now()
--    where id = 'pg-c-bot-27' and step_items = array['teknisk_kompetens']::text[];
--
-- Kontroll efteråt:
--   select id, area_key, step_items, updated_by from public.progress_goals where id = 'pg-c-bot-27';             -- {teknisk_kompetens}
--     (är step_items något annat än {teknisk_kompetens} – stoppa och fråga Karim)
--   select action, entity_id, details from public.audit_log where id like 'log-teknisk-kompetens-2026-12-01-%' order by occurred_at desc;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
begin
  -- 0048 först: kontrollen på punkterna tar emot teknisk_kompetens.
  if not exists (
    select 1 from pg_constraint k
     where k.conrelid = to_regclass('public.progress_goals') and k.conname = 'progress_goals_step_items_check'
       and pg_get_constraintdef(k.oid) like '%''teknisk_kompetens''%'
  ) then
    raise exception 'Migration 0048 (teknisk kompetens i steg 2) är inte applicerad – kör den först.';
  end if;
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  if not exists (
    select 1 from public.progress_goals p join public.contracts c on c.id = p.contract_id
     where p.id = 'pg-c-bot-27' and c.contract_number = '332026110'
  ) then
    raise exception 'Hittar inte delmålet pg-c-bot-27 i avtalet med avtalsnummer 332026110 – ingenting ändras.';
  end if;
  -- Har någon redan valt andra punkter i appen stoppar filen – en tyst körning utan ändring får inte se ut som klar.
  if exists (
    select 1 from public.progress_goals
     where id = 'pg-c-bot-27' and step_items <> '{}'::text[] and step_items <> array['teknisk_kompetens']::text[]
  ) then
    raise exception 'Delmålet pg-c-bot-27 räknas redan mot andra punkter – ingenting ändras. Fråga Karim.';
  end if;
end
$$;

-- Punkten – bara om delmålet i dag inte räknas mot någon punkt. Revisionsloggen bara när något ändrades.
with c as (
  select id from public.contracts where contract_number = '332026110'
), upd as (
  update public.progress_goals p
     set step_items = array['teknisk_kompetens']::text[], updated_by = 'system', updated_at = now()
    from c
   where p.id = 'pg-c-bot-27' and p.contract_id = c.id and p.step_items = '{}'::text[]
  returning p.id, p.contract_id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-teknisk-kompetens-2026-12-01-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'progress_goal.updated', 'progress_goal', upd.id, upd.contract_id,
       jsonb_build_object('fields', jsonb_build_array('stepItems'), 'stepItems', jsonb_build_array('teknisk_kompetens'), 'decision', '2026-12-01')
  from upd
on conflict (id) do nothing;

commit;
