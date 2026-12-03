"use client";
// Avtal och konfiguration (/admin/avtal, prototypens admin.avtal): avtalsfakta, konfigurationen i klarspråk med värden som
// inte är fastställda och Miljonbemannings interna regler. Prislistan och vitenas belopp visas inte här (beslut 5,
// 2026-10-07: belopp syns bara för rollen ekonom) – prislistan finns under Ekonomi (/ekonomi/prislista). Sidan ligger inte i menyn (beslut 2026-10-06) –
// systemadministratören når den från Användare och roller. Avtalsväljaren visas bara när det finns fler än ett avtal.
// Alla värden kommer från contracts.config via frågorna – inget avtalsvärde är hårdkodat här.
// Karims designregel (2026-11-11, 2026-11-27): ingen överrubrik, ingress, hjälptext eller fotnot. Det som förut stod som
// fotnot eller underrad (eskaleringstrappans varningar, KPI-flaggorna, progressionens räkneregel) står som rader (KV).
import { useState, type ReactNode } from "react";
import { ageGroupsOf, aiProviderText, areaChangeFrom, campaignAt, districtGroups, isUnset, progressionRuleText, pulseCampaigns, pulseScale, reportFromLevel, unsetHint, type ContractConfig } from "@/core/config";
import { kr, pct, plural } from "@/core/format";
import { endReasonLabel } from "@/core/labels";
import { swedishPhoneText } from "@/core/phone";
import { fmtDate, fmtDateTimeLong } from "@/core/time";
import { useCommand, useQuery } from "@/shell/backend";
import { path, useNav } from "@/shell/nav";
import type { ScreenProps } from "@/shell/routes";
import { DemoOnly, ProtoText } from "@/shell/runtime";
import {
  Badge, BuildPhase, Button, Card, Field, Icon, Input, Notice, Page, QueryView, Refreshing, Row, Section, Select, Stack, TabPanel, Table, Tabs, cn, toast, type IconName,
  type TabDef,
} from "@/ui";
import { adminContract, adminSetContractManager, adminSetCustomerContact, adminSetIntakeCoach, type ContractFacts, type ContractSummary, type ContractView } from "../api";
import { cap, DATA_ROLE, findUnset, humanPattern, LANGUAGE, OCCASION, ROLE_WORD, slaRuleText, UNIT, UNSET_INFO, whoDecides, WINDOW } from "../contract-text";
import { InternalRules } from "./interna";
import { Details, KV, Masonry, Pre, Unset, Val, YesNo } from "./parts";

type AvtalTab = "avtal" | "interna";
// Äldre adresser: ?flik=prislista och ?flik=priser visar avtalet (prislistan finns under Ekonomi, beslut 5). Jämförelsefliken
// finns inte längre – ?flik=jamfor visar också avtalet.
const TABS: AvtalTab[] = ["avtal", "interna"];
const tabOf = (v: string | null): AvtalTab => (TABS.includes(v as AvtalTab) ? (v as AvtalTab) : "avtal");

export function AvtalScreen({ query }: ScreenProps) {
  const nav = useNav();
  const avtal = query.get("avtal");
  const tab = tabOf(query.get("flik"));
  // Byte av avtal: det visade avtalet står kvar (dämpat) tills nästa har hämtats – väljaren och fokus ligger kvar.
  const q = useQuery(adminContract, avtal ? { contractId: avtal } : {}, { keepPrevious: true });
  const go = (next: { avtal?: string | null; flik?: AvtalTab }) =>
    nav.replace(path("/admin/avtal", { avtal: next.avtal !== undefined ? next.avtal : avtal, flik: (next.flik ?? tab) === "avtal" ? null : (next.flik ?? tab) }));
  const unsetN = q.data ? findUnset(q.data.config).length : null;
  const tabs: TabDef<AvtalTab>[] = [
    { id: "avtal", label: "Avtal och regler", icon: "file", count: unsetN },
    { id: "interna", label: "Interna regler (Miljonbemanning)", icon: "bell" },
  ];
  return (
    <Page
      title="Avtal och konfiguration"
      crumbs={[{ label: "Användare och roller", to: "/admin/anvandare" }, { label: "Avtal och konfiguration" }]}
    >
      <Tabs id="avtal" ariaLabel="Delar av avtalet" active={tab} onChange={(id) => go({ flik: id })} tabs={tabs} />
      <TabPanel tabsId="avtal" active={tab} className="flex flex-col gap-6">
        {tab === "avtal" && (
          <QueryView query={q}>
            {(d) => (
              <Refreshing busy={q.isPlaceholderData}>
                <div className="flex flex-col gap-6">
                  {d.contracts.length > 1 && <ContractPicker contracts={d.contracts} value={d.contract.id} onChange={(id) => go({ avtal: id })} />}
                  <ConfigTab d={d} />
                </div>
              </Refreshing>
            )}
          </QueryView>
        )}
        {tab === "interna" && <InternalRules />}
      </TabPanel>
    </Page>
  );
}

