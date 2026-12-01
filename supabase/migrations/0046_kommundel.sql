-- 0046 Kommundel i beställningen (Karims beslut 2026-11-25, SPEC §6.1, §7.2 och §7.11).
--
-- "Statistik: könsfördelning, åldersfördelning, geografisk fördelning utifrån kommunens uppdelning (Alby, Fittja, Tullinge,
-- Hallunda, Norsborg, Tumba etc.) uppdelat i norra och södra Botkyrka, och vilken enhet från kommunen som anvisat deltagaren."
-- Kommunen anger deltagarens kommundel i beställningen; beställarrapporten och den interna månadsrapporten visar fördelningen.
--
-- 1. public.cases.home_district: kommundelens nyckel i avtalet (t.ex. 'fittja'), eller null = inte angiven. Inga rader ändras.
--      * Kontrollen cases_home_district_format: bara nyckelns form (gemen bokstav först, sedan gemener, siffror och understreck,
--        högst 40 tecken). Inga kommundelar lagras i databasen – de står i avtalskonfigurationen (contracts.config.districts) och
--        appen kontrollerar att nyckeln finns i avtalet. En nyckel som senare tas bort ur avtalet räknas som "Uppgift saknas".
--      * Kolumnen skrivs med samma insert- och update-policyer som resten av ärendet (cases_insert, cases_update – oförändrade).
-- 2. Triggern cases_district_guard (before update of home_district, bara inloggade – servern/service role rörs inte), speglas i
--    src/data/policy.ts (caseDistrictGuard i caseWrite):
--      * samordnaren, avtalsansvarig och coachen ändrar kommundelen när som helst (deltagarkortet, Visa alla uppgifter);
--      * kommunens handläggare bara medan beställningen väntar på svar (gamla statusen received eller acknowledged). Det är
--        AVSIKTLIGT VIDARE än spärren för yrkesområdet (cases_area_guard, 0036 – bara received): kommundelen är en uppgift om
--        deltagaren som handläggaren kan rätta tills Miljonbemanning tagit emot beställningen, och den styr varken fakturan,
--        gruppen eller inbjudningarna;
--      * alla andra nekas med 42501 – också ekonomen, som annars får ändra beställarreferensen i ärendet.
--    En ändring som lämnar kommundelen oförändrad prövas inte.
-- 3. mm.visible_cases() och vyn cases_public byggs om med kolumnen SIST (samma fallgrop som i 0025: funktionen returnerar setof
--    public.cases och vyn har en fast kolumnlista). Kolumnlistan är den från 0025 – ingen senare migration har lagt till
--    kolumner i public.cases (0026–0045 ändrar policyer, triggrar och andra tabeller). Kommundelen är null för åtkomsten
--    'restricted' och 'billing' (som bakgrunden, platsen och mötestiderna) – ekonomen och den som bara ser ett skyddat ärende
--    som ärende läser den aldrig.
--
-- Driftordning (docs/DRIFT.md, "Statistik – kommundel och födelseår"): 0046 FÖRE koden – koden skriver kolumnen när en
-- beställning skapas och läser den via cases_public. Den manuella filen supabase/manual/2026-11-kommundelar-botkyrka.sql (avtalets
-- kommundelar och åldersgrupper) och supabase/manual/2026-11-fodelsear.sql (födelseåret för befintliga personer) körs EFTER koden.
--
-- Befintliga objekt i produktionen som ersätts: mm.visible_cases() och vyn cases_public (samma rader och kolumner som förut, plus
-- home_district sist). Inga rader, rättigheter eller policyer ändras och inget raderas. Idempotent (add column if not exists,
-- drop constraint if exists, drop trigger if exists, create or replace, drop view if exists) – tål att köras igen i SQL Editor.
-- SQL Editor kör filen som en transaktion; med psql alltid -1.
--
-- Lås: alter table, create trigger och drop/create view tar ett starkt lås på public.cases tills filen är klar. Väntar en sats
-- längre än 5 sekunder på ett lås avbryts körningen (felkod 55P03) i stället för att alla andra frågor köar bakom den – kör då
-- filen igen, gärna utanför arbetstid. Inställningarna gäller bara den här körningen (återställs sist i filen).
set lock_timeout = '5s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------- 1. Kolumnen
alter table public.cases add column if not exists home_district text;
alter table public.cases drop constraint if exists cases_home_district_format;
alter table public.cases add constraint cases_home_district_format check (home_district is null or home_district ~ '^[a-z][a-z0-9_]{0,39}$');

