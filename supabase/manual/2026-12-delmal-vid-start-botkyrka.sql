-- Delmålen vid start i Botkyrkaavtalet (Karims beslut 2026-12-02, SPEC beslutet 2026-12-02 om delmålen vid start).
--
-- "Så fort vi har startat en deltagare, bocka i individuell plan och förbättrade handlingar direkt automatiskt. Det är det vi går
-- igenom på det mötet." Avtalets delmål vid start (contracts.config → progression.goalsAchievedAtStart) blir Uppnått med källan
-- auto och startdatumet när insatsen startar. Botkyrka: pg-c-bot-26 (Genomförd individuell plan), pg-c-bot-20 (Har ett uppdaterat
-- CV) och pg-c-bot-21 (Har ett personligt brev).
--
-- KÖRS EN GÅNG FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen ändrar avtalets konfiguration och fyller i
-- befintliga ärenden (data), inte schemat.
--
-- FILEN KAN INTE SE OM KODEN ÄR DRIFTSATT. Avsnittet progression är strikt i den äldre koden: med den nya nyckeln validerar avtalet
-- inte längre, och INGENTING I AVTALET GÅR ATT HANTERA (ärenden, rapporter, fakturering). Kör aldrig filen före driftsättningen.
--
-- Ordning (docs/DRIFT.md, "Delmålen vid start"):
--   1. Koden med delmålen vid start är driftsatt (se ovan).
--   2. Migration 0050 (supabase/migrations/0050_delmal_vid_start.sql) är applicerad – kommunens version av avtalet saknar då
--      nyckeln. Filen vägrar annars.
--   3. Karim har svarat på SPEC §13 fråga 42 (ska den interna månadsrapporten räkna delmålen vid start?). Filen är densamma
--      oavsett svaret: den fyller i med källan auto (regelns rad – systemet, inte en människa). Vill Karim att ärenden som saknar
--      ett delmål ska räknas som de som coacherna kryssat i, kryssar coachen i dem i appen före filen (källan manual, med datum) –
--      filen hoppar då över dem. Ska automatiskt uppnådda delmål räknas i månadsrapporten ändras koden först (§7.11 l).
--   4. Den här filen. Utan den är regeln avstängd i produktionen: koden gör ingenting nytt förrän nyckeln finns i avtalet.
--
-- Vad filen gör, i en transaktion:
--   - Vägrar (ingenting ändras) om 0050 saknas, om det inte finns exakt ett avtal med avtalsnummer 332026110, om avtalet saknar
--     avsnittet progression, om nyckeln redan står med andra delmål (någon har ändrat listan – fråga Karim), om något av de tre
--     delmålen saknas i avtalet eller är inaktiverat, eller om delmålen inte räknas mot punkterna (pg-c-bot-26 mot
--     individuell_plan, pg-c-bot-20 och pg-c-bot-21 mot ansokningshandlingar – annars fyller de inte punkterna: fråga Karim).
--   - Sätter progression.goalsAchievedAtStart = ["pg-c-bot-26", "pg-c-bot-20", "pg-c-bot-21"] i avtalet – bara om nyckeln saknas.
--     En rad contract.config_updated i revisionsloggen (avsnittet, antalet och beslutets datum; loggradens id har körningens tid).
--   - Ärenden som HAR STARTAT (pågående och pausade, startdatum i dag eller tidigare, Stockholmstid) och som inte redan har
--     case_progress_goal.start_done: varje delmål som saknar Uppnått blir Uppnått som regeln gör det – källan auto, set_by
--     'system', dagen = ärendets start_date, id cpg-<ärendets id>-<delmålets id>, inget underlag. Tränar blir Uppnått (villkorat på
--     status = 'training'); saknas raden läggs den till. Uppnått – av en människa eller automatiskt – rörs aldrig. Ett delmål som
--     en coach medvetet ångrat (en rad case_progress_goal.undone i ärendet) fylls aldrig i. Urvalet är läget, inte fasta
--     ärendenummer: också ett ärende som startade efter driftsättningen men före filen kommer med.
--     En rad case_progress_goal.achieved per delmål (caseId, goalId, achievedOn, source auto, reason start, from) och en rad
--     case_progress_goal.start_done per ärende (goalIds = de som fylldes i, keptGoalIds = de som redan var uppnådda) – som koden
--     skriver, med backfill: true. start_done säger att steget är gjort: utan den skulle en senare ändring av startdatumet till en
--     dag efter i dag få koden att sätta avtalets delmål igen när dagen kommer – också ett delmål som coachen ångrat.
--   - Ärenden vars startdatum INTE HAR KOMMIT (pågående och pausade, startdatum efter i dag) och som saknar markering: en rad
--     case_progress_goal.start_deferred (caseId, startDate) – samma som koden skriver när insatsen startas med ett startdatum
--     efter i dag. Rapportjobbet (ensureStartGoals) sätter delmålen med startdatumet när dagen kommer. Ingen start_done.
--   - Avslutade ärenden och ärenden som inte har startat (Starta insatsen sätter delmålen) lämnas.
--   - Revisionsloggen får bara id:n, datum och beslutets datum – aldrig delmålens namn eller personuppgifter.
-- Filen tål att köras igen: en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen.
--
-- Progression och resultat: ett ifyllt delmål kan göra punkten Genomförd individuell plan uppfylld. Rapportjobbet prövar
-- förslagen inom tio minuter – är de andra villkoren för steg 1 uppfyllda (närvaron, två godkända månadsbedömningar och alla fyra
-- punkter) blir det ett FÖRSLAG som coachen granskar. Inget skickas, godkänns eller faktureras.
--
-- Först – vad ändras? (ändrar ingenting; Läget 2026-12-02: BOT-26-0019 och BOT-26-0026 saknar pg-c-bot-26):
--   select k.case_number, k.start_date, g.goal_id, x.status as now_status
--     from public.cases k
--     join public.contracts ct on ct.id = k.contract_id and ct.contract_number = '332026110'
--     cross join (values ('pg-c-bot-26'), ('pg-c-bot-20'), ('pg-c-bot-21')) as g (goal_id)
--     left join public.case_progress_goals x on x.case_id = k.id and x.goal_id = g.goal_id
--    where k.status in ('active', 'paused') and k.start_date is not null
--      and (x.status is null or x.status = 'training')
--      and not exists (select 1 from public.audit_log a where a.entity = 'case' and a.entity_id = k.id and a.action = 'case_progress_goal.start_done')
--      and not exists (select 1 from public.audit_log a where a.action = 'case_progress_goal.undone' and a.details->>'caseId' = k.id and a.details->>'goalId' = g.goal_id)
--    order by k.case_number, g.goal_id;
--   (startdatum efter i dag: får bara start_deferred nu – delmålen sätts av jobbet på startdatumet)
--
-- Återställning (före en återställning av koden – docs/DRIFT.md): ta bort nyckeln ur avtalet FÖRST, i en egen transaktion:
--   update public.contracts set config = config #- '{progression,goalsAchievedAtStart}' where contract_number = '332026110';
-- (med en rad contract.config_updated). Raderna som fylldes i står kvar som Uppnått (automatiskt) och ändras av coachen som vanligt.
--
-- Kontroll efteråt:
--   select config->'progression'->'goalsAchievedAtStart' from public.contracts where contract_number = '332026110';   -- de tre id:na
--   select k.case_number, g.goal_id, g.status, g.source, g.achieved_on = k.start_date as on_start
--     from public.cases k join public.case_progress_goals g on g.case_id = k.id and g.goal_id in ('pg-c-bot-26', 'pg-c-bot-20', 'pg-c-bot-21')
--     join public.contracts ct on ct.id = k.contract_id and ct.contract_number = '332026110'
--    where k.status in ('active', 'paused') order by 1, 2;
--     (varje startat ärende har de tre delmålen som achieved – manual där coachen satte dem, annars auto med startdatumet – utom ett
--      delmål som en coach medvetet ångrat)
--   select action, count(*) from public.audit_log where id like 'log-delmal-vid-start-2026-12-02-%' group by 1 order by 1;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
declare
  goals constant text[] := array['pg-c-bot-26', 'pg-c-bot-20', 'pg-c-bot-21'];
  cid text;
  cfg jsonb;