// ================================================================ Avtalsväljaren (bara när det finns fler än ett avtal)
function ContractPicker({ contracts, value, onChange }: { contracts: ContractSummary[]; value: string; onChange: (id: string) => void }) {
  return (
    <div role="group" aria-label="Välj avtal" className="grid grid-cols-2 gap-4 max-[620px]:grid-cols-1">
      {contracts.map((c) => {
        const on = c.id === value;
        return (
          <button
            type="button"
            key={c.id}
            aria-pressed={on}
            onClick={() => onChange(c.id)}
            className={cn(
              "flex min-h-full cursor-pointer flex-col gap-2 rounded-card border-[1.5px] border-ljusgra bg-vit p-4 text-left text-antracit [font:inherit] hover:border-antracit",
              on && "border-2 border-antracit shadow-[inset_5px_0_0_var(--color-rod)]",
            )}
          >
            <span className="flex items-center gap-2 font-extrabold">
              <Icon name={c.operational ? "building" : "briefcase"} />
              {c.customerName}
            </span>
            <span>
              {c.name} · {c.contractNumber}
            </span>
            <Row gap="sm">
              {c.status === "active" ? (
                <Badge tone="blue" icon="check">
                  Aktivt sedan {fmtDate(c.startsOn)}
                </Badge>
              ) : (
                <>
                  <Badge tone="outline" icon="clock">
                    Utkast – startar {fmtDate(c.startsOn)}
                  </Badge>
                  <BuildPhase fas={4} />
                </>
              )}
            </Row>
          </button>
        );
      })}
    </div>
  );
}

// ================================================================ Avtal och regler
function UnsetWarnings({ config }: { config: ContractConfig }) {
  const nav = useNav();
  const list = findUnset(config);
  if (!list.length) return null;
  return (
    <Notice tone="warn" icon="alert" title={`${plural(list.length, "värde är", "värden är")} inte fastställda – reglerna aktiveras inte`}>
      <Stack gap="sm" className="mt-1">
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
          {list.map((u) => {
            const info = UNSET_INFO[u.path];
            const hint = unsetHint(u.value);
            return (
              <li key={u.path}>
                <b>{info ? info[0] : u.path}</b> – {info ? whoDecides(info[1]) : "Ska fastställas"}
                {hint && <span className="text-text-muted"> ({/^(Förslag|Alternativ|Fastställs)/.test(hint) ? hint.charAt(0).toLowerCase() + hint.slice(1) : hint})</span>}
              </li>
            );
          })}
        </ul>
        <DemoOnly>
          <div>
            <Button kind="secondary" icon="help" onClick={() => nav.push("/om/fragor")}>
              Öppna frågor till Botkyrka
            </Button>
          </div>
        </DemoOnly>
      </Stack>
    </Notice>
  );
}

function FactsCard({ k, yearShort }: { k: ContractFacts; yearShort: string }) {
  return (
    // Delmålen (Karims beslut 2026-11-11): systemadministratören ändrar avtalets katalog på sidan Delmål.
    <Card title="Avtalsfakta" icon="file" actions={<Button kind="secondary" icon="target" to={`/avtal/delmal?avtal=${encodeURIComponent(k.id)}`}>Delmål</Button>}>
      <div className="grid grid-cols-2 gap-x-8 gap-y-3 max-[620px]:grid-cols-1">
        <KV
          items={[
            ["Kund", `${k.customerName} (${k.customerOrgNr})`],
            ["Leverantör", `${k.supplierName} (${k.supplierOrgNr})`],
            ["Avtal", k.name],
            ["Avtalsnummer", k.contractNumber],
            ["Diarienummer", k.dnr],
            ["Avtalsperiod", k.endsOn ? `${fmtDate(k.startsOn)} – ${fmtDate(k.endsOn)}` : `Från ${fmtDate(k.startsOn)}`],
            ["Uppsägning", k.termination ?? "–"],
          ]}
        />
        <KV
          items={[
            ["Status", k.status === "active" ? <Badge tone="blue" icon="check">Aktivt</Badge> : <Badge tone="outline" icon="clock">Utkast</Badge>],
            ["Personuppgiftsroll", DATA_ROLE[k.dataRole] ?? k.dataRole],
            ["Ärendeprefix", `${k.casePrefix} – till exempel ${k.casePrefix}-${yearShort}-0001`],
            ["Tillåtna e-postdomäner", k.emailDomains.length ? k.emailDomains.join(", ") : "Inga ännu – läggs till före start"],
            ["Avtalsansvarig", <ManagerCell key="manager" k={k} />],
            ["Intagsansvarig – tar emot nya deltagare", <IntakeCoachCell key="intake" k={k} />],
            ["Kommunens avtalsansvarig", <CustomerContactCell key="customer-contact" k={k} />],
            ["Omfattning", k.scope ?? "–"],
          ]}
        />
      </div>
    </Card>
  );
}

/**
 * Avtalsansvarig (beslut 2026-10-08, valfritt steg 3): systemadministratören väljer bland kollegorna med rollen avtalsansvarig i
 * avtalet. Rollen ges under Användare och roller – här pekas bara avtalet om.
 */
