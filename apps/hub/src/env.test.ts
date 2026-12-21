import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { interpolateEnv } from "./env";

describe("interpolateEnv", () => {
  const env = { WORKSPACE: "equipe", PROJECT: "2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40", EMPTY: "" };

  it("remplace ${NOM} et ${NOM:-défaut} dans les chaînes, à toute profondeur", () => {
    expect(
      interpolateEnv(
        {
          multica: { workspace: "${WORKSPACE}", webUrl: "https://${HOST:-multica.example.com}/app" },
          projects: { app: { origins: ["${ORIGIN:-http://localhost:5173}"], target: { projectId: "${PROJECT}" } } },
          port: 3000,
          enabled: true,
        },
        env,
      ),
    ).toEqual({
      multica: { workspace: "equipe", webUrl: "https://multica.example.com/app" },
      projects: { app: { origins: ["http://localhost:5173"], target: { projectId: env.PROJECT } } },
      port: 3000,
      enabled: true,
    });
  });

  it("une variable vide prend le défaut ; $${ reste littéral ; les clés ne bougent pas", () => {
    expect(interpolateEnv({ "${WORKSPACE}": "${EMPTY:-défaut}", brief: "prix en $${EUR}" }, env)).toEqual({
      "${WORKSPACE}": "défaut",
      brief: "prix en ${EUR}",
    });
  });

  it("une variable requise absente ou vide est signalée avec son emplacement", () => {
    expect(() => interpolateEnv({ a: { b: ["${MISSING}"] }, c: "${EMPTY}" }, env)).toThrow(
      "Variable d'environnement absente ou vide : MISSING (a.b[0]), EMPTY (c)",
    );
  });

  it("le hub lit la configuration avec ses variables", () => {
    const config = loadConfig({
      SNAPTICKET_CONFIG_JSON: JSON.stringify({
        provider: "multica",
        multica: { apiUrl: "${MULTICA_API_URL}", workspace: "${MULTICA_WORKSPACE}" },
        projects: { app: { origins: ["${APP_ORIGIN}"], target: { projectId: "${MULTICA_PROJECT_ID}" } } },
      }),
      MULTICA_TOKEN: "mul_test",
      MULTICA_API_URL: "https://api.multica.example.com",
      MULTICA_WORKSPACE: "equipe",
      MULTICA_PROJECT_ID: env.PROJECT,
      APP_ORIGIN: "https://preprod.app.example.com",
    });
    expect(config.multica).toMatchObject({ apiUrl: "https://api.multica.example.com", workspace: "equipe" });
    expect(config.projects.app).toMatchObject({ origins: ["https://preprod.app.example.com"], target: { projectId: env.PROJECT } });
  });
});
