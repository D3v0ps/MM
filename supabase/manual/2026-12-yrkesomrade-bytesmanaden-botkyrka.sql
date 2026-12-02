-- Byte av yrkesområde från bytesmånaden i Botkyrkaavtalet (Karims beslut 2026-12-02, SPEC beslutet 2026-12-02 och §7.15).
--
-- "Vi har bytt yrkesområden på vissa deltagare, det står att det justeras i fakturan från och med januari, vi vill att det ska
-- faktureras / ändras redan i december." Regeln står i avtalet (CLAUDE.md punkt 4): billing.areaChangeFrom = "change_month"
-- (bytesmånaden) eller "next_month" (månaden efter). Filen skriver nyckeln i produktionens avtal, så att regeln läses ur
-- avtalskonfigurationen och inte bara ur standarden i koden (DEFAULT_AREA_CHANGE_FROM) och i databasen (mm.area_change_effective_month).
--
-- KÖRS EN GÅNG FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen ändrar avtalets konfiguration, inte schemat.
--
-- Ordning (docs/DRIFT.md, "Byte av yrkesområde från bytesmånaden"):
--   1. Migration 0049 (supabase/migrations/0049_yrkesomrade_bytesmanaden.sql).
--   2. Koden med billing.areaChangeFrom är driftsatt. Den äldre koden validerar avtalskonfigurationen strikt och känner inte
--      nyckeln – körs filen före koden kan avtalet inte läsas (src/core/config.ts) och appen stannar för avtalet.
--   3. Den här filen.
--
-- Ingen omräkning: värdet är detsamma som standarden när nyckeln saknas, så varje byte har redan rätt månad efter 0049 –
-- case_area_changes rörs inte och mm.area_change_effective_month svarar som förut.
--
-- Vad filen gör, i en transaktion:
--   - Sätter billing.areaChangeFrom = "change_month" i avtalskonfigurationen för avtalet med avtalsnummer 332026110 (samma som
--     BOTKYRKA_CONFIG) – bara om nyckeln saknas. Inga andra nycklar ändras.
--   - Vägrar (ingenting ändras) om 0049 saknas, om det inte finns exakt ett avtal med avtalsnumret, om avtalet saknar
--     faktureringsavsnittet eller om nyckeln redan har ett annat värde (någon har valt regeln – ändras den måste 0049 köras igen,
--     fråga Karim).
--   - Skriver en rad i revisionsloggen (contract.config_updated) – bara avtalets id, nyckeln och beslutets dag. Loggradens id har
--     körningens tid, så att varje verklig ändring loggas.
-- Filen tål att köras igen: har avtalet redan nyckeln ändras ingenting och ingen ny rad skrivs i revisionsloggen.
--
-- Återställning (före en återställning av koden – docs/DRIFT.md): ta bort nyckeln, annars stoppar den äldre koden avtalet.
--   update public.contracts set config = config #- '{billing,areaChangeFrom}' where contract_number = '332026110';
-- Regeln är då standarden – bytesmånaden – som före filen.
--
-- Kontroll efteråt:
--   select config->'billing'->'areaChangeFrom' from public.contracts where contract_number = '332026110';            -- "change_month"
--   select action, entity_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at desc limit 3;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
declare
  v_value jsonb;
begin
  -- 0049 först: databasen läser regeln ur avtalet.
  if to_regprocedure('mm.area_change_effective_month(text, timestamptz)') is null then
    raise exception 'Migration 0049 (byte av yrkesområde från bytesmånaden) är inte applicerad – kör den först.';
  end if;
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  if not exists (select 1 from public.contracts where contract_number = '332026110' and jsonb_typeof(config->'billing') = 'object') then
    raise exception 'Avtalet har inget faktureringsavsnitt (config.billing) – ingenting ändras.';
  end if;
  select config->'billing'->'areaChangeFrom' into v_value from public.contracts where contract_number = '332026110';
  if v_value is not null and v_value is distinct from '"change_month"'::jsonb then
    raise exception 'Avtalet har redan en annan regel för byte av yrkesområde (billing.areaChangeFrom = %) – ingenting ändras.', v_value;
  end if;
end
$$;

with upd as (
  update public.contracts k
     set config = jsonb_set(k.config, '{billing,areaChangeFrom}', '"change_month"'::jsonb, true)
   where k.contract_number = '332026110'
     and jsonb_typeof(k.config->'billing') = 'object'
     and not (k.config->'billing' ? 'areaChangeFrom')
  returning k.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-yrkesomrade-bytesmanaden-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object('section', 'billing.areaChangeFrom', 'items', 1, 'decision', '2026-12-02')
  from upd
on conflict (id) do nothing;

commit;