function ManagerCell({ k }: { k: ContractFacts }) {
  const save = useCommand(adminSetContractManager);
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string>(k.managerId ?? "");
  const submit = async () => {
    if (!picked || picked === k.managerId) {
      setEditing(false);
      return;
    }
    const r = await save.run({ contractId: k.id, userId: picked }).catch(() => null);
    if (!r || !r.ok) {
      toast((r && !r.ok && r.message) || "Avtalsansvarig kunde inte ändras.", "error");
      return;
    }
    toast(`${k.managerOptions.find((o) => o.id === picked)?.name ?? "Kollegan"} är nu avtalsansvarig.`);
    setEditing(false);
  };
  if (!editing) {
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>{k.managerName}</span>
        {k.managerOptions.length > 0 && (
          <Button kind="ghost" icon="edit" onClick={() => { setPicked(k.managerId ?? k.managerOptions[0].id); setEditing(true); }}>
            Ändra
          </Button>
        )}
      </span>
    );
  }
  return (
    <Stack gap="sm">
      <Field id="avtal-manager" label="Vem är avtalsansvarig?">
        <Select id="avtal-manager" value={picked} onValueChange={setPicked} options={k.managerOptions.map((o) => ({ value: o.id, label: o.name }))} />
      </Field>
      <Row gap="sm">
        <Button kind="primary" icon="check" pending={save.pending} onClick={() => void submit()}>
          Spara
        </Button>
        <Button kind="ghost" onClick={() => setEditing(false)}>
          Avbryt
        </Button>
      </Row>
    </Stack>
  );
}

/** Valet "Ingen" i listan (ett tomt värde är inget val i Select). */
const NO_INTAKE = "ingen";

/**
 * Intagsansvarig (Karims beslut 2026-11-09): systemadministratören väljer coachen som tar emot avtalets nya beställningar – eller
 * ingen, och då tar samordnaren emot som förut. Rollen coach ges under Användare och roller.
 */
function IntakeCoachCell({ k }: { k: ContractFacts }) {
  const save = useCommand(adminSetIntakeCoach);
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string>(k.intakeCoachId ?? NO_INTAKE);
  const submit = async () => {
    const userId = picked === NO_INTAKE ? null : picked;
    if (userId === k.intakeCoachId) {
      setEditing(false);
      return;
    }
    const r = await save.run({ contractId: k.id, userId }).catch(() => null);
    if (!r || !r.ok) {
      toast((r && !r.ok && r.message) || "Intagsansvarig kunde inte ändras.", "error");
      return;
    }
    toast(userId ? `${k.intakeCoachOptions.find((o) => o.id === userId)?.name ?? "Kollegan"} är nu intagsansvarig.` : "Avtalet har ingen intagsansvarig. Samordnaren tar emot nya beställningar.");
    setEditing(false);
  };
  if (!editing) {
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>{k.intakeCoachName ?? "Ingen (samordnaren tar emot)"}</span>
        <Button kind="ghost" icon="edit" onClick={() => { setPicked(k.intakeCoachId ?? NO_INTAKE); setEditing(true); }}>
          Ändra <span className="sr-only">intagsansvarig</span>
        </Button>
      </span>
    );
  }
  return (
    <Stack gap="sm">
      <Field id="avtal-intake" label="Vem tar emot nya deltagare?">
        <Select
          id="avtal-intake" value={picked} onValueChange={setPicked}
          options={[{ value: NO_INTAKE, label: "Ingen (samordnaren tar emot)" }, ...k.intakeCoachOptions.map((o) => ({ value: o.id, label: o.name }))]}
        />
      </Field>
      <Row gap="sm">
        <Button kind="primary" icon="check" pending={save.pending} onClick={() => void submit()}>
          Spara
        </Button>
        <Button kind="ghost" onClick={() => setEditing(false)}>
          Avbryt
        </Button>
      </Row>
    </Stack>
  );
}

type ContactForm = { name: string; phone: string; email: string };
type ContactField = keyof ContactForm;
const CONTACT_FIELDS: { key: ContactField; id: string; label: string; type: string }[] = [
  { key: "name", id: "avtal-kontakt-namn", label: "Namn", type: "text" },
  { key: "phone", id: "avtal-kontakt-telefon", label: "Telefon", type: "tel" },
  { key: "email", id: "avtal-kontakt-epost", label: "E-post", type: "email" },
];

/**
 * Kommunens avtalsansvarig (Karims beslut 2026-11-27): kontaktpersonen för avtalet hos kommunen. Namn, telefon och e-post som
 * markerbar text – aldrig tel:- eller mailto:-länkar. Bara systemadministratören ändrar (canEditCustomerContact); alla tre fälten
 * tomma tar bort kontaktpersonen.
 */
