// Vakt mot hjälptexter (Karims designregel 2026-11-11, igen 2026-11-27: "för mycket hjälptext"; CLAUDE.md, Språk och ton).
// Skärmarna har inga hjälptexter, taglines, överrubriker eller ingresser. Behöver en skärm förklaras görs etiketten om till en fråga,
// knappen får ett tydligare verb, felet säger vad som gäller eller åtgärden får ett bekräftelsesteg.
//
// Testet läser källkoden i src/features/**/screens/** och src/ui/vecka.tsx och stoppar:
//   1. props som heter help=, lead= eller eyebrow= (hjälptext vid fält, ingress, överrubrik),
//   2. Notice med förklarande brödtext: minst MAX_NOTICE_WORDS ord fast text i innehållet. Status eller fel står i title=;
//      innehållet är bara data (uttryck), knappar, länkar och korta ord som "Orsak:" eller "Det saknas:",
//   3. rubriker och text som börjar som en förklarande ruta ("Så fungerar …", "Det här händer …").
// Undantag bara genom ALLOWED nedan – lagkrav, säkerhet eller samtyckestexten, en rad var med skäl. Håll listan kort.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Undantag: "fil:prop" eller "fil:Notice \"rubrik\"" → skäl. Ett undantag som inte längre träffar något gör att testet fallerar. */
const ALLOWED: Readonly<Record<string, string>> = {
  'src/features/session/screens/logga-in.tsx:Notice "Kolla din e-post"':
    "Säkerhet: svaret efter Skicka kod får inte avslöja om kontot finns – texten är själva svaret, inte en förklaring.",
  'src/features/kommun/screens/logga-in.tsx:Notice "Kolla din e-post"':
    "Säkerhet: samma neutrala svar i kommunens portal – avslöjar inte om adressen finns.",
  'src/features/rapporter/screens/bygg-resultatfil.tsx:Notice "Filen innehåller namn"':
    "Krav (CLAUDE.md punkt 2 och 9): filen har personuppgifter – var den får sparas, att den inte mejlas och att hämtningen loggas.",
};

/** Så många ord fast text i en Notice räknas som en förklaring (en hel mening). */
const MAX_NOTICE_WORDS = 8;
const BANNED_PROPS = new Set(["help", "lead", "eyebrow"]);
/** Början på en förklarande ruta eller rubrik. */
const EXPLAINER = /^(Så fungerar|Det här händer|Bra att veta|Tänk på|Observera|Hur fungerar)\b/i;
/** Text i knappar och länkar är verb och mål, inte förklaringar. */
const ACTION_TAGS = new Set(["Button", "Btn", "Link", "CaseLink", "TitleLink", "PerspectiveLink", "a"]);

type Finding = { file: string; line: number; key: string; what: string };

const countWords = (text: string) => text.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
const tagOf = (n: ts.JsxElement | ts.JsxSelfClosingElement) => (ts.isJsxElement(n) ? n.openingElement.tagName : n.tagName).getText();
const attrsOf = (n: ts.JsxElement | ts.JsxSelfClosingElement) => (ts.isJsxElement(n) ? n.openingElement.attributes : n.attributes).properties;

/** Attributets värde som text: "x" eller {"x"} ger x, annars källkoden i klamrarna. */
function attrText(a: ts.JsxAttribute): string {
  const init = a.initializer;
  if (!init) return "";
  if (ts.isStringLiteral(init)) return init.text;
  if (ts.isJsxExpression(init) && init.expression) {
    const e = init.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
    return e.getText();
  }
  return init.getText();
}

type Lit = { words: number; texts: string[] };
const NONE: Lit = { words: 0, texts: [] };
const all = (xs: Lit[]): Lit => ({ words: xs.reduce((sum, x) => sum + x.words, 0), texts: xs.flatMap((x) => x.texts) });
const most = (xs: Lit[]): Lit => xs.reduce((a, b) => (b.words > a.words ? b : a), NONE);
const textLit = (t: string): Lit => (t ? { words: countWords(t), texts: [t] } : NONE);

/**
 * Fast text i en Notice: JSX-text och strängar i uttrycken – inte i attribut och inte i knappar eller länkar. Räknar det som kan stå
 * samtidigt: av två grenar (a ? "x" : "y", plural(n, "en", "flera")) räknas den längsta, villkor och jämförelser är kod, inte text.
 */
function literal(n: ts.Node): Lit {
  if ((ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && ACTION_TAGS.has(tagOf(n))) return NONE;
  if (ts.isJsxAttributes(n)) return NONE;
  if (ts.isJsxText(n)) return textLit(n.getText().replace(/\s+/g, " ").trim());
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) return textLit(n.text.trim());
  if (ts.isConditionalExpression(n)) return most([literal(n.whenTrue), literal(n.whenFalse)]);
  if (ts.isBinaryExpression(n)) {
    const op = n.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return literal(n.right);
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return most([literal(n.left), literal(n.right)]);
    if (op === ts.SyntaxKind.PlusToken) return all([literal(n.left), literal(n.right)]);
    return NONE;
  }
  if (ts.isCallExpression(n)) return most(n.arguments.map(literal));
  if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) return NONE;
  const parts: Lit[] = [];
  ts.forEachChild(n, (c) => {
    parts.push(literal(c));
  });
  return all(parts);
}