begin
  -- 0050 först: kommunens version av avtalet tar bort nyckeln (annars ser kommunen delmålens id:n i contracts_public).
  if to_regprocedure('mm.customer_safe_config(jsonb)') is null then
    raise exception 'Migration 0050 (delmålen vid start) är inte applicerad – kör den först.';
  end if;
  if (mm.customer_safe_config('{"progression": {"goalsAchievedAtStart": ["x"]}}'::jsonb) -> 'progression') ? 'goalsAchievedAtStart' then
    raise exception 'Migration 0050 (delmålen vid start) är inte applicerad – kör den först.';
  end if;
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  select id, config into cid, cfg from public.contracts where contract_number = '332026110';
  if jsonb_typeof(cfg -> 'progression') is distinct from 'object' then
    raise exception 'Avtalet med avtalsnummer 332026110 saknar avsnittet progression – ingenting ändras.';
  end if;
  if (cfg -> 'progression') ? 'goalsAchievedAtStart'
     and cfg -> 'progression' -> 'goalsAchievedAtStart' is distinct from to_jsonb(goals) then
    raise exception 'Avtalet har redan andra delmål vid start – ingenting ändras. Fråga Karim.';
  end if;
  if (select count(*) from public.progress_goals where contract_id = cid and id = any (goals) and active) <> 3 then
    raise exception 'Delmålen pg-c-bot-26, pg-c-bot-20 och pg-c-bot-21 ska finnas och vara aktiva i avtalet med avtalsnummer 332026110 – ingenting ändras.';
  end if;
  if exists (
    select 1 from public.progress_goals
     where contract_id = cid
       and ((id = 'pg-c-bot-26' and not ('individuell_plan' = any (step_items)))
         or (id in ('pg-c-bot-20', 'pg-c-bot-21') and not ('ansokningshandlingar' = any (step_items))))
  ) then
    raise exception 'Delmålen räknas inte mot punkterna individuell plan och förbättrade ansökningshandlingar – ingenting ändras. Fråga Karim.';
  end if;