function CustomerContactCell({ k }: { k: ContractFacts }) {
  const save = useCommand(adminSetCustomerContact);
  const c = k.customerContact;
  const saved: ContactForm = c ? { name: c.name, phone: swedishPhoneText(c.phone), email: c.email } : { name: "", phone: "", email: "" };
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<ContactForm>(saved);
  const [errors, setErrors] = useState<Partial<Record<ContactField, string>>>({});
  const open = () => {
    setForm(saved);
    setErrors({});
    setEditing(true);
  };
  const submit = async () => {
    const r = await save.run({ contractId: k.id, ...form }).catch(() => null);
    if (r && !r.ok && r.error === "unchanged") {
      setEditing(false);
      return;
    }
    if (r && !r.ok && r.error === "invalid") {
      setErrors((r.fields ?? {}) as Partial<Record<ContactField, string>>);
      return;
    }
    if (!r || !r.ok) {
      toast((r && !r.ok && r.message) || "Kommunens avtalsansvarig kunde inte sparas.", "error");
      return;
    }
    const cleared = !form.name.trim() && !form.phone.trim() && !form.email.trim();
    toast(cleared ? "Kommunens avtalsansvarig är borttagen." : "Kommunens avtalsansvarig är sparad.");
    setEditing(false);
  };
  if (!editing) {
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {c ? (
          <span className="flex flex-col">
            <span>{c.name}</span>
            <span className="tabular-nums select-all">{swedishPhoneText(c.phone)}</span>
            <span className="select-all">{c.email}</span>
          </span>
        ) : (
          <span>–</span>
        )}
        {k.canEditCustomerContact && (
          <Button kind="ghost" icon="edit" onClick={open}>
            Ändra <span className="sr-only">kommunens avtalsansvarig</span>
          </Button>
        )}
      </span>
    );
  }
  return (
    <Stack gap="sm">
      {CONTACT_FIELDS.map((f) => (
        <Field key={f.key} id={f.id} label={f.label} error={errors[f.key]}>
          <Input
            id={f.id} type={f.type} value={form[f.key]}
            onValueChange={(v) => {
              setForm((x) => ({ ...x, [f.key]: v }));
              setErrors((x) => ({ ...x, [f.key]: undefined }));
            }}
          />
        </Field>
      ))}
      <Row gap="sm">
        <Button kind="primary" icon="check" pending={save.pending} onClick={() => void submit()}>
          Spara
        </Button>
        <Button kind="ghost" onClick={() => setEditing(false)}>
          Avbryt
        </Button>
      </Row>
    </Stack>
  );
}

type CardDef = {
  title: string;
  icon: IconName;
  flush?: boolean;
  wide?: boolean;
  has: (c: ContractConfig, d: ContractView) => boolean;
  body: (c: ContractConfig, d: ContractView) => ReactNode;
  foot?: (c: ContractConfig) => ReactNode;
};

/** Prototypens eget värde under avtalets (bara i prototypen, ProtoText) – data, ingen förklaring. */
const Sub = ({ children }: { children?: ReactNode }) => <div className="mt-1">{children}</div>;
const pctOrUnset = (v: number | string | undefined | null) => (v == null ? "–" : isUnset(v) ? <Unset v={v} /> : pct(v as number, 0));

