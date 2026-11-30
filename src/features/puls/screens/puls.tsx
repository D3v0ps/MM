"use client";
// Puls & kvalitetsmätningen (/puls/:token?, prototypens puls.svar): deltagarens mobilvy utan inloggning (Karims beslut 2026-11-25).
// Engångslänk, sex frågor som Kammarkollegiets nöjdhetsmätning: fyra på skalan 1–max (radioknappar, minst 44 px, valet med en
// bock – inte bara färg; sex rutor i rad, tre per rad under 360 px), Ja/Nej på kontakt och en fri text. Bara svenska i
// decemberutskicket: inget språkval och ingen märkning av översättningar. Startsidan har bara frivilligheten, att coachen inte ser
// svaren och länkens sista dag. Coachen ser aldrig enskilda svar. Länken skickas aldrig till skyddade ärenden.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { fmtDateFull } from "@/core/time";
import { useCommand, useQuery } from "@/shell/backend";
import type { ScreenProps } from "@/shell/routes";
import { DemoOnly } from "@/shell/runtime";
import { Brand, Button, ErrorNotice, Icon, Loading, Notice, PerspectiveLink, PulsePhone, Row, Seg, Stack, cn, toast, type IconName } from "@/ui";
import { pulseLink, pulseSubmit, type PulseLinkView } from "../api";
import { SURVEY, SURVEY_STEPS, type ScaleQuestion } from "../texts";

type Answers = { q1: number | null; q2: number | null; q3: number | null; q4: number | null; q5: "ja" | "nej" | null };
type Preview = "live" | "used" | "expired";
const tr = (s: string, vars: Record<string, string | number>): string => s.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] != null ? String(vars[k]) : m));

/** Behörighetsfel (403): sidan är deltagarens – en inloggad kollega som öppnar länken får klartext, inte "Din roll har inte behörighet". */
const isForbidden = (e: unknown) => e instanceof Error && (e as { code?: unknown }).code === "forbidden";

export function PulsScreen({ params }: ScreenProps) {
  const token = params.token;
  const q = useQuery(pulseLink, token ? { token } : {});
  return (
    <div className="flex w-[min(420px,100%)] flex-col gap-4">
      {q.error ? (
        isForbidden(q.error) ? (
          <Notice tone="info" title="Den här sidan är för deltagaren">
            Öppna länken i ett privat fönster eller logga ut först.
          </Notice>
        ) : (
          <ErrorNotice error={q.error} />
        )
      ) : !q.data ? (
        <Loading />
      ) : (
        <Pulse link={q.data} token={token} />
      )}
    </div>
  );
}

/** Ett val i en radiogrupp: hela rutan är etiketten (minst 44 × 44 px), valet visas med en bock och antracit yta. */
function Choice({ name, value, checked, onChange, children, srText, className }: {
  name: string; value: string; checked: boolean; onChange: () => void; children: ReactNode; srText?: string; className?: string;
}) {
  return (
    <label
      className={cn(
        "relative flex min-h-12 min-w-11 cursor-pointer items-center justify-center gap-1 rounded-xl border-2 border-line-strong bg-vit px-1 font-bold text-antracit",
        "has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-antracit",
        checked && "border-antracit bg-antracit text-vit",
        className,
      )}
    >
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} className="sr-only" />
      {checked && <Icon name="check" className="size-4 flex-none" />}
      <span>{children}</span>
      {srText && <span className="sr-only">{srText}</span>}
    </label>
  );
}