-- ---------------------------------------------------------------- 2. Vem ändrar kommundelen
-- policy.ts caseDistrictGuard (i caseWrite), för inloggade – servern (service role) rörs inte.
create or replace function mm.guard_case_district() returns trigger
language plpgsql set search_path = public, mm
as $$
declare
  v_role text;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if new.home_district is not distinct from old.home_district then
    return new;
  end if;
  v_role := coalesce(mm.current_role(), '');
  if v_role in ('samordnare', 'avtalsansvarig', 'coach') then
    return new;
  end if;
  -- Avsiktligt vidare än yrkesområdet (cases_area_guard, bara received): kommundelen rättas av handläggaren tills beställningen
  -- tagits emot, alltså också efter ordererkännandet (acknowledged).
  if v_role = 'kommun_handlaggare' and old.status in ('received', 'acknowledged') then
    return new;
  end if;
  raise exception 'Kommundelen ändras av Miljonbemanning' using errcode = '42501';
end
$$;
revoke all on function mm.guard_case_district() from public, anon;
drop trigger if exists cases_district_guard on public.cases;
create trigger cases_district_guard before update of home_district on public.cases
for each row execute function mm.guard_case_district();

-- ---------------------------------------------------------------- 3. Läsningen (cases_public)
create or replace function mm.visible_cases() returns setof public.cases
language sql stable security definer set search_path = public, mm
as $$
  -- policy.ts cases.read: accessOfCase !== "none" (samma nivåer som policyn cases_select)
  select c.id, c.case_number, c.contract_id, c.person_id, c.status, c.source, c.referred_at, c.referrer_id, c.referrer_name,
         c.referrer_unit, c.referrer_phone, c.referrer_email, c.buyer_reference, c.purchase_order_number, c.primary_area_code,
         c.secondary_area_code, c.vocational_track, c.desired_start, c.planned_start, c.planned_weeks, c.planned_end,
         c.order_value_weeks, c.acknowledged_at, c.confirmed_at, c.declined_at, c.decline_reason,
         case when h.hidden then date_trunc('day', c.first_meeting_at, 'Europe/Stockholm') else c.first_meeting_at end,
         c.start_date, c.end_date, c.closed_at, c.end_reason, c.result_class, c.result_verified_at, c.phase, c.phase_since,
         c.lead_coach_id,
         case when h.hidden then '' else c.background_info end,
         c.ai_consent_status,
         case when h.hidden then null else c.meeting_day end,
         case when h.hidden then null else c.meeting_time end,
         case when h.hidden then '' else c.location end,
         c.paused_weeks,
         case when h.hidden then null else c.pause_reason end,
         c.source_email_id,
         c.order_period_months,
         case when h.hidden then null else c.order_period_reason end,
         case when h.hidden then null else c.prior_assessment end,
         case when h.hidden then null else c.home_district end
  from public.cases c
  join mm.my_case_access() a on a.case_id = c.id
  cross join lateral (select a.access in ('restricted', 'billing') as hidden) h
  where a.access in ('full', 'team', 'restricted', 'billing', 'customer')
$$;
revoke all on function mm.visible_cases() from public, anon;
grant execute on function mm.visible_cases() to authenticated, service_role;

-- Vyns kolumnlista bestäms när den skapas – därför byggs den om (inga andra objekt beror på vyn).
drop view if exists public.cases_public;
create view public.cases_public with (security_invoker = true) as select * from mm.visible_cases();
revoke all on public.cases_public from anon, authenticated;
grant select on public.cases_public to authenticated, service_role;

reset lock_timeout;
reset statement_timeout;
