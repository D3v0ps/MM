-- Månadsrapportens avsnitt 4 bara nivå 3 i Botkyrkaavtalet (Karims beslut 2026-12-02, SPEC beslutet 2026-12-02 – månadsrapporten).
--
-- "I progressions månadsrapporten ska det inte finnas med delmål som inte är uppnådda. Vi behöver inte skriva dem. Bara det som är
-- uppnått." På frågan vilka områden som ska visas: "Bara nivå 3". Gränsen står i avtalet (CLAUDE.md punkt 4):
-- progression.reportFromLevel = 3. Utan nyckeln visar månadsrapporten alla områden, som före beslutet – filen skriver nyckeln i
-- produktionens avtal.
--
-- KÖRS EN GÅNG FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen ändrar avtalets konfiguration, inte schemat.
--
-- Ordning (docs/DRIFT.md, "Månadsrapportens innehåll"):
--   1. Koden med progression.reportFromLevel är driftsatt. Den äldre koden validerar avtalskonfigurationen strikt (avsnittet
--      progression godtar inga okända nycklar) – körs filen före koden kan avtalet inte läsas (src/core/config.ts) och appen stannar
--      för avtalet. Filen kan inte se om koden är driftsatt.
--   2. Den här filen.
--
-- Vad filen gör, i en transaktion:
--   - Sätter progression.reportFromLevel = 3 i avtalskonfigurationen för avtalet med avtalsnummer 332026110 (samma som
--     BOTKYRKA_CONFIG) – bara om nyckeln saknas. Inga andra nycklar ändras.
--   - Vägrar (ingenting ändras) om det inte finns exakt ett avtal med avtalsnumret, om avtalet saknar progressionsavsnittet eller om
--     nyckeln redan har ett annat värde (någon har valt en annan gräns – fråga Karim).
--   - Skriver en rad i revisionsloggen (contract.config_updated) – bara avtalets id, nyckeln och beslutets dag. Loggradens id har
--     körningens tid, så att varje verklig ändring loggas.
-- Filen tål att köras igen: har avtalet redan nyckeln med värdet 3 ändras ingenting och ingen ny rad skrivs i revisionsloggen.
--
-- Följder: månadsrapporter som inte är levererade (utkast, granskade, godkända) visar bara områdena på nivå 3 direkt. Levererade
-- rapporter visas från sin ögonblicksbild (reports.snapshot) och ändras inte. Inga rader i reports, monthly_assessments eller andra
-- tabeller ändras. Månadsbedömningen, beställarrapporten och resultatfilen räknar som förut.
--
-- Återställning (före en återställning av koden – docs/DRIFT.md): ta bort nyckeln, annars stoppar den äldre koden avtalet.
--   update public.contracts set config = config #- '{progression,reportFromLevel}' where contract_number = '332026110';
-- Månadsrapporten visar då alla områden igen, som före filen.
--
-- Kontroll efteråt:
--   select config->'progression'->'reportFromLevel' from public.contracts where contract_number = '332026110';          -- 3
--   select action, entity_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at desc limit 3;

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
  select config->'progression'->'reportFromLevel' into v_value from public.contracts where contract_number = '332026110';
  if v_value is not null and v_value is distinct from '3'::jsonb then
    raise exception 'Avtalet har redan en annan gräns för månadsrapportens progression (progression.reportFromLevel = %) – ingenting ändras.', v_value;
  end if;
end
$$;

with upd as (
  update public.contracts k
     set config = jsonb_set(k.config, '{progression,reportFromLevel}', '3'::jsonb, true)
   where k.contract_number = '332026110'
     and jsonb_typeof(k.config->'progression') = 'object'
     and not (k.config->'progression' ? 'reportFromLevel')
  returning k.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-manadsrapport-progression-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object('section', 'progression.reportFromLevel', 'items', 1, 'decision', '2026-12-02')
  from upd
on conflict (id) do nothing;

commit;
