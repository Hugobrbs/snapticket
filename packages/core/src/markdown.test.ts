import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

const html = (markdown: string) => {
  const div = document.createElement("div");
  div.append(renderMarkdown(markdown));
  return div;
};

describe("renderMarkdown", () => {
  it("rend titres, listes, code, tableaux et citations", () => {
    const el = html("## Titre\n- [x] fait\n- **gras** et `code`\n  suite\n\n```js\nconst a = '<b>';\n```\n| A | B |\n|---|---|\n| 1 | 2 |\n\n> cité *ici*\n\nsnake_case_ok");
    expect(el.querySelector(".md-title")!.textContent).toBe("Titre");
    expect(Array.from(el.querySelectorAll("li")).map((li) => li.textContent)).toEqual(["☑fait", "•gras et code suite"]);
    expect(el.querySelector("pre code")!.textContent).toBe("const a = '<b>';");
    expect(el.querySelectorAll("td")).toHaveLength(2);
    expect(el.querySelector("blockquote em")!.textContent).toBe("ici");
    expect(el.lastElementChild!.textContent).toBe("snake_case_ok");
  });

  it("n'interprète aucun HTML, et ne charge ni ne lie rien d'autre que du http(s)", () => {
    const el = html(
      '<img src=x onerror=alert(1)> <script>alert(1)</script>\n[a](javascript:alert(1)) [b](data:text/html,x) ![photo](https://x.test/a.png) [@Dev](mention://agent/1) [ok](https://x.test) \\<b\\>',
    );
    expect(el.querySelector("img, script, b")).toBeNull();
    expect(Array.from(el.querySelectorAll("a")).map((a) => a.getAttribute("href"))).toEqual(["https://x.test/a.png", "https://x.test"]);
    expect(Array.from(el.querySelectorAll("a")).every((a) => a.rel === "noopener noreferrer")).toBe(true);
    expect(el.querySelector(".md-mention")!.textContent).toBe("@Dev");
    expect(el.textContent).toContain("<script>alert(1)</script>");
  });

  it("reste rapide sur une entrée hostile", () => {
    const start = performance.now();
    for (const text of ["[".repeat(20_000), "**a ".repeat(5_000), "`a``".repeat(5_000), "> ".repeat(5_000), "_a".repeat(10_000), "|-".repeat(10_000), "<".repeat(20_000), "[](".repeat(6_600), "[a](b ".repeat(3_300), `[](${"a".repeat(1_990)} `.repeat(10), `|\n${" ".repeat(9_000)}${"-".repeat(9_000)}x`, `|\n${" -".repeat(499)}x`]) html(text);
    expect(performance.now() - start).toBeLessThan(1500);
  });
});
