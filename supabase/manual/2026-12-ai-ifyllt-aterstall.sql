-- Återställning: det som AI-utkasten fyllt i i månadsbedömningarna blir automatiskt igen (Karims beslut 2026-12-02, granskningen).
--
-- KÖRS FÖR HAND i produktionen, och BARA om koden med beslutet 2026-12-02 (månadsbedömningen automatiskt) ska rullas tillbaka.
-- Ingen migration: filen ändrar inte schemat.
--
-- Varför: den förra koden känner inte till märkningen monthly_assessments.prefill.areas. Den visar en nivå som AI-utkastet fyllt i
-- (levelSource "ai") som "Ditt val (AI-förslag godtaget)" och AI:s ifyllda observation som vanlig text, och coachens första
-- sparning tar bort märkningen för gott (keptPrefill bygger om prefill utan områdena). Efter en ny driftsättning skulle de då räknas
-- som godtagna av coachen. Därför körs filen FÖRE den förra koden driftsätts – medan märkningen fortfarande finns.
--
-- Ordning (docs/DRIFT.md, "Månadsbedömningen fylls i från AI-utkasten …", Återställning):
--   1. Den här filen, i SQL Editor (hela filen – den tål att köras igen).
--   2. Den förra versionen av koden driftsätts.
--
-- Vad filen gör, i en transaktion, i varje månadsbedömning som INTE är godkänd och har märkningen prefill.areas:
--   - en nivå som AI-utkastet fyllt i och som coachen inte ändrat (märkt level "ai", levelSource "ai") blir progressionsnivå 0
--     automatiskt (levelSource "auto") – AI:s förslag och citat ligger kvar som förslag, coachen kan godta det som förut
--   - en observation som AI-utkastet fyllt i och som coachen inte ändrat (märkt observation "ai") blir "Ingen förändring noterad
--     denna månad." utan källor – utom under en nivå som är coachens: coachens eget val på vilken nivå som helst, också 0, eller ett
--     förslag som coachen godtog själv (Godta). Där står texten kvar – samma regel som koden (coachOwnsLevel i
--     src/core/monthly-prefill.ts, applyAiDraft och revertAiFill). En nivå som AI fyllt i har redan blivit automatisk ovan. En äldre
--     rad med en nivå men utan ursprung räknas som coachens val (levelSourceOf).
--   - märkningen prefill.areas tas bort; versionen räknas upp (ett öppet formulär får "ändrats i en annan flik")
--   - en rad i revisionsloggen (job.run_manual): bedömningarnas id:n och antal – aldrig text
-- Godkända bedömningar, coachens val, coachens text, nivåer som coachen godtog själv (Godta), samlad status, sammanfattningen och
-- planen rörs inte. Inga namn, personnummer eller texter i filen eller i loggen.
--
-- Kontroll efteråt:
--   select count(*) from public.monthly_assessments where status <> 'approved' and prefill ? 'areas';                  -- 0
--   select details->'count' from public.audit_log where action = 'job.run_manual' and entity_id = 'ai-ifyllt-aterstall';

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
declare
  r record;
  k text;
  m jsonb;
  a jsonb;
  next_areas jsonb;
  ids text[] := '{}';
begin
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  for r in
    select id, areas, prefill, version from public.monthly_assessments
     where status <> 'approved' and jsonb_typeof(prefill -> 'areas') = 'object'
     order by id
       for update
  loop
    next_areas := r.areas;
    for k, m in select key, value from jsonb_each(r.prefill -> 'areas') loop
      a := next_areas -> k;
      continue when a is null or jsonb_typeof(a) <> 'object';
      if m ->> 'level' = 'ai' and a ->> 'levelSource' = 'ai' then
        a := a || jsonb_build_object('level', 0, 'levelSource', 'auto');
      end if;
      -- Efter steget ovan är levelSource "ai" bara kvar för ett förslag som coachen godtog själv (ingen märkning för nivån). Nivån är
      -- coachens: levelSource coach eller ai, eller (äldre rad) ingen levelSource men en nivå.
      if m ->> 'observation' = 'ai'
         and not (
           a ->> 'levelSource' in ('coach', 'ai')
           or (a ->> 'levelSource' is null and jsonb_typeof(a -> 'level') = 'number')
         ) then
        a := a || jsonb_build_object('observation', 'Ingen förändring noterad denna månad.', 'observationSources', null);
      end if;
      next_areas := jsonb_set(next_areas, array[k], a);
    end loop;
    update public.monthly_assessments
       set areas = next_areas, prefill = r.prefill - 'areas', version = r.version + 1
     where id = r.id;
    ids := ids || r.id;
  end loop;
  if cardinality(ids) > 0 then
    insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
    values (
      'log-ai-ifyllt-aterstall-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system', 'job.run_manual', 'job',
      'ai-ifyllt-aterstall', (select id from public.contracts where contract_number = '332026110'),
      jsonb_build_object('assessmentIds', to_jsonb(ids), 'count', cardinality(ids), 'decision', '2026-12-02')
    )
    on conflict (id) do nothing;
  end if;
end
$$;

commit;
