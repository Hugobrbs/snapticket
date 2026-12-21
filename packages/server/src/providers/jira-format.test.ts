import { describe, expect, it } from "vitest";
import { makeReport } from "../fixtures";
import { renderMarkdown } from "../markdown";
import { markdownToAdf, markdownToWiki, wikiEscape, type AdfNode } from "./jira-format";

// Contenu permis par nœud (sous-ensemble de la spécification ADF utilisé par le convertisseur).
const BLOCKS = new Set(["paragraph", "heading", "bulletList", "orderedList", "codeBlock", "blockquote", "table"]);
const INLINE = new Set(["text", "hardBreak"]);
const ALLOWED: Record<string, Set<string>> = {
  paragraph: INLINE,
  heading: INLINE,
  bulletList: new Set(["listItem"]),
  orderedList: new Set(["listItem"]),
  listItem: new Set(["paragraph", "bulletList", "orderedList", "codeBlock"]),
  codeBlock: new Set(["text"]),
  blockquote: new Set(["paragraph", "bulletList", "orderedList", "codeBlock"]),
  table: new Set(["tableRow"]),
  tableRow: new Set(["tableHeader", "tableCell"]),
  tableHeader: new Set(["paragraph", "bulletList", "orderedList", "codeBlock", "blockquote", "heading"]),
  tableCell: new Set(["paragraph", "bulletList", "orderedList", "codeBlock", "blockquote", "heading"]),
};

/** Vérifie les règles ADF : structure, texte non vide, marques compatibles, liens http(s). */
function assertValidAdf(node: AdfNode, path = "doc"): void {
  if (node.type === "text") {
    expect(typeof node.text, path).toBe("string");
    expect(node.text!.length, `${path} : texte vide`).toBeGreaterThan(0);
    const marks = node.marks ?? [];
    if (marks.some((m) => m.type === "code")) {
      expect(marks.every((m) => m.type === "code" || m.type === "link"), `${path} : code combiné`).toBe(true);
    }
    for (const mark of marks) {
      expect(["strong", "em", "code", "link", "subsup"]).toContain(mark.type);
      if (mark.type === "link") expect(mark.attrs?.href).toMatch(/^(https?|mailto):/);
      if (mark.type === "subsup") expect(mark.attrs).toEqual({ type: "sub" });
    }
    expect(new Set(marks.map((m) => m.type)).size, `${path} : marque en double`).toBe(marks.length);
    return;
  }
  if (node.type === "hardBreak") return;
  const allowed = ALLOWED[node.type];
  expect(allowed, `${path} : nœud inattendu ${node.type}`).toBeDefined();
  if (node.type === "heading") expect(node.attrs?.level).toBeGreaterThanOrEqual(1);
  if (node.type === "codeBlock") for (const child of node.content ?? []) expect(child.marks, `${path} : marque en code`).toBeUndefined();
  if (["listItem", "blockquote", "table", "tableRow", "tableHeader", "tableCell", "bulletList", "orderedList"].includes(node.type)) {
    expect(node.content?.length, `${path} : ${node.type} vide`).toBeGreaterThan(0);
  }
  for (const [n, child] of (node.content ?? []).entries()) {
    expect(allowed!.has(child.type), `${path} > ${child.type} interdit dans ${node.type}`).toBe(true);
    assertValidAdf(child, `${path}.${node.type}[${n}]`);
  }
}

function assertValidDoc(doc: ReturnType<typeof markdownToAdf>) {
  expect(doc.version).toBe(1);
  expect(doc.type).toBe("doc");
  for (const block of doc.content) {
    expect(BLOCKS.has(block.type), `bloc ${block.type}`).toBe(true);
    assertValidAdf(block);
  }
}

const texts = (node: AdfNode): string[] => (node.type === "text" ? [node.text!] : (node.content ?? []).flatMap(texts));

const HOSTILE = "{code}x{code} [lien|http://evil.test] | *gras* !img.png! _it_ -barré- {{mono}} [~admin] \\\\ &#123; (x)";