function Pulse({ link, token }: { link: PulseLinkView; token: string | undefined }) {
  const submitCmd = useCommand(pulseSubmit);
  const [step, setStep] = useState(0); // 0 = start, 1–4 = skalan, 5 = kontakt, 6 = fri text, 7 = tack
  const [ans, setAns] = useState<Answers>({ q1: null, q2: null, q3: null, q4: null, q5: null });
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Preview>("live");
  const t = SURVEY;
  const last = fmtDateFull(link.validThrough);
  const state =
    link.state === "missing" ? "missing" : preview === "used" ? "used" : preview === "expired" ? "expired" : step === 7 ? "thanks" : link.state === "open" ? "open" : link.state;
  // Vid varje stegbyte (Börja, Nästa, Tillbaka, tack): fokus till rubriken, så att skärmläsaren läser den nya frågan.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    document.querySelector<HTMLElement>("[data-step-heading]")?.focus();
  }, [step, state]);
  const scaleQ: ScaleQuestion | null = step >= 1 && step <= 4 ? t.scale[step - 1] : null;
  const answered = scaleQ ? ans[scaleQ.key] != null : step === 5 ? ans.q5 != null : step === 6;
  const set = <K extends keyof Answers>(k: K, v: Answers[K]) => setAns((x) => ({ ...x, [k]: v }));
  const submit = async () => {
    const r = await submitCmd.run({ ...(token ? { token } : {}), answers: ans, text }).catch(() => null);
    if (!r || !r.ok) {
      toast(r && !r.ok && r.error === "used" ? t.used : r && !r.ok && r.error === "expired" ? t.expired : t.missing, "error");
      return;
    }
    setStep(7);
  };

  const heading = (title: string, cls = "text-[1.3125rem]") => (
    <h1 id="pulse-step-heading" data-step-heading="" tabIndex={-1} className={cn("font-extrabold outline-none", cls)}>
      {title}
    </h1>
  );
  const scale = (q: ScaleQuestion) => (
    <Stack gap="sm">
      <div role="radiogroup" aria-labelledby="pulse-step-heading" className="grid grid-cols-6 gap-1.5 max-[359px]:grid-cols-3">
        {Array.from({ length: link.max }, (_, i) => i + 1).map((v) => (
          <Choice key={v} name={q.key} value={String(v)} checked={ans[q.key] === v} onChange={() => set(q.key, v)} srText={v === 1 ? ` – ${q.low}` : v === link.max ? ` – ${q.high}` : undefined}>
            {v}
          </Choice>
        ))}
      </div>
      <Row between className="text-body" aria-hidden="true">
        <span>1 = {q.low}</span>
        <span className="text-end">
          {link.max} = {q.high}
        </span>
      </Row>
    </Stack>
  );
  const screen = (icon: IconName, title: string, children?: ReactNode) => (
    <div className="flex flex-col items-center gap-4 py-3 text-center">
      <Icon name={icon} size="xl" />
      {heading(title, "text-[1.375rem]")}
      {children}
    </div>
  );
  let content: ReactNode;
  if (state === "missing") content = screen("alert-circle", t.missing);
  else if (state === "thanks") content = screen("check-circle", t.thanks, ans.q5 === "ja" ? <p>{t.thanksContact}</p> : undefined);
  else if (state === "used") content = screen("lock", t.used, <p>{t.usedText}</p>);
  else if (state === "expired") content = screen("clock", t.expired, link.validThrough ? <p>{tr(t.expiredText, { date: last })}</p> : undefined);
  else if (step === 0) {
    const lines: [IconName, string][] = [
      ["check-circle", t.voluntary],
      ["eye-off", t.coachHidden],
      ...(link.validThrough ? [["calendar", tr(t.validThrough, { date: last })] as [IconName, string]] : []),
    ];
    content = (
      <Stack>
        {heading(t.title, "text-[1.5rem]")}
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {lines.map(([icon, line]) => (
            <li key={line} className="flex flex-nowrap items-start gap-2.5">
              <Icon name={icon} className="mt-1 flex-none" />
              <span>{line}</span>
            </li>
          ))}
        </ul>
        <Button kind="primary" size="lg" block icon="arrow-right" onClick={() => setStep(1)}>
          {t.start}
        </Button>
      </Stack>
    );
  } else {
    content = (
      <Stack>
        <Stack gap="sm">
          <span className="sr-only">{tr(t.of, { n: step, total: SURVEY_STEPS })}</span>
          <div aria-hidden="true" className="grid gap-1" style={{ gridTemplateColumns: `repeat(${SURVEY_STEPS}, minmax(0, 1fr))` }}>
            {Array.from({ length: SURVEY_STEPS }, (_, i) => i + 1).map((n) => (
              <div key={n} className={cn("h-2 rounded-[2px] bg-ljusgra-ton2", n < step && "bg-bla", n === step && "bg-antracit")} />
            ))}
          </div>
        </Stack>
        {scaleQ ? (
          <>
            {heading(scaleQ.text)}
            {scale(scaleQ)}
          </>
        ) : step === 5 ? (
          <>
            {heading(t.q5)}
            <div role="radiogroup" aria-labelledby="pulse-step-heading" className="grid grid-cols-2 gap-4">
              {([["ja", t.yes], ["nej", t.no]] as const).map(([v, l]) => (
                <Choice key={v} name="q5" value={v} checked={ans.q5 === v} onChange={() => set("q5", v)} className="min-h-14 text-[1.0625rem]">
                  {l}
                </Choice>
              ))}
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="pulse-text" id="pulse-step-heading" data-step-heading="" tabIndex={-1} className="text-[1.3125rem] font-extrabold outline-none">
              {t.q6}
            </label>
            <div className="text-body" id="pulse-text-help">
              {t.textHelp}
            </div>
            <textarea id="pulse-text" rows={4} maxLength={500} value={text} aria-describedby="pulse-text-help" onChange={(e) => setText(e.target.value)} />
          </div>
        )}
        <Row between>
          <Button kind="ghost" onClick={() => setStep(step - 1)}>
            {t.back}
          </Button>
          {step < SURVEY_STEPS ? (
            <Button kind="primary" disabled={!answered} onClick={() => setStep(step + 1)}>
              {t.next}
            </Button>
          ) : (
            <Button kind="primary" icon="send" pending={submitCmd.pending} onClick={() => void submit()}>
              {t.submit}
            </Button>
          )}
        </Row>
      </Stack>
    );
  }
  return (
    <>
      <PulsePhone lang="sv" dir="ltr" className="pulse-phone">
        <Row between>
          <Brand name="Miljonbemanning" size="sm" />
          <span className="text-small">{link.location}</span>
        </Row>
        {content}
      </PulsePhone>
      <DemoOnly>
        <div lang="sv" className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <span className="text-small font-bold">Förhandsvisa länkens lägen</span>
            <Seg
              ariaLabel="Förhandsvisa länkens lägen"
              value={preview}
              onValueChange={setPreview}
              options={[
                { value: "live", label: "Aktuell länk" },
                { value: "used", label: "Redan använd" },
                { value: "expired", label: "Har gått ut" },
              ]}
            />
          </div>
          <Row gap="sm">
            <PerspectiveLink role="chef" to="/ledning?flik=puls" label="Se sammanställningen som chef" />
            <PerspectiveLink role="samordnare" to="/min-vecka" label="Se samordnarens uppgift" />
          </Row>
        </div>
      </DemoOnly>
    </>
  );
}
