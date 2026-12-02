-- 0054 Kommunens enhetschef (Karims beslut 2026-12-02, SPEC §4).
--
-- "Jag vill skapa en vy från Magdalenas håll, Kommunens enhetschef ska den heta, och hon ska också kunna se från alla
-- handledares vyer." Rollen kommun_enhetschef är en kommunroll (mm.customer_roles()) med två regler:
--   * LÄSA: allt som en handläggare läser, för ALLA beställningar i avtalet – samma nivå ('customer'), samma vyer och samma
--     spärrar (aldrig nivåer, grupper, taggar, delmål, gruppmål, belopp, interna anteckningar eller annat som kommunen aldrig
--     ser). De levererade rapporterna i avtalet läses också när de är levererade till en annan handläggare (inte beställar-
--     rapporten och statistiken – som för handläggaren). Bilagorna till beställningen läses bara i egna beställningar (som
--     handläggaren, som också med synligheten "all" bara läser bilagorna till sina egna).
--   * SKRIVA: bara i sina egna beställningar (cases.referrer_id = den inloggade), med samma regler som handläggaren: beställa,
--     ändra beställningen och beställarens kontaktuppgifter, meddelanden och läskvitton, kvittera rapporter (bara de som är
--     levererade till henne), bonusbeslut och "sedd" (case_seen).
-- Rollen ges och tas bara av systemadministratören (memberships): avtalsansvarig bjuder in, ändrar och tar bort bara
-- handläggare – den nya raden och raden som den var. Självregistreringen ger alltid handläggare (servern, service role).
-- Kommunens vy för Miljonbemanning (admin och avtalsansvarig ser portalen som en vald handläggare, bara läsning) behöver ingen
-- ändring i databasen: servern läser med den inloggades egen RLS och filtrerar raderna genom src/data/policy.ts (docs/ARKITEKTUR.md,
-- "Kommunens vy").
--
-- Ändringarna (inga tabeller, kolumner, rader eller rättigheter ändras):
--   1. mm.customer_roles() = handläggare och enhetschef. Kontrollerna memberships.role (0002), role_choices.role (0027) och
--      tester_sessions.role (mm.all_roles(), 0002) tar därmed emot rollen. mm.is_kom() är sann för båda.
--   2. mm.case_access_level (senast 0029): grenen kommun_enhetschef – egen beställning 'customer', annars 'none' i ett skyddat
--      ärende (den vilande spärren) och 'customer' i alla andra ärenden i avtalet. Övriga roller oförändrade.
--   3. mm.case_write_check (0003) och mm.person_write (0032): enhetschefen som handläggaren – bara egna beställningar.
--   4. reports_select och reports_update (0026): enhetschefens läsning; kvittensen (with check) bara på en rapport till henne.
--   5. messages_insert och messages_update (0006): enhetschefen bara i egna beställningar.
--   6. case_seen_insert och case_seen_update (0006): enhetschefen bara egna beställningar.
--   7. case_attachments_select (0037) och bonus_claim_decisions_insert (0039): kommunens roller (mm.is_kom()) i stället för bara
--      handläggaren – villkoren på beställande handläggare är oförändrade.
--   8. Triggrarna mm.guard_case_area (0036) och mm.guard_case_district (0046): kommunens roller i stället för bara handläggaren.
--   9. memberships_insert, memberships_update och memberships_delete (0002, 0027): avtalsansvarig bara kommun_handlaggare.
-- Speglas i src/core/access.ts (caseAccess) och src/data/policy.ts och prövas för varje testperson, också enhetschefen, i
-- src/data/supabase/rls-parity.test.ts.
--
-- Driftordning (docs/DRIFT.md, "Kommunens enhetschef"): 0054 före koden. Utan koden finns ingen sida som ger rollen, och ingen
-- har den – migrationen ändrar ingenting för befintliga användare (handläggarens grenar är oförändrade).
-- Idempotent (create or replace, drop policy if exists) – tål att köras igen i SQL Editor. Med psql alltid -1.
--
-- Lås: drop/create policy tar ett kort lås på tabellerna. Väntar en sats längre än 5 sekunder på ett lås avbryts körningen
-- (felkod 55P03) i stället för att andra frågor köar bakom den – kör då filen igen. Inställningarna gäller bara den här
-- körningen (återställs sist i filen).
set lock_timeout = '5s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------- 1. Rollen
create or replace function mm.customer_roles() returns text[]
language sql immutable set search_path = public, mm
as $$ select array['kommun_handlaggare', 'kommun_enhetschef'] $$;

