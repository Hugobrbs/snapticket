import { describe, expect, it } from "vitest";
import { makeReport } from "../fixtures";
import { memoryProvider } from "./memory";

describe("memoryProvider : tickets existants", () => {
  it("statut, commentaires et changement de statut", async () => {
    const provider = memoryProvider();
    const ref = await provider.createTicket({ report: makeReport(), target: {}, locale: "fr" });
    expect(await provider.getStatus!(ref, {})).toEqual({ status: "open", label: "" });

    await provider.addComment!({ ref, target: {}, markdown: "> donnée", trusted: false, locale: "fr" });
    expect(provider.tickets[0]!.comments).toEqual([{ markdown: "> donnée", trusted: false, createdAt: expect.any(String) }]);

    await provider.setStatus!({ ref, target: {}, status: "done", trusted: false });
    expect(provider.tickets[0]!.status).toBe("done");
    await provider.setStatus!({ ref, target: {}, status: "reopened", trusted: false });
    expect(provider.tickets[0]!.status).toBe("open");
  });

  it("ticket inconnu : statut unknown, commentaire et statut refusés ; commentaires bornés", async () => {
    const provider = memoryProvider({ commentLimit: 2 });
    expect(await provider.getStatus!({ id: "404" }, {})).toEqual({ status: "unknown", label: "" });
    await expect(provider.addComment!({ ref: { id: "404" }, target: {}, markdown: "x", trusted: false, locale: "fr" })).rejects.toThrow();
    await expect(provider.setStatus!({ ref: { id: "404" }, target: {}, status: "done", trusted: false })).rejects.toThrow();

    const ref = await provider.createTicket({ report: makeReport(), target: {}, locale: "fr" });
    for (const markdown of ["a", "b", "c"]) await provider.addComment!({ ref, target: {}, markdown, trusted: false, locale: "fr" });
    expect(provider.tickets[0]!.comments.map((c) => c.markdown)).toEqual(["b", "c"]);
  });
});
