// Weekly engagement report for a manager. Invented data only.
import { describe, expect, it } from "vitest";
import { MemoryStore, create, loadSnapshot, setWorkpaperStatus, update, weekOf, weeklyReport, weeklyReportHtml, weeklyReportSheets, weeklyReportText, type Ctx } from "../src";

const at = (iso: string) => () => new Date(iso);

async function seed() {
  const store = new MemoryStore({ myName: "Test User" });
  const ctx: Ctx = { store, by: "app", now: at("2026-11-20T09:00:00Z") };
  const e = (await create(ctx, "engagements", { name: "Project Wren" })).record;
  const asha = (await create(ctx, "people", { name: "Asha Rao", role: "team" })).record;
  const dev = (await create(ctx, "people", { name: "Dev Nair", role: "team" })).record;
  const client = (await create(ctx, "people", { name: "Client Finance", role: "client" })).record;
  const prog = (await create(ctx, "programmes", { engagementId: e.id, name: "Sales", tbArea: "revenue", order: 1 })).record;
  const rfi = (await create(ctx, "infoRequests", { engagementId: e.id, number: "3.1", description: "Invoicing sheet", requestedOn: "2026-11-16", requestedFromId: client.id })).record;
  const s1 = (await create(ctx, "planItems", { engagementId: e.id, programmeId: prog.id, number: "7.1", area: "Sales", text: "Invoicing check - MoM", assignee: "Asha", order: 1 })).record;
  const s2 = (await create(ctx, "planItems", { engagementId: e.id, programmeId: prog.id, number: "7.2", area: "Sales", text: "Credit notes analysis", assignee: "Dev", order: 2, inputs: { rfiIds: [rfi.id], extra: [], source: "manual" } })).record;
  await create(ctx, "planItems", { engagementId: e.id, programmeId: prog.id, number: "7.3", area: "Sales", text: "Form 26AS vs BoA", assignee: "Dev", order: 3, applicable: false });
  const wp1 = (await create(ctx, "workpapers", { engagementId: e.id, ref: "7.1", title: "Revenue MoM", myRole: "reviewer", preparerId: asha.id, status: "in_progress" })).record;
  const wp2 = (await create(ctx, "workpapers", { engagementId: e.id, ref: "7.2", title: "CN Analysis", myRole: "reviewer", preparerId: dev.id, status: "prepared", due: "2026-12-02" })).record;
  await update(ctx, "planItems", s1.id, { workpaperId: wp1.id });
  await update(ctx, "planItems", s2.id, { workpaperId: wp2.id });
  return { store, ctx, e, asha, dev, wp1, wp2 };
}

describe("weekly report", () => {
  it("weeks run Monday to Sunday", () => {
    expect(weekOf("2026-11-26")).toEqual({ from: "2026-11-23", to: "2026-11-29" });
  });

  it("shows what moved this week and by whom, the full status, points, blocked, people and next week", async () => {
    const s = await seed();
    // This week: Asha prepares 7.1, I review and clear it; a point is raised and cleared; one stays open on 7.2.
    await setWorkpaperStatus({ ...s.ctx, now: at("2026-11-24T10:00:00Z") }, s.wp1.id, "prepared");
    const p1 = (await create({ ...s.ctx, now: at("2026-11-25T10:00:00Z") }, "reviewPoints", { engagementId: s.e.id, workpaperId: s.wp1.id, text: "Tie Oct to BoA" })).record;
    await update({ ...s.ctx, now: at("2026-11-26T10:00:00Z") }, "reviewPoints", p1.id, { status: "cleared", clearedAt: "2026-11-26T10:00:00Z" });
    await setWorkpaperStatus({ ...s.ctx, now: at("2026-11-26T11:00:00Z") }, s.wp1.id, "cleared");
    await create({ ...s.ctx, now: at("2026-11-27T10:00:00Z") }, "reviewPoints", { engagementId: s.e.id, workpaperId: s.wp2.id, text: "Reasons for Oct CNs", due: "2026-12-01" });

    const r = weeklyReport(await loadSnapshot(s.store), await s.store.listChanges(), s.e.id, { from: "2026-11-23", to: "2026-11-29", today: "2026-11-29", settings: { myName: "Test User", myAliases: [], groupNames: [] } });

    expect(r.headline).toMatchObject({ applicable: 2, closed: 1, pct: 50, inReview: 1, openPoints: 1, blocked: 1, closedThisWeek: 1 });
    expect(r.movement.map((m) => [m.date, m.what, m.by])).toEqual([
      ["2026-11-24", "Prepared (sent for review)", "Asha Rao"],
      ["2026-11-25", "1 review point raised", "Test User"],
      ["2026-11-26", "1 review point cleared", "Asha Rao"],
      ["2026-11-26", "Review cleared", "Test User"],
      ["2026-11-27", "1 review point raised", "Test User"],
    ]);
    expect(r.status.map((x) => [x.number, x.status, x.reviewCleared, x.openPoints])).toEqual([
      ["7.1", "Closed", "Yes", 0],
      ["7.2", "To review", "No", 1],
      ["7.3", "N/A", "N/A", 0],
    ]);
    expect(r.points[0]).toMatchObject({ point: "Reasons for Oct CNs", owner: "Dev Nair", days: 2 });
    expect(r.blocked[0]).toMatchObject({ number: "7.2", atClient: "Client Finance" });
    expect(r.people).toEqual([
      { person: "Asha Rao", steps: 1, closed: 1, inReview: 0, withThem: 0, notStarted: 0, pointsOwed: 0 },
      { person: "Dev Nair", steps: 1, closed: 0, inReview: 1, withThem: 0, notStarted: 0, pointsOwed: 1 },
    ]);
    expect(r.nextWeek.map((n) => n.kind).sort()).toEqual(["Review point due", "Workpaper due"]);

    // Email and Excel.
    const text = weeklyReportText(r);
    expect(text).toMatch(/^Project Wren: weekly update, 23 Nov – 29 Nov/);
    expect(text).toContain("1 of 2 worksteps closed (50%)");
    expect(text).toContain("7.1 Revenue MoM (7.1) – Review cleared, Test User");
    expect(weeklyReportHtml(r)).toContain("<table");
    expect(weeklyReportSheets(r).map((x) => x.name)).toEqual(["Summary", "This week", "Status", "Review points", "Blocked", "People", "Next week"]);
  });

  it("a quiet week says so", async () => {
    const s = await seed();
    const r = weeklyReport(await loadSnapshot(s.store), await s.store.listChanges(), s.e.id, { from: "2026-11-30", to: "2026-12-06", today: "2026-11-30", settings: { myName: "Me" } as never });
    expect(r.movement).toEqual([]);
    expect(weeklyReportText(r)).toContain("No status changes this week.");
  });
});
