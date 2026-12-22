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

  it("lit un tableau : une ligne par critère, avec sa référence", () => {
    const table = (head: string, ...rows: string[]) => acceptanceCriteria(["# Critères d’acceptations", "Vérifié sur la recette.", "", head, head.replace(/[^|]+/g, "---"), ...rows].join("\n")).map((c) => c.text);
    expect(table("| # | Critère (repris de la spec) | Résultat |", "| 1 | Le `filtre` marche \\| vite | ✅ |", "| 2 | Le tri aussi | ✅ |")).toEqual(["Le filtre marche | vite", "Le tri aussi"]);
    expect(table("| # | Critère | Preuve |", "| APP-01 | Filtre | x |")).toEqual(["APP-01 : Filtre"]);
    expect(table("| Écran | Vu |", "| Accueil | oui |", "|  | non |")).toEqual(["Accueil"]);
    // Une liste qui contient une barre verticale reste une liste.
    expect(acceptanceCriteria("## Critères d'acceptation\n- a | b\n- c").map((c) => c.text)).toEqual(["a | b", "c"]);
  });

  // Les formes que les équipes et leurs agents écrivent vraiment : chacune doit rester lisible.
  describe("modèles de tickets courants", () => {
    const GHERKIN = ["```gherkin", "Feature: Export", "", "  Rule: Un fichier par mois", "", "  Scenario: Mois en cours", "    Given 3 commandes", "    When je clique sur « Exporter »", "    Then un CSV de 3 lignes", "", "  Scenario: Mois vide", "    Given aucune commande", "    Then un CSV vide", "```"];
    const SCENARIOS = [
      { text: "Mois en cours", steps: ["Given 3 commandes", "When je clique sur « Exporter »", "Then un CSV de 3 lignes"] },
      { text: "Mois vide", steps: ["Given aucune commande", "Then un CSV vide"] },
    ];
    const read = (...lines: string[]) => acceptanceCriteria(lines.join("\n"));

    it("User Story : textes d'aide en italique, Gherkin, sous-tâches ensuite", () => {
      expect(read("# Description", "> **Je veux** exporter", "", "# Critères d’acceptations", "", "_Liste des scénarios formant les critères d’acceptation de l’US._", "", ...GHERKIN, "", "# Sous-Tâches", "- [ ] [Developer Task]")).toEqual(SCENARIOS);
    });

    it("spec : libellé en gras suivi de son texte, puis d'autres libellés", () => {
      expect(read("## Partie produit", "**Le problème** — rien à exporter.", "**Critères d'acceptation** — vérifiables, en Gherkin (mots-clés en anglais) :", "", ...GHERKIN, "", "**Avant / après** — la liste.", "- écran vide", "**Hors périmètre** — le PDF.")).toEqual(SCENARIOS);
      expect(read("**Critères d'acceptation** :", "- un", "- deux", "**Hors périmètre** : le PDF", "- trois").map((c) => c.text)).toEqual(["un", "deux"]);
    });

    it("bilan de livraison au-dessus de la spec : les scénarios l'emportent sur leur résumé en tableau", () => {
      const report = ["## Livrable", "### Critères d'acceptation", "| # | Critère (repris de la spec) | Résultat | Preuve |", "|---|---|---|---|", "| 1 | Export du mois | ✅ | capture |", "", "### À savoir", "- Rien.", "---"];
      expect(read(...report, "# Critères d’acceptations", ...GHERKIN)).toEqual(SCENARIOS);
      expect(read(...report, "# Description", "Rien d'autre")).toEqual([{ text: "Export du mois" }]);
    });

    it("tâche technique : liste sous une aide en italique", () => {
      expect(read("# Critères d’acceptation", "_Liste des critères d’acceptation de la TS._", "", "- tests verts", "- moins de 200 ms", "# Sous-Tâches", "- [ ] x")).toEqual([{ text: "tests verts" }, { text: "moins de 200 ms" }]);
    });

    it("bug : le résultat attendu, avec les étapes pour le reproduire", () => {
      const bug = ["# Description", "### Étape de reproduction du bug", "_Décrire les étapes._", "1. ouvrir l'export", "2. choisir décembre", "### Scénario attendu", "_Décrire le résultat souhaité._", "> ✅ le total affiche 120 €", "### Scénario obtenu", "> ❌ NaN", "# Ressources", "- recette"];
      expect(read(...bug)).toEqual([{ text: "le total affiche 120 €", steps: ["ouvrir l'export", "choisir décembre"] }]);
      expect(read("## Steps to reproduce", "1. open", "## Expected behavior", "It works", "## Actual behavior", "It fails")).toEqual([{ text: "It works", steps: ["open"] }]);
      expect(read("### Scénario attendu", "> ✅ **Cas A** : verrouillé", ">", "> ✅ **Cas B** : ouvert").map((c) => c.text)).toEqual(["Cas A : verrouillé", "Cas B : ouvert"]);
    });

    it("cas de test : une ligne du tableau par critère", () => {
      expect(read("### Prérequis", "- admin", "", "| Action | Donnée | Résultat attendu | Résultat obtenu |", "|---|---|---|---|", "| Ouvrir l'export | décembre | 3 lignes | |", "| Fermer | | retour à la liste | |")).toEqual([
        { text: "3 lignes", steps: ["Action : Ouvrir l'export", "Donnée : décembre"] },
        { text: "retour à la liste", steps: ["Action : Fermer"] },
      ]);
    });

    it("Gherkin sans titre de section, ou dans un bloc jamais refermé", () => {
      expect(read("Une demande.", ...GHERKIN)).toEqual(SCENARIOS);
      expect(read("## Critères d'acceptation", ...GHERKIN.slice(0, -1))).toEqual(SCENARIOS);
      expect(read("```ts", "const scenario = 1;", "```", "| a | b |", "|---|---|", "| 1 | 2 |")).toEqual([]);
    });
  });

  it("ne perd aucun critère : liste et tableau, lignes coupées, tabulations, mise en forme", () => {
    const read = (...lines: string[]) => acceptanceCriteria(["## Critères d'acceptation", ...lines].join("\n"));
    const texts = (...lines: string[]) => read(...lines).map(({ text }) => text);
    expect(texts("- a", "- b", "", "| Critère |", "|---|", "| c |")).toEqual(["a", "b", "c"]);
    expect(texts("- Export", "- Exemple : a;b", "- Import")).toEqual(["Export", "Exemple : a;b", "Import"]);
    expect(texts("- Le total affiché est", "  celui du panier", "- b", "", "Une note.")).toEqual(["Le total affiché est celui du panier", "b"]);
    expect(read("- a", "\t- détail", "- b")).toEqual([{ text: "a", steps: ["détail"] }, { text: "b" }]);
    expect(texts("### CA1", "Le total est juste", "---", "<!-- à revoir", "avec le PO -->", "### CA2", "L'export marche")).toEqual(["Le total est juste", "L'export marche"]);
    expect(texts("### Le total est juste", "### L'export marche")).toEqual(["Le total est juste", "L'export marche"]);
    expect(acceptanceCriteria("## ✅ Critères d'acceptation\n- a")).toEqual([{ text: "a" }]);
    expect(acceptanceCriteria("## Critères d'acceptation\n- a".normalize("NFD"))).toEqual([{ text: "a" }]);
    expect(texts("Example: two items", "Given a cart", "Then it opens")).toEqual(["two items"]);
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
    acceptanceCriteria("<!--".repeat(25_000));
    acceptanceCriteria(`## Critères d'acceptation\n${"Exemple : x\n".repeat(8000)}`);
    acceptanceCriteria(`## Critères d'acceptation\n- a\n${"  b\n".repeat(20_000)}`);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