-- ---------------------------------------------------------------- 2. Åtkomst (src/core/access.ts caseAccess)
create or replace function mm.case_access_level(
  p_role text, p_profile_id text, p_contract_ids text[], p_unit text,
  c_contract_id text, c_lead_coach_id text, c_referrer_id text,
  l_protected boolean, l_in_team boolean, l_referrer_unit text, l_scope text
) returns text
language sql immutable set search_path = public, mm
as $$
  select case
    when c_contract_id is null then 'none'
    when p_role is distinct from 'admin' and not coalesce(c_contract_id = any (p_contract_ids), false) then 'none'
    when p_role = 'avtalsansvarig' then 'full'
    when p_role in ('samordnare', 'chef', 'admin') then case when l_protected then 'restricted' else 'full' end
    -- Beslut 2026-10-09: coach och handledare ser alla ärenden i avtalet. Huvudcoachen ser även skyddade; övriga bara ärendet.
    when p_role = 'coach' then case
      when c_lead_coach_id = p_profile_id then 'full'
      when l_protected then 'restricted'
      else 'full' end
    when p_role = 'handledare' then case when l_protected then 'restricted' else 'full' end
    when p_role = 'ekonom' then 'billing'
    when p_role = 'kommun_handlaggare' then case
      -- Handläggaren som beställde ser alltid sitt ärende (även skyddade – hon lämnade uppgifterna).
      when nullif(c_referrer_id, '') is not null and c_referrer_id = p_profile_id then 'customer'
      when l_protected then 'none'
      when coalesce(l_scope, 'own') = 'all' then 'customer'
      when l_scope = 'unit' and nullif(p_unit, '') is not null and l_referrer_unit = p_unit then 'customer'
      else 'none' end
    -- Kommunens enhetschef (Karims beslut 2026-12-02): alla beställningar i avtalet med kommunens nivå. Skyddade bara egna.
    when p_role = 'kommun_enhetschef' then case
      when nullif(c_referrer_id, '') is not null and c_referrer_id = p_profile_id then 'customer'
      when l_protected then 'none'
      else 'customer' end
    when p_role = 'kommun_chef' then case
      when not mm.unit_covers(p_unit, l_referrer_unit) then 'none'
      when l_protected then 'restricted'
      else 'customer' end
    else 'none'
  end
$$;

-- ---------------------------------------------------------------- 3. Ändra ärendet och personen: bara egna beställningar
create or replace function mm.case_write_check(
  p_case_id text, p_contract_id text, p_person_id text, p_lead_coach_id text, p_referrer_id text, p_referrer_unit text, p_exists boolean
) returns boolean
language sql stable security definer set search_path = public, mm
as $$
  select coalesce(case mm.current_role()
    when 'samordnare' then acc = 'full'
    when 'avtalsansvarig' then acc = 'full'
    when 'coach' then acc = 'full' and p_exists -- coachen skapar inga ärenden
    when 'ekonom' then acc = 'billing' and p_exists -- beställarreferens
    when 'kommun_handlaggare' then acc = 'customer' and nullif(p_referrer_id, '') is not null and p_referrer_id = mm.current_profile_id()
    when 'kommun_enhetschef' then acc = 'customer' and nullif(p_referrer_id, '') is not null and p_referrer_id = mm.current_profile_id()
    else false
  end, false)
  from (select mm.case_access_of(p_case_id, p_contract_id, p_person_id, p_lead_coach_id, p_referrer_id, p_referrer_unit) as acc) a
$$;

create or replace function mm.person_write(p_person_id text) returns boolean
language sql stable security definer set search_path = public, mm
as $$
  select case
    when not exists (select 1 from public.cases c where c.person_id = p_person_id)
      then mm.role_in(array['samordnare', 'avtalsansvarig', 'kommun_handlaggare', 'kommun_enhetschef'])
    else exists (
      select 1 from public.cases c
      join mm.my_case_access() a on a.case_id = c.id
      where c.person_id = p_person_id
        and ((a.access = 'full' and mm.role_in(array['samordnare', 'avtalsansvarig', 'coach', 'admin']))
          or (a.access = 'customer' and mm.is_kom()
              and nullif(c.referrer_id, '') is not null and c.referrer_id = mm.current_profile_id())))
  end