end
$$;

-- 1. Avtalets delmål vid start – bara om nyckeln saknas. Revisionsloggen bara när något ändrades.
with upd as (
  update public.contracts k
     set config = jsonb_set(k.config, '{progression,goalsAchievedAtStart}', '["pg-c-bot-26", "pg-c-bot-20", "pg-c-bot-21"]'::jsonb, true)
   where k.contract_number = '332026110'
     and not ((k.config -> 'progression') ? 'goalsAchievedAtStart')
  returning k.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-delmal-vid-start-2026-12-02-config-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object('section', 'progression.goalsAchievedAtStart', 'items', 3, 'decision', '2026-12-02')
  from upd
on conflict (id) do nothing;

-- 2. Ärenden som har startat: delmålen som saknar Uppnått fylls i som regeln gör det, och steget markeras som gjort.
with started as (
  select k.id as case_id, k.contract_id, k.start_date
    from public.cases k
    join public.contracts ct on ct.id = k.contract_id and ct.contract_number = '332026110'
   where k.status in ('active', 'paused') and k.start_date is not null
     and k.start_date <= (now() at time zone 'Europe/Stockholm')::date
     and not exists (select 1 from public.audit_log a where a.entity = 'case' and a.entity_id = k.id and a.action = 'case_progress_goal.start_done')
), pairs as (
  select s.case_id, s.contract_id, s.start_date, g.goal_id, x.status as now_status,
         exists (
           select 1 from public.audit_log a
            where a.action = 'case_progress_goal.undone' and a.details ->> 'caseId' = s.case_id and a.details ->> 'goalId' = g.goal_id
         ) as undone
    from started s
    cross join (values ('pg-c-bot-26'), ('pg-c-bot-20'), ('pg-c-bot-21')) as g (goal_id)
    left join public.case_progress_goals x on x.case_id = s.case_id and x.goal_id = g.goal_id
), up as (
  update public.case_progress_goals x
     set status = 'achieved', source = 'auto', achieved_on = p.start_date, evidence_kind = null, evidence_id = null, set_by = 'system', set_at = now()
    from pairs p
   where p.now_status = 'training' and not p.undone and x.case_id = p.case_id and x.goal_id = p.goal_id and x.status = 'training'
  returning x.id, x.case_id, x.contract_id, x.goal_id, p.start_date, 'training'::text as from_state
), ins as (
  insert into public.case_progress_goals (id, case_id, contract_id, goal_id, status, source, achieved_on, evidence_kind, evidence_id, set_by, set_at)
  select 'cpg-' || p.case_id || '-' || p.goal_id, p.case_id, p.contract_id, p.goal_id, 'achieved', 'auto', p.start_date, null, null, 'system', now()
    from pairs p
   where p.now_status is null and not p.undone
  on conflict do nothing
  returning id, case_id, contract_id, goal_id, achieved_on as start_date, 'none'::text as from_state
), achieved as (
  select * from up
  union all
  select * from ins
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-delmal-vid-start-2026-12-02-' || a.id, now(), 'system', 'case_progress_goal.achieved', 'case_progress_goal', a.id, a.contract_id,
       jsonb_build_object('caseId', a.case_id, 'goalId', a.goal_id, 'achievedOn', a.start_date, 'source', 'auto', 'reason', 'start', 'from', a.from_state,
                          'decision', '2026-12-02', 'backfill', true)
  from achieved a
union all
select 'log-delmal-vid-start-2026-12-02-done-' || s.case_id, now(), 'system', 'case_progress_goal.start_done', 'case', s.case_id, s.contract_id,
       jsonb_build_object('caseId', s.case_id, 'startDate', s.start_date,
                          'goalIds', coalesce((select jsonb_agg(a.goal_id order by a.goal_id) from achieved a where a.case_id = s.case_id), '[]'::jsonb),
                          'automatic', true, 'decision', '2026-12-02', 'backfill', true)
       || coalesce((select jsonb_build_object('keptGoalIds', jsonb_agg(p.goal_id order by p.goal_id)) from pairs p
                     where p.case_id = s.case_id and p.now_status = 'achieved' having count(*) > 0), '{}'::jsonb)
  from started s
on conflict (id) do nothing;

-- 3. Ärenden vars startdatum inte har kommit: steget väntar till startdatumet (rapportjobbet sätter delmålen den dagen).
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-delmal-vid-start-2026-12-02-deferred-' || k.id || '-' || k.start_date::text, now(), 'system', 'case_progress_goal.start_deferred', 'case', k.id,
       k.contract_id, jsonb_build_object('caseId', k.id, 'startDate', k.start_date)
  from public.cases k
  join public.contracts ct on ct.id = k.contract_id and ct.contract_number = '332026110'
 where k.status in ('active', 'paused') and k.start_date is not null
   and k.start_date > (now() at time zone 'Europe/Stockholm')::date
   and not exists (
     select 1 from public.audit_log a
      where a.entity = 'case' and a.entity_id = k.id
        and a.action in ('case_progress_goal.start_pending', 'case_progress_goal.start_deferred', 'case_progress_goal.start_done')
   )
on conflict (id) do nothing;

commit;
