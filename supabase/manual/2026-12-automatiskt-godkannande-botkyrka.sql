-- Månadsbedömningen godkänns automatiskt den 3:e arbetsdagen i Botkyrkaavtalet (Karims beslut 2026-12-03, SPEC beslutet 2026-12-03).
--
-- Karim fick frågan "ska månadsbedömningen godkännas automatiskt varje månad, utan att coachen går igenom den?" och svarade "Ja,
-- godkänn automatiskt varje månad". På frågan när valde han "3:e arbetsdagen". Dagen står i avtalet (CLAUDE.md punkt 4):
-- progression.autoApprove = { "workingDay": 3 }. Utan nyckeln är regeln avstängd – coachen godkänner som förut. Filen skriver nyckeln i
-- produktionens avtal.
--
-- KÖRS EN GÅNG FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen ändrar avtalets konfiguration, inte schemat.
--
-- FILEN KAN INTE SE OM KODEN ÄR DRIFTSATT. Avsnittet progression är strikt i den äldre koden: med den nya nyckeln validerar avtalet
-- inte längre, och INGENTING I AVTALET GÅR ATT HANTERA (ärenden, rapporter, fakturering). Kör aldrig filen före driftsättningen.
--
-- Ordning (docs/DRIFT.md, "Månadsbedömningen godkänns automatiskt"):
--   1. Koden med det automatiska godkännandet är driftsatt (se ovan).
--   2. AI-utkasten för november är gjorda på nytt (jobbet redraft_monthly, supabase/manual/2026-12-ai-utkast-pa-nytt-november.sql)
--      och klara – inga draft_monthly- eller redraft_monthly-jobb i kön eller pågående. Filen vägrar annars.
--   3. Kontrollfilen supabase/manual/2026-12-ai-text-kallhanvisningar-kontroll.sql är körd och det som den listar är läst i appen
--      (det som inte är godkänt är ändrat där det behövs). Filen kan inte se det – kör den först.
--   4. Den här filen – UTANFÖR ARBETSTID (efter kl. 18 eller före kl. 07), så att ingen coach har en novemberbedömning öppen och
--      skriver i den. Den 3 december 2026 är redan den 3:e arbetsdagen i december: inom tio minuter (rapportjobbet) skrivs varje
--      månadsbedömning för november som fortfarande är ett utkast och klarar kontrollen upp (assessment.auto_approve_seen), och en
--      timme senare godkänns den om den inte har ändrats (granskningen 2026-12-03: en halvskriven text godkänns aldrig mitt i).
--      Huvudcoacherna får en uppgift för resten direkt.
--
-- Vad filen gör, i en transaktion:
--   - Sätter progression.autoApprove = { "workingDay": 3 } i avtalskonfigurationen för avtalet med avtalsnummer 332026110 (samma som
--     BOTKYRKA_CONFIG) – bara om nyckeln saknas. Inga andra nycklar ändras.
--   - Vägrar (ingenting ändras) om det inte finns exakt ett avtal med avtalsnumret, om avtalet saknar progressionsavsnittet, om
--     nyckeln redan har ett annat värde (någon har valt en annan dag – fråga Karim) eller om ett AI-utkast fortfarande ligger i kön
--     eller pågår (jobben draft_monthly och redraft_monthly – vänta tills de är klara, punkt 2).
--   - Skriver en rad i revisionsloggen (contract.config_updated) – bara avtalets id, nyckeln, dagen och beslutets dag. Loggradens id har
--     körningens tid, så att varje verklig ändring loggas.
-- Filen tål att köras igen: har avtalet redan nyckeln med dag 3 ändras ingenting och ingen ny rad skrivs i revisionsloggen.
--
-- Följder: filen ändrar inga månadsbedömningar själv. Rapportjobbet (var tionde minut) godkänner från dagen – status approved,
-- decided_by 'system', tidigast en timme efter körningen som först såg samma version – det som klarar kontrollen (samlad status
-- finns, inget område saknar observation, ingen AI-text utan samtycke, inga källhänvisningar, inget märkt "kontrollera", ingen
-- AI-nivå utan sitt citat i månadens mötesrapporter och anteckningar, inga personnummer och inga känsliga ord i det som kommunen
-- ser), och flyttar planen till godkänd och månadsrapporten från utkast till granskad. Inget levereras. Resten blir en uppgift till huvudcoachen på Min vecka. Bara månaden att
-- bedöma nu (november i december) – äldre utkast rörs aldrig.
--
-- Återställning (före en återställning av koden – docs/DRIFT.md): ta bort nyckeln, annars stoppar den äldre koden avtalet.
--   update public.contracts set config = config #- '{progression,autoApprove}' where contract_number = '332026110';
-- Regeln stängs av direkt. Det som redan godkänts automatiskt står kvar som godkänt (en godkänd bedömning ändras aldrig).
--
-- Kontroll efteråt:
--   select config->'progression'->'autoApprove' from public.contracts where contract_number = '332026110';      -- {"workingDay": 3}
--   select action, entity_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at desc limit 3;
-- Efter rapportjobbet (inom tio minuter) – bara antal och id:n:
--   select status, decided_by = 'system' as automatiskt, count(*) from public.monthly_assessments where month = '2026-11' group by 1, 2;
--   select details->'reasons' as orsaker, count(*) from public.audit_log where action = 'assessment.auto_approve_held'
--    and details->>'month' = '2026-11' group by 1;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
declare
  v_value jsonb;
begin
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  if not exists (select 1 from public.contracts where contract_number = '332026110' and jsonb_typeof(config->'progression') = 'object') then
    raise exception 'Avtalet har inget progressionsavsnitt (config.progression) – ingenting ändras.';
  end if;
  select config->'progression'->'autoApprove' into v_value from public.contracts where contract_number = '332026110';
  if v_value is not null and v_value is distinct from '{"workingDay": 3}'::jsonb then
    raise exception 'Avtalet har redan en annan dag för det automatiska godkännandet (progression.autoApprove = %) – ingenting ändras.', v_value;
  end if;
  if v_value is null and exists (select 1 from public.jobs where kind in ('draft_monthly', 'redraft_monthly') and status in ('queued', 'running')) then
    raise exception 'AI-utkast ligger fortfarande i kön eller pågår (draft_monthly eller redraft_monthly) – vänta tills de är klara och kör kontrollfilen först. Ingenting ändras.';
  end if;
end
$$;

with upd as (
  update public.contracts k
     set config = jsonb_set(k.config, '{progression,autoApprove}', '{"workingDay": 3}'::jsonb, true)
   where k.contract_number = '332026110'
     and jsonb_typeof(k.config->'progression') = 'object'
     and not (k.config->'progression' ? 'autoApprove')
  returning k.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-automatiskt-godkannande-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object('section', 'progression.autoApprove', 'items', 1, 'workingDay', 3, 'decision', '2026-12-03')
  from upd
on conflict (id) do nothing;

commit;
