-- Födelseåret för befintliga personer (Karims beslut 2026-11-25, SPEC §7.11 e och l – åldersfördelningen i statistiken).
--
-- KÖRS FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen lägger ett jobb i kön, den ändrar inte schemat.
--
-- Ordning (docs/DRIFT.md, "Statistik – kommundel och födelseår"):
--   1. Migration 0046 (supabase/migrations/0046_kommundel.sql) är applicerad.
--   2. Koden med statistiken är driftsatt (jobbet birth_year_backfill finns i src/server/jobs/registry.ts – ett jobb av ett okänt
--      slag misslyckas).
--   3. supabase/manual/2026-11-kommundelar-botkyrka.sql.
--   4. Den här filen. Cron (/api/jobs/run varje minut) tar jobbet inom en minut.
--
-- Vad filen gör, i en transaktion:
--   - Lägger jobbet job-birth_year_backfill-2026-11 (slaget birth_year_backfill, payload {}) i kön. Finns det redan rörs det inte
--     (on conflict do nothing) – inte heller om det redan har körts.
--   - Lägger tillbaka varje misslyckat jobb av slaget birth_year_backfill i kön (också fortsättningsjobben, id
--     job-birth_year_backfill-efter-<personens id>): status queued, inga försök, ingen felorsak, körs nu. Jobben är idempotenta –
--     ett födelseår som redan finns skrivs aldrig över.
--   - Skriver en rad i revisionsloggen när något lades i kön eller lades tillbaka: bara jobbens id och antal.
-- Jobbet dekrypterar personnumren på servern och sparar bara året (persons.birth_year). Inga personnummer eller år i filen, i
-- jobbets payload eller i loggen. Filen tål att köras igen: en andra körning ändrar ingenting (jobbet finns redan och inget har
-- misslyckats) och skriver ingen ny rad i loggen.
--
-- Kontroll efteråt (efter någon minut):
--   select id, status, attempts, last_error from public.jobs where kind = 'birth_year_backfill' order by created_at;  -- done
--   select count(*) from public.persons where birth_year is null and personnummer_enc <> '';                       -- bara de som inte gick att läsa
--   select details->'count', details->'skipped' from public.audit_log where action = 'person.birth_year_backfilled' order by occurred_at;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'cases' and column_name = 'home_district') then
    raise exception 'Migration 0046 (kommundel) är inte applicerad – kör den först.';
  end if;
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
end
$$;

with queued as (
  insert into public.jobs (id, kind, payload, status, attempts, run_after, last_error, created_at, created_by, finished_at)
  values ('job-birth_year_backfill-2026-11', 'birth_year_backfill', '{}'::jsonb, 'queued', 0, now(), null, now(), null, null)
  on conflict (id) do nothing
  returning id
), requeued as (
  update public.jobs j
     set status = 'queued', attempts = 0, last_error = null, run_after = now(), finished_at = null
   where j.kind = 'birth_year_backfill' and j.status = 'failed'
  returning j.id
), changed as (
  select (select array_agg(id order by id) from queued) as queued_ids, (select array_agg(id order by id) from requeued) as requeued_ids
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-fodelsear-2026-11-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'job.run_manual', 'job', 'job-birth_year_backfill-2026-11', (select id from public.contracts where contract_number = '332026110'),
       jsonb_build_object('queued', coalesce(to_jsonb(c.queued_ids), '[]'::jsonb), 'requeued', coalesce(to_jsonb(c.requeued_ids), '[]'::jsonb),
                          'count', coalesce(cardinality(c.queued_ids), 0) + coalesce(cardinality(c.requeued_ids), 0), 'decision', '2026-11-25')
  from changed c
 where c.queued_ids is not null or c.requeued_ids is not null
on conflict (id) do nothing;

commit;
