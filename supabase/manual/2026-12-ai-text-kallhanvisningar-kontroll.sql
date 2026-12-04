-- Kontroll av källhänvisningar i det som kommunen ser och kommer att se (Karims beslut 2026-12-02 d, samordnarens beslut 2026-12-03).
--
-- KÖRS FÖR HAND i SQL Editor – före och efter driftsättningen (docs/DRIFT.md, "Månadsbedömningen fylls i från AI-utkasten"). BARA
-- LÄSNING: filen ändrar ingenting och kan köras hur många gånger som helst.
--
-- Varför: koden skriver aldrig om lagrad text (samordnarens beslut 2026-12-03). Kommunens rapport, frysningen vid leveransen, sidan och
-- coachens sparning visar och sparar texten exakt som den står. Ett nytt AI-utkast som hänvisar till underlaget fylls aldrig i, men text
-- som redan står i en bedömning – ifylld av den förra koden, tagen med Använd eller Godta, eller i en godkänd bedömning – når kommunen
-- som den står om ingen ändrar den ("Enligt anteckningen …", "Coachen noterade att …", "Vid mötet den 24 november …", "(9 nov)").
-- Filen listar raderna så att Miljonbemanning kan läsa dem i appen och ändra det som är en hänvisning före godkännandet och leveransen.
--
-- Vad den räknar – det kommunen ser eller kommer att se:
--   observation (nivå 0) / observation (nivå 1–3)   observationen i ett område i en månadsbedömning (godkänd eller inte)
--   sammanfattning                                  månadsbedömningens sammanfattning
--   planerade aktiviteter                           planen för nästa månad
--   levererad rapport                               en levererad månads- eller slutrapport som inte är ersatt – ögonblicksbilden
--                                                    (reports.snapshot, det kommunen har fått): observationerna, sammanfattningen
--                                                    och planen. Den ändras inte; en rättelse görs med Rätta.
-- Regeln: datum i parentes, "Källa:", "enligt anteckningen/mötesrapporten/dokumentationen/coachen", "Coachen noterade …", "Som coachen
-- noterade", "framgår av mötesrapporten", "I anteckningen … står", källan först i en mening ("Mötesrapporten nämner …"), "Vid mötet den
-- 24 november …" (inte ett möte med eller hos någon annan) och "Vid avstämningen …". Status för sig. Bara antal och radernas id – aldrig
-- text.
--
-- Svaret: en rad per fält och status med antal träffar, antal rader och radernas id. Inga rader = inga hänvisningar kvar. Regeln är en
-- kontroll för människor: den kan räkna en vanlig mening (t.ex. planens "Vid mötet den 9 december ska …") – Miljonbemanning läser
-- raderna i appen och ändrar bara det som är en hänvisning. En godkänd bedömning ändras inte av koden och inte i appen (CLAUDE.md:
-- en godkänd bedömning ändras aldrig) – raderna med status approved tas upp med Karim före leveransen (SPEC §13 fråga 46).
with ref(re) as (
  values ($re$\(\s*\d{1,2}(:[ae])?(\s*(,|och)\s*\d{1,2}(:[ae])?)*\s+(jan|feb|mar|apr|maj|jun|jul|aug|sep|okt|nov|dec)|\[\s*\d{1,2}(:[ae])?\s+(jan|feb|mar|apr|maj|jun|jul|aug|sep|okt|nov|dec)|käll(a|an|or)\s*:|enligt\s+((den|det|de|en|coachens|coachernas|senaste|månadens|godkända)\s+)*([a-zåäöé]*anteckning|mötesrapport|avstämning|dokumentation|journal|underlag|kartläggning|närvaroregistrering)|enligt\s+(huvud|jobb)?coach|coach(en|erna)\s+(har\s+|hade\s+)?(noter|anteckn|dokumenter|konstater|observer|registrer)[a-zåäöé]*\s+([^.]{0,60}\s)?att\s|(noter|anteckn|dokumenter|konstater|observer|registrer)[a-zåäöé]*\s+coach(en|erna)\s+att\s|som\s+coach(en|erna)\s+(har\s+|hade\s+)?(noter|anteckn|dokumenter|konstater|observer|skr[ei]v|beskr[ei]v)|(framgår|framgick|står|stod|visar|visade|nämns|noteras|beskrivs)\s+(det\s+)?(av|i|ur)\s+((den|det|de|coachens|senaste|månadens)\s+)*([a-zåäöé]*anteckning|mötesrapport|dokumentation|journal)|(av|i|ur)\s+((den|det|de|coachens|senaste|månadens)\s+)*([a-zåäöé]*anteckning|mötesrapport)[a-zåäöé]*\s+([^.]{0,60}\s)?(framgår|framgick|står|stod|beskrivs|beskrevs|nämns|nämndes|noteras|noterades)|(^|[.!?]\s+)((den|de|coachens|senaste)\s+)*([a-zåäöé]*anteckning(en|arna)|mötesrapport(en|erna))\s|(vid|under|på|i|efter)\s+(det\s+)?(senaste\s+)?(mötet|samtalet|träffen|avstämningen|avstämningsmötet|uppföljningsmötet|coachmötet|veckomötet)\s+den\s+\d{1,2}(:[ae])?\s+[a-zåäö]+\M(?!\.?\s+(med|hos)\s)|(vid|under|efter)\s+(den\s+)?(avstämningen|avstämningarna|avstämningsmötet|coachmötet|veckomötet)[\s,]$re$)
),
hits as (
  select case when coalesce((e.a ->> 'level')::int, 0) >= 1 then 'observation (nivå 1–3)' else 'observation (nivå 0)' end as falt, ma.id, ma.status
    from public.monthly_assessments ma
    cross join ref
    cross join lateral jsonb_each(ma.areas) e(k, a)
   where e.a ->> 'observation' ~* ref.re
  union all
  select 'sammanfattning', ma.id, ma.status
    from public.monthly_assessments ma cross join ref
   where ma.summary ~* ref.re
  union all
  select 'planerade aktiviteter', p.id, p.status
    from public.monthly_plans p cross join ref
   where p.planned_activities ~* ref.re
  union all
  select 'levererad rapport', r.id, r.kind
    from public.reports r
    cross join ref
    cross join lateral (
      select t from jsonb_path_query(r.snapshot -> 'model', '$.progression.rows[*].observation') x(t)
      union all
      select t from jsonb_path_query(r.snapshot -> 'model', '$.assessment.summary') x(t)
      union all
      select t from jsonb_path_query(r.snapshot -> 'model', '$.plan[*][1]') x(t)
    ) texts(t)
   where r.kind in ('monthly', 'final') and r.delivered_at is not null and not r.superseded and jsonb_typeof(texts.t) = 'string'
     and texts.t #>> '{}' ~* ref.re
)
select falt, status, count(*) as antal, count(distinct id) as rader, string_agg(distinct id, ', ' order by id) as id
  from hits
 group by falt, status
 order by falt, status;
