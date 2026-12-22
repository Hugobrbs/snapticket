import { h } from "./dom";

// =============================================================================
// Markdown d'un ticket → DOM, pour le panneau de recette.
// Aucun HTML n'est interprété : tout passe par textContent (via h). Liens http(s) seulement, et une image
// devient un lien (rien n'est chargé depuis la page testée). Entrées bornées par review-api.ts.
// =============================================================================

const MAX_DEPTH = 4;
const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const RULE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const RULE_CELL = /^:?-+:?$/;
/** Balises que les outils de tickets écrivent eux-mêmes : retirées. Le reste s'affiche en texte. */
const TAGS = /<\/?(?:sub|sup|b|i|u|em|strong|p|div|span|details|summary|kbd)>/gi;
/** Échappement, code, lien ou image, gras ou barré, italique, URL nue. Répétitions bornées. */
const INLINE =
  /\\([!-/:-@[-`{-~])|(`{1,3})(.{1,1000}?)\2|(!?)\[([^\]\n]{0,500})\]\(\s?<?([^\s)>]{0,2000})>?(?:\s[^)\n]{0,300})?\)|(\*\*|__|~~)(.{1,1000}?)\7|([*_])(\S.{0,1000}?)\9|(https?:\/\/[^\s<>)\]]{1,2000})/g;

const isHttp = (url: string) => /^https?:\/\//i.test(url);
const link = (url: string, ...content: Array<Node | string>) =>
  h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, ...content);

function inline(value: string, depth = 0): Array<Node | string> {
  const text = depth ? value : value.replace(/<br\s*\/?>/gi, "\n").replace(TAGS, "");
  if (depth > MAX_DEPTH) return [text];
  const out: Array<Node | string> = [];
  const pattern = new RegExp(INLINE.source, "g");
  let from = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    const [all, escaped, , code, bang, label, url, strong, bold, mark, italic, bare] = m;
    // snake_case n'est pas de l'italique.
    if ((mark === "_" || strong === "__") && /\w/.test(text[m.index - 1] ?? "")) {
      pattern.lastIndex = m.index + 1;
      continue;
    }
    if (m.index > from) out.push(text.slice(from, m.index));
    from = m.index + all.length;
    if (escaped) out.push(escaped);
    else if (code !== undefined) out.push(h("code", {}, code));
    else if (url !== undefined) {
      const content = label || url;
      if (isHttp(url)) out.push(bang ? link(url, `🖼 ${content}`) : link(url, ...inline(content, depth + 1)));
      else out.push(url.startsWith("mention:") ? h("span", { class: "md-mention" }, content) : content);
    } else if (strong) out.push(h(strong === "~~" ? "s" : "strong", {}, ...inline(bold!, depth + 1)));
    else if (italic) out.push(h("em", {}, ...inline(italic, depth + 1)));
    else if (bare) out.push(link(bare, bare));
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|");

/** Ligne « |---|:--:| » sous l'en-tête d'un tableau. */
const isTableRule = (row: string | undefined) => !!row && row.length <= 1000 && cells(row).every((cell) => RULE_CELL.test(cell.trim()));

/** Blocs du document : titres, listes, code, citations, tableaux, paragraphes. */
export function renderMarkdown(markdown: string, depth = 0): DocumentFragment {
  const out = document.createDocumentFragment();
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line)?.[1];
    if (fence) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence); i++) code.push(lines[i]!);
      i++;
      out.append(h("pre", {}, h("code", {}, code.join("\n"))));
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.append(h("p", { class: "md-title" }, ...inline(heading[1]!)));
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.append(h("hr"));
      i++;
      continue;
    }
    if (line.startsWith(">") && depth < MAX_DEPTH) {
      const quoted: string[] = [];
      for (; i < lines.length && lines[i]!.startsWith(">"); i++) quoted.push(lines[i]!.replace(/^> ?/, ""));
      out.append(h("blockquote", {}, renderMarkdown(quoted.join("\n"), depth + 1)));
      continue;
    }
    if (ITEM.test(line)) {
      // Une seule liste, le retrait de chaque élément en marge : lisible, et sans récursion.
      const list = h("ul", { class: "md-list" });
      for (; i < lines.length; i++) {
        const item = ITEM.exec(lines[i]!);
        if (item) {
          const marker = item[3] === undefined ? (/\d/.test(item[2]!) ? item[2]! : "•") : item[3] === " " ? "☐" : "☑";
          const li = h("li", {}, h("span", { class: "md-marker" }, marker), h("span", {}, ...inline(item[4]!)));
          li.style.marginInlineStart = `${Math.min(4, Math.floor(item[1]!.length / 2)) * 16}px`;
          list.append(li);
        } else if (/^\s+\S/.test(lines[i]!) && !FENCE.test(lines[i]!)) {
          list.lastElementChild?.lastElementChild?.append(" ", ...inline(lines[i]!.trim()));
        } else break;
      }
      out.append(list);
      continue;
    }
    if (line.includes("|") && isTableRule(lines[i + 1])) {
      const table = h("table", {}, h("tr", {}, ...cells(line).map((cell) => h("th", {}, ...inline(cell.trim())))));
      for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) {
        table.append(h("tr", {}, ...cells(lines[i]!).map((cell) => h("td", {}, ...inline(cell.trim())))));
      }
      out.append(h("div", { class: "md-table" }, table));
      continue;
    }
    const paragraph = [line];
    for (i++; i < lines.length; i++) {
      const next = lines[i]!;
      if (!next.trim() || next.startsWith(">") || FENCE.test(next) || HEADING.test(next) || ITEM.test(next)) break;
      paragraph.push(next);
    }
    out.append(h("p", {}, ...inline(paragraph.join("\n"))));
  }
  return out;
}