/** Hittar hjälptexter i en källfil (tsx). file är sökvägen från repots rot (med /). */
function scanSource(file: string, source: string): Finding[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Finding[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (n: ts.Node): void => {
    if (ts.isJsxAttribute(n)) {
      const name = n.name.getText(sf);
      if (BANNED_PROPS.has(name)) found.push({ file, line: lineOf(n), key: `${file}:${name}`, what: `${name}=` });
      if (name === "title" && EXPLAINER.test(attrText(n))) found.push({ file, line: lineOf(n), key: `${file}:title "${attrText(n)}"`, what: "förklarande rubrik" });
    }
    if (ts.isJsxText(n) && EXPLAINER.test(n.getText(sf).trim())) {
      found.push({ file, line: lineOf(n), key: `${file}:text "${n.getText(sf).trim()}"`, what: "förklarande rubrik" });
    }
    if (ts.isJsxElement(n) && tagOf(n) === "Notice") {
      const { words, texts: text } = all(n.children.map(literal));
      if (words >= MAX_NOTICE_WORDS) {
        const title = attrsOf(n).find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(sf) === "title");
        found.push({ file, line: lineOf(n), key: `${file}:Notice "${title ? attrText(title) : ""}"`, what: `Notice med förklarande text: "${text.join(" … ")}"` });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Filerna som vakten läser: alla skärmar och Min vecka-kitet. */
function scopeFiles(): string[] {
  const features = join(ROOT, "src", "features");
  const files: string[] = [];
  for (const f of readdirSync(features)) {
    const screens = join(features, f, "screens");
    try {
      if (statSync(screens).isDirectory()) walk(screens, files);
    } catch {
      // området har inga skärmar
    }
  }
  files.push(join(ROOT, "src", "ui", "vecka.tsx"));
  return files.map((p) => relative(ROOT, p).split(sep).join("/")).sort();
}

describe("inga hjälptexter i skärmarna (Karims designregel)", () => {
  const files = scopeFiles();
  const findings = files.flatMap((f) => scanSource(f, readFileSync(join(ROOT, f), "utf8")));

  it("läser alla skärmar", () => {
    // Skydd mot en vakt som inte läser något (fel sökväg): det finns över 100 skärmfiler.
    expect(files.length).toBeGreaterThanOrEqual(90);
    expect(files).toContain("src/ui/vecka.tsx");
    expect(files).toContain("src/features/kommun/screens/bestall.tsx");
  });

  it("har inga help=, lead=, eyebrow= eller förklarande Notice utanför undantagen", () => {
    const bad = findings.filter((x) => !(x.key in ALLOWED)).map((x) => `${x.file}:${x.line} ${x.what}`);
    expect(bad).toEqual([]);
  });

  it("varje undantag träffar något och har ett skäl", () => {
    const used = new Set(findings.map((x) => x.key));
    expect(Object.keys(ALLOWED).filter((k) => !used.has(k))).toEqual([]);
    for (const reason of Object.values(ALLOWED)) expect(reason.length).toBeGreaterThan(20);
  });
});

describe("vakten känner igen hjälptexter", () => {
  const scan = (src: string) => scanSource("x.tsx", src).map((x) => x.what);

  it("stoppar help=, lead= och eyebrow=", () => {
    expect(scan(`const a = <Field label="Namn" help="Förnamn och efternamn."><Input /></Field>;`)).toEqual(["help="]);
    expect(scan(`const a = <Page title="Ärenden" lead="Här ser du alla ärenden." />;`)).toEqual(["lead="]);
    expect(scan(`const a = <Page title="Ärenden" eyebrow={"Coach · Sara"} />;`)).toEqual(["eyebrow="]);
  });

  it("stoppar en Notice med förklarande brödtext men inte status, fel och data", () => {
    expect(scan(`const a = <Notice tone="info" title="Det här händer">Grupp och inbjudningar ändras direkt när du sparar ändringen.</Notice>;`)).toEqual([
      'Notice med förklarande text: "Grupp och inbjudningar ändras direkt när du sparar ändringen."',
      "förklarande rubrik",
    ]);
    expect(scan(`const a = <Notice tone="warn">{ok ? "Fakturan behöver giltig beställarreferens och godkända veckor utan närvaro." : ""}</Notice>;`)).toHaveLength(1);
    expect(scan(`const a = <Notice tone="warn" title="Fastnat i fas 1">{v.days} dagar i fasen – gränsen är {v.max} dagar.</Notice>;`)).toEqual([]);
    expect(scan(`const a = <Notice tone="critical" title="Stopp">Det saknas: {missing.join(", ")}. <Button onClick={go}>Gå till avvikelsen och fyll i det som saknas nu</Button></Notice>;`)).toEqual([]);
    expect(scan(`const a = <Notice tone="ok" title="Orderbekräftelsen är publicerad i portalen och kommunen har fått ett mejl" />;`)).toEqual([]);
  });

  it("stoppar förklarande rutor som kort eller rubrik", () => {
    expect(scan(`const a = <Card title="Så fungerar rapporterna" icon="info"><p>{x}</p></Card>;`)).toEqual(["förklarande rubrik"]);
    expect(scan(`const a = <Label className="m-0">Det här händer när du sparar</Label>;`)).toEqual(["förklarande rubrik"]);
  });

  it("släpper ListItem leading= och sr-only-text", () => {
    expect(scan(`const a = <ListItem leading={<Avatar name={n} />} title={n} sub={c} />;`)).toEqual([]);
    expect(scan(`const a = <span className="sr-only">Ej registrerad – närvaron för tillfället är inte registrerad ännu</span>;`)).toEqual([]);
  });
});
