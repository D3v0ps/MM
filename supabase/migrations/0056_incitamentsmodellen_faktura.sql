-- 0056 Incitamentsmodellen i faktureringen (Karims beslut 2026-12-03, SPEC §7.15 och §7.17).
--
-- "Nej vi ska fakturera progressionen också. Precis som den är i incitamentsmodellen.", "När anspråket skickas" och "Dem ska gå iväg
-- i samma faktura": bonusstegen står på månadens faktura med deltagarveckorna (contracts.config.bonus.separateInvoice false) och
-- faktureras när anspråket skickas till kommunen (bonus.invoiceOn "submitted"). Avslår kommunen ett fakturerat anspråk, eller återtar
-- Miljonbemanning det, krediteras det på nästa faktura: en rad med antal −1 (src/core/bonus-billing.ts).
--
-- Före 0056 stod en bonusrad (invoice_lines.bonus_claim_id) bara på en bonusfaktura och bara för ett godkänt anspråk (triggern
-- invoice_lines_bonus_check, 0039). Nu, för alla roller (också service role):
--   * en rad utan anspråk står bara på en periodisk faktura – som förut;
--   * en bonusrad står på en periodisk faktura eller en bonusfaktura och gäller ett anspråk i radens ärende och fakturans avtal;
--   * en debitering (quantity > 0) gäller ett skickat eller godkänt anspråk;
--   * en kreditering (quantity < 0) gäller ett avslaget eller återtaget anspråk som är debiterat på en skapad faktura i avtalet (status
--     fortnox_created, booked, sent, paid, manual eller returned);
--   * quantity 0 nekas;
--   * en befintlig rad som ändras utan att anspråket, fakturan, ärendet eller tecknet ändras prövas inte mot anspråkets läge: en
--     returnerad faktura görs om med samma bonusrader (ekonomi.reissue), och anspråket kan ha avslagits sedan raden frystes – det
--     krediteras då på nästa faktura.
-- Triggern körs nu också när quantity ändras (tecknet avgör debitering eller kreditering).
--
-- Fakturor som skapats utanför appen och registreras i efterhand (Karims beslut 2026-12-03, I: oktober och november 2026 fakturerades
-- för hand i Fortnox): kolumnen invoice_drafts.registered_externally (boolean, standard false) märker en sådan faktura. Bara på en
-- sådan faktura får en debitering gälla ett anspråk som ännu är ett förslag (suggested) – det som stod på fakturan i Fortnox. Anspråket
-- faktureras då aldrig igen, inte heller när det skickas senare (src/core/bonus-billing.ts). Märkningen gäller bara periodiska
-- fakturor (invoice_drafts_registered_externally_check) och ändras aldrig efter att raden skapats (triggern
-- invoice_drafts_registered_externally_guard) – en vanlig faktura kan inte bli en registrerad, och tvärtom.
-- Vilka anspråk som faktureras och när (invoiceOn, separateInvoice) avgörs av avtalskonfigurationen i appen – triggern skyddar formen.
-- Beloppen syns som förut bara för ekonomen: invoice_lines läses och skrivs bara med åtkomsten billing (0008, 0023 – oförändrat), och
-- bonus_claims har aldrig belopp (bonus_claims_no_amount, 0039).
--
-- Speglas i src/data/policy.ts (invoiceLineKindOk), prövas i src/data/supabase/rls-parity.test.ts och
-- src/data/supabase/migration-0056.test.ts.
--
-- Driftordning (docs/DRIFT.md, "Incitamentsmodellen i faktureringen"): 0056 → koden → supabase/manual/2026-12-incitamentsmodellen-
-- faktura-botkyrka.sql. 0056 FÖRE koden – den nya koden skriver bonusrader på månadens faktura (efter den manuella filen). Den äldre
-- koden skriver bara rader som 0056 också tillåter. Inga rader ändras. Idempotent – tål att köras igen i SQL Editor. Med psql alltid -1.
--
-- Lås: triggern byts med ett kort lås på invoice_lines. Väntar en sats längre än 5 sekunder på ett lås avbryts körningen (felkod
-- 55P03) i stället för att andra frågor köar bakom den – kör då filen igen. Inställningen gäller bara den här körningen (återställs
-- sist i filen).
set lock_timeout = '5s';
set statement_timeout = '60s';

