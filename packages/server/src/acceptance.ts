// =============================================================================
// Critères d'acceptation d'un ticket, lus dans sa description Markdown
// =============================================================================
//
// La section est reconnue à son titre (« Critères d'acceptation », « Acceptance criteria »…), en titre
// Markdown, en gras ou seul sur sa ligne. Son contenu est du Gherkin (un critère par scénario), une liste ou
// une liste de cases (un critère par élément de premier niveau), sinon une ligne par critère.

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
  /^(?:\d+[.)]\s*)?(?:crit[eè]res?\s+(?:d\s*['’]\s*acceptation|d\s*['’]\s*acceptance|de\s+(?:recette|validation))|acceptance\s+criteria|definition\s+of\s+done)\s*(?:\([^)]*\))?\s*:?$/i;
/** « Scénario : … », « Scenario Outline: … », « Scénario 1 - … », « Scénario n°2 ». Lu sur une ligne passée par bare(). */
const SCENARIO =
  /^(?:scenario(?: outline| template)?|sc[ée]nario|plan du sc[ée]nario|example|exemple) ?(?::|(?:n° ?|#)?\d{1,3} ?(?:[:.)–—-]|$)) ?(.*)$/i;
const STEP = /^(?:given|when|then|and|but|[ée]tant donn[ée]e?s?|soit|quand|lorsque|alors|et|mais)\s+\S/i;
/** Lignes de structure Gherkin sans valeur pour le testeur. */
const STRUCTURE = /^(?:feature|fonctionnalit[ée]|rule|r[èe]gle|background|contexte)\s*:/i;
const ITEM = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(\S.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** Niveau et texte d'un titre : # à ###### (1 à 6), ligne en gras (7), sinon null. */
function heading(line: string): { level: number; text: string } | null {
  const text = line.trim();
  const hash = /^(#{1,6})\s+(\S.*)$/.exec(text);
  if (hash) return { level: hash[1]!.length, text: inline(hash[2]!).replace(/ #+$/, "") };
  const bold = /^(\*\*|__)(.+)\1 ?:?$/.exec(text);
  return bold ? { level: 7, text: inline(bold[2]!) } : null;
}

/** Ligne sans titre, puce ni gras, espaces réduits : la forme sur laquelle le Gherkin se reconnaît. */
const bare = (line: string) =>
  (ITEM.exec(line)?.[2] ?? line)
    .replace(/\s+/g, " ")
    .replace(/^ ?#{1,6} /, "")
    .replace(/\*\*|__/g, "")
    .trim();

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

/** Lignes de la section, du titre reconnu jusqu'au titre suivant de même niveau ou plus haut. */
function section(markdown: string): string[] | null {
  let level = 0;
  let fence: string | null = null;
  const lines: string[] = [];
  for (const raw of markdown.slice(0, MAX_MARKDOWN).split(/\r?\n/)) {
    const line = raw.slice(0, MAX_LINE);
    const mark = FENCE.exec(line)?.[1];
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) fence = fence ? null : mark;
    else if (!fence) {
      const title = heading(line);
      if (level === 0) {
        if (title ? SECTION.test(title.text) : SECTION.test(line.trim())) level = title?.level ?? 7;
        continue;
      }
      // Un scénario en titre ou en gras fait partie de la section, quel que soit son niveau.
      if (title && title.level <= level && !SCENARIO.test(bare(line))) break;
    }
    // Dans un bloc de code, une ligne en # est un commentaire Gherkin.
    if (level > 0 && !(fence && /^\s*#/.test(line))) lines.push(line);
  }
  return level > 0 ? lines : null;
}

/** Critères du ticket, dans l'ordre ; tableau vide si la description n'en a pas. */
export function acceptanceCriteria(markdown: string): Criterion[] {
  const lines = section(markdown)?.filter((line) => line.trim() && !FENCE.test(line));
  if (!lines?.length) return [];
  const criteria: Required<Criterion>[] = [];
  const add = (text: string) => criteria.push({ text: inline(text), steps: [] });
  const step = (text: string) => {
    const steps = criteria[criteria.length - 1]?.steps;
    if (steps && steps.length < MAX_STEPS) steps.push(inline(text));
  };

  if (lines.some((line) => SCENARIO.test(bare(line)))) {
    // before : critères en liste avant le premier scénario. skip : contexte commun, règle…
    let part: "before" | "scenario" | "skip" = "before";
    for (const raw of lines) {
      const line = bare(raw);
      const scenario = SCENARIO.exec(line);
      const listed = ITEM.test(raw);
      if (scenario) {
        part = "scenario";
        add(scenario[1] || line.replace(/ ?:$/, ""));
      } else if (STRUCTURE.test(line)) part = "skip";
      // Étapes, tableaux d'exemples ; le reste (commentaires, étiquettes) est ignoré.
      else if (part === "scenario" && (listed || STEP.test(line) || line.startsWith("|"))) step(line);
      else if (part === "before" && listed) add(line);
    }
  } else if (lines.some((line) => ITEM.test(line))) {
    const items = lines.map((line) => ITEM.exec(line));
    const top = Math.min(...items.filter((item) => item !== null).map((item) => item[1]!.length));
    for (const item of items) {
      if (!item) continue;
      if (item[1]!.length <= top + 1) add(item[2]!);
      else step(item[2]!);
    }
  } else {
    for (const line of lines) add(line);
  }
  return criteria
    .filter((criterion) => criterion.text)
    .slice(0, MAX_CRITERIA)
    .map(({ text, steps }) => ({ text, ...(steps.length && { steps }) }));
}
