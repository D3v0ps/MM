-- 0057 Beställarrapporten godkänns bara av avtalsansvarig och lämnas bara när den är godkänd (granskningen 2026-12-03, SPEC §7.11 e).
--
-- Felet (fanns före granskningen): policyerna reports_insert och reports_update (0006, 0026, 0054) ger samordnaren och avtalsansvarig
-- skrivrätt till hela raden för en beställarrapport (kind = 'customer_summary'). RLS avgör vilka rader en användare får ändra, inte
-- vilka kolumner eller vilka övergångar – och triggern reports_protect_columns (0014) gäller bara kommunens roller. Ett direktanrop
-- mot databasens API kunde därför låta samordnaren registrera en beställarrapport som lämnad till kommunen utan att avtalsansvarig
-- godkänt den (status = 'delivered' på ett utkast), godkänna den själv (status = 'approved', approved_by), byta den godkända
-- sammanfattningen före leveransen, skapa en ny rad som redan är levererad eller byta rapportens slag och tillbaka. I appen fanns
-- samma lucka i rapporter.saveFinal (gjorde en beställarrapport granskad) och rapporter.reportDeliver (lämnade en granskad) –
-- rättade i koden i samma ändring.
--
-- Triggern reports_customer_summary_guard (före insert och update, bara inloggade – rollerna authenticated och anon; service role,
-- alltså systemstegen, påverkas inte):
--   * En ny beställarrapport (rättelsen, rapporter.reportCorrect) är ett utkast: status draft, utan approved_by, approved_at och
--     delivered_at.
--   * Rapportens slag ändras aldrig till eller från beställarrapport.
--   * Godkännandet – status blir approved, eller approved_by/approved_at ändras – bara av avtalsansvarig, i eget namn
--     (approved_by = mm.current_profile_id(), approved_at satt) och aldrig i en rapport som redan är lämnad.
--   * Leveransen – status blir delivered/opened, eller delivered_at ändras – bara från en godkänd rapport (approved → delivered,
--     delivered_at satt). Samordnaren får fortfarande registrera att en godkänd rapport är lämnad.
--   * Sammanfattningen (summary, summary_ai_used) ändras bara av avtalsansvarig (rapporter.saveSummary).
-- Allt annat som appen skriver är oförändrat: ersatt version (superseded_*), correction_pending, kvalitetsgranskningen,
-- rättelsens orsak och ögonblicksbilden. Andra rapporttyper rörs inte.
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
       and (new.status <> 'draft' or new.approved_by is not null or new.approved_at is not null or new.delivered_at is not null) then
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
