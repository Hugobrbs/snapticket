import { describe, expect, it } from "vitest";
import { snapticketSource } from "./index";
import { addSourceAttributes, shouldTransform } from "./transform";

const source = `
import { Card } from "./Card";
export function Header({ title }: { title: string }) {
  return (
    <header className="top">
      <Card>
        <h1 data-snap-src="déjà posé">{title}</h1>
        <button onClick={() => {}}>OK</button>
      </Card>
    </header>
  );
}
`;

describe("addSourceAttributes", () => {
  it("annote les éléments natifs avec chemin relatif et ligne, sans toucher aux composants", async () => {
    const out = await addSourceAttributes(source, "/repo/src/layout/Header.tsx", "/repo");
    expect(out!.code).toContain('<header className="top" data-snap-src="src/layout/Header.tsx:5">');
    expect(out!.code).toContain('<button onClick={() => {}} data-snap-src="src/layout/Header.tsx:8">');
    expect(out!.code).toContain('data-snap-src="déjà posé"');
    expect(out!.code).toContain("<Card>");
    // TypeScript conservé : c'est au bundler de le retirer ensuite.
    expect(out!.code).toMatch(/title: string/);
  });
});

describe("balises", () => {
  it("n'annote ni les objets 3D (React Three Fiber) ni les fichiers hors du projet", async () => {
    const out = await addSourceAttributes("const a = <mesh><group /><div /><my-widget /></mesh>;", "/repo/src/S.tsx", "/repo");
    expect(out!.code).toContain("<mesh>");
    expect(out!.code).toContain("<group />");
    expect(out!.code).toContain('<div data-snap-src="src/S.tsx:1" />');
    expect(out!.code).toContain('<my-widget data-snap-src="src/S.tsx:1" />');
    const outside = await addSourceAttributes("const a = <div />;", "/autre/lib/A.tsx", "/repo");
    expect(outside!.code).not.toContain("data-snap-src");
  });
});

describe("shouldTransform", () => {
  it("analyse un .js seulement s'il contient du JSX", () => {
    expect(shouldTransform("/repo/src/App.js", "export const A = () => <div />;")).toBe(true);
    expect(shouldTransform("/repo/src/util.js", "export const a = 1 < 2;")).toBe(false);
  });

  it("ne traite que le JSX hors node_modules", () => {
    expect(shouldTransform("/repo/src/App.tsx")).toBe(true);
    expect(shouldTransform("/repo/src/App.jsx")).toBe(true);
    expect(shouldTransform("/repo/src/util.ts")).toBe(false);
    expect(shouldTransform("/repo/node_modules/lib/App.tsx")).toBe(false);
  });
});

describe("snapticketSource (Vite)", () => {
  it("utilise la racine Vite et respecte enabled", async () => {
    const plugin = snapticketSource();
    plugin.configResolved({ root: "/repo", isProduction: false });
    const out = await plugin.transform("export const A = () => <div />;", "/repo/src/A.tsx?v=1");
    expect(out?.code).toContain('data-snap-src="src/A.tsx:1"');
    expect(await snapticketSource({ enabled: false }).transform("<div />", "/repo/src/A.tsx")).toBeNull();
  });

  it("désactivé par défaut sur un build de production, sauf enabled: true", async () => {
    const prod = snapticketSource();
    prod.configResolved({ root: "/repo", isProduction: true });
    expect(await prod.transform("export const A = () => <div />;", "/repo/src/A.tsx")).toBeNull();
    const recette = snapticketSource({ enabled: true });
    recette.configResolved({ root: "/repo", isProduction: true });
    expect((await recette.transform("export const A = () => <div />;", "/repo/src/A.tsx"))?.code).toContain("data-snap-src");
  });
});