$$;

-- ---------------------------------------------------------------- 4. Rapporterna (policy.ts reportRead/reportWrite)
-- Miljonbemanning oförändrat (0026). Kommunen: bara levererade rapporter som inte är beställarrapport eller statistik.
-- Handläggaren: till mig (utan ärende) eller i ärenden med åtkomst "customer" och till mig (oförändrat). Enhetschefen: utan ärende,
-- eller i ärenden med åtkomst "customer" – också till andra handläggare. Kvittensen (with check) bara på en rapport till mig.
drop policy if exists reports_select on public.reports;
create policy reports_select on public.reports for select to authenticated using (
  case
    when not mm.member_in(contract_id, (select mm.current_role()), (select mm.my_contract_ids())) then false
    when (select mm.is_mb()) then case
      when (select mm.current_role()) = 'ekonom' then false
      when kind = 'weekly_attendance' then true
      when kind in ('customer_summary', 'statistics') then (select mm.role_in('{samordnare,avtalsansvarig,chef,admin}'))
      when (select mm.current_role()) = 'handledare' then false
      when nullif(case_id, '') is null then (select mm.role_in('{samordnare,avtalsansvarig,chef,admin}'))
      else case_id in (select mm.case_ids('{full,team}'))
    end
    when (select mm.is_kom()) then case
      when delivered_at is null then false
      when kind in ('customer_summary', 'statistics') then false
      when (select mm.current_role()) = 'kommun_enhetschef' then nullif(case_id, '') is null or case_id in (select mm.case_ids('{customer}'))
      when nullif(case_id, '') is null then coalesce((select mm.current_profile_id()) = any (delivered_to) or recipient_user_id = (select mm.current_profile_id()), false)
      when case_id not in (select mm.case_ids('{customer}')) then false
      else coalesce((select mm.current_profile_id()) = any (delivered_to) or recipient_user_id = (select mm.current_profile_id()), false)
    end
    else false
  end
);
drop policy if exists reports_update on public.reports;
create policy reports_update on public.reports for update to authenticated using (
  case
    when not mm.member_in(contract_id, (select mm.current_role()), (select mm.my_contract_ids())) then false
    when (select mm.is_mb()) then case
      when (select mm.current_role()) = 'ekonom' then false
      when kind = 'weekly_attendance' then true
      when kind in ('customer_summary', 'statistics') then (select mm.role_in('{samordnare,avtalsansvarig,chef,admin}'))
      when (select mm.current_role()) = 'handledare' then false
      when nullif(case_id, '') is null then (select mm.role_in('{samordnare,avtalsansvarig,chef,admin}'))
      else case_id in (select mm.case_ids('{full,team}'))
    end
    when (select mm.is_kom()) then case
      when delivered_at is null then false
      when kind in ('customer_summary', 'statistics') then false
      when (select mm.current_role()) = 'kommun_enhetschef' then nullif(case_id, '') is null or case_id in (select mm.case_ids('{customer}'))
      when nullif(case_id, '') is null then coalesce((select mm.current_profile_id()) = any (delivered_to) or recipient_user_id = (select mm.current_profile_id()), false)
      when case_id not in (select mm.case_ids('{customer}')) then false
      else coalesce((select mm.current_profile_id()) = any (delivered_to) or recipient_user_id = (select mm.current_profile_id()), false)
    end
    else false
  end
) with check (
  case
    when (select mm.is_kom()) then
      mm.member_in(contract_id, (select mm.current_role()), (select mm.my_contract_ids()))
      and delivered_at is not null
      and kind not in ('customer_summary', 'statistics')
      and (nullif(case_id, '') is null or case_id in (select mm.case_ids('{customer}')))
      and coalesce((select mm.current_profile_id()) = any (delivered_to) or recipient_user_id = (select mm.current_profile_id()), false)
    when (select mm.is_mb()) then
      mm.member_in(contract_id, (select mm.current_role()), (select mm.my_contract_ids()))
      and case
        when kind = 'weekly_attendance' then (select mm.role_in('{samordnare,avtalsansvarig,coach,handledare}'))
        when kind in ('customer_summary', 'statistics') then (select mm.role_in('{samordnare,avtalsansvarig}'))
        when nullif(case_id, '') is not null then (select mm.role_in('{samordnare,avtalsansvarig,coach}')) and mm.case_access(case_id) = 'full'
        else false
      end
    else false
  end
);