const CARDS: Record<string, CardDef> = {
  synlighet: {
    title: "Synlighet för kunden", icon: "eye", has: (c) => !!c.customerVisibility,
    body: (c, d) => {
      const v = c.customerVisibility!;
      const scopeWord: Record<string, string> = { own: "egna ärenden", unit: "enhetens ärenden", all: "alla ärenden" };
      const channelWord: Record<string, string> = { email: "mejl (formell kanal)", portal: "portal", phone: "telefon" };
      return (
        <Stack>
          <KV
            items={[
              "scope" in v && ["Ärenden kommunens användare ser", <><Val v={v.scope} />{v.prototypeScope && <Sub><ProtoText>{`I prototypen: ${scopeWord[v.prototypeScope]}`}</ProtoText></Sub>}</>],
              ["Individrapporter", <YesNo key="v" v={!!v.seesIndividualReports} />],
              ["Coachanteckningar", <YesNo key="v" v={!!v.seesCoachNotes} />],
              "seesSlaStats" in v && ["SLA-statistik", <span key="v" className="inline-flex flex-wrap items-center gap-1.5"><YesNo v={!!v.seesSlaStats} /> · inte fastställt</span>],
              c.reportDelivery && ["Rapporter levereras", c.reportDelivery.channel === "portal" ? "I portalen – mottagaren får en notis utan personuppgifter" : c.reportDelivery.channel],
              c.reportDelivery && ["Rapport som bilaga i e-post", <YesNo key="v" v={!!c.reportDelivery.emailAttachmentAllowed} />],
              c.reportDelivery && ["Mejl när veckorapporten om närvaro levereras", <YesNo key="v" v={!!c.reportDelivery.weeklyAttendanceEmail} />],
              c.orderChannels && ["Beställningskanaler", cap(c.orderChannels.map((o) => channelWord[o] ?? o).join(", "))],
              c.thirdCountryProcessing && ["Behandling utanför EU/EES", c.thirdCountryProcessing === "forbidden_without_written_approval" ? "Förbjuden utan kommunens skriftliga förhandsgodkännande" : c.thirdCountryProcessing],
              d.contract.operational && ["Internt mål", "Visas aldrig för kommunen – bara avtalsmålet"],
            ]}
          />
        </Stack>
      );
    },
  },
  faser: {
    title: "Faser", icon: "layers", has: (c) => !!c.phases,
    body: (c) => (
      <ol className="m-0 flex flex-col gap-2 pl-[22px]">
        {c.phases!.map((p) => (
          <li key={p.no} className="list-decimal">
            <b>Fas {p.no}</b> · {p.name}
          </li>
        ))}
      </ol>
    ),
  },
  fastnat: {
    title: "Fastnat i en fas", icon: "clock", has: (c) => !!c.stuckRules,
    body: (c, d) => {
      const pn = (no: number) => (c.phases ?? []).find((p) => p.no === no)?.name ?? "";
      return (
        <Stack gap="sm">
          <ul className="m-0 flex list-disc flex-col gap-2 pl-5">
            {c.stuckRules!.map((r) => (
              <li key={r.phase}>
                Fas {r.phase} ({pn(r.phase)}): flaggas efter {r.maxDays} dagar{r.unlessPlacementPlanned ? " – utom när praktik är planerad" : ""}.
              </li>
            ))}
          </ul>
          <KV
            items={[
              d.stuckCount != null && ["Flaggas just nu", plural(d.stuckCount, "ärende", "ärenden")],
              ["Flaggan går till", "Coach och samordnare"],
            ]}
          />
        </Stack>
      );
    },
  },
  progression: {
    title: "Progression", icon: "trending-up", has: (c) => !!c.progression,
    body: (c) => {
      const p = c.progression!;
      const lab = (k: string) => p.areaLabels[k] ?? k;
      const rule = progressionRuleText({ progression: p });
      // Avsnitt 4 i månadsrapporten (Karims beslut 2026-12-02, progression.reportFromLevel).
      const from = reportFromLevel(c);
      const monthlyReport = from == null ? "Alla områden" : from === 3 ? "Områden på nivå 3" : `Områden på nivå ${from}–3`;
      return (
        <Stack>
          <Stack gap="sm">
            <div className="text-label font-bold tracking-[0.09em] text-text-muted uppercase">Skala</div>
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5">
              {Object.entries(p.scale).map(([k, v]) => (
                <li key={k}>
                  <b>{k}</b> – {v}
                </li>
              ))}
            </ul>
          </Stack>
          <Stack gap="sm">
            <div className="text-label font-bold tracking-[0.09em] text-text-muted uppercase">Områden ({p.areas.length})</div>
            <ul className="m-0 list-disc pl-5">
              {p.areas.map((k) => (
                <li key={k}>{lab(k)}</li>
              ))}
            </ul>
          </Stack>
          <KV
            items={[
              p.optionalAreas.length > 0 && ["Valfria områden – inte fastställda", p.optionalAreas.map(lab).join(", ")],
              ["Observation krävs", `Från nivå ${p.observationRequiredFromLevel}`],
              ["Tydlig progression", rule.clear],
              ["Någon progression", rule.any],
              ["Räknas på", "Bara de obligatoriska områdena – de valfria räknas aldrig i statistiken till kommunen"],
              ["Månadsrapporten visar", monthlyReport],
            ]}
          />
        </Stack>
      );
    },
  },
  narvaro: {
    title: "Närvaro", icon: "check-square", has: (c) => !!c.attendance,
    body: (c) => (
      <KV
        items={[
          ["Frånvaronotis samma dag", <Val key="v" v={c.attendance!.sameDayNoticeOnInvalidAbsence} />],
          ["Upprepad ogiltig frånvaro", `${c.attendance!.repeatedAbsenceRule.absentInvalid} tillfällen inom ${c.attendance!.repeatedAbsenceRule.withinDays} dagar ger flagga och förslag på uppföljningsmöte`],
          ["Veckorapport", "Närvaro på deltagarnivå varje vecka, en rapport per handläggare"],
        ]}
      />
    ),
  },
  resultat: {
    title: "Resultat", icon: "target", has: (c) => !!c.result,
    body: (c) => {
      const r = c.result!;
      return (
        <KV
          items={[
            ["Definition", <><Val v={r.definition} />{r.prototypeDefinition && <Sub><ProtoText>{r.prototypeDefinition}</ProtoText></Sub>}</>],
            ["Räknas som resultat", r.countsAsResult.map((x) => endReasonLabel(x)).join(", ")],
            ["Räknas inte i nämnaren", <><Val v={r.excludedFromDenominator} />{r.prototypeExcluded && <Sub><ProtoText>{`I prototypen: ${r.prototypeExcluded.map((x) => endReasonLabel(x).toLowerCase()).join(", ")}.`}</ProtoText></Sub>}</>],
            ["Kräver verifiering", <YesNo key="v" v={!!r.requiresVerification} />],
            r.requiresVerification && ["Utan verifiering", "Resultatet visas som preliminärt"],
          ]}
        />
      );
    },
  },
  kpi: {
    title: "Nyckeltal (KPI:er)", icon: "chart", flush: true, wide: true, has: (c) => !!c.kpis,
    body: (c) => {
      const kpis = c.kpis!;
      const withN = kpis.some((k) => k.minN != null);
      // Vem som flaggas (förut en fotnot under tabellen) står som rader.
      const r = kpis.find((k) => k.notify);
      return (
        <>
        <Table
          caption="Nyckeltal och mål"
          rows={kpis.map((k) => ({ ...k, id: k.key }))}
          columns={[
            {
              key: "label", label: "Nyckeltal",
              render: (k) => (
                <>
                  <div className="font-bold">{k.label ?? k.key}</div>
                  {k.windows && <div className="text-text-muted">{cap(k.windows.map((w) => WINDOW[w] ?? w).join(", "))}</div>}
                </>
              ),
            },
            { key: "ct", label: "Avtalsmål", render: (k) => pctOrUnset(k.contractTarget) },
            { key: "it", label: "Internt mål", render: (k) => pctOrUnset(k.internalTarget) },
            ...(withN ? [{ key: "n", label: "Minsta underlag", render: (k: (typeof kpis)[number]) => (k.minN != null ? `${k.minN} avslut` : "–") }] : []),
          ]}
        />
        {r?.notify && (
          <div className="border-t border-ljusgra px-[18px] py-3">
            <KV
              items={[
                ["Flagga under internt mål", cap(r.notify.belowInternal.map((x) => ROLE_WORD[x] ?? x).join(", "))],
                ["Flagga under avtalsmål", cap(r.notify.belowContract.map((x) => ROLE_WORD[x] ?? x).join(", "))],
              ]}
            />
          </div>
        )}
        </>
      );
    },
  },
  sla: {
    title: "Svarstider och sista dagar (SLA)", icon: "clock", flush: true, wide: true, has: (c) => !!c.sla,
    body: (c) => (
      <Table
        caption="SLA"
        rows={c.sla!.map((s) => ({ ...s, id: s.key }))}
        columns={[
          { key: "label", label: "Vad", render: (s) => <span className="font-bold">{s.label ?? s.key}</span> },
          { key: "rule", label: "Regel", render: (s) => slaRuleText(s) ?? <Unset v={isUnset(s.within) ? s.within : s.due} /> },
          { key: "auto", label: "Automatiskt", render: (s) => (s.automatic ? <YesNo v /> : "–") },
        ]}
      />
    ),
  },
  // Puls & kvalitetsmätningen (Karims beslut 2026-11-25): skalan och utskicken ur avtalet – tiderna via campaignAt.
  puls: {
    title: "Puls & kvalitetsmätning", icon: "smile", has: (c) => !!c.pulse,
    body: (c) => {
      const p = c.pulse!;
      const scale = pulseScale(c);
      return (
        <KV
          items={[
            ["Skala", `1–${scale.max}`],
            ["Nöjd", `${scale.satisfiedFrom}–${scale.max}`],
            ...pulseCampaigns(c).map((x): [string, string] => [
              `Utskick ${x.key}`,
              [`Mejl ${fmtDateTimeLong(campaignAt(x, x.sendOn))}`, x.remindOn ? `påminnelse ${fmtDateTimeLong(campaignAt(x, x.remindOn))}` : null, `sista dag ${fmtDate(x.validThrough)}`].filter(Boolean).join(" · "),
            ]),
            ["Tillfällen (äldre pulsmätning)", cap(p.occasions.map((o) => OCCASION[o] ?? o).join(" och "))],
            ["Språk", cap(p.languages.map((l) => LANGUAGE[l] ?? l).join(", "))],
            ["Sammanställning", `Visas först vid minst ${p.minNForAggregate} svar`],
            ["Synlighet", "Coachen ser inte enskilda svar"],
          ]}
        />
      );
    },
  },
  statistik: {
    title: "Statistik", icon: "chart", has: (c) => !!c.statistics,
    body: (c) => (
      <KV
        items={[
          ["På begäran", `Högst ${c.statistics!.onRequestMaxPerYear} gånger per år, även ett år efter avtalsslut`],
          ["Kostnadsfritt", <YesNo key="v" v={!!c.statistics!.free} />],
          // Karims beslut 2026-11-25: åldersgrupperna och kommundelarna per område, i avtalets ordning.
          ...(ageGroupsOf(c) ? [["Åldersgrupper", ageGroupsOf(c)!.map((g) => g.label).join(", ")] as [string, string]] : []),
          ...districtGroups(c).map((g): [string, string] => [g.region.label, g.items.map((x) => x.label).join(", ")]),
        ]}
      />
    ),
  },
  fakturering: {
    title: "Fakturering", icon: "card", has: (c) => !!c.billing,
    body: (c) => {
      const b = c.billing!;
      const fallback: Record<string, string> = { export_xlsx_pdf: "export till Excel och PDF", botkyrka_fakturaportal: "Botkyrkas fakturaportal" };
      return (
        <KV
          items={[
            ["Enhet", UNIT[b.unit] ?? b.unit],
            ["Debiterbar vecka", b.billableWeekRule === "every_iso_week_with_at_least_one_enrolled_day_excluding_paused_weeks" ? "Alla ISO-veckor med minst en inskriven dag, utom pausade veckor" : b.billableWeekRule],
            ["Veckans månad", b.weekToMonthRule === "iso_thursday" ? "Den månad där veckans torsdag infaller" : b.weekToMonthRule],
            ["Veckor utan närvaro", b.flagZeroAttendanceWeeks ? "Flaggas för kontroll före fakturering" : "Flaggas inte"],
            // Karims beslut 2026-11-25: bekräftade beställningar faktureras från planerat startdatum.
            ["Före starten", b.billFromPlannedStart ? "Faktureras från planerat startdatum i orderbekräftelsen" : "Faktureras inte"],
            // Karims beslut 2026-12-02: ett byte av yrkesområde gäller från bytesmånaden (standard när nyckeln saknas).
            ["Byte av yrkesområde", areaChangeFrom(c) === "next_month" ? "Det nya yrkesområdet faktureras från månaden efter bytet" : "Det nya yrkesområdet faktureras från bytesmånaden"],
            ["Fakturor", b.invoicePer === "case_and_month" ? "En faktura per ärende och månad" : b.invoicePer === "contract_and_month" ? "En faktura per avtal och månad med en rad per ärende" : b.invoicePer],
            ["Samlingsfaktura", <YesNo key="v" v={!!b.collectiveInvoiceAllowed} yes="Tillåten" no="Inte tillåten" />],
            ["Beställarreferens", `${b.buyerReference.required ? "Krävs" : "Frivillig"} – ${humanPattern(b.buyerReference.pattern)}`],
            ["Inköpsordernummer", `${b.purchaseOrderNumber.required ? "Krävs" : "Bara om kommunen lämnat ett"} – ${humanPattern(b.purchaseOrderNumber.pattern)}`],
            ["Faktureringsobjekt", b.invoicedObject === "case_number" ? "Ärendenumret" : b.invoicedObject],
            ["Upparbetat och återstående", <YesNo key="v" v={!!b.showAccruedAndRemaining} yes="Anges på fakturan" no="Anges inte" />],
            ["Betalningsvillkor", `${b.paymentTermsDays} dagar`],
            ["Ofakturerat", `Varning efter ${b.unbilledWarningDays} dagar`],
            ["Format", b.format === "peppol_bis_3_via_fortnox" ? "Peppol BIS Billing 3 via Fortnox" : b.format],
            ["Reserv", cap(b.fallback.map((f) => fallback[f] ?? f).join(", "))],
          ]}
        />
      );
    },
  },
  bonus: {
    title: "Progression och resultat", icon: "award", has: (c) => !!c.bonus,
    body: (c, d) => (
      <KV
        items={[
          ["Status", c.bonus!.enabled ? "Påslagen – steg 1–5 (beslut 2026-11-04)" : <Row key="v" gap="sm">Avstängd – modellen ej fastställd<BuildPhase fas={3} off /></Row>],
          ["Modell", <Val key="v" v={c.bonus!.model} />],
          !!c.bonus!.steps?.length && ["Steg", c.bonus!.steps.slice().sort((x, y) => x.step - y.step).map((s) => `${s.step} ${s.label}`).join(" · ")],
          c.bonus!.offset === "never" && ["Avräkning", "Stegen räknas aldrig av mot varandra – de läggs ihop upp till taket per deltagare"],
          // Taket är ett belopp och syns bara för ekonomen (beslut 5) – servern lämnar inte ut det här.
          c.bonus!.enabled && ["Tak per deltagare", c.bonus!.capOre != null ? kr(c.bonus!.capOre) : "Enligt avtalet"],
          // Steg 1 (Karims beslut 2026-12-03, bonus.step1Evidence): kartläggningen före och månadsbedömningen efter.
          c.bonus!.attendanceMinPercent != null && [
            "Steg 1",
            c.bonus!.step1Evidence
              ? `Närvaro minst ${c.bonus!.attendanceMinPercent} %${c.bonus!.step1Evidence.intakeApproved ? ", en godkänd kartläggning" : ""} och minst ${plural(c.bonus!.step1Evidence.minApprovedMonthly, "godkänd månadsbedömning", "godkända månadsbedömningar")}`
              : `Närvaro minst ${c.bonus!.attendanceMinPercent} % och dokumenterad progression i godkända månadsbedömningar`,
          ],
          c.bonus!.speedWeeks != null && ["Snabbt resultat", `Arbete eller studier inom ${plural(c.bonus!.speedWeeks, "vecka", "veckor")} från start`],
          c.bonus!.sustainMonths != null && ["Hållbart resultat", `Arbetet eller studierna kvarstår efter ${plural(c.bonus!.sustainMonths, "månad", "månader")}`],
          c.bonus!.resultWindowMonthsAfterEnd != null && ["I anslutning till insatsen", `Under insatsen eller inom ${plural(c.bonus!.resultWindowMonthsAfterEnd, "månad", "månader")} efter slutdatum`],
          ["Egen faktura", <YesNo key="v" v={!!c.bonus!.separateInvoice} />],
          // Karims beslut 2026-12-03 (bonus.invoiceOn): när ett steg faktureras.
          ["Faktureras", c.bonus!.invoiceOn === "submitted" ? "När anspråket skickas till kommunen" : "När kommunen godkänner anspråket"],
          ["Underlag samlas in", `${plural(d.bonusCandidates, "händelse", "händelser")} markerade som möjligt underlag för progression och resultat`],
        ]}
      />
    ),
  },
  viten: {
    title: "Viten och avvikelser", icon: "alert-circle", has: (c, d) => !!c.penalties || d.penaltiesHidden,
    body: (c) => (
      <KV
        items={[
          // Beloppen syns bara för ekonomen (beslut 5) – servern lämnar inte ut dem här.
          ["Vite vid avvikelse", c.penalties ? `${kr(c.penalties.deviationOre)} per tillfälle` : "Per tillfälle enligt avtalet."],
          ["Vite vid bristfällig information", c.penalties ? `${kr(c.penalties.insufficientInformationOre)} per tillfälle` : "Per tillfälle enligt avtalet."],
          !!c.economicDeviation && ["Ekonomisk avvikelse", c.economicDeviation],
          c.keyPersonnelChangeRequiresApproval !== undefined && ["Byte av nyckelpersonal", c.keyPersonnelChangeRequiresApproval ? "Kräver kommunens godkännande" : "Kräver inte godkännande"],
        ]}
      />
    ),
  },
  eskalering: {
    title: "Eskaleringstrappa", icon: "flag", flush: true, wide: true, has: (c) => !!c.escalationLadder,
    body: (c) => {
      // Varningarna och uppsägningen (förut en fotnot) räknas fram ur konfigurationen och står som rader.
      const w = c.escalationLadder!.filter((x) => /skriftlig varning/i.test(x.text)).map((x) => x.step);
      return (
        <>
          <Table
            caption="Eskaleringstrappa"
            rows={c.escalationLadder!.map((s) => ({ ...s, id: String(s.step) }))}
            columns={[
              { key: "step", label: "Steg", num: true },
              { key: "level", label: "Nivå", render: (s) => cap(s.level) },
              { key: "text", label: "Innebörd" },
            ]}
          />
          <div className="border-t border-ljusgra px-[18px] py-3">
            <KV
              items={[
                w.length > 0 && ["Skriftliga varningar", `Steg ${w.length > 1 ? `${Math.min(...w)}–${Math.max(...w)}` : w[0]}`],
                ["Uppsägning", `Efter ${c.warningsBeforeTermination} varningar`],
              ]}
            />
          </div>
        </>
      );
    },
  },
  avslut: {
    title: "Avslut och gallring", icon: "database", has: (c) => !!c.termination,
    body: (c) => (
      <KV
        items={[
          ["Återlämning av data", `Inom ${c.termination!.returnDataWithinDays} dagar efter avtalsslut`],
          ["Radering efter återlämning", <YesNo key="v" v={!!c.termination!.deleteAfterReturn} />],
          "retention" in c && ["Gallring under avtalstiden", <Val key="v" v={c.retention} />],
          // Bilagor till beställningen gallras inte automatiskt (beslut 5, 2026-10-08) – ingen avtalsregel att visa.
        ]}
      />
    ),
  },
  bestallning: {
    title: "Beställning och konton", icon: "file-plus", has: (c) => !!c.orderPeriods || !!c.selfRegistration,
    body: (c) => (
      <KV
        items={[
          c.orderPeriods && [
            "Omfattning att välja",
            `${c.orderPeriods.months.map((m) => `${m} månader`).join(" eller ")}${c.orderPeriods.allowOther ? ", eller annan tidsperiod med motivering" : ""}`,
          ],
          [
            "Konto utan inbjudan",
            c.selfRegistration?.emailDomains.length
              ? `Alla med en adress som slutar på @${c.selfRegistration.emailDomains.join(" eller @")} kan skapa ett konto som handläggare`
              : "Nej – bara inbjudna",
          ],
        ]}
      />
    ),
  },
  ai: {
    title: "AI-stöd", icon: "sparkles", has: (c) => !!c.ai,
    body: (c) => (
      <KV
        items={[
          ["Status", <Row key="v" gap="sm">Test pågår<BuildPhase fas={2} /></Row>],
          // Leverantören i klarspråk ("Gemini Flash via Google Cloud Vertex AI (EU)"), inte konfigurationens nyckel.
          ["AI-leverantör", <Val key="v" v={c.ai!.provider}>{aiProviderText(c)}</Val>],
          ["Inspelning", c.ai!.recordingApprovedByCustomer ? `Godkänd av kommunen ${fmtDate(c.ai!.recordingApprovedByCustomer)} – kräver deltagarens samtycke` : "–"],
        ]}
      />
    ),
  },
};

