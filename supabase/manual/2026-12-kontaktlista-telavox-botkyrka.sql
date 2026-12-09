-- SMS via Telavox i kontaktlistan i Botkyrkaavtalet (Karims beslut 2026-12-09, SPEC beslutet 2026-12-09, §9 och §13 fråga 54).
--
-- Karim: "Exportera deltagare så att det går snabbt att få mejl + telefonnummer. Gärna om vi kan lägga till @sms.telavox.se efter
-- deras telefonnummer för att enkelt kunna skicka ut sms." Kontaktlistan på Ärenden (Excel-filen och Kopiera mottagare) har
-- kolumnen och mottagarna SMS via Telavox (<mobilnummer>@sms.telavox.se) bara när avtalet har nyckeln
-- participantContacts.telavoxSms = true (CLAUDE.md punkt 4, src/core/config.ts). Filen skriver nyckeln i produktionens avtal.
--
-- KÖRS EN GÅNG FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen ändrar avtalets konfiguration, inte schemat.
-- INTE APPLICERAD (docs/DRIFT.md, "Kontaktlistan och SMS via Telavox").
--
-- FILEN KAN INTE SE OM KODEN ÄR DRIFTSATT. Avtalskonfigurationen är strikt i den äldre koden: med den nya nyckeln validerar avtalet
-- inte längre, och INGENTING I AVTALET GÅR ATT HANTERA (ärenden, rapporter, fakturering). Kör aldrig filen före driftsättningen.
--
-- Ordning (docs/DRIFT.md):
--   1. Koden med kontaktlistan är driftsatt (se ovan). Utan nyckeln finns kontaktlistan, men utan SMS via Telavox.
--   2. Biträdesavtal med Telavox är tecknat, och Botkyrka har godkänt Telavox som underbiträde skriftligt (PUB-avtalets
--      förteckning, SPEC §3.1 och §13 fråga 54). Telavox får deltagarens telefonnummer och texten, och mejlet ligger kvar i
--      avsändarens mapp Skickat i Microsoft 365.
--   3. Ett test-SMS har kommit fram: ett mejl från Outlook till ditt eget mobilnummer i nationell form, 07XXXXXXXX@sms.telavox.se,
--      med en kort text. Kommer det inte fram, eller vill Telavox ha numret på ett annat sätt (46… eller +46…): kör inte filen –
--      formatet byts i telavoxSmsAddress (src/core/phone.ts) och driftsätts först.
--   4. Den här filen.
--
-- Vad filen gör, i en transaktion:
--   - Sätter participantContacts = {"telavoxSms": true} i avtalskonfigurationen för avtalet med avtalsnummer 332026110 – bara om
--     nyckeln saknas. Inga andra nycklar ändras.
--   - Vägrar (ingenting ändras) om det inte finns exakt ett avtal med avtalsnumret, eller om avtalet redan har participantContacts
--     med ett annat värde (någon har stängt av eller ändrat det – fråga Karim).
--   - Skriver en rad i revisionsloggen (contract.config_updated) – bara avtalets id, nyckeln och beslutets dag. Loggradens id har
--     körningens tid, så att varje verklig ändring loggas.
-- Filen tål att köras igen: har avtalet redan {"telavoxSms": true} ändras ingenting och ingen ny rad skrivs i revisionsloggen.
--
-- Kommunen ser nyckeln i contracts_public (mm.customer_safe_config tar bara bort uppräknade nycklar) – medvetet: Botkyrka godkänner
-- Telavox som underbiträde. Ingen migration.
--
-- Återställning (före en återställning av koden – docs/DRIFT.md): ta bort nyckeln, annars stoppar den äldre koden avtalet.
--   update public.contracts set config = config - 'participantContacts' where contract_number = '332026110';
-- Kolumnen och mottagarna SMS via Telavox försvinner direkt. Filer som redan är hämtade ligger kvar hos den som hämtade dem.
--
-- Kontroll efteråt:
--   select config->'participantContacts' from public.contracts where contract_number = '332026110';      -- {"telavoxSms": true}
--   select action, entity_id, details from public.audit_log where id like 'log-kontaktlista-telavox-%' order by occurred_at desc;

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
  select config->'participantContacts' into v_value from public.contracts where contract_number = '332026110';
  if v_value is not null and v_value is distinct from '{"telavoxSms": true}'::jsonb then
    raise exception 'Avtalet har redan ett annat värde för kontaktlistan (participantContacts = %) – ingenting ändras. Fråga Karim.', v_value;
  end if;
end
$$;

with upd as (
  update public.contracts k
     set config = jsonb_set(k.config, '{participantContacts}', '{"telavoxSms": true}'::jsonb, true)
   where k.contract_number = '332026110'
     and not (k.config ? 'participantContacts')
  returning k.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-kontaktlista-telavox-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object('section', 'participantContacts.telavoxSms', 'items', 1, 'decision', '2026-12-09')
  from upd
on conflict (id) do nothing;

commit;
