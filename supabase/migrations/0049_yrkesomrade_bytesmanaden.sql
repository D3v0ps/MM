-- 0049 Ett byte av yrkesområde gäller fakturan och kommunens rapporter från bytesmånaden (Karims beslut 2026-12-02).
--
-- "Vi har bytt yrkesområden på vissa deltagare, det står att det justeras i fakturan från och med januari, vi vill att det ska
-- faktureras / ändras redan i december." Och om bytena som redan är gjorda i november: ja – en regel för alla byten, också de som
-- redan är registrerade.
--
-- Före beslutet (0036) var case_area_changes.effective_month alltid månaden efter bytet. Nu står regeln i avtalet
-- (contracts.config billing.areaChangeFrom, zod i src/core/config.ts): "change_month" = bytesmånaden, "next_month" = månaden efter.
-- Saknas nyckeln gäller bytesmånaden (DEFAULT_AREA_CHANGE_FROM) – samma standard här som i appen, så att appen och databasen aldrig
-- räknar olika. Produktionens Botkyrkaavtal har inte nyckeln när 0049 körs och får därmed bytesmånaden av standarden. Nyckeln
-- skrivs i avtalet efter koden med supabase/manual/2026-12-yrkesomrade-bytesmanaden-botkyrka.sql (den äldre koden validerar
-- konfigurationen strikt och känner inte nyckeln – den får inte skrivas före koden).
--
-- Ändringarna:
--   1. mm.area_change_effective_month(avtal, tid): månaden ('YYYY-MM') som avtalets regel ger för bytestiden (Stockholmstid) –
--      samma regel som effectiveMonthOf och areaChangeFrom i appen: bara 'next_month' ger månaden efter, allt annat bytesmånaden.
--      Security definer: läser avtalets konfiguration oberoende av den inloggades rättigheter. Ligger i schemat mm, som inte nås
--      via API:t, och svarar bara med en månad.
--   2. mm.check_case_area_change (triggern case_area_changes_check, before insert or update): effective_month ska vara månaden som
--      avtalets regel ger (i stället för alltid månaden efter). Att det nya yrkesområdet är aktivt prövas när bytet skapas och om
--      to_area ändras – inte när en befintlig rad räknas om (ett yrkesområde som har stängts efter bytet stoppar inte omräkningen).
--      Allt annat är som i 0036: avtalet, anteckningen, numreringen och för inloggade kedjan, tiden och motiveringen.
--   3. Alla befintliga byten räknas om efter regeln (produktionen: 8 byten, 5 gjorda i november och 3 i december – de får sin
--      bytesmånad). En rad i revisionsloggen per ändrat byte: case.area_change_recomputed med bara id:n och månaderna och beslutet.
--
-- Ingen spärr försvagas. case_area_changes har ingen trigger som förbjuder ändringar – det som hindrar inloggade är att de saknar
-- update-rättighet och update-policy (0036), och det rörs inte här. Omräkningen körs som ägaren (migrationen) och går genom
-- kontrollen ovan, som prövar att den nya månaden är avtalets. Revisionsloggen är append-only (0009) – här läggs bara rader till.
--
-- Speglas i src/data/policy.ts (caseAreaChangeConsistent – areaChangeFrom och effectiveMonthOf) och prövas i
-- src/data/supabase/migration-0049.test.ts och rls-parity.test.ts.
--
-- Driftordning (docs/DRIFT.md, "Byte av yrkesområde från bytesmånaden"): 0049 och koden direkt efter varandra. Mellan dem nekas ett
-- nytt byte (den äldre koden skriver månaden efter, den nya kontrollen kräver bytesmånaden – hanteraren svarar "Yrkesområdet har
-- ändrats under tiden", inget sparas). Fakturan och rapporterna läser den sparade månaden och följer omräkningen direkt.
-- Idempotent (or replace, och omräkningen rör bara rader vars månad skiljer sig från regeln – en andra körning ändrar ingenting och
-- skriver inga nya rader i revisionsloggen). Med psql alltid -1.
--
-- Lås: inga tabeller eller triggrar skapas om (create or replace function tar inget lås på tabellerna), och omräkningen låser
-- bara de rader som ändras (ett tiotal). Väntar en sats längre än 5 sekunder på ett lås avbryts körningen (felkod 55P03) i stället
-- för att andra frågor köar bakom den – kör då filen igen. Inställningen gäller bara den här körningen (återställs sist i filen).
-- 0036 får inte köras igen efter 0049: den skriver tillbaka kontrollen med månaden efter bytet (kör då 0049 igen).
set lock_timeout = '5s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------- 1. Avtalets regel
-- Månaden från vilken fakturan och kommunens rapporter räknas på det nya yrkesområdet (src/core/area-changes.ts effectiveMonthOf
-- med areaChangeFrom i src/core/config.ts). null utan tid.
create or replace function mm.area_change_effective_month(p_contract_id text, p_changed_at timestamptz) returns text
language sql stable security definer set search_path = public, mm
as $$
  select to_char(
    date_trunc('month', p_changed_at at time zone 'Europe/Stockholm')
      + case when (select k.config #>> '{billing,areaChangeFrom}' from public.contracts k where k.id = p_contract_id) = 'next_month'
             then interval '1 month' else interval '0 months' end,
    'YYYY-MM')
$$;
revoke all on function mm.area_change_effective_month(text, timestamptz) from public, anon;
grant execute on function mm.area_change_effective_month(text, timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------- 2. Kontrollen av ett byte
-- Som i 0036 med två ändringar (se överst): månaden följer avtalets regel, och det nya yrkesområdet ska vara aktivt när bytet
-- skapas eller to_area ändras.
create or replace function mm.check_case_area_change() returns trigger
language plpgsql set search_path = public, mm
as $$
declare
  prior_seq     integer;
  prior_to      text;
  prior_at      timestamptz;
  note_author   text;
  note_kind     text;
  note_removed  timestamptz;
  note_created  timestamptz;
begin
  if mm.case_contract_id(new.case_id) is distinct from new.contract_id then
    raise exception 'Bytet ska höra till ärendets avtal' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' or new.to_area is distinct from old.to_area then
    if not exists (select 1 from public.contract_areas a where a.contract_id = new.contract_id and a.code = new.to_area and a.active) then
      raise exception 'Det nya yrkesområdet ska vara ett aktivt yrkesområde i avtalet' using errcode = '23514';
    end if;
  end if;
  if not exists (select 1 from public.case_notes n where n.id = new.note_id and n.case_id = new.case_id) then
    raise exception 'Motiveringen ska vara en anteckning i ärendet' using errcode = '23514';
  end if;
  if new.effective_month is distinct from mm.area_change_effective_month(new.contract_id, new.changed_at) then
    raise exception 'Bytet gäller fakturan från den månad som avtalet anger' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then
    select x.seq, x.to_area, x.changed_at into prior_seq, prior_to, prior_at
      from public.case_area_changes x where x.case_id = new.case_id order by x.seq desc limit 1;
    if new.seq is distinct from coalesce(prior_seq, 0) + 1 then
      raise exception 'Bytena numreras i tur och ordning' using errcode = '23514';
    end if;
    if current_user = 'authenticated' then
      if prior_seq is not null and new.from_area is distinct from prior_to then
        raise exception 'Bytet ska utgå från ärendets nuvarande yrkesområde' using errcode = '23514';
      end if;
      if prior_at is not null and new.changed_at < prior_at then
        raise exception 'Bytet kan inte vara äldre än det förra bytet' using errcode = '23514';
      end if;
      if abs(extract(epoch from (new.changed_at - mm.app_now()))) > 600 then
        raise exception 'Bytet registreras med aktuell tid' using errcode = '23514';
      end if;
      select n.author_id, n.kind, n.removed_at, n.created_at into note_author, note_kind, note_removed, note_created
        from public.case_notes n where n.id = new.note_id;
      if note_author is distinct from new.changed_by or note_kind is distinct from 'other' or note_removed is not null
         or abs(extract(epoch from (new.changed_at - note_created))) > 600 then
        raise exception 'Motiveringen ska vara en ny anteckning av den som byter' using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end
$$;
-- Triggern case_area_changes_check (before insert or update) finns sedan 0036 och anropar funktionen ovan – den skapas inte om
-- (det skulle ta ett lås på hela tabellen).

-- ---------------------------------------------------------------- 3. Befintliga byten räknas om
-- Bara rader vars månad skiljer sig från regeln. Raderna läses och låses först (gammal och ny månad), ändras sedan och loggas med
-- båda månaderna. Loggradens id har körningens tid, så att varje verklig ändring loggas; en andra körning hittar inga rader.
with stale as (
  select x.id, x.case_id, x.contract_id, x.seq, x.effective_month as previous_month,
         mm.area_change_effective_month(x.contract_id, x.changed_at) as new_month
    from public.case_area_changes x
   where x.effective_month is distinct from mm.area_change_effective_month(x.contract_id, x.changed_at)
     for update
), moved as (
  update public.case_area_changes x
     set effective_month = s.new_month
    from stale s
   where x.id = s.id
  returning x.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-0049-' || s.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'case.area_change_recomputed', 'case', s.case_id, s.contract_id,
       jsonb_build_object('caseId', s.case_id, 'changeId', s.id, 'seq', s.seq, 'previousEffectiveMonth', s.previous_month,
                          'effectiveMonth', s.new_month, 'decision', 'Karim 2026-12-02')
  from stale s
  join moved m on m.id = s.id
on conflict (id) do nothing;

reset lock_timeout;
reset statement_timeout;
