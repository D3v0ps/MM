-- Fakturera från planerat startdatum i Botkyrkaavtalet (Karims beslut 2026-11-25, SPEC §6.2 och §7.15).
--
-- "vi kan fakturera för deltagare som är inskrivna hos oss även fast de inte har startats – vi har fått beställning så vi har rätt
-- till det". En bekräftad beställning faktureras med veckomodellen från planerat startdatum i orderbekräftelsen till starten eller
-- avslutet. Veckorna märks "Ej startad – från planerat startdatum" på fakturaunderlaget och får kontrollen Ingen närvaro, som
-- ekonomen godkänner innan fakturan skapas (src/core/billing.ts).
--
-- KÖRS EN GÅNG FÖR HAND i produktionen efter Karims ja – aldrig automatiskt. Ingen migration: filen ändrar avtalets konfiguration,
-- inte schemat.
--
-- Ordning (docs/DRIFT.md, "Fakturera från planerat startdatum och uteblivet första möte"):
--   1. Migration 0047 (supabase/migrations/0047_giltig_franvaro_fore_motet.sql).
--   2. Koden med billing.billFromPlannedStart är driftsatt. Den äldre koden validerar avtalskonfigurationen strikt och känner inte
--      nyckeln – körs filen före koden kan avtalet inte läsas (src/core/config.ts) och appen stannar för avtalet.
--   3. Den här filen.
--
-- Påslaget gäller bakåt: veckor före starten i bekräftade beställningar – också i månader som redan är fakturerade – kommer med på
-- underlaget från och med nästa beräkning. En månad som redan har en skapad faktura får veckorna på en tilläggsfaktura för samma
-- månad. Ekonomen godkänner varje sådan vecka (Ingen närvaro) innan den faktureras. Avslutade ärenden som aldrig startade räknas
-- till och med slut- eller avslutsdagen.
--
-- Vad filen gör, i en transaktion:
--   - Sätter billing.billFromPlannedStart = true i avtalskonfigurationen för avtalet med avtalsnummer 332026110 (samma som
--     BOTKYRKA_CONFIG). Inga andra nycklar ändras.
--   - Vägrar (ingenting ändras) om det inte finns exakt ett avtal med avtalsnumret eller om avtalet saknar faktureringsavsnittet.
--   - Skriver en rad i revisionsloggen (contract.config_updated) – bara avtalets id, nyckeln och beslutets dag. Loggradens id har
--     körningens tid, så att varje verklig ändring loggas.
-- Filen tål att köras igen: har avtalet redan nyckeln ändras ingenting och ingen ny rad skrivs i revisionsloggen.
--
-- Återställning: sätt nyckeln till false (samma sats med 'false'::jsonb) – faktureringen räknar då från startdatumet som förut.
-- Veckor som redan står på en skapad faktura ligger kvar där (de får kontrollen "Inte längre debiterbar" och krediteras).
--
-- Kontroll efteråt:
--   select config->'billing'->'billFromPlannedStart' from public.contracts where contract_number = '332026110';      -- true
--   select action, entity_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at desc limit 3;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
begin
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  if not exists (select 1 from public.contracts where contract_number = '332026110' and jsonb_typeof(config->'billing') = 'object') then
    raise exception 'Avtalet har inget faktureringsavsnitt (config.billing) – ingenting ändras.';
  end if;
end
$$;

with upd as (
  update public.contracts k
     set config = jsonb_set(k.config, '{billing,billFromPlannedStart}', 'true'::jsonb, true)
   where k.contract_number = '332026110'
     and jsonb_typeof(k.config->'billing') = 'object'
     and k.config->'billing'->'billFromPlannedStart' is distinct from 'true'::jsonb
  returning k.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-fakturera-planerad-start-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object('section', 'billing.billFromPlannedStart', 'items', 1, 'decision', '2026-11-25')
  from upd
on conflict (id) do nothing;

commit;
