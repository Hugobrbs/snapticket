import { compileTemplate, parse } from "@vue/compiler-sfc";
import { describe, expect, it } from "vitest";
import { snapticketVue } from "./vue";

const sfc = `<script setup lang="ts">
const count = 1;
</script>

<template>
  <main class="page">
    <button type="button" @click="count++">{{ count }}</button>
    <MyCard title="x" />
  </main>
</template>
`;

// Même chemin que @vitejs/plugin-vue : l'AST du SFC est réutilisé, les lignes sont celles du fichier.
function compile(enabled = true) {
  const filename = "/repo/src/components/Counter.vue";
  const { descriptor } = parse(sfc, { filename });
  return compileTemplate({
    id: "x",
    filename,
    source: descriptor.template!.content,
    ast: descriptor.template!.ast!,
    compilerOptions: { nodeTransforms: [snapticketVue({ root: "/repo", enabled })] },
  }).code;
}

describe("snapticketVue", () => {
  it("ajoute fichier:ligne sur les éléments HTML, pas sur les composants", () => {
    const code = compile();
    expect(code).toContain('"data-snap-src": "src/components/Counter.vue:6"');
    expect(code).toContain('"data-snap-src": "src/components/Counter.vue:7"');
    expect(code).not.toContain("Counter.vue:8");
  });

  it("ne fait rien si désactivé", () => {
    expect(compile(false)).not.toContain("data-snap-src");
  });
});
