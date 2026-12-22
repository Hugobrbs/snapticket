// =============================================================================
// Critères d'acceptation d'un ticket, lus dans sa description Markdown
// =============================================================================
//
// La section est reconnue à son titre (« Critères d'acceptation », « Acceptance criteria »…), en titre
// Markdown, en gras ou seul sur sa ligne. Son contenu est du Gherkin (un critère par scénario), une liste ou
// une liste de cases (un critère par élément de premier niveau), un tableau (un critère par ligne), sinon une
// ligne de texte par critère.

export interface Criterion {
  text: string;
  /** Étapes du scénario, ou sous-éléments de la liste. */
  steps?: string[];
}

const MAX_CRITERIA = 50;
const MAX_STEPS = 30;
const MAX_TEXT = 500;
/** Au-delà, une description ou une ligne n'est plus analysée : le temps de lecture reste borné. */
const MAX_MARKDOWN = 100_000;
const MAX_LINE = 1000;

const SECTION =
  /^(?:\d+[.)]\s*)?(?:crit[eè]res?\s+(?:d\s*['’]\s*acceptations?|d\s*['’]\s*acceptance|de\s+(?:recette|validation))|acceptance\s+criteria|definition\s+of\s+done)\s*(?:\([^)]*\))?\s*:?$/i;
