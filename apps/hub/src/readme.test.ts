import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { parseJsonc } from "./jsonc";

// L'exemple de configuration complète du README est chargé tel quel par le hub : s'il devient faux
// (option renommée, valeur refusée), ce test échoue.

const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
const section = readme.slice(readme.indexOf("## 5. Configuration complète du hub"));
const blocks = [...section.matchAll(/```jsonc\n([\s\S]*?)```/g)].map((match) => match[1]!);

describe("README : configuration complète du hub", () => {
  it("le fichier complet est accepté par le hub", () => {
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    const config = loadConfig({ SNAPTICKET_CONFIG_JSON: blocks[0]!, MULTICA_TOKEN: "mul_test" });
    expect(config.provider).toBe("multica");
    expect(config.projects["mon-app"]!.target).toMatchObject({ projectId: expect.any(String), routing: expect.any(Object) });
  });

  it("chaque cible des autres outils est acceptée par le hub", () => {
    // Fragments « "target": { … } » séparés par une ligne vide, dans l'ordre : GitHub, GitLab, Jira, Linear.
    const fragments = blocks[1]!.split(/\n\s*\n/).map((fragment) => parseJsonc(`{${fragment}}`) as { target: object });
    const providers = [
      ["github", "GITHUB_TOKEN"],
      ["gitlab", "GITLAB_TOKEN"],
      ["jira", "JIRA_TOKEN"],
      ["linear", "LINEAR_API_KEY"],
    ] as const;
    expect(fragments).toHaveLength(providers.length);
    providers.forEach(([provider, secret], i) => {
      const config = {
        provider,
        jira: { baseUrl: "https://mon-equipe.atlassian.net", email: "robot@example.com" },
        projects: { "mon-app": { origins: ["https://preprod.mon-app.fr"], target: fragments[i]!.target } },
      };
      expect(() => loadConfig({ SNAPTICKET_CONFIG_JSON: JSON.stringify(config), [secret]: "secret" }), provider).not.toThrow();
    });
  });
});
