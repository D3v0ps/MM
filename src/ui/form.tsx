// Formulär: Field (etikett och fel) och kontrollerna Input, Select, TextArea, Check, Seg, DateInput, TimeInput.
// Kontrollerna inuti ett Field får id, aria-describedby (fel), aria-invalid och required automatiskt.
// Inga hjälptexter (Karims designregel 2026-11-11, igen 2026-11-27): behöver fältet förklaras görs etiketten om till en fråga,
// felet säger vad som gäller eller formuläret får ett bekräftelsesteg. Se src/ui/no-help-texts.test.ts.
import { createContext, useContext, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cn } from "./cn";
import { Icon, type IconName } from "./icons";

type FieldCtx = { id: string; labelId: string; describedBy?: string; invalid: boolean; required: boolean };
const FieldContext = createContext<FieldCtx | null>(null);

export type FieldProps = {
  label?: ReactNode;
  /**
   * Undantag – används inte. Hjälptexter är borttagna i hela appen (Karims designregel 2026-11-11, igen 2026-11-27).
   * Ett nytt help= kräver Karims beslut och en rad i undantagslistan i src/ui/no-help-texts.test.ts.
   */
  help?: ReactNode;
  /** Felmeddelande. Visas med ikon och läses upp; fältet markeras rött. */
  error?: ReactNode;
  required?: boolean;
  /** Kontrollens id (standard: genereras). */
  id?: string;
  /** Tar hela bredden i en FormGrid. */
  full?: boolean;
  className?: string;
  children: ReactNode;
};