describe("markdownToAdf", () => {
  it("convertit un rapport complet en ADF valide", () => {
    const report = makeReport({
      metadata: { plan: "pro|team", "`x`": "a``b" },
      network: [
        { method: "GET", url: "/api/orders?a=|", status: 503, durationMs: 120, at: "2026-12-21T10:00:01.000Z" },
        { method: "POST", url: "/api/x", status: 0, durationMs: 9, at: "2026-12-21T10:00:01.000Z" },
      ],
    });
    const markdown = renderMarkdown(report, {
      locale: "fr",
      reporter: { name: "Camille", email: "c@acme.test", verified: true, via: "SSO" },
      screenshotUrl: "https://files.test/x.jpg",
    });
    const doc = markdownToAdf(markdown);
    assertValidDoc(doc);

    const types = doc.content.map((n) => n.type);
    expect(types).toContain("blockquote");
    expect(types).toContain("heading");
    expect(types).toContain("bulletList");
    expect(types).toContain("codeBlock");
    expect(types).toContain("table");

    const table = doc.content.find((n) => n.type === "table")!;
    expect(table.content).toHaveLength(3);
    expect(table.content![0]!.content!.every((c) => c.type === "tableHeader")).toBe(true);
    expect(table.content!.every((row) => row.content!.length === 4)).toBe(true);

    const all = doc.content.flatMap(texts).join("\n");
    expect(all).toContain("Sur 1440px le bouton sort de sa carte."); // pas d’échappement Markdown résiduel
    expect(all).toContain("TypeError: x is undefined");
    expect(all).not.toMatch(/\\[[\]()*_|#!-]/);
  });

  it("conserve le texte hostile tel quel, sans lien ni marque", () => {
    const markdown = renderMarkdown(makeReport({ description: HOSTILE, title: "**titre** [x](http://evil)" }), { locale: "fr" });
    const doc = markdownToAdf(markdown);
    assertValidDoc(doc);
    const quote = doc.content.find((n) => n.type === "blockquote" && texts(n).join("").includes("{code}"))!;
    const textNodes = quote.content!.flatMap((p) => p.content ?? []);
    expect(textNodes.map((n) => n.text ?? "").join("")).toBe(HOSTILE);
    expect(textNodes.every((n) => !n.marks)).toBe(true);
    // Le seul lien du document est celui de la page.
    const links = JSON.stringify(doc).match(/"href":"[^"]+"/g);
    expect(links).toEqual(['"href":"https://recette.acme.test/profil?tab=1"']);
  });

  it("gère titres, listes numérotées, citations multi-paragraphes, gras, italique, indice et sauts de ligne", () => {
    const doc = markdownToAdf(
      [
        "### Étapes (2)",
        "",
        "1. `10:02:03` Clic · `button « Exporter »`",
        "2. **Saisie** _champ_",
        "",
        "> premier\\* paragraphe",
        "> suite",
        ">",
        "> second",
        "",
        "<sub>Envoyé · `id`</sub>",
      ].join("\n"),
    );
    assertValidDoc(doc);
    expect(doc.content[0]).toMatchObject({ type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Étapes (2)" }] });
    expect(doc.content[1]).toMatchObject({ type: "orderedList", attrs: { order: 1 } });
    expect(doc.content[1]!.content![0]!.content![0]!.content).toEqual([
      { type: "text", text: "10:02:03", marks: [{ type: "code" }] },
      { type: "text", text: " Clic · " },
      { type: "text", text: "button « Exporter »", marks: [{ type: "code" }] },
    ]);
    expect(doc.content[1]!.content![1]!.content![0]!.content).toEqual([
      { type: "text", text: "Saisie", marks: [{ type: "strong" }] },
      { type: "text", text: " " },
      { type: "text", text: "champ", marks: [{ type: "em" }] },
    ]);
    expect(doc.content[2]).toEqual({
      type: "blockquote",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "premier* paragraphe" }, { type: "hardBreak" }, { type: "text", text: "suite" }] },
        { type: "paragraph", content: [{ type: "text", text: "second" }] },
      ],
    });
    expect(doc.content[3]!.content).toEqual([
      { type: "text", text: "Envoyé · ", marks: [{ type: "subsup", attrs: { type: "sub" } }] },
      { type: "text", text: "id", marks: [{ type: "code" }] },
    ]);
  });

  it("tableau GFM : « \\| » d'une cellule redevient « | », cellules manquantes complétées", () => {
    const doc = markdownToAdf("| A | B |\n|---|---|\n| `a\\|b` | x \\| y |\n| seul |");
    assertValidDoc(doc);
    const rows = doc.content[0]!.content!;
    expect(rows.map((row) => row.content!.map((c) => texts(c).join("")))).toEqual([
      ["A", "B"],
      ["a|b", "x | y"],
      ["seul", ""],
    ]);
  });

  it("code en ligne à plusieurs accents graves et code dans un lien", () => {
    const doc = markdownToAdf("``a`b`` et ` `` ` et [`x`](<https://a.test/(p)>)");
    assertValidDoc(doc);
    expect(doc.content[0]!.content).toEqual([
      { type: "text", text: "a`b", marks: [{ type: "code" }] },
      { type: "text", text: " et " },
      { type: "text", text: "``", marks: [{ type: "code" }] },
      { type: "text", text: " et " },
      { type: "text", text: "x", marks: [{ type: "link", attrs: { href: "https://a.test/(p)" } }, { type: "code" }] },
    ]);
  });

  it("une image devient un lien, une pièce jointe une mention ; javascript: n'est jamais un lien", () => {
    const doc = markdownToAdf(
      "![Capture](<https://files.test/x.jpg>)\n\n![Capture](<attachment:snapticket-1.jpg>)\n\n[clic](<javascript:alert(1)>)",
      { locale: "en" },
    );
    assertValidDoc(doc);
    expect(doc.content[0]!.content).toEqual([{ type: "text", text: "Capture", marks: [{ type: "link", attrs: { href: "https://files.test/x.jpg" } }] }]);
    expect(doc.content[1]!.content).toEqual([
      { type: "text", text: "Attachment: " },
      { type: "text", text: "snapticket-1.jpg", marks: [{ type: "code" }] },
    ]);
    expect(doc.content[2]!.content).toEqual([{ type: "text", text: "clic" }]);
  });

  it("un bloc de code garde son contenu brut, sans marque, et un bloc vide reste valide", () => {
    const doc = markdownToAdf("````text\nligne ```\n**pas gras** [x](<y>)\n````\n\n```\n```");
    assertValidDoc(doc);
    expect(doc.content[0]).toEqual({
      type: "codeBlock",
      attrs: { language: "text" },
      content: [{ type: "text", text: "ligne ```\n**pas gras** [x](<y>)" }],
    });
    expect(doc.content[1]).toEqual({ type: "codeBlock", attrs: { language: "text" } });
  });
});