-- policy.ts invoiceDraftGuard: registered_externally bara på en periodisk faktura, och aldrig ändrad efter att raden skapats.
alter table public.invoice_drafts add column if not exists registered_externally boolean not null default false;
alter table public.invoice_drafts drop constraint if exists invoice_drafts_registered_externally_check;
alter table public.invoice_drafts add constraint invoice_drafts_registered_externally_check check (not registered_externally or kind = 'periodic');
create or replace function mm.guard_invoice_draft_registered_externally() returns trigger
language plpgsql set search_path = public, mm
as $$
begin
  if new.registered_externally is distinct from old.registered_externally then
    raise exception 'En faktura som registrerats från Fortnox förblir registrerad – märkningen ändras inte' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function mm.guard_invoice_draft_registered_externally() from public, anon;
drop trigger if exists invoice_drafts_registered_externally_guard on public.invoice_drafts;
create trigger invoice_drafts_registered_externally_guard before update of registered_externally on public.invoice_drafts
for each row execute function mm.guard_invoice_draft_registered_externally();

-- policy.ts invoiceLineKindOk.
create or replace function mm.check_invoice_line_kind() returns trigger
language plpgsql security definer set search_path = public, mm
as $$
declare
  k text;
  c text;
  claim_case text;
  claim_contract text;
  claim_status text;
  external boolean;
begin
  select d.kind, d.contract_id, d.registered_externally into k, c, external from public.invoice_drafts d where d.id = new.invoice_draft_id;
  if new.bonus_claim_id is null then
    if k is distinct from 'periodic' then
      raise exception 'En rad utan bonusanspråk står bara på en periodisk faktura' using errcode = '23514';
    end if;
    return new;
  end if;
  select b.case_id, b.contract_id, b.status into claim_case, claim_contract, claim_status from public.bonus_claims b where b.id = new.bonus_claim_id;
  if k is null or k not in ('periodic', 'bonus') or claim_case is distinct from new.case_id or claim_contract is distinct from c then
    raise exception 'En bonusrad står på en faktura i anspråkets avtal och gäller ett anspråk i radens ärende' using errcode = '23514';
  end if;
  if new.quantity = 0 then
    raise exception 'En bonusrad har antal 1 (debitering) eller −1 (kreditering)' using errcode = '23514';
  end if;
  -- Samma rad (samma anspråk, faktura, ärende och tecken): läget prövas inte igen – en returnerad faktura görs om med samma rader.
  if tg_op = 'UPDATE' and old.bonus_claim_id is not distinct from new.bonus_claim_id and old.invoice_draft_id = new.invoice_draft_id
     and old.case_id = new.case_id and sign(old.quantity) = sign(new.quantity) then
    return new;
  end if;
  if new.quantity > 0 then
    -- Karims beslut 2026-12-03 (I): en faktura som registrerats från Fortnox kan ha ett förslag som inte skickats än.
    if claim_status not in ('submitted', 'approved') and not (claim_status = 'suggested' and coalesce(external, false)) then
      raise exception 'En debitering gäller ett anspråk som är skickat till kommunen eller godkänt (eller ett förslag på en faktura som registrerats från Fortnox)' using errcode = '23514';
    end if;
  elsif claim_status not in ('rejected', 'withdrawn')
     or not exists (
       select 1 from public.invoice_lines l join public.invoice_drafts d on d.id = l.invoice_draft_id
        where l.bonus_claim_id = new.bonus_claim_id and l.quantity > 0 and l.id <> new.id and d.contract_id = c
          and d.status in ('fortnox_created', 'booked', 'sent', 'paid', 'manual', 'returned')
     ) then
    raise exception 'En kreditering gäller ett avslaget eller återtaget anspråk som är debiterat på en skapad faktura' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function mm.check_invoice_line_kind() from public, anon;
drop trigger if exists invoice_lines_bonus_check on public.invoice_lines;
create trigger invoice_lines_bonus_check before insert or update of invoice_draft_id, case_id, bonus_claim_id, quantity on public.invoice_lines
for each row execute function mm.check_invoice_line_kind();

reset lock_timeout;
reset statement_timeout;
