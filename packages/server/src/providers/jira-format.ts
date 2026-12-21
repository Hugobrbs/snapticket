import type { Locale } from "../types";

// =============================================================================
// Markdown (sous-ensemble produit par renderMarkdown / renderComment) → formats Jira
// =============================================================================
//
// Jira Cloud (API v3) attend de l'ADF (Atlassian Document Format, JSON) ; Jira Data Center (API v2)
// attend du wiki markup. Le Markdown d'entrée est celui de markdown.ts : titres ###, listes - et 1.,
// **libellé :**, _emphase_, code en ligne à N accents graves, blocs ``` , citations >, liens [t](<u>),
// images ![a](<u>), tableaux GFM, <sub>…</sub>, échappements \x. Tout le reste est rendu comme du texte.
//
// ADF : le texte est littéral (aucun échappement), seule la structure JSON compte. Les règles du format
// sont respectées : nœud text jamais vide, marque code combinée seulement avec link, blockquote limité aux
// paragraphes, listes et blocs de code, cellules de tableau contenant un paragraphe.
//
// Wiki : tout caractère qui a un sens pour le moteur ({ } [ ] | * _ - + ^ ~ ? ! # & ( ) \) est écrit en
// entité numérique (&#123;…). La barre oblique inverse ne peut pas servir d'échappement universel (« \\ »
// est un saut de ligne, et elle ne protège pas les accolades dans {{…}}) ; l'entité, elle, n'est reconnue
// par aucune règle du wiki. Les blocs de code passent dans {noformat}, dont seule la balise fermante est à
// neutraliser. Aucun texte du rapport ne peut ainsi produire de macro, lien, image, mention, tableau ni titre.
//
// Images : une image dont l'adresse commence par "attachment:" désigne une pièce jointe du ticket
// (ex. "attachment:snapticket-<id>.jpg") : mention en ADF, vignette !fichier|thumbnail! en wiki.
// Les autres images deviennent de simples liens (jamais chargées automatiquement).

export interface JiraFormatOptions {
  /** Langue des mentions ajoutées (pièce jointe). Défaut : "fr". */
  locale?: Locale;
}

export interface AdfMark {
  type: "strong" | "em" | "code" | "link" | "subsup";
  attrs?: Record<string, string>;
}

export interface AdfNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  text?: string;
  marks?: AdfMark[];
}

export interface AdfDoc {
  version: 1;
  type: "doc";
  content: AdfNode[];
}

export const ATTACHMENT_PREFIX = "attachment:";

const ATTACHMENT_LABEL: Record<Locale, string> = { fr: "Pièce jointe : ", en: "Attachment: " };

// -----------------------------------------------------------------------------
// Analyse du Markdown
// -----------------------------------------------------------------------------

type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "strong" | "em" | "sub"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] }
  | { t: "image"; alt: string; src: string }
  | { t: "break" };

type Block =
  | { t: "heading"; level: number; c: Inline[] }
  | { t: "paragraph"; c: Inline[] }
  | { t: "list"; ordered: boolean; start: number; items: Inline[][] }
  | { t: "code"; lang: string; v: string }
  | { t: "quote"; c: Block[] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] };

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const LIST_ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const TABLE_DELIMITER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

function parseBlocks(markdown: string): Block[] {
  return blocks(markdown.replace(/\r\n?/g, "\n").split("\n"));
}

function blocks(lines: string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence && !(fence[1]![0] === "`" && fence[2]!.includes("`"))) {
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !closesFence(lines[i]!, marker)) body.push(lines[i++]!);
      i++; // clôture (ou fin du texte)
      out.push({ t: "code", lang: fence[2]!.trim().split(/\s+/)[0] ?? "", v: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      out.push({ t: "heading", level: heading[1]!.length, c: inlines(heading[2] ?? "") });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) inner.push(lines[i++]!.replace(/^ {0,3}> ?/, ""));
      out.push({ t: "quote", c: blocks(inner) });
      continue;
    }

    if (isTableStart(lines, i)) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) {
        const row = cells(lines[i++]!);
        rows.push(head.map((_, n) => row[n] ?? []));
      }
      out.push({ t: "table", head, rows });
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[1]!);
      const start = ordered ? Number.parseInt(item[1]!, 10) : 1;
      const items: string[][] = [];
      while (i < lines.length) {
        const current = LIST_ITEM.exec(lines[i]!);
        if (current) {
          if (/\d/.test(current[1]!) !== ordered) break;
          items.push([current[2] ?? ""]);
          i++;
        } else if (lines[i]!.trim() && /^\s/.test(lines[i]!) && !startsBlock(lines, i)) {
          items.at(-1)!.push(lines[i++]!.trim()); // ligne de continuation indentée
        } else break;
      }
      out.push({ t: "list", ordered, start, items: items.map((rows) => inlines(rows.join("\n"))) });
      continue;
    }

    const paragraph: string[] = [line.trim()];
    i++;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines, i)) paragraph.push(lines[i++]!.trim());
    out.push({ t: "paragraph", c: inlines(paragraph.join("\n")) });
  }
  return out;
}

