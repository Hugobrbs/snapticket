import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { github, gitlab, jira, linear, multica } from "@snapticket/server";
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
    // L'entrée "*" : un hub pour toute l'organisation, chaque app réglée par son snapticket.config.json.
    expect(config.projects["*"]).toMatchObject({
      origins: expect.arrayContaining(["http://localhost:5173"]),
      appTarget: { projectIds: [expect.any(String)] },
      dictationBrief: expect.any(String),
    });
    // Dictée transcrite par le hub : la valeur par défaut de la variable sert sans WHISPER_URL.
    expect(config.transcription).toEqual({
      url: "http://whisper:8080",
      timeoutMs: 30000,
      maxConcurrent: 2,
      maxQueue: 8,
      rateLimit: { max: 200, windowMs: 600000 },
      live: true,
    });
    expect(loadConfig({ SNAPTICKET_CONFIG_JSON: blocks[0]!, MULTICA_TOKEN: "mul_test", WHISPER_URL: "http://localhost:8080" }).transcription!.url).toBe(
      "http://localhost:8080",
    );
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

describe("README : config dans le projet", () => {
  const start = readme.indexOf("### Config dans le projet");
  const part = readme.slice(start, readme.indexOf("## 3.", start));
  const block = /```jsonc\n([\s\S]*?)```/.exec(part)?.[1];
  const schema = JSON.parse(
    readFileSync(createRequire(import.meta.url).resolve("@snapticket/core/snapticket.schema.json"), "utf8"),
  ) as { properties: Record<string, unknown>; definitions: { target: { properties: Record<string, unknown> } } };

  it("le snapticket.config.json d'exemple n'a que des clés du schéma, et sa cible est acceptée par Multica", () => {
    expect(block).toBeDefined();
    const config = parseJsonc(block!) as Record<string, unknown> & { target: Record<string, unknown> };
    for (const key of Object.keys(config)) expect(schema.properties, key).toHaveProperty([key]);
    for (const key of Object.keys(config.target)) expect(schema.definitions.target.properties, key).toHaveProperty([key]);
    // dictationLabel est lu par le serveur lui-même, pas par le fournisseur.
    const { dictationLabel, ...target } = config.target;
    expect(dictationLabel).toBe("dictée");
    const provider = multica({ apiUrl: "https://api.multica.example.com", token: "t", workspace: "mon-equipe" });
    expect(provider.parseAppTarget!(target)).toEqual(target);
  });

  it("l'exemple montre toutes les options du schéma", () => {
    const config = parseJsonc(block!) as Record<string, unknown> & { dictation: object };
    // env et release changent à chaque déploiement : cités sous l'exemple, pas dedans.
    expect(Object.keys(config).sort()).toEqual(Object.keys(schema.properties).filter((key) => key !== "env" && key !== "release").sort());
    expect(part).toContain("`env` et `release`");
    const dictation = schema.properties.dictation as { anyOf: { properties?: object }[] };
    const options = dictation.anyOf.find((choice) => choice.properties)!.properties!;
    expect(Object.keys(config.dictation).sort()).toEqual(Object.keys(options).sort());
  });

  it("la cible d'exemple de chaque autre outil est acceptée, et à elles toutes elles couvrent le schéma", () => {
    // Fragments « "target": { … } » séparés par une ligne vide : GitHub ou GitLab, Jira, Linear.
    const others = [...part.matchAll(/```jsonc\n([\s\S]*?)```/g)][1]![1]!;
    const targets = others.split(/\n\s*\n/).map((fragment) => (parseJsonc(`{${fragment}}`) as { target: object }).target);
    expect(targets).toHaveLength(3);
    const checks = [
      [github({ token: "t" }), targets[0]!],
      [gitlab({ token: "t" }), targets[0]!],
      [jira({ baseUrl: "https://mon-equipe.atlassian.net", email: "robot@example.com", token: "t" }), targets[1]!],
      [linear({ apiKey: "t" }), targets[2]!],
    ] as const;
    for (const [provider, target] of checks) expect(provider.parseAppTarget!(target)).toEqual(target);

    const main = (parseJsonc(block!) as { target: object }).target;
    const shown = new Set([main, ...targets].flatMap((target) => Object.keys(target)));
    expect([...shown].sort()).toEqual(Object.keys(schema.definitions.target.properties).sort());
  });
});