export function Field({ label, help, error, required, id: idProp, full, className, children }: FieldProps) {
  const auto = useId();
  const id = idProp ?? `f${auto.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy = [help ? helpId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  const ctx: FieldCtx = { id, labelId: `${id}-label`, describedBy, invalid: !!error, required: !!required };
  return (
    <FieldContext.Provider value={ctx}>
      <div className={cn("flex min-w-0 flex-col gap-1.5", full && "col-span-full", className)}>
        {label && (
          <label htmlFor={id} id={ctx.labelId} className="text-body font-bold portal:text-h3">
            {label}
            {required && (
              <span className="font-extrabold before:ml-0.5 before:text-rod before:content-['*']">
                <span className="sr-only">(obligatoriskt)</span>
              </span>
            )}
          </label>
        )}
        {help && (
          <div id={helpId} className="text-small leading-[1.45] text-text-muted portal:text-portal">
            {help}
          </div>
        )}
        {/* mt-auto: i ett FormGrid ligger fälten i samma rad alltid i linje längst ner, oavsett hur lång hjälptexten är (2026-10-09). */}
        <div className="mt-auto flex min-w-0 flex-col gap-1.5">{children}</div>
        {error && (
          <div id={errorId} role="alert" className="flex items-start gap-1.5 text-small font-bold text-antracit portal:text-body">
            <Icon name="alert-circle" className="mt-px text-rod" />
            <span>{error}</span>
          </div>
        )}
      </div>
    </FieldContext.Provider>
  );
}

/** Kontrollens attribut från omgivande Field (id, beskrivning, fel, obligatoriskt). */
function useFieldProps(p: { id?: string; invalid?: boolean; required?: boolean; "aria-describedby"?: string }) {
  const f = useContext(FieldContext);
  const describedBy = [f?.describedBy, p["aria-describedby"]].filter(Boolean).join(" ") || undefined;
  const invalid = p.invalid ?? f?.invalid ?? false;
  return {
    id: p.id ?? f?.id,
    "aria-describedby": describedBy,
    "aria-invalid": invalid ? (true as const) : undefined,
    required: p.required ?? (f?.required || undefined),
  };
}

type InputBase = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value?: string | number | null;
  /** Nytt värde som text. */
  onValueChange?: (value: string) => void;
  onChange?: InputHTMLAttributes<HTMLInputElement>["onChange"];
  invalid?: boolean;
};

/** Textfält. type: text (standard), email, tel, number, search, password, url. */
export function Input({ value, onValueChange, onChange, invalid, className, id, required, type = "text", autoComplete = "off", ...rest }: InputBase & { type?: string }) {
  const fp = useFieldProps({ id, invalid, required, "aria-describedby": rest["aria-describedby"] });
  return (
    <input
      {...rest}
      {...fp}
      type={type}
      autoComplete={autoComplete}
      value={value ?? ""}
      onChange={(e) => {
        onChange?.(e);
        onValueChange?.(e.target.value);
      }}
      className={className}
    />
  );
}

/** Datum 'YYYY-MM-DD' (LocalDate). */
export const DateInput = (p: InputBase) => <Input {...p} type="date" />;
/** Klockslag 'HH:mm'. */
export const TimeInput = (p: InputBase) => <Input {...p} type="time" />;
/** Datum och tid 'YYYY-MM-DDTHH:mm' (LocalDateTime). */
export const DateTimeInput = (p: InputBase) => <Input {...p} type="datetime-local" />;

export type SelectOption = { value: string; label: string; disabled?: boolean } | string;

/** Inbyggd rullgardin (bäst för skärmläsare och i kommunportalen). placeholder = tomt första val. */
export function Select({
  value,
  onValueChange,
  onChange,
  options,
  groups,
  placeholder,
  invalid,
  className,
  id,
  required,
  ...rest
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange"> & {
  value?: string | null;
  onValueChange?: (value: string) => void;
  onChange?: SelectHTMLAttributes<HTMLSelectElement>["onChange"];
  options: readonly SelectOption[];
  /** Valen i grupper (optgroup), efter options – t.ex. kommundelarna per område. */
  groups?: readonly { label: string; options: readonly SelectOption[] }[];
  placeholder?: string;
  invalid?: boolean;
}) {
  const fp = useFieldProps({ id, invalid, required, "aria-describedby": rest["aria-describedby"] });
  const option = (o: SelectOption) =>
    typeof o === "string" ? (
      <option key={o} value={o}>
        {o}
      </option>
    ) : (
      <option key={o.value} value={o.value} disabled={o.disabled}>
        {o.label}
      </option>
    );
  return (
    <select
      {...rest}
      {...fp}
      value={value ?? ""}
      onChange={(e) => {
        onChange?.(e);
        onValueChange?.(e.target.value);
      }}
      className={className}
    >
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map(option)}
      {groups?.map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.options.map(option)}
        </optgroup>
      ))}
    </select>
  );
}

/** Flerradigt textfält. */
export function TextArea({
  value,
  onValueChange,
  onChange,
  invalid,
  rows = 3,
  className,
  id,
  required,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> & {
  value?: string | null;
  onValueChange?: (value: string) => void;
  onChange?: TextareaHTMLAttributes<HTMLTextAreaElement>["onChange"];
  invalid?: boolean;
}) {
  const fp = useFieldProps({ id, invalid, required, "aria-describedby": rest["aria-describedby"] });
  return (
    <textarea
      {...rest}
      {...fp}
      rows={rows}
      value={value ?? ""}
      onChange={(e) => {
        onChange?.(e);
        onValueChange?.(e.target.value);
      }}
      className={className}
    />
  );
}

/** Kryssruta med etikett (hela raden är klickbar, minst 44 px hög). */
export function Check({
  id,
  checked,
  onCheckedChange,
  disabled,
  children,
  className,
  invalid,
  "aria-describedby": describedBy,
}: {
  id?: string;
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  children?: ReactNode;
  className?: string;
  /** Felmarkering utan Field (t.ex. "Jag har gått igenom bedömningen" i månadsbedömningen). */
  invalid?: boolean;
  "aria-describedby"?: string;
}) {
  const auto = useId();
  const f = useContext(FieldContext);
  const cid = id ?? `c${auto.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <label htmlFor={cid} className={cn("flex min-h-11 cursor-pointer items-start gap-2.5 py-2 text-ui portal:text-portal", disabled && "cursor-not-allowed opacity-60", className)}>
      <input
        type="checkbox"
        id={cid}
        checked={!!checked}
        disabled={disabled}
        aria-describedby={[f?.describedBy, describedBy].filter(Boolean).join(" ") || undefined}
        aria-invalid={f?.invalid || invalid || undefined}
        onChange={(e) => onCheckedChange?.(e.target.checked)}
        className="mt-px size-[22px] flex-none accent-antracit"
      />
      <span>{children}</span>
    </label>
  );
}

export type SegOption<V extends string> = {
  value: V;
  label: ReactNode;
  icon?: IconName;
  /** Färg när valet är markerat: green → blå, yellow → ljusgrå, red → röd ram. */
  tone?: "green" | "yellow" | "red";
  lang?: string;
  dir?: "ltr" | "rtl";
  disabled?: boolean;
};

type SegBase<V extends string> = {
  options: readonly (SegOption<V> | V)[];
  /** Tillgängligt namn för gruppen. Inuti ett Field används fältets etikett. */
  ariaLabel?: string;
  id?: string;
  className?: string;
  /** Ett kommando pågår för gruppen: klick ignoreras (aria-disabled, aria-busy) men fokus stannar kvar – som Button pending. */
  busy?: boolean;
};
type SegSingle<V extends string> = SegBase<V> & {
  multi?: false;
  value: V | null | undefined;
  onValueChange: (value: V) => void;
  /** Valfritt enkelval: ett andra klick på det valda anropar onClear (töm valet). Bara där ett tomt svar är tillåtet – aldrig för obligatoriska val. */
  onClear?: () => void;
};
type SegMulti<V extends string> = SegBase<V> & { multi: true; value: readonly V[] | null | undefined; onValueChange: (value: V[]) => void };

const SEG_TONE = {
  green: "aria-pressed:bg-bla aria-pressed:text-antracit",
  yellow: "aria-pressed:bg-ljusgra aria-pressed:text-antracit",
  red: "aria-pressed:border-[3px] aria-pressed:border-rod aria-pressed:bg-vit aria-pressed:text-antracit",
} as const;

