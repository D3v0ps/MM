-- Kommundelar och åldersgrupper i Botkyrkaavtalet (Karims beslut 2026-11-25, SPEC §6.2 och §7.11 e och l).
--
-- KÖRS EN GÅNG FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen ändrar avtalskonfigurationen (data), inte
-- schemat.
--
-- Ordning (docs/DRIFT.md, "Statistik – kommundel och födelseår"):
--   1. Migration 0046 (supabase/migrations/0046_kommundel.sql) är applicerad.
--   2. Koden med statistiken är driftsatt. Den äldre koden validerar avtalet strikt (zod strictObject) och skulle vägra ett avtal
--      med de nya nycklarna – därför efter koden, och vid återställning tas nycklarna bort FÖRE den äldre koden.
--   3. Den här filen.
--   4. supabase/manual/2026-11-fodelsear.sql (födelseåret för befintliga personer).
--
-- Vad filen gör, i en transaktion:
--   - Sätter avsnittet districts i avtalet med avtalsnummer 332026110: områdena Norra Botkyrka, Södra Botkyrka och Utanför
--     Botkyrka (i den ordningen) och tio kommundelar – samma som BOTKYRKA_CONFIG.districts i src/core/config.ts.
--   - Sätter statistics.ageGroups (18–24, 25–29, 30–39, 40–49, 50–59, 60 år och äldre) – samma som BOTKYRKA_CONFIG. Avsnittets
--     övriga nycklar (onRequestMaxPerYear och free) står kvar.
--   - Vägrar (ingenting ändras) om migration 0046 saknas, om avtalet inte finns exakt en gång eller om avsnittet statistics saknas.
--   - Skriver en rad i revisionsloggen (contract.config_updated) när något ändrades – bara avsnitten och antal, inga namn.
-- Filen tål att köras igen: när avtalet redan har värdena ändras ingenting och ingen ny rad skrivs i revisionsloggen. Har någon
-- ändrat värdena för hand återställer filen dem och loggar det med en ny rad.
--
-- Kontroll efteråt:
--   select config->'districts', config->'statistics' from public.contracts where contract_number = '332026110';
--   select details from public.audit_log where id like 'log-kommundelar-2026-11-25-%' order by occurred_at;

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
  if not exists (select 1 from public.contracts where contract_number = '332026110' and jsonb_typeof(config->'statistics') = 'object') then
    raise exception 'Avtalet saknar avsnittet statistics.';
  end if;
end
$$;

with v as (
  select
    '{
      "regions": [
        {"key": "norra", "label": "Norra Botkyrka"},
        {"key": "sodra", "label": "Södra Botkyrka"},
        {"key": "utanfor", "label": "Utanför Botkyrka"}
      ],
      "items": [
        {"key": "alby", "label": "Alby", "region": "norra"},
        {"key": "fittja", "label": "Fittja", "region": "norra"},
        {"key": "hallunda", "label": "Hallunda", "region": "norra"},
        {"key": "norsborg", "label": "Norsborg", "region": "norra"},
        {"key": "grodinge", "label": "Grödinge", "region": "sodra"},
        {"key": "storvreten", "label": "Storvreten", "region": "sodra"},
        {"key": "tullinge", "label": "Tullinge", "region": "sodra"},
        {"key": "tumba", "label": "Tumba", "region": "sodra"},
        {"key": "varsta", "label": "Vårsta", "region": "sodra"},
        {"key": "utanfor_botkyrka", "label": "Utanför Botkyrka", "region": "utanfor"}
      ]
    }'::jsonb as districts,
    '[
      {"label": "18–24", "min": 18, "max": 24},
      {"label": "25–29", "min": 25, "max": 29},
      {"label": "30–39", "min": 30, "max": 39},
      {"label": "40–49", "min": 40, "max": 49},
      {"label": "50–59", "min": 50, "max": 59},
      {"label": "60 år och äldre", "min": 60}
    ]'::jsonb as age_groups
), upd as (
  update public.contracts k
     set config = jsonb_set(jsonb_set(k.config, '{districts}', v.districts, true), '{statistics,ageGroups}', v.age_groups, true)
    from v
   where k.contract_number = '332026110'
     and (k.config->'districts' is distinct from v.districts or k.config->'statistics'->'ageGroups' is distinct from v.age_groups)
  returning k.id, v.districts, v.age_groups
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-kommundelar-2026-11-25-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object(
         'section', 'districts, statistics.ageGroups',
         'regions', jsonb_array_length(upd.districts->'regions'),
         'items', jsonb_array_length(upd.districts->'items'),
         'ageGroups', jsonb_array_length(upd.age_groups),
         'decision', '2026-11-25'
       )
  from upd
on conflict (id) do nothing;

commit;