-- ---------------------------------------------------------------- 5. Meddelanden: enhetschefen bara i egna beställningar
drop policy if exists messages_insert on public.messages;
create policy messages_insert on public.messages for insert to authenticated with check (
  sender_id = (select mm.current_profile_id())
  and case
    when (select mm.is_mb()) then (select mm.role_in('{samordnare,avtalsansvarig,coach,handledare}')) and case_id in (select mm.case_ids('{full,team}'))
    when (select mm.current_role()) = 'kommun_handlaggare' then case_id in (select mm.case_ids('{customer}'))
    when (select mm.current_role()) = 'kommun_enhetschef' then case_id in (select mm.case_ids('{customer}'))
      and mm.case_referrer_id(case_id) = (select mm.current_profile_id())
    else false
  end
);
drop policy if exists messages_update on public.messages;
create policy messages_update on public.messages for update to authenticated using (
  case
    when (select mm.is_mb()) then (select mm.current_role()) <> 'ekonom' and case_id in (select mm.case_ids('{full,team}'))
    when (select mm.is_kom()) then case_id in (select mm.case_ids('{customer}'))
    else false
  end
) with check (
  case
    when (select mm.is_mb()) then (select mm.current_role()) <> 'ekonom' and case_id in (select mm.case_ids('{full,team}'))
      and (select mm.role_in('{samordnare,avtalsansvarig,coach,handledare}'))
    when (select mm.current_role()) = 'kommun_handlaggare' then case_id in (select mm.case_ids('{customer}'))
    when (select mm.current_role()) = 'kommun_enhetschef' then case_id in (select mm.case_ids('{customer}'))
      and mm.case_referrer_id(case_id) = (select mm.current_profile_id())
    else false
  end
);

-- ---------------------------------------------------------------- 6. Sedd (case_seen): enhetschefen bara egna beställningar
drop policy if exists case_seen_insert on public.case_seen;
create policy case_seen_insert on public.case_seen for insert to authenticated with check (
  user_id = (select mm.current_profile_id())
  and ((select mm.current_role()) is distinct from 'kommun_enhetschef' or mm.case_referrer_id(case_id) = (select mm.current_profile_id()))
);
drop policy if exists case_seen_update on public.case_seen;
create policy case_seen_update on public.case_seen for update to authenticated
  using (user_id = (select mm.current_profile_id()))
  with check (
    user_id = (select mm.current_profile_id())
    and ((select mm.current_role()) is distinct from 'kommun_enhetschef' or mm.case_referrer_id(case_id) = (select mm.current_profile_id()))
  );

-- ---------------------------------------------------------------- 7. Bilagor och bonusbeslut: kommunens roller
drop policy if exists case_attachments_select on public.case_attachments;
create policy case_attachments_select on public.case_attachments for select to authenticated using (
  deleted_at is null and (
    (case_id is null
      and kind = 'order'
      and (select mm.current_role()) is distinct from 'deltagare'
      and uploaded_by = (select mm.current_profile_id()))
    or (case_id is not null and (
      ((select mm.role_in(array['samordnare', 'avtalsansvarig', 'coach'])) and case_id in (select mm.case_ids('{full}')))
      or (kind = 'order'
          and (select mm.is_kom())
          and case_id in (select mm.case_ids('{customer}'))
          and mm.case_referrer_id(case_id) = (select mm.current_profile_id()))
    ))
  )
);

drop policy if exists bonus_claim_decisions_insert on public.bonus_claim_decisions;
create policy bonus_claim_decisions_insert on public.bonus_claim_decisions for insert to authenticated with check (
  (
    via = 'portal'
    and (select mm.is_kom())
    and mm.case_access(case_id) = 'customer'
    -- Bara den som beställde insatsen – också när avtalets synlighet för kommunen är vidare än egna ärenden, och för enhetschefen.
    and mm.case_referrer_id(case_id) = (select mm.current_profile_id())
    and decided_by = (select mm.current_profile_id())
    and recorded_by = (select mm.current_profile_id())
  ) or (
    via = 'mejl'
    and (select mm.role_in(array['samordnare', 'avtalsansvarig']))
    and mm.member_in(contract_id, (select mm.current_role()), (select mm.my_contract_ids()))
    and mm.case_access(case_id) = 'full'
    and decided_by is null
    and recorded_by = (select mm.current_profile_id())
  )
);