/** Knappgrupp för snabba val (ett klick). multi = flerval (value är en lista), onClear = valfritt enkelval. Knapparna har aria-pressed. */
export function Seg<V extends string>(props: SegSingle<V> | SegMulti<V>) {
  const f = useContext(FieldContext);
  const { options, ariaLabel, id, className, busy } = props;
  const selected = (v: V) => (props.multi ? (props.value ?? []).includes(v) : props.value === v);
  const toggle = (v: V) => {
    if (busy) return;
    if (props.multi) {
      const cur = [...(props.value ?? [])];
      props.onValueChange(cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]);
    } else if (props.onClear && props.value === v) props.onClear();
    else props.onValueChange(v);
  };
  return (
    <div
      role="group"
      id={id}
      aria-label={ariaLabel}
      aria-labelledby={!ariaLabel && f ? f.labelId : undefined}
      aria-describedby={f?.describedBy}
      data-invalid={f?.invalid ? "" : undefined}
      aria-busy={busy || undefined}
      className={cn("inline-flex flex-wrap gap-1.5", className)}
    >
      {options.map((raw) => {
        const o: SegOption<V> = typeof raw === "string" ? { value: raw as V, label: raw } : (raw as SegOption<V>);
        const on = selected(o.value);
        return (
          <button
            key={o.value}
            type="button"
            lang={o.lang}
            dir={o.dir}
            disabled={o.disabled}
            aria-disabled={busy || undefined}
            aria-pressed={on}
            onClick={() => toggle(o.value)}
            className={cn(
              "inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-mb border-[1.5px] border-line-strong bg-vit px-3.5 py-2 text-ui font-semibold text-antracit [font-family:inherit]",
              "hover:border-antracit aria-pressed:border-antracit aria-pressed:bg-antracit aria-pressed:text-vit disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-progress aria-disabled:opacity-60",
              "portal:min-h-12 portal:min-w-12 portal:text-h3 [&_svg]:size-4",
              o.tone && SEG_TONE[o.tone],
            )}
          >
            {o.icon && <Icon name={o.icon} />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- Fel i formulär
/**
 * Flytta fokus till första fältet med fel (aria-invalid="true" eller en knappgrupp med data-invalid) i containern och skrolla det till mitten av skärmen.
 * Körs efter att felen har ritats (nästa bildruta). Returnerar inget – saknas fel händer ingenting.
 */
export function focusFirstError(container?: HTMLElement | null): void {
  if (typeof window === "undefined") return;
  requestAnimationFrame(() => {
    const root: ParentNode = container ?? document;
    // Knappgrupper (Seg) har inte aria-invalid – de märks med data-invalid.
    const el = root.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid]');
    if (!el) return;
    // Knappgrupper (Seg) markeras på gruppen: fokusera första knappen i den.
    const target = el.matches("input, select, textarea, button") ? el : (el.querySelector<HTMLElement>("input, select, textarea, button") ?? el);
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "center" });
  });
}

export type ErrorSummaryItem = { id: string; text: ReactNode };

/** Flytta fokus till felsammanfattningen (ErrorSummary med id) när den har ritats, och skrolla den i bild. */
export function focusErrorSummary(id: string): void {
  if (typeof window === "undefined") return;
  requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: "start" });
  });
}

/**
 * Sammanfattning av felen överst (eller vid knapparna) med länkar till fälten. Läses upp (role="alert"). Länkarna flyttar
 * fokus till fältet – de navigerar inte (adressen ändras inte). id: rutan kan ta emot fokus (tabIndex -1) – GOV.UK-mönstret,
 * där skärmen flyttar fokus till sammanfattningen överst efter ett misslyckat försök (focusErrorSummary).
 */
export function ErrorSummary({ items, title = "Rätta det här innan du går vidare", className, id }: { items: ErrorSummaryItem[]; title?: ReactNode; className?: string; id?: string }) {
  if (!items.length) return null;
  return (
    <div
      role="alert"
      id={id}
      tabIndex={id ? -1 : undefined}
      data-error-summary=""
      className={cn("flex flex-col gap-1.5 rounded-mb border-2 border-rod bg-vit px-4 py-3 text-ui portal:text-portal", className)}
    >
      <div className="flex items-center gap-1.5 font-bold">
        <Icon name="alert-circle" className="text-rod" />
        {title}
      </div>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {items.map((it) => (
          <li key={it.id}>
            <a
              href={`#${it.id}`}
              className="inline-flex min-h-11 items-center font-semibold"
              onClick={(e) => {
                e.preventDefault();
                const el = document.getElementById(it.id);
                if (!el) return;
                const target = el.matches("input, select, textarea, button") ? el : (el.querySelector<HTMLElement>("input, select, textarea, button") ?? el);
                target.focus({ preventScroll: true });
                target.scrollIntoView?.({ block: "center" });
              }}
            >
              {it.text}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
