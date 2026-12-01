-- Avvikelse vid ogiltig frånvaro över 20 % i Botkyrkaavtalet (Karims beslut 2026-11-25, SPEC §6.2 och §7.6).
--
-- KÖRS EN GÅNG FÖR HAND i produktionen efter Karims ja – aldrig automatiskt. Ingen migration: filen ändrar data i ett befintligt
-- avtal (avtalskonfigurationens regel), inte schemat.
--
-- Ordning (docs/DRIFT.md, "Ogiltig frånvaro över 20 %"):
--   1. Migration 0045 (supabase/migrations/0045_avvikelsetyp.sql) är applicerad.
--   2. Koden med regeln är driftsatt. Den äldre koden har ett strikt schema för avsnittet attendance och godtar inte nyckeln –
--      körs filen före koden kan avtalskonfigurationen inte läsas (bland annat självregistreringen slutar fungera).
--   3. Den här filen.
--
-- Vad filen gör, i en transaktion:
--   - Sätter attendance.invalidAbsenceDeviation i avtalskonfigurationen för avtalet med avtalsnummer 332026110 till
--     { "percentAbove": 20, "minSessions": 5 } – samma som BOTKYRKA_CONFIG i src/core/config.ts: över 20 % ogiltig frånvaro i en
--     kalendermånad, med minst 5 registrerade tillfällen, ger en avvikelse.
--   - Vägrar (ingenting ändras) om migration 0045 saknas, om det inte finns exakt ett avtal med avtalsnumret eller om avtalet
--     saknar avsnittet attendance.
--   - Skriver en rad i revisionsloggen (contract.config_updated) – bara nyckeln och beslutets datum, inga personuppgifter.
-- Filen tål att köras igen: har avtalet redan regeln ändras ingenting och ingen ny rad skrivs i revisionsloggen.
--
-- Återställning (före äldre kod – DRIFT.md): ta bort nyckeln först, i en egen transaktion:
--   update public.contracts set config = config #- '{attendance,invalidAbsenceDeviation}' where contract_number = '332026110';
--
-- Kontroll efteråt:
--   select config->'attendance'->'invalidAbsenceDeviation' from public.contracts where contract_number = '332026110';  -- {"minSessions": 5, "percentAbove": 20}
--   select action, entity_id, details from public.audit_log where id like 'log-franvaro-2026-11-25-%' order by occurred_at desc limit 3;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'deviations' and column_name = 'kind'
  ) then
    raise exception 'Migration 0045 (avvikelsens typ) är inte applicerad – kör den först.';
  end if;
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  if not exists (select 1 from public.contracts where contract_number = '332026110' and jsonb_typeof(config->'attendance') = 'object') then
    raise exception 'Avtalet saknar avsnittet attendance i konfigurationen – ingenting ändras.';
  end if;
end
$$;

-- Regeln i avtalskonfigurationen – bara om den saknas eller skiljer sig. Revisionsloggen bara när något ändrades (radens id har
-- körningens tid, så att varje verklig ändring loggas).
with upd as (
  update public.contracts k
     set config = jsonb_set(k.config, '{attendance,invalidAbsenceDeviation}', '{"percentAbove": 20, "minSessions": 5}'::jsonb, true)
   where k.contract_number = '332026110'
     and k.config->'attendance'->'invalidAbsenceDeviation' is distinct from '{"percentAbove": 20, "minSessions": 5}'::jsonb
  returning k.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-franvaro-2026-11-25-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object('section', 'attendance.invalidAbsenceDeviation', 'decision', '2026-11-25')
  from upd
on conflict (id) do nothing;

commit;
