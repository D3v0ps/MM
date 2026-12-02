-- 0050 Delmålen vid start syns inte för kommunen (Karims beslut 2026-12-02, SPEC beslutet 2026-12-02 och 2026-11-11 om delmål).
--
-- Beslutet: "Så fort vi har startat en deltagare, bocka i individuell plan och förbättrade handlingar direkt automatiskt. Det är
-- det vi går igenom på det mötet." Avtalets delmål vid start står i avtalskonfigurationen som id:n i katalogen
-- (contracts.config progression.goalsAchievedAtStart). Servern sätter dem till Uppnått med källan auto när insatsen startar – det
-- kräver ingen ändring i databasen: triggern case_progress_goals_check (0043) tar emot källan auto från servern (service role) och
-- prövar dagen för Uppnått bara för inloggade, och en inloggad får fortfarande aldrig skriva källan auto.
--
-- Ändringen: delmålen är interna – kommunen ser aldrig delmålen, lägena eller taggarna, inte heller med direkt databasåtkomst
-- (0043). Kommunen läser avtalet via vyn contracts_public, där config är mm.customer_safe_config(config). Bara den funktionen
-- skrivs om med create or replace: som i 0039, och dessutom utan progression.goalsAchievedAtStart. Resten av avsnittet
-- progression (områdena, skalan och gränserna) står kvar – kommunens portal och requireOperational behöver dem. Saknas nyckeln
-- (avtal utan delmål vid start) blir resultatet exakt som förut.
--
-- Speglas i src/core/config.ts (customerSafeConfig) och prövas i src/data/supabase/rls-parity.test.ts (kommunens contracts_public
-- är customerSafeConfig av avtalet, och nyckeln finns inte där).
--
-- Driftordning (docs/DRIFT.md, "Delmålen vid start"): 0050 och koden i valfri ordning, avtalskonfigurationen EFTER båda – koden
-- först, eftersom avsnittet progression är strikt i den äldre koden (ett okänt fält gör att avtalet inte validerar), och 0050 före
-- konfigurationen, så att kommunen aldrig ser id:n. Inga tabeller, rader, policyer eller rättigheter ändras. Idempotent (create
-- or replace) – tål att köras igen i SQL Editor.
--
-- Lås: create or replace function tar inget lås på tabellerna. Väntar en sats längre än 5 sekunder på ett lås avbryts körningen
-- (felkod 55P03) – kör då filen igen. Inställningen gäller bara den här körningen (återställs sist i filen).
set lock_timeout = '5s';
set statement_timeout = '60s';

-- Kommunens version av avtalet: utan de interna målen och mottagarna för KPI-varningarna (0026), med tomma viten (0026), utan
-- bonusens tak i öre (0039) och utan delmålen vid start (0050).
create or replace function mm.customer_safe_config(config jsonb) returns jsonb
language sql immutable set search_path = public, mm
as $$
  select case
    when jsonb_typeof(a.cfg -> 'progression') = 'object' and (a.cfg -> 'progression') ? 'goalsAchievedAtStart'
      then jsonb_set(a.cfg, '{progression}', (a.cfg -> 'progression') - 'goalsAchievedAtStart')
    else a.cfg
  end
  from (
    select case when jsonb_typeof(b.cfg -> 'bonus') = 'object' then jsonb_set(b.cfg, '{bonus}', (b.cfg -> 'bonus') - 'capOre') else b.cfg end as cfg
    from (
      select case when jsonb_typeof(c.cfg -> 'penalties') = 'object' then jsonb_set(c.cfg, '{penalties}', '{}'::jsonb) else c.cfg end as cfg
      from (
        select case
          when jsonb_typeof(config -> 'kpis') = 'array' then jsonb_set(config, '{kpis}', (
            select coalesce(jsonb_agg(case when jsonb_typeof(e.k) = 'object' then e.k - 'internalTarget' - 'notify' else e.k end order by e.ord), '[]'::jsonb)
            from jsonb_array_elements(config -> 'kpis') with ordinality as e (k, ord)))
          else config
        end as cfg
      ) c
    ) b
  ) a
$$;

reset lock_timeout;
reset statement_timeout;
