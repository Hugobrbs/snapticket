import { describe, expect, it } from "vitest";
import { trimTrailingSlashes } from "./http";

describe("trimTrailingSlashes", () => {
  it("retire les « / » finaux, et seulement eux", () => {
    expect(trimTrailingSlashes("https://jira.acme.test/jira///")).toBe("https://jira.acme.test/jira");
    expect(trimTrailingSlashes("https://api.github.com")).toBe("https://api.github.com");
    expect(trimTrailingSlashes("///")).toBe("");
  });

  it("temps linéaire sur une longue suite de « / »", () => {
    const start = performance.now();
    expect(trimTrailingSlashes(`https://x.test${"/".repeat(200_000)}a`)).toHaveLength(200_015);
    expect(performance.now() - start).toBeLessThan(200);
  });
});
