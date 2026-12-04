-- 0057 Beställarrapporten godkänns bara av avtalsansvarig och lämnas bara när den är godkänd (granskningen 2026-12-03, SPEC §7.11 e).
--
-- Felet (fanns före granskningen): policyerna reports_insert och reports_update (0006, 0026, 0054) ger samordnaren och avtalsansvarig
-- skrivrätt till hela raden för en beställarrapport (kind = 'customer_summary'). RLS avgör vilka rader en användare får ändra, inte
-- vilka kolumner eller vilka övergångar – och triggern reports_protect_columns (0014) gäller bara kommunens roller. Ett direktanrop
-- mot databasens API kunde därför låta samordnaren registrera en beställarrapport som lämnad till kommunen utan att avtalsansvarig
-- godkänt den (status = 'delivered' på ett utkast), godkänna den själv (status = 'approved', approved_by), byta den godkända
-- sammanfattningen före leveransen, skapa en ny rad som redan är levererad eller byta rapportens slag och tillbaka. Samordnaren
-- kunde också byta innehållet bakom avtalsansvarigs godkännande: skriva en egen ögonblicksbild (snapshot) i en godkänd rapport och
-- sedan lämna den – frysningen (freeze.ts) hoppar över en rapport som redan har en ögonblicksbild, så den påhittade blev det som
-- lämnades – eller flytta en godkänd rapport till en annan månad eller ett annat avtal före leveransen. I en lämnad rapport kunde
-- samordnaren skriva över eller tömma ögonblicksbilden (det som lämnades), också genom att först flytta tillbaka statusen, eller byta
-- rapportens id: ögonblicksbilden bär rapportens id (snapshot.reportId), så appen kände inte längre igen den och frysningen byggde om
-- den och skrev över det som lämnades. Med ett nytt id i en godkänd rapport hörde godkännandet i revisionsloggen inte längre till
-- den. I appen fanns samma lucka i rapporter.saveFinal (gjorde en beställarrapport granskad), rapporter.reportDeliver (lämnade en
-- granskad) och rapporter.correctionNote (tömde ögonblicksbilden i en lämnad rapport) – rättade i koden i samma ändring.
--
-- Triggern reports_customer_summary_guard (före insert och update, bara inloggade – rollerna authenticated och anon; service role,
-- alltså systemstegen, påverkas inte):
--   * En ny beställarrapport (rättelsen, rapporter.reportCorrect) är ett utkast: status draft, utan approved_by, approved_at,
--     delivered_at och ögonblicksbild.
--   * Rapportens slag ändras aldrig till eller från beställarrapport.
--   * Vilken rapport det är ändras aldrig: id, avtal, ärende, månad, period, version och föregående version (id, contract_id,
--     case_id, month, period_start, period_end, version, previous_id).
--   * Ögonblicksbilden skrivs bara av systemsteget (freeze.ts). En inloggad användare får bara tömma den, och aldrig i en lämnad
--     rapport.
--   * En lämnad rapport (delivered/opened) förblir lämnad.
--   * Godkännandet – status blir approved, eller approved_by/approved_at ändras – bara av avtalsansvarig, i eget namn
--     (approved_by = mm.current_profile_id(), approved_at satt) och aldrig i en rapport som redan är lämnad.
--   * Leveransen – status blir delivered/opened, eller delivered_at ändras – bara från en godkänd rapport (approved → delivered,
--     delivered_at satt). Samordnaren får fortfarande registrera att en godkänd rapport är lämnad.
--   * Sammanfattningen (summary, summary_ai_used) ändras bara av avtalsansvarig (rapporter.saveSummary).
-- Allt annat som appen skriver är oförändrat: ersatt version (superseded_*), correction_pending, kvalitetsgranskningen och
-- rättelsens orsak. Andra rapporttyper rörs inte.
--
-- Speglas i src/data/policy.ts (customerSummaryWrite i reportWrite), prövas i src/data/supabase/migration-0057.test.ts och
-- src/data/supabase/rls-parity.test.ts.
--
-- Driftordning (docs/DRIFT.md, "Beställarrapporten godkänns av avtalsansvarig"): valfri ordning – triggern stoppar bara det som
-- appen inte ska kunna göra, också med koden från före ändringen. Inga tabeller, kolumner, rader, policyer eller rättigheter ändras.
-- Idempotent – tål att köras igen i SQL Editor. Med psql alltid -1.
--
-- Lås: tabellen reports låses kort (ShareRowExclusiveLock) medan triggern skapas. Väntar en sats längre än 5 sekunder på ett lås
-- avbryts körningen (felkod 55P03) i stället för att andra frågor köar bakom den – kör då filen igen. Inställningen gäller bara den
-- här körningen (återställs sist i filen).
set lock_timeout = '5s';
set statement_timeout = '60s';

create or replace function mm.guard_customer_summary() returns trigger
language plpgsql set search_path = public, mm
as $$
declare
  v_manager boolean;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind = 'customer_summary'
       and (new.status <> 'draft' or new.approved_by is not null or new.approved_at is not null or new.delivered_at is not null
            or new.snapshot is not null) then
      raise exception 'En ny beställarrapport är ett utkast' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.kind is distinct from old.kind then
    if 'customer_summary' in (old.kind, new.kind) then
      raise exception 'Rapportens slag ändras inte' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.kind <> 'customer_summary' then
    return new;
  end if;
  if new.id is distinct from old.id
     or new.contract_id is distinct from old.contract_id or new.case_id is distinct from old.case_id
     or new.month is distinct from old.month or new.period_start is distinct from old.period_start
     or new.period_end is distinct from old.period_end or new.version is distinct from old.version
     or new.previous_id is distinct from old.previous_id then
    raise exception 'Beställarrapportens id, avtal, period och version ändras inte' using errcode = '42501';
  end if;
  if new.snapshot is distinct from old.snapshot
     and (new.snapshot is not null or old.status in ('delivered', 'opened')) then
    raise exception 'Beställarrapportens ögonblicksbild skrivs bara när den lämnas' using errcode = '42501';
  end if;
  if old.status in ('delivered', 'opened') and new.status not in ('delivered', 'opened') then
    raise exception 'En lämnad beställarrapport förblir lämnad' using errcode = '42501';
  end if;
  v_manager := coalesce(mm.current_role(), '') = 'avtalsansvarig';
  if (new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at
      or (new.status = 'approved' and old.status <> 'approved'))
     and not (v_manager and new.status = 'approved' and old.status not in ('delivered', 'opened')
              and new.approved_by is not null and new.approved_by = mm.current_profile_id() and new.approved_at is not null) then
    raise exception 'Bara avtalsansvarig godkänner beställarrapporten' using errcode = '42501';
  end if;
  if (new.delivered_at is distinct from old.delivered_at
      or (new.status in ('delivered', 'opened') and old.status not in ('delivered', 'opened')))
     and not (old.status = 'approved' and new.status = 'delivered' and new.delivered_at is not null) then
    raise exception 'Beställarrapporten lämnas bara när avtalsansvarig har godkänt den' using errcode = '42501';
  end if;
  if not v_manager and (new.summary is distinct from old.summary or new.summary_ai_used is distinct from old.summary_ai_used) then
    raise exception 'Bara avtalsansvarig skriver beställarrapportens sammanfattning' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function mm.guard_customer_summary() from public, anon;
drop trigger if exists reports_customer_summary_guard on public.reports;
create trigger reports_customer_summary_guard before insert or update on public.reports
for each row execute function mm.guard_customer_summary();

reset lock_timeout;
reset statement_timeout;
