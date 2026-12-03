-- AI-utkasten på nytt för månadsbedömningarna i november 2026 (Karims beslut 2026-12-02, SPEC §7.7 och §8).
--
-- KÖRS FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen lägger ett jobb i kön, den ändrar inte schemat.
--
-- Varför: novembers utkast skrevs 2026-12-01 med den gamla instruktionen (ai_runs ai-auto-<ärende>-2026-11) – texten hänvisar till
-- anteckningar och mötesrapporter med datum, och kartläggningen fanns inte med i underlaget. Med den nya koden skrivs utkastet också
-- in automatiskt i bedömningen.
--
-- Ordning (docs/DRIFT.md, "AI-utkasten på nytt för en månad"):
--   1. Koden med beslutet 2026-12-02 är driftsatt (jobbet redraft_monthly finns i src/server/jobs/registry.ts – ett jobb av ett okänt
--      slag misslyckas).
--   2. Den här filen. Cron (/api/jobs/run varje minut) tar jobbet inom en minut. Jobbet lägger ett nytt AI-utkast (draft_monthly) per
--      månadsbedömning i november som inte är godkänd och där deltagaren har samtycke till AI, en minut isär. De nya körningarna får id
--      ai-redo-<ärende>-2026-11-r1 – de krockar aldrig med de gamla (ai-auto-<ärende>-2026-11), som ligger kvar.
--
-- Vad jobben gör i varje bedömning som inte är godkänd:
--   - AI:s utkast (observation per område, sammanfattning, plan, nivåförslag med citat) ersätts med det nya.
--   - En observation som fortfarande är den automatiska texten, tom eller exakt förra AI-utkastets text får den nya texten, märkt
--     "Ifyllt automatiskt från AI-utkastet – kontrollera" och med källorna (internt).
--   - NIVÅN: AI:s nivåförslag 1–3 med kontrollerat citat skrivs in i nivån (levelSource "ai", märkt) där både nivån och observationen
--     fortfarande är AI:s (nivån automatisk 0 eller ett tidigare ifyllt förslag, observationen inte coachens text); utan förslag blir en
--     sådan nivå automatisk 0 igen. Coachens egen text, coachens val, ett förslag som coachen godtog själv, texten under en nivå som
--     coachen valt (också 0) eller godtagit, samlad status, nästa steg och godkända bedömningar rörs aldrig.
--   - Ett nytt utkast som hänvisar till underlaget ("Enligt anteckningen …") fylls inte i och ingen text skrivs om (samordnarens beslut
--     2026-12-03): förra utkastets ifyllda text, nivå, sammanfattning och plan som coachen inte rört blir automatiska igen, och utkastet
--     står kvar som förslag märkt "Inte ifyllt automatiskt – kontrollera".
--   - Andra månader med gamla utkast som inte är godkända: kör filen med en annan månad (docs/DRIFT.md).
--   - Återställning: supabase/manual/2026-12-ai-ifyllt-aterstall.sql FÖRE den förra koden (docs/DRIFT.md).
--   - Revisionsloggen: assessment.ai_redraft (en rad per avtal: ärendenas id och antal), assessment.ai_applied och
--     assessment.ai_needs_review (per bedömning: områdenas nycklar och antal) – aldrig text.
--
-- Vad filen gör, i en transaktion:
--   - Lägger jobbet job-redraft_monthly-2026-11-r1 (slaget redraft_monthly, payload {"month":"2026-11","run":"r1"}) i kön. Finns det
--     redan rörs det inte (on conflict do nothing) – inte heller om det redan har körts. Ska utkasten göras om en gång till: byt r1 mot
--     r2 på alla tre ställena nedan (id, payload och loggradens id) – en ny etikett ger nya körningar.
--   - Lägger tillbaka jobbet i kön om det har misslyckats: status queued, inga försök, ingen felorsak, körs nu. Jobbet är idempotent –
--     ett utkast som redan lagts för etiketten läggs aldrig en gång till.
--   - Skriver en rad i revisionsloggen när något lades i kön eller lades tillbaka: bara jobbets id.
-- Inga namn, personnummer eller texter i filen, i jobbets payload eller i loggen. Filen tål att köras igen.
--
-- Kontroll efteråt (efter några minuter):
--   select id, status, attempts, last_error from public.jobs where kind = 'redraft_monthly';                              -- done
--   select status, count(*) from public.jobs where id like 'job-draft_monthly-redo-%-2026-11-r1' group by status;          -- done
--   select status, count(*) from public.ai_runs where id like 'ai-redo-%-2026-11-r1' group by status;                      -- succeeded
--   select details->'count' from public.audit_log where action = 'assessment.ai_redraft' and entity_id = 'job-redraft_monthly-2026-11-r1';
--   select count(*) from public.audit_log where action = 'assessment.ai_applied' and details->>'month' = '2026-11';

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
begin
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
end
$$;

with queued as (
  insert into public.jobs (id, kind, payload, status, attempts, run_after, last_error, created_at, created_by, finished_at)
  values ('job-redraft_monthly-2026-11-r1', 'redraft_monthly', '{"month":"2026-11","run":"r1"}'::jsonb, 'queued', 0, now(), null, now(), null, null)
  on conflict (id) do nothing
  returning id
), requeued as (
  update public.jobs j
     set status = 'queued', attempts = 0, last_error = null, run_after = now(), finished_at = null
   where j.id = 'job-redraft_monthly-2026-11-r1' and j.status = 'failed'
  returning j.id
), changed as (
  select (select array_agg(id order by id) from queued) as queued_ids, (select array_agg(id order by id) from requeued) as requeued_ids
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-ai-utkast-pa-nytt-2026-11-r1-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'job.run_manual', 'job', 'job-redraft_monthly-2026-11-r1', (select id from public.contracts where contract_number = '332026110'),
       jsonb_build_object('queued', coalesce(to_jsonb(c.queued_ids), '[]'::jsonb), 'requeued', coalesce(to_jsonb(c.requeued_ids), '[]'::jsonb),
                          'count', coalesce(cardinality(c.queued_ids), 0) + coalesce(cardinality(c.requeued_ids), 0), 'decision', '2026-12-02')
  from changed c
 where c.queued_ids is not null or c.requeued_ids is not null
on conflict (id) do nothing;

commit;
