import { describe, expect, it } from "vitest";
import { JPEG, makeCapture, makeReport, PNG } from "../fixtures";
import { ReportSchema } from "../schema";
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

  it("findByReport : même report.id et même projet, dans la fenêtre", async () => {
    const provider = memoryProvider({ baseUrl: "https://tickets.test/" });
    const report = makeReport();
    const ref = await provider.createTicket({ report, target: {}, locale: "fr" });
    await provider.createTicket({ report: makeReport({ id: "99999999-9999-4999-8999-999999999999" }), target: {}, locale: "fr" });

    expect(ref).toEqual({ id: "1", key: "SNAP-1", url: "https://tickets.test/tickets/1" });
    expect(await provider.findByReport!({ reportId: report.id, project: "demo", target: {} })).toEqual(ref);
    expect(await provider.findByReport!({ reportId: report.id, project: "autre", target: {} })).toBeUndefined();
    expect(await provider.findByReport!({ reportId: "11111111-1111-4111-8111-111111111111", project: "demo", target: {} })).toBeUndefined();
    // Ticket plus vieux que la fenêtre demandée : ignoré.
    expect(
      await provider.findByReport!({ reportId: report.id, project: "demo", target: {}, since: new Date(Date.now() + 60_000) }),
    ).toBeUndefined();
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

describe("memoryProvider : plusieurs captures", () => {
  it("garde toutes les images (et la première dans screenshot), les libellés, et sert chaque image à son URL", async () => {
    const provider = memoryProvider({ baseUrl: "https://tickets.test" });
    const images = [
      { data: JPEG, type: "image/jpeg" as const, filename: "a.jpeg", capture: 1 },
      { data: PNG, type: "image/png" as const, filename: "b.png", capture: 2 },
    ];
    const report = ReportSchema.parse(makeReport({ captures: [makeCapture(), makeCapture()] }));
    await provider.createTicket({ report, screenshots: images, screenshot: images[0], target: {}, locale: "fr", labels: ["dictée"], agentBrief: "Rédige." });
    const ticket = provider.tickets[0]!;
    expect(ticket.screenshots).toEqual(images);
    expect(ticket.screenshot).toBe(images[0]);
    expect(ticket.labels).toEqual(["dictée"]);
    expect(ticket.markdown.startsWith("### Consigne pour l'agent\n\nRédige.")).toBe(true);
    expect(ticket.markdown).toContain("![Capture 1](<https://tickets.test/tickets/1/screenshot>)");
    expect(ticket.markdown).toContain("![Capture 2](<https://tickets.test/tickets/1/screenshot/2>)");
  });

  it("ancien appel (screenshot seul) : inchangé", async () => {
    const provider = memoryProvider({ baseUrl: "https://tickets.test" });
    const image = { data: JPEG, type: "image/jpeg" as const, filename: "a.jpeg" };
    await provider.createTicket({ report: makeReport(), screenshot: image, target: {}, locale: "fr" });
    expect(provider.tickets[0]!.screenshots).toEqual([image]);
    expect(provider.tickets[0]!.markdown).toContain("### Capture\n\n![Capture](<https://tickets.test/tickets/1/screenshot>)");
  });
});
