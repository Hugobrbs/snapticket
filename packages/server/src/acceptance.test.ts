import { describe, expect, it } from "vitest";
import { acceptanceCriteria } from "./acceptance";

describe("acceptanceCriteria", () => {
  it("lit une liste de cases, avec ses sous-éléments, jusqu'au titre suivant", () => {
    const md = [
      "## Contexte",
      "- pas un critère",
      "## Critères d'acceptation",
      "- [ ] Le **bouton** `Exporter` est visible",
      "- [x] Le fichier se télécharge",
      "  - en CSV",
      "  - en [Excel](https://x.test)",
      "### Détail",
      "- sous-section gardée",
      "## Notes",
      "- hors section",
    ].join("\n");
    expect(acceptanceCriteria(md)).toEqual([
      { text: "Le bouton Exporter est visible" },
      { text: "Le fichier se télécharge", steps: ["en CSV", "en Excel"] },
      { text: "sous-section gardée" },
    ]);
  });

  it("lit du Gherkin dans un bloc de code, sans y voir de titre", () => {
    const md = [
      "**Critères d’acceptation :**",
      "```gherkin",
      "Fonctionnalité: Export",
      "# commentaire",
      "Scénario: Export simple",
      "  Étant donné une liste filtrée",
      "  Quand je clique sur Exporter",
      "  Alors un fichier est téléchargé",
      "Scenario Outline: Formats",
      "  Given a <format>",
      "  | format |",
      "  | csv |",
      "```",
      "**Technique**",
      "Autre chose",
    ].join("\n");
    expect(acceptanceCriteria(md)).toEqual([
      { text: "Export simple", steps: ["Étant donné une liste filtrée", "Quand je clique sur Exporter", "Alors un fichier est téléchargé"] },
      { text: "Formats", steps: ["Given a <format>", "| format |", "| csv |"] },
    ]);
  });

  it("reconnaît un scénario numéroté, en titre, en gras ou en puce", () => {
    const steps = ["Quand je me connecte", "Alors j'arrive à l'accueil"];
    const both = [{ text: "Connexion", steps }, { text: "Déconnexion", steps }];
    const list = steps.map((step) => `- ${step}`).join("\n");
    const plain = steps.join("\n");
    for (const md of [
      `## Critères d'acceptation\nScénario 1 : Connexion\n${plain}\nScénario 2 - Déconnexion\n${plain}\n## Notes\n- non`,
      `## Critères d'acceptation\n### Scénario : Connexion\n${list}\n### Scénario : Déconnexion\n${list}`,
      `## Critères d'acceptation\n## Scénario : Connexion\n${list}\n## Scénario : Déconnexion\n${list}\n## Notes\n- non`,
      `**Critères d'acceptation**\n**Scénario : Connexion**\n${plain}\n\n**Scénario n°2 : Déconnexion**\n${plain}\n**Notes**\nnon`,
      `## Critères d'acceptation\n- **Scénario** : Connexion\n  ${list.replaceAll("\n", "\n  ")}\n- **Scénario** : Déconnexion\n${list}`,
    ]) {
      expect(acceptanceCriteria(md), md).toEqual(both);
    }
    expect(acceptanceCriteria("## Critères d'acceptation\n- Hors scénario\nContexte :\n- commun\nScénario 3\nQuand x")).toEqual([
      { text: "Hors scénario" },
      { text: "Scénario 3", steps: ["Quand x"] },
    ]);
  });

  it("accepte l'anglais, une liste numérotée, ou une ligne par critère", () => {
    expect(acceptanceCriteria("### Acceptance Criteria\n1. One\n2) Two")).toEqual([{ text: "One" }, { text: "Two" }]);
    expect(acceptanceCriteria("Acceptance criteria:\n\nFirst line\nSecond line")).toEqual([{ text: "First line" }, { text: "Second line" }]);
  });

  it("rend une liste vide sans section, ou avec une section vide", () => {
    expect(acceptanceCriteria("")).toEqual([]);
    expect(acceptanceCriteria("Les critères d'acceptation sont à définir plus tard.")).toEqual([]);
    expect(acceptanceCriteria("## Critères d'acceptation\n\n## Suite\n- a")).toEqual([]);
  });

  it("borne le nombre et la taille, sans ralentir sur une entrée hostile", () => {
    const list = acceptanceCriteria(`## Critères d'acceptation\n${"- x\n".repeat(500)}`);
    expect(list).toHaveLength(50);
    expect(acceptanceCriteria(`## Critères d'acceptation\n- ${"é".repeat(5000)}`)[0]!.text).toHaveLength(500);
    const start = performance.now();
    acceptanceCriteria(`# ${" ".repeat(50_000)}x\n**${"a*".repeat(20_000)}\n${"[".repeat(50_000)}`);
    acceptanceCriteria(`## Critères d'acceptation\n- ${"![".repeat(20_000)}\n- ${"\\".repeat(50_000)}`);
    acceptanceCriteria(`## Critères d'acceptation\n${`- ${"[".repeat(990)}\n`.repeat(500)}`);
    acceptanceCriteria(`${`# ${" ".repeat(990)}x\n`.repeat(500)}`);
    acceptanceCriteria(`## Critères d'acceptation\n${`Scénario ${" ".repeat(980)}x\n`.repeat(500)}`);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