function closesFence(line: string, marker: string): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return !!match && match[1]![0] === marker[0] && match[1]!.length >= marker.length;
}

function startsBlock(lines: string[], i: number): boolean {
  const line = lines[i]!;
  return FENCE.test(line) || HEADING.test(line) || QUOTE.test(line) || LIST_ITEM.test(line) || isTableStart(lines, i);
}

function isTableStart(lines: string[], i: number): boolean {
  const next = lines[i + 1];
  return /^\s*\|/.test(lines[i]!) && next !== undefined && next.includes("-") && TABLE_DELIMITER.test(next);
}

/** Cellules d'une ligne GFM : « | » non précédé de « \ » sépare, puis « \| » redevient « | » (comme cmark-gfm). */
function cells(line: string): Inline[][] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((cell) => inlines(cell.trim().replace(/\\\|/g, "|")));
}

const PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const WORD = /[\p{L}\p{N}]/u;

function inlines(src: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ t: "text", v: text });
    text = "";
  };

  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;

    if (ch === "\\") {
      const next = src[i + 1];
      if (next === "\n") {
        flush();
        out.push({ t: "break" });
        i += 2;
      } else if (next !== undefined && PUNCTUATION.test(next)) {
        text += next;
        i += 2;
      } else {
        text += ch;
        i++;
      }
      continue;
    }

    if (ch === "\n") {
      flush();
      out.push({ t: "break" });
      i++;
      continue;
    }

    if (ch === "`") {
      const run = runLength(src, i);
      const close = closingTicks(src, i + run, run);
      if (close >= 0) {
        flush();
        out.push({ t: "code", v: codeContent(src.slice(i + run, close)) });
        i = close + run;
      } else {
        text += src.slice(i, i + run);
        i += run;
      }
      continue;
    }

    if ((ch === "!" && src[i + 1] === "[") || ch === "[") {
      const image = ch === "!";
      const link = parseLink(src, image ? i + 1 : i);
      if (link) {
        flush();
        out.push(image ? { t: "image", alt: plain(inlines(link.label)), src: link.dest } : { t: "link", href: link.dest, c: inlines(link.label) });
        i = link.end;
        continue;
      }
    }

    if (src.startsWith("<sub>", i)) {
      const end = scan(src, i + 5, (j) => src.startsWith("</sub>", j));
      if (end >= 0) {
        flush();
        out.push({ t: "sub", c: inlines(src.slice(i + 5, end)) });
        i = end + 6;
        continue;
      }
    }

    if (src.startsWith("**", i) || src.startsWith("__", i)) {
      const delimiter = src.slice(i, i + 2);
      const end = scan(src, i + 2, (j) => src.startsWith(delimiter, j) && !/\s/.test(src[j - 1]!));
      if (end > i + 2 && !/\s/.test(src[i + 2]!)) {
        flush();
        out.push({ t: "strong", c: inlines(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    if ((ch === "_" || ch === "*") && canOpen(src, i)) {
      const end = scan(src, i + 1, (j) => src[j] === ch && canClose(src, j));
      if (end > i + 1) {
        flush();
        out.push({ t: "em", c: inlines(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }

    text += ch;
    i++;
  }
  flush();
  return out;
}

function canOpen(src: string, i: number): boolean {
  const next = src[i + 1];
  if (next === undefined || /\s/.test(next) || next === src[i]) return false;
  return src[i] === "*" || i === 0 || !WORD.test(src[i - 1]!);
}

function canClose(src: string, j: number): boolean {
  const prev = src[j - 1];
  if (prev === undefined || /\s/.test(prev) || src[j + 1] === src[j]) return false;
  return src[j] === "*" || j + 1 >= src.length || !WORD.test(src[j + 1]!);
}

/** Premier index ≥ from qui vérifie test, en sautant échappements et code en ligne. -1 sinon. */
function scan(src: string, from: number, test: (j: number) => boolean): number {
  let j = from;
  while (j < src.length) {
    if (src[j] === "\\") {
      j += 2;
      continue;
    }
    if (test(j)) return j;
    if (src[j] === "`") {
      const run = runLength(src, j);
      const close = closingTicks(src, j + run, run);
      j = close >= 0 ? close + run : j + run;
      continue;
    }
    j++;
  }
  return -1;
}

function runLength(src: string, i: number): number {
  let n = 0;
  while (src[i + n] === "`") n++;
  return n;
}

/** Début de la prochaine suite d'exactement n accents graves (les échappements ne comptent pas en code). */
function closingTicks(src: string, from: number, n: number): number {
  let j = from;
  while (j < src.length) {
    if (src[j] === "`") {
      const run = runLength(src, j);
      if (run === n) return j;
      j += run;
    } else j++;
  }
  return -1;
}

/** Contenu d'un code en ligne (CommonMark) : sauts de ligne → espaces, une espace retirée de chaque côté. */
function codeContent(raw: string): string {
  const value = raw.replace(/\n/g, " ");
  return value.length > 2 && value.startsWith(" ") && value.endsWith(" ") && value.trim() ? value.slice(1, -1) : value;
}

/** [libellé](<adresse>) ou [libellé](adresse), src[i] === "[". */
function parseLink(src: string, i: number): { label: string; dest: string; end: number } | null {
  let depth = 0;
  const close = scan(src, i, (j) => {
    if (src[j] === "[") depth++;
    else if (src[j] === "]") depth--;
    return depth === 0;
  });
  if (close < 0 || src[close + 1] !== "(") return null;
  let j = close + 2;
  let dest: string;
  if (src[j] === "<") {
    const end = src.indexOf(">", j + 1);
    if (end < 0) return null;
    dest = src.slice(j + 1, end);
    if (/[<\n]/.test(dest)) return null;
    j = end + 1;
  } else {
    const start = j;
    let parens = 0;
    while (j < src.length && !/\s/.test(src[j]!)) {
      if (src[j] === "\\" && j + 1 < src.length) j++;
      else if (src[j] === "(") parens++;
      else if (src[j] === ")") {
        if (parens === 0) break;
        parens--;
      }
      j++;
    }
    dest = src.slice(start, j).replace(/\\([!-/:-@[-`{-~])/g, "$1");
  }
  while (src[j] === " ") j++;
  if (src[j] !== ")") return null;
  return { label: src.slice(i + 1, close), dest, end: j + 1 };
}

function plain(nodes: Inline[]): string {
  return nodes
    .map((node) => {
      if (node.t === "text" || node.t === "code") return node.v;
      if (node.t === "break") return " ";
      if (node.t === "image") return node.alt;
      return plain(node.c);
    })
    .join("");
}

/** Adresse sûre pour un lien : http(s) ou mailto uniquement. */
function safeHref(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Nom de pièce jointe désigné par une image "attachment:<nom>", s'il est sans caractère spécial. */
function attachmentName(src: string): string | null {
  if (!src.startsWith(ATTACHMENT_PREFIX)) return null;
  const name = src.slice(ATTACHMENT_PREFIX.length);
  return /^[\w.-]{1,200}$/.test(name) ? name : null;
}

// -----------------------------------------------------------------------------
// ADF
// -----------------------------------------------------------------------------

export function markdownToAdf(markdown: string, options: JiraFormatOptions = {}): AdfDoc {
  const locale = options.locale ?? "fr";
  return { version: 1, type: "doc", content: parseBlocks(markdown).flatMap((block) => adfBlock(block, locale, false)) };
}

function adfBlock(block: Block, locale: Locale, inQuote: boolean): AdfNode[] {
  switch (block.t) {
    case "heading":
      // Pas de titre dans une citation : paragraphe en gras.
      return inQuote
        ? [paragraph(adfInlines(block.c, [{ type: "strong" }], locale))]
        : [{ type: "heading", attrs: { level: block.level }, content: adfInlines(block.c, [], locale) }];
    case "paragraph":
      return [paragraph(adfInlines(block.c, [], locale))];
    case "list":
      return [
        {
          type: block.ordered ? "orderedList" : "bulletList",
          ...(block.ordered && { attrs: { order: block.start } }),
          content: block.items.map((item) => ({ type: "listItem", content: [paragraph(adfInlines(item, [], locale))] })),
        },
      ];
    case "code":
      return [
        {
          type: "codeBlock",
          attrs: { language: block.lang || "text" },
          ...(block.v && { content: [{ type: "text", text: block.v }] }),
        },
      ];
    case "quote": {
      const inner = block.c.flatMap((child) => adfBlock(child, locale, true));
      if (inQuote) return inner; // pas de citation imbriquée en ADF
      return inner.length ? [{ type: "blockquote", content: inner }] : [];
    }
    case "table": {
      const width = block.head.length;
      if (inQuote) {
        // Pas de tableau dans une citation : une ligne par rangée, cellules séparées par « | ».
        return [block.head, ...block.rows].map((row) =>
          paragraph(row.flatMap((cell, n) => [...(n ? [{ type: "text", text: " | " }] : []), ...adfInlines(cell, [], locale)])),
        );
      }
      const row = (cellsOfRow: Inline[][], type: "tableHeader" | "tableCell"): AdfNode => ({
        type: "tableRow",
        content: Array.from({ length: width }, (_, n) => ({
          type,
          attrs: {},
          content: [paragraph(adfInlines(cellsOfRow[n] ?? [], [], locale))],
        })),
      });
      return [
        {
          type: "table",
          attrs: { isNumberColumnEnabled: false },
          content: [row(block.head, "tableHeader"), ...block.rows.map((cellsOfRow) => row(cellsOfRow, "tableCell"))],
        },
      ];
    }
  }
}

function paragraph(content: AdfNode[]): AdfNode {
  return { type: "paragraph", content };
}

function adfInlines(nodes: Inline[], marks: AdfMark[], locale: Locale): AdfNode[] {
  const out: AdfNode[] = [];
  const text = (value: string, withMarks: AdfMark[]) => {
    if (!value) return; // un nœud text vide est invalide
    const last = out.at(-1);
    if (last?.type === "text" && sameMarks(last.marks ?? [], withMarks)) last.text += value;
    else out.push({ type: "text", text: value, ...(withMarks.length && { marks: withMarks }) });
  };
  const codeMarks = (current: AdfMark[]) => [...current.filter((mark) => mark.type === "link"), { type: "code" as const }];

  for (const node of nodes) {
    switch (node.t) {
      case "text":
        text(node.v, marks);
        break;
      case "code":
        // La marque code ne se combine qu'avec link.
        text(node.v, codeMarks(marks));
        break;
      case "break":
        out.push({ type: "hardBreak" });
        break;
      case "strong":
      case "em":
      case "sub": {
        const mark: AdfMark = node.t === "sub" ? { type: "subsup", attrs: { type: "sub" } } : { type: node.t };
        const next = marks.some((m) => m.type === mark.type) ? marks : [...marks, mark];
        for (const child of adfInlines(node.c, next, locale)) {
          if (child.type === "text") text(child.text!, child.marks ?? []);
          else out.push(child);
        }
        break;
      }
      case "link": {
        const href = safeHref(node.href);
        const next = href ? [...marks.filter((m) => m.type !== "link"), { type: "link" as const, attrs: { href } }] : marks;
        for (const child of adfInlines(node.c, next, locale)) {
          if (child.type === "text") text(child.text!, child.marks ?? []);
          else out.push(child);
        }
        break;
      }
      case "image": {
        const name = attachmentName(node.src);
        if (name) {
          text(ATTACHMENT_LABEL[locale], marks);
          text(name, codeMarks(marks));
          break;
        }
        const href = safeHref(node.src);
        const label = node.alt || node.src;
        text(label, href ? [...marks.filter((m) => m.type !== "link"), { type: "link", attrs: { href } }] : marks);
        break;
      }
    }
  }
  return out;
}

function sameMarks(a: AdfMark[], b: AdfMark[]): boolean {
  return a.length === b.length && a.every((mark, n) => JSON.stringify(mark) === JSON.stringify(b[n]));
}

// -----------------------------------------------------------------------------
// Wiki markup (Jira Data Center / Server)
// -----------------------------------------------------------------------------

export function markdownToWiki(markdown: string, options: JiraFormatOptions = {}): string {
  const locale = options.locale ?? "fr";
  return parseBlocks(markdown)
    .map((block) => wikiBlock(block, locale, false))
    .filter(Boolean)
    .join("\n\n");
}

function wikiBlock(block: Block, locale: Locale, inQuote: boolean): string {
  switch (block.t) {
    case "heading":
      return `h${block.level}. ${wikiInlines(block.c, locale, " ")}`;
    case "paragraph":
      return wikiInlines(block.c, locale, "\n");
    case "list":
      return block.items.map((item) => `${block.ordered ? "#" : "*"} ${wikiInlines(item, locale, " \\\\ ") || " "}`).join("\n");
    case "code":
      // {noformat} : contenu littéral, seule la balise fermante est à casser (espace sans chasse).
      return `{noformat}\n${block.v.replace(/\{(noformat)/gi, "{\u200B$1")}\n{noformat}`;
    case "quote": {
      const inner = block.c
        .map((child) => wikiBlock(child, locale, true))
        .filter(Boolean)
        .join("\n\n");
      if (inQuote) return inner; // pas de {quote} imbriqué
      return inner ? `{quote}\n${inner}\n{quote}` : "";
    }
    case "table": {
      const cell = (value: Inline[]) => wikiInlines(value, locale, " \\\\ ") || " ";
      const head = `||${block.head.map(cell).join("||")}||`;
      const rows = block.rows.map((row) => `|${row.map(cell).join("|")}|`);
      return [head, ...rows].join("\n");
    }
  }
}

/** Contenu en ligne ; lineBreak sert pour les sauts de ligne (« \n » en paragraphe, « \\ » en liste ou cellule). */
function wikiInlines(nodes: Inline[], locale: Locale, lineBreak: string): string {
  const out = nodes
    .map((node) => {
      switch (node.t) {
        case "text":
          return wikiEscape(node.v);
        case "code": {
          const value = node.v.trim();
          return value ? `{{${wikiEscape(value)}}}` : " ";
        }
        case "break":
          return lineBreak;
        case "strong":
          return wrap(wikiInlines(node.c, locale, lineBreak), "*");
        case "em":
          return wrap(wikiInlines(node.c, locale, lineBreak), "_");
        case "sub":
          return wikiInlines(node.c, locale, lineBreak); // pas d'indice : texte simple, plus lisible
        case "link": {
          const label = wikiInlines(node.c, locale, " ");
          const href = safeHref(node.href);
          return href ? `[${label || wikiEscape(href)}|${wikiUrl(href)}]` : label;
        }
        case "image": {
          const name = attachmentName(node.src);
          if (name) return `!${name}|thumbnail!`;
          const href = safeHref(node.src);
          const label = wikiEscape(node.alt || node.src);
          return href ? `[${label}|${wikiUrl(href)}]` : label;
        }
      }
    })
    .join("");
  // « h1. » ou « bq. » en début de ligne ferait un titre ou une citation : point en entité.
  return out.replace(/^([ \t]*)(h[1-6]|bq)\./gim, "$1$2&#46;");
}

/** Gras ou italique : les blancs en bordure restent à l'extérieur, sinon le wiki ne reconnaît pas la marque. */
function wrap(inner: string, marker: string): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
  return match[2] ? `${match[1]}${marker}${match[2]}${marker}${match[3]}` : inner;
}

/**
 * Texte littéral en wiki : chaque caractère significatif devient une entité numérique.
 * Couvre macros { }, liens et mentions [ ], tableaux |, mise en forme * _ - + ^ ~ ??, images !, listes #,
 * émoticônes ( ), entités & et échappements \.
 */
export function wikiEscape(value: string): string {
  return value.replace(/\t/g, " ").replace(/[\\{}[\]|*_\-+^~?!#&()]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** URL d'un lien wiki : rien qui ferme le lien ou ouvre une macro. */
function wikiUrl(href: string): string {
  // encodeURIComponent laisse « ! » intact : encodage explicite (l'URL est déjà normalisée, caractères ASCII).
  return href.replace(/[[\]|{}! "<>\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}
