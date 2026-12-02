-- Kontroll av källhänvisningar i månadsbedömningarnas text (granskningen efter Karims beslut 2026-12-02, fynd 1 och 6).
--
-- KÖRS FÖR HAND i SQL Editor – före och efter driftsättningen (docs/DRIFT.md, "Månadsbedömningen fylls i från AI-utkasten"). BARA
-- LÄSNING: filen ändrar ingenting och kan köras hur många gånger som helst.
--
-- Varför: kommunens rapport städar AI-text bara med den lätta städningen – parenteser med datum och "enligt <källa>" tas bort, men en
-- mening i en godkänd bedömning skrivs aldrig om och tas aldrig bort (coachen har gått igenom den). Text som tagits in före städningen
-- ("Coachen noterade att …", "Vid mötet den 24 november …", "Det framgår av mötesrapporten att …") eller som inte går att känna igen
-- som AI:s (ett äldre utkast som coachen tog innan ett nytt utkast skrevs, en plan som togs med Använd i den äldre koden) når därför
-- kommunen som den står om ingen ändrar den. Filen räknar sådana rader så att Miljonbemanning kan rätta dem före leveransen.
--
-- Vad den räknar: månadsbedömningar (observationen i ett område, sammanfattningen) och planer (planerade aktiviteter) vars text har en
-- källhänvisning – datum i parentes, "Källa:", "enligt anteckningen/mötesrapporten/dokumentationen/coachen", "Coachen noterade att …",
-- "Som coachen noterade", "framgår av mötesrapporten", "I anteckningen … står", källan först i en mening ("Mötesrapporten nämner …"),
-- "Vid mötet den 24 november …" (inte ett möte med eller hos någon annan) och "Vid avstämningen …". Godkända och inte godkända var för
-- sig, och observationerna under en nivå 1–3 för sig (de är nivåns belägg). Bara antal och radernas id – aldrig text.
--
-- Svaret: en rad per fält och status med antal träffar, antal rader och radernas id. Inga rader = inga hänvisningar kvar. Regeln är en
-- kontroll för människor: den kan räkna en vanlig mening (t.ex. planens "Vid mötet den 9 december ska …") – Miljonbemanning läser
-- raderna i appen och ändrar bara det som är en hänvisning.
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
)
select falt, status, count(*) as antal, count(distinct id) as rader, string_agg(distinct id, ', ' order by id) as id
  from hits
 group by falt, status
 order by falt, status;