const SECTIONS: [string, string[]][] = [
  ["Leverans och insyn", ["synlighet", "bestallning", "faser", "fastnat", "progression", "narvaro"]],
  ["Mål och uppföljning", ["resultat", "kpi", "sla", "puls", "statistik"]],
  ["Ekonomi och avtalsvillkor", ["fakturering", "bonus", "viten", "eskalering", "avslut", "ai"]],
];

function ConfigTab({ d }: { d: ContractView }) {
  const cfg = d.config;
  const card = (key: string) => {
    const c = CARDS[key];
    return (
      <Card key={key} title={c.title} icon={c.icon} flush={c.flush} foot={c.foot ? c.foot(cfg) : undefined}>
        {c.body(cfg, d)}
      </Card>
    );
  };
  return (
    <Stack gap="lg">
      {d.contract.operational ? (
        <UnsetWarnings config={cfg} />
      ) : (
        <Notice tone="info" title={`Utkast – avtalet startar ${fmtDate(d.contract.startsOn)}. Konfigurationen är inte komplett.`} />
      )}
      <FactsCard k={d.contract} yearShort={d.yearShort} />
      {SECTIONS.map(([title, keys]) => {
        const ks = keys.filter((k) => CARDS[k].has(cfg, d));
        if (!ks.length) return null;
        const wide = ks.filter((k) => CARDS[k].wide);
        const narrow = ks.filter((k) => !CARDS[k].wide);
        return (
          <Section title={title} key={title}>
            {wide.map(card)}
            {narrow.length > 0 && <Masonry items={narrow.map(card)} />}
          </Section>
        );
      })}
      <Details summary="JSON (contracts.config)">
        <Pre text={JSON.stringify(cfg, null, 2)} />
      </Details>
    </Stack>
  );
}