/** Résultat attendu d'un bug, et de quoi le reproduire. */
const EXPECTED = /^(?:(?:sc[ée]nario|r[ée]sultat|comportement)s? (?:attendu|souhait[ée])s?|expected(?: (?:behaviou?r|results?))?)\s*:?$/i;
const REPRODUCE = /^(?:[ée]tapes? (?:de|pour) (?:la )?repro\S*(?: (?:du|le) (?:bug|probl[èe]me))?|(?:steps )?to reproduce|reproduction)\s*:?$/i;
const EXPECTED_CELL = /r[ée]sultats? attendus?|expected/i;
const OBTAINED = /obtenu|constat|actual|statut|status|^#$/i;
/** « Scénario : … », « Scenario Outline: … », « Scénario 1 - … », « Scénario n°2 ». Lu sur une ligne passée par bare(). */
const SCENARIO =
  /^(?:scenario(?: outline| template)?|sc[ée]nario|plan du sc[ée]nario|example|exemple) ?(?::|(?:n° ?|#)?\d{1,3} ?(?:[:.)–—-]|$)) ?(.*)$/i;
const STEP = /^(?:given|when|then|and|but|[ée]tant donn[ée]e?s?|soit|quand|lorsque|alors|et|mais)\s+\S/i;
/** Lignes de structure Gherkin sans valeur pour le testeur. */
const STRUCTURE = /^(?:feature|fonctionnalit[ée]|rule|r[èe]gle|background|contexte)\s*:/i;
const ITEM = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(\S.*)$/;
/** « |---|:--:| », sous l'en-tête d'un tableau. */
const RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** Colonne d'un tableau qui porte le critère, d'après son en-tête. */
const CRITERION = /crit[eè]r|sc[ée]nario|acceptance|attendu|expected|description|cas de test|test case/i;
/** Séparateur (---, ***), sans valeur pour le testeur. */
const SEPARATOR = /^\s*(?:[-*_]\s*){3,}$/;
/** « Exemple : … » est du Gherkin (Example) seulement si une étape suit ; sinon, un critère comme un autre. */
const EXAMPLE = /^ex[ae]mple\b/i;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** Niveau et texte d'un titre : # à ###### (1 à 6), ligne en gras (7), « **Libellé** — suite » (8), sinon null. */
function heading(line: string): { level: number; text: string } | null {
  const text = line.trim();
  const hash = /^(#{1,6})\s+(\S.*)$/.exec(text);
  if (hash) return { level: hash[1]!.length, text: inline(hash[2]!).replace(/ #+$/, "") };
  const bold = /^(\*\*|__)(.+)\1( ?:)?$/.exec(text);
  if (bold && !bold[2]!.includes(bold[1]!)) return { level: bold[3] ? 8 : 7, text: inline(bold[2]!) };
  const label = /^\*\*([^*]{1,80})\*\* ?(?:[—–:-]|\()/.exec(text);
  return label ? { level: 8, text: inline(label[1]!) } : null;
}

/** Ligne sans titre, puce ni gras, espaces réduits : la forme sur laquelle le Gherkin se reconnaît. */
const bare = (line: string) =>
  (ITEM.exec(line)?.[2] ?? line)
    .replace(/\s+/g, " ")
    .replace(/^ ?#{1,6} /, "")
    .replace(/\*\*|__/g, "")
    .trim();

const opensScenario = (lines: string[], i: number) => {
  const line = bare(lines[i]!);
  if (!SCENARIO.test(line)) return false;
  if (!EXAMPLE.test(line)) return true;
  let next = i + 1;
  while (next < lines.length && next < i + 5 && !lines[next]!.trim()) next++;
  return next < lines.length && STEP.test(bare(lines[next]!));
};
const hasScenario = (lines: string[]) => lines.some((_, i) => opensScenario(lines, i));

/** Accents composés, sans commentaires HTML. */
function readable(markdown: string): string {
  const text = markdown.slice(0, MAX_MARKDOWN).normalize("NFC");
  let out = "";
  let from = 0;
  for (let start = text.indexOf("<!--"); start >= 0; start = text.indexOf("<!--", from)) {
    const end = text.indexOf("-->", start + 4);
    if (end < 0) break;
    out += text.slice(from, start);
    from = end + 3;
  }
  return out + text.slice(from);
}

/** Titre sans l'émoji qui le précède. */
const plainTitle = (text: string) => text.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, "");

/** Texte sans sa mise en forme Markdown : il est affiché tel quel, jamais interprété. */
function inline(value: string): string {
  const text = value
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>~&@=$^])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

/** Lignes de chaque section au titre voulu, jusqu'au titre suivant de même niveau ou plus haut. */
function sections(markdown: string, wanted: RegExp): string[][] {
  const found: string[][] = [];
  let level = 0;
  let fence: string | null = null;
  for (const raw of markdown.slice(0, MAX_MARKDOWN).split(/\r?\n/)) {
    const line = raw.slice(0, MAX_LINE);
    const mark = FENCE.exec(line)?.[1];
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) fence = fence ? null : mark;
    else if (!fence) {
      const title = heading(line);
      const opens = title ? wanted.test(plainTitle(title.text)) : level === 0 && wanted.test(plainTitle(line.trim()));
      // Un scénario en titre ou en gras fait partie de la section, quel que soit son niveau.
      const ends = level > 0 && title !== null && title.level <= level && !SCENARIO.test(bare(line));
      if (opens && (level === 0 || ends)) {
        level = title?.level ?? 7;
        found.push([]);
        continue;
      }
      if (ends) level = 0;
    }
    // Dans un bloc de code, une ligne en # est un commentaire Gherkin.
    if (level > 0 && !(fence && !mark && /^\s*#/.test(line))) found[found.length - 1]!.push(line);
  }
  return found;
}

/** Contenu des blocs de code qui portent un scénario. */
function gherkinBlocks(lines: string[]): string[] {
  const out: string[] = [];
  let block: string[] | null = null;
  let fence = "";
  for (const line of lines) {
    const mark = FENCE.exec(line)?.[1];
    if (!block && mark) [block, fence] = [[], mark];
    else if (block && mark && mark[0] === fence[0] && mark.length >= fence.length) {
      if (hasScenario(block)) out.push(...block);
      block = null;
    } else if (block && !/^\s*#/.test(line)) block.push(line);
  }
  if (block && hasScenario(block)) out.push(...block); // bloc jamais refermé
  return out;
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

/** Tableaux des lignes : en-tête, puis rangées. */
function tables(lines: string[]): Array<{ head: string[]; rows: string[][] }> {
  const found: Array<{ head: string[]; rows: string[][] }> = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.includes("|") || !lines[i + 1]?.includes("|") || !RULE.test(lines[i + 1]!)) continue;
    const table = { head: cells(lines[i]!), rows: [] as string[][] };
    for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) table.rows.push(cells(lines[i]!));
    found.push(table);
    i--;
  }
  return found;
}

/** Un critère par ligne de tableau : la colonne du critère, précédée de sa référence s'il en a une. */
function tableRows(lines: string[]): string[] {
  return tables(lines).flatMap(({ head, rows }) => {
    const named = head.findIndex((title) => CRITERION.test(title));
    // Sans en-tête parlant : la première colonne, ou la deuxième si la première est un numéro.
    const at = named >= 0 ? named : /^(?:#|n°?|id|ref|réf|num.*)?$/i.test(head[0] ?? "") && head.length > 1 ? 1 : 0;
    return rows.flatMap((row) => {
      const text = row[at];
      if (!text) return [];
      const ref = at > 0 && row[0] && !/^\d+$/.test(row[0]) ? row[0] : "";
      return [ref ? `${ref} : ${text}` : text];
    });
  });
}

type Draft = Required<Criterion>;

/** Cas de test : un tableau « Action, Donnée, Résultat attendu ». Le résultat est le critère, le reste ses étapes. */
const testCases = (lines: string[]): Draft[] =>
  tables(lines).flatMap(({ head, rows }) => {
    const at = head.findIndex((title) => EXPECTED_CELL.test(title));
    if (at < 0) return [];
    return rows.flatMap((row) =>
      row[at]
        ? [{ text: inline(row[at]), steps: row.flatMap((cell, i) => (cell && i !== at && !OBTAINED.test(head[i] ?? "") ? [inline(head[i] ? `${head[i]} : ${cell}` : cell)] : [])) }]
        : [],
    );
  });

/** Bug : ce qui est attendu est le critère ; les étapes de reproduction, ce qu'il faut refaire. */
function expectedOfBug(markdown: string): Draft[] {
  const expected = sections(markdown, EXPECTED).map(parse).find((list) => list.length) ?? [];
  if (expected.length !== 1) return expected;
  const steps = sections(markdown, REPRODUCE).map(parse).find((list) => list.length) ?? [];
  return [{ ...expected[0]!, steps: [...steps.map((step) => step.text), ...expected[0]!.steps].slice(0, MAX_STEPS) }];
}

/**
 * Critères du ticket, dans l'ordre ; tableau vide si la description n'en a pas.
 *
 * Une description peut avoir plusieurs sections de critères (un bilan de livraison au-dessus de la spec) : celle
 * en Gherkin l'emporte, elle dit quoi faire et quoi attendre ; sinon la première qui en contient. Sans section : un
 * bloc Gherkin où qu'il soit, un cas de test en tableau, puis le résultat attendu d'un bug.
 */
export function acceptanceCriteria(description: string): Criterion[] {
  const markdown = readable(description);
  const found = sections(markdown, SECTION).map(parse).filter((list) => list.length);
  const lines = () => markdown.slice(0, MAX_MARKDOWN).split(/\r?\n/).map((line) => line.slice(0, MAX_LINE));
  const criteria =
    found.find((list) => list.gherkin) ??
    found[0] ??
    [() => parse(gherkinBlocks(lines())), () => testCases(lines()), () => expectedOfBug(markdown)].reduce<Draft[]>((list, read) => (list.length ? list : read()), []);
  return criteria.slice(0, MAX_CRITERIA).map(({ text, steps }) => ({ text, ...(steps.length && { steps }) }));
}

/** Un critère par élément de premier niveau, ses sous-éléments en étapes. Un élément peut tenir sur plusieurs lignes. */
function addItems(lines: string[], criteria: Draft[]) {
  const items = lines.map((line) => ITEM.exec(line.replace(/\t/g, "    ")));
  const top = Math.min(...items.filter((item) => item !== null).map((item) => item[1]!.length));
  let open: { raw: string; write: (text: string) => void } | null = null;
  for (const [i, item] of items.entries()) {
    const line = lines[i]!;
    if (item) {
      const [, indent, raw] = item as unknown as [string, string, string];
      const steps = criteria[criteria.length - 1]?.steps;
      if (indent.length <= top + 1) {
        const criterion: Draft = { text: "", steps: [] };
        criteria.push(criterion);
        open = { raw, write: (text) => (criterion.text = text) };
      } else if (steps && steps.length < MAX_STEPS) {
        const at = steps.length;
        open = { raw, write: (text) => (steps[at] = text) };
      } else open = null;
      open?.write(inline(raw));
    } else if (open && line.trim() && !line.includes("|") && !/^\s*#/.test(line) && open.raw.length < MAX_LINE && (lines[i - 1]?.trim() || /^(?: {2}|\t)/.test(line))) {
      open.raw += ` ${line.trim()}`;
      open.write(inline(open.raw));
    } else if (line.trim()) open = null;
  }
}

/** Critères écrits dans ces lignes, sous l'une des formes connues. */
function parse(section: string[]): Draft[] & { gherkin?: boolean } {
  const blocks = gherkinBlocks(section);
  // Un texte d'aide seul en italique (« _Liste des scénarios…_ ») n'est pas un critère ; une citation, si.
  const lines = (blocks.length ? blocks : section)
    .map((line) => line.replace(/^\s*>\s?/, ""))
    .filter((line) => !FENCE.test(line) && !SEPARATOR.test(line) && !/^\s*(?:_[^_].*_|\*[^*\s].*[^*]\*)\s*$/.test(line));
  const criteria: Draft[] & { gherkin?: boolean } = [];
  const add = (text: string) => criteria.push({ text: inline(text), steps: [] });
  const step = (text: string) => {
    const steps = criteria[criteria.length - 1]?.steps;
    if (steps && steps.length < MAX_STEPS) steps.push(inline(text));
  };

  const rows = tableRows(lines);
  if (hasScenario(lines)) {
    criteria.gherkin = true;
    // before : critères en liste avant le premier scénario. skip : contexte commun, règle…
    let part: "before" | "scenario" | "skip" = "before";
    for (const [i, raw] of lines.entries()) {
      if (!raw.trim()) continue;
      const line = bare(raw);
      const scenario = opensScenario(lines, i) && SCENARIO.exec(line);
      const listed = ITEM.test(raw);
      if (scenario) {
        part = "scenario";
        add(scenario[1] || line.replace(/ ?:$/, ""));
      } else if (STRUCTURE.test(line)) part = "skip";
      // Étapes, tableaux d'exemples ; le reste (commentaires, étiquettes) est ignoré.
      else if (part === "scenario" && (listed || STEP.test(line) || line.startsWith("|"))) step(line);
      else if (part === "before" && listed) add(line);
    }
  } else if (rows.length || lines.some((line) => ITEM.test(line))) {
    // Une liste et un tableau dans la même section : les critères des deux.
    addItems(lines, criteria);
    for (const row of rows) add(row);
  } else {
    const text = lines.filter((line) => line.trim());
    // Un sous-titre (« ### CA1 ») annonce le critère qui le suit ; seuls, les sous-titres sont les critères.
    const body = text.filter((line) => !/^\s*#{1,6}\s/.test(line));
    for (const line of body.length ? body : text) add(line.replace(/^\s*(?:#{1,6}\s+|✅|❌|☑️?|✔️?)\s*/u, ""));
  }
  const kept: typeof criteria = criteria.filter((criterion) => criterion.text);
  if (criteria.gherkin) kept.gherkin = true;
  return kept;
}