describe("markdownToWiki", () => {
  it("convertit un rapport complet en wiki markup", () => {
    const markdown = renderMarkdown(makeReport(), {
      locale: "fr",
      reporter: { name: "Camille", verified: false },
      screenshotUrl: "attachment:snapticket-3f8a.jpg",
    });
    const wiki = markdownToWiki(markdown);
    expect(wiki).toMatch(/^\{quote\}\nRetour de recette/);
    expect(wiki).toContain("* *Gravité :* Majeur");
    expect(wiki).toContain("* *Page :* [Profil|https://recette.acme.test/profil?tab=1]");
    expect(wiki).toContain("h3. Description");
    expect(wiki).toContain("!snapticket-3f8a.jpg|thumbnail!");
    expect(wiki).toContain("{noformat}\n[error] 10:00:00 UTC TypeError: x is undefined\n{noformat}");
    expect(wiki).toContain("||Méthode||URL||Statut||Durée||");
    expect(wiki).toContain("|{{GET}}|{{/api/orders}}|503|120 ms|");
    expect(wiki).toContain("{{fr&#45;FR}}");
  });

  it("un texte hostile ne produit ni macro, ni lien, ni tableau, ni mise en forme, ni image, ni mention", () => {
    const markdown = renderMarkdown(
      makeReport({
        title: "x",
        description: `${HOSTILE}\nh1. Faux titre\nbq. fausse citation\n# liste\n* puce\n- tiret\n----\n||a||b||`,
        selection: undefined,
        console: [{ level: "error", message: "{noformat}\n{code}evil{code}\n[x|http://evil]", at: "2026-12-21T10:00:00.000Z" }],
        network: undefined,
        metadata: { "{code}": "[a|b] *c* !d! |e|" },
        environment: { ...makeReport().environment, env: "{color:red}x{color}", release: undefined },
      }),
      { locale: "fr" },
    );
    const wiki = markdownToWiki(markdown);

    // Partie description : aucun caractère actif brut.
    const quote = wiki.split("h3. Description\n\n")[1]!.split("\n\nh3.")[0]!;
    const body = quote.replace(/^\{quote\}\n|\n\{quote\}$/g, "");
    expect(body.replace(/&#\d+;/g, "")).not.toMatch(/[{}[\]|*_!#\\~^+&()-]/);
    expect(body).toContain("h1&#46; Faux titre");
    expect(body).toContain("bq&#46; fausse citation");
    expect(body).toContain("&#123;code&#125;x&#123;code&#125;");
    expect(body).toContain("&#91;lien&#124;http://evil.test&#93;");

    // Code en ligne : accolades et crochets en entités, jamais de {{ }} prématuré.
    expect(wiki).toContain("{{&#123;color:red&#125;x&#123;color&#125;}}");
    expect(wiki).toContain("{{&#91;a&#124;b&#93; &#42;c&#42; &#33;d&#33; &#124;e&#124;}}");

    // Bloc de code : la balise fermante est neutralisée, le reste est littéral.
    const block = wiki.split("{noformat}\n")[1]!.split("\n{noformat}")[0]!;
    expect(block).toContain("{\u200Bnoformat}");
    expect(block).toContain("{code}evil{code}");
    expect(wiki.match(/\{noformat\}/g)).toHaveLength(2);

    // Hors bloc {noformat} (littéral), aucun lien autre que celui de la page.
    const outside = wiki.replace(/\{noformat\}[\s\S]*?\{noformat\}/g, "");
    expect(outside.match(/\[[^\]]*\|[^\]]*\]/g)).toEqual(["[Profil|https://recette.acme.test/profil?tab=1]"]);
  });

  it("listes, citations, liens et images", () => {
    const wiki = markdownToWiki(
      [
        "### Étapes (2)",
        "",
        "1. `10:02:03` Clic",
        "2. **Saisie**",
        "",
        "> a",
        ">",
        "> b",
        "",
        "[lien](<https://a.test/x?q=[1]|{2}>) ![img](<https://a.test/i.png>) [js](<javascript:alert(1)>)",
        "",
        "<sub>Envoyé · `id`</sub>",
      ].join("\n"),
    );
    expect(wiki).toBe(
      [
        "h3. Étapes &#40;2&#41;",
        "",
        "# {{10:02:03}} Clic\n# *Saisie*",
        "",
        "{quote}\na\n\nb\n{quote}",
        "",
        "[lien|https://a.test/x?q=%5B1%5D%7C%7B2%7D] [img|https://a.test/i.png] js",
        "",
        "Envoyé · {{id}}",
      ].join("\n"),
    );
  });

  it("wikiEscape encode chaque caractère significatif", () => {
    expect(wikiEscape("a\\b{c}[d]|e*f_g-h+i^j~k?l!m#n&o(p)")).toBe(
      "a&#92;b&#123;c&#125;&#91;d&#93;&#124;e&#42;f&#95;g&#45;h&#43;i&#94;j&#126;k&#63;l&#33;m&#35;n&#38;o&#40;p&#41;",
    );
  });
});