-- ---------------------------------------------------------------- 8. Triggrarna på ärendet: kommunens roller
create or replace function mm.guard_case_area() returns trigger
language plpgsql set search_path = public, mm
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if new.status is distinct from old.status then
    if mm.is_kom() then
      raise exception 'Ärendets status ändras av Miljonbemanning' using errcode = '42501';
    end if;
    if old.status in ('confirmed', 'active', 'paused', 'closed') and new.status in ('received', 'acknowledged', 'declined') then
      raise exception 'Ett bekräftat ärende blir aldrig en väntande eller avböjd beställning igen' using errcode = '42501';
    end if;
  end if;
  if new.primary_area_code is distinct from old.primary_area_code and old.status in ('confirmed', 'active', 'paused', 'closed') then
    raise exception 'Yrkesområdet byts med Byt yrkesområde på deltagarkortet' using errcode = '42501';
  end if;
  if mm.is_kom() and old.status <> 'received'
     and (new.primary_area_code is distinct from old.primary_area_code or new.secondary_area_code is distinct from old.secondary_area_code) then
    raise exception 'Yrkesområdet i en beställning som tagits emot ändras av Miljonbemanning' using errcode = '42501';
  end if;
  return new;
end
$$;

create or replace function mm.guard_case_district() returns trigger
language plpgsql set search_path = public, mm
as $$
declare
  v_role text;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if new.home_district is not distinct from old.home_district then
    return new;
  end if;
  v_role := coalesce(mm.current_role(), '');
  if v_role in ('samordnare', 'avtalsansvarig', 'coach') then
    return new;
  end if;
  -- Avsiktligt vidare än yrkesområdet (cases_area_guard, bara received): kommundelen rättas av den som beställde tills
  -- beställningen tagits emot, alltså också efter ordererkännandet (acknowledged). Handläggaren och enhetschefen (egna beställningar).
  if v_role = any (mm.customer_roles()) and old.status in ('received', 'acknowledged') then
    return new;
  end if;
  raise exception 'Kommundelen ändras av Miljonbemanning' using errcode = '42501';
end
$$;
revoke all on function mm.guard_case_district() from public, anon;

-- ---------------------------------------------------------------- 9. Medlemskap: rollen enhetschef ges bara av systemadministratören
drop policy if exists memberships_insert on public.memberships;
create policy memberships_insert on public.memberships for insert to authenticated with check (
  (select mm.current_role()) = 'admin'
  or ((select mm.current_role()) = 'avtalsansvarig'
      and mm.member_in(contract_id, (select mm.current_role()), (select mm.my_contract_ids()))
      and role = 'kommun_handlaggare')
);
drop policy if exists memberships_update on public.memberships;
create policy memberships_update on public.memberships for update to authenticated using (
  (user_id = (select mm.current_profile_id())
    or (((select mm.is_mb()) or (select mm.is_kom())) and mm.member_in(contract_id, (select mm.current_role()), (select mm.my_contract_ids()))))
  -- Raden som den var: avtalsansvarig ändrar bara en handläggare (aldrig en enhetschef).
  and ((select mm.current_role()) is distinct from 'avtalsansvarig' or role = 'kommun_handlaggare')
) with check (
  (select mm.current_role()) = 'admin'
  or ((select mm.current_role()) = 'avtalsansvarig'
      and mm.member_in(contract_id, (select mm.current_role()), (select mm.my_contract_ids()))
      and role = 'kommun_handlaggare')
);
drop policy if exists memberships_delete on public.memberships;
create policy memberships_delete on public.memberships for delete to authenticated using (
  (select mm.current_role()) = 'admin'
  or ((select mm.current_role()) = 'avtalsansvarig'
      and mm.member_in(contract_id, (select mm.current_role()), (select mm.my_contract_ids()))
      and role = 'kommun_handlaggare')
);

reset lock_timeout;
reset statement_timeout;
