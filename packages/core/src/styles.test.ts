import { expect, it } from "vitest";

// Toutes les feuilles du widget finissent dans le même Shadow DOM, certaines à la première ouverture d'un
// panneau. Deux animations du même nom : la dernière chargée remplace l'autre, et un bouton se met à glisser.
// @ts-expect-error import.meta.glob vient de Vite, sans ses types ici.
const sheets: Record<string, string> = import.meta.glob(["./*.ts", "!./*.test.ts"], { query: "?raw", import: "default", eager: true });

it("chaque animation a un nom unique, toutes feuilles de style confondues", () => {
  const sources = Object.values(sheets);
  const names = sources.flatMap((source) => [...source.matchAll(/@keyframes ([\w-]+)/g)].map((match) => match[1]!));
  expect(names.length).toBeGreaterThan(20);
  expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
});
