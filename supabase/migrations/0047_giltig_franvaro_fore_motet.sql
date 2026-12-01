-- 0047 Giltig frånvaro före första mötet (Karims beslut 2026-11-27, SPEC §7.4).
--
-- Beslutet: giltig frånvaro kan registreras när som helst efter bokningen, för varje bokat första möte – till exempel när
-- deltagaren hör av sig i förväg och inte kan komma. "Uteblev utan att meddela" kan som förut bara registreras när mötets tid
-- har varit. Coachen kan sedan boka ett nytt första möte (arenden.caseBookFirstMeeting) – utan något till kommunen.
--
-- Ändringen: bara funktionen mm.check_first_meeting_no_show() (triggern first_meeting_no_shows_check från 0040) skrivs om med
-- create or replace. Tidskontrollen (meeting_at <= mm.app_now()) gäller bara slaget 'uteblev'; slaget 'giltig' tillåts före
-- mötets tid. Allt annat är exakt som i 0040: den som arbetar i ärendet (42501 annars, före policyn), ärendet är bekräftat och
-- inte startat, raden hör till ärendets avtal, mötet är ärendets första möte (meeting_at = cases.first_meeting_at), i eget namn
-- och med aktuell tid (högst 10 minuter från mm.app_now()). Tabellen, policyerna, rättigheterna, det unika indexet och de andra
-- triggrarna (first_meeting_no_shows_append_only, cases_start_date_no_show_guard) är oförändrade. Spärren för startdatumet
-- gäller också en giltig frånvaro före mötet: insatsen startas inte på ett möte som är registrerat, förrän ett nytt första möte
-- är bokat.
--
-- Rättelse av 0040:s rubrik: registreringen är fortfarande ingen närvaro och faktureras inte i sig, men en bekräftad beställning
-- faktureras sedan Karims beslut 2026-11-25 från planerat startdatum i orderbekräftelsen till starten eller avslutet
-- (contracts.config billing.billFromPlannedStart, supabase/manual/2026-11-fakturera-fran-planerad-start-botkyrka.sql) – också
-- när deltagaren inte kom till första mötet.
--
-- Speglas i src/data/policy.ts (noShowConsistent) och prövas i src/data/supabase/rls-parity.test.ts. Reglerna för hanterarna i
-- src/core/first-meeting.ts (canRegisterNoShow, noShowProblem).
--
-- Driftordning (docs/DRIFT.md): 0047 FÖRE koden – reglerna blir vidare (giltig före mötet), så den gamla koden fungerar som förut
-- med 0047. Koden före 0047 skulle få 23514 ("Första mötet har inte varit än") när coachen registrerar giltig frånvaro före mötet.
-- Inga destruktiva satser och inga rader ändras. Idempotent (create or replace) – tål att köras igen i SQL Editor.
--
-- Lås: create or replace function tar inget lås på tabellerna. Väntar en sats längre än 5 sekunder på ett lås avbryts körningen
-- (felkod 55P03) – kör då filen igen. Inställningen gäller bara den här körningen (återställs sist i filen).
set lock_timeout = '5s';
set statement_timeout = '60s';

-- För alla roller, också service role: ärendet, mötet och – för uteblev – att mötet har varit. För inloggade dessutom den som
-- arbetar i ärendet, i eget namn och med aktuell tid. Samma ordning och samma felkoder som i 0040.
create or replace function mm.check_first_meeting_no_show() returns trigger
language plpgsql set search_path = public, mm
as $$
declare
  problem text;
begin
  if current_user = 'authenticated' and not mm.work_on(new.case_id) then
    raise exception 'Du kan inte registrera det i det här ärendet' using errcode = '42501';
  end if;
  problem := mm.first_meeting_no_show_problem(new.case_id, new.contract_id, new.meeting_at);
  if problem = 'case' or problem = 'contract' then
    raise exception 'Raden ska höra till ärendet och ärendets avtal' using errcode = '23514';
  elsif problem = 'status' then
    raise exception 'Bara i ett bekräftat ärende där insatsen inte har startat' using errcode = '23514';
  elsif problem = 'meeting' then
    raise exception 'Mötet ska vara ärendets första möte' using errcode = '23514';
  end if;
  -- Karims beslut 2026-11-27: giltig frånvaro när som helst efter bokningen – uteblev först när mötets tid har varit.
  if new.kind = 'uteblev' and new.meeting_at > mm.app_now() then
    raise exception 'Första mötet har inte varit än' using errcode = '23514';
  end if;
  if current_user = 'authenticated' then
    if new.registered_by is distinct from mm.current_profile_id() then
      raise exception 'Registreras i eget namn' using errcode = '42501';
    end if;
    if abs(extract(epoch from (new.registered_at - mm.app_now()))) > 600 then
      raise exception 'Registreras med aktuell tid' using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;

reset lock_timeout;
reset statement_timeout;
